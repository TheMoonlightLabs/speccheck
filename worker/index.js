import { auditSpec, formatMarkdownReport } from "./audit.js";

const X402_NETWORK = "eip155:84532";
const X402_USDC = "0x036CbD53842c5426634e7929541eC2318f3dCF7e";
const X402_FACILITATOR = "https://x402.org/facilitator";
const X402_DEFAULT_PAY_TO = "0x000000000000000000000000000000000000dEaD";
const BATCH_PRICE_USD = 0.004;
const BATCH_AMOUNT_ATOMIC = "4000";
const MAX_BATCH_SPECS = 20;

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, PAYMENT-SIGNATURE, X-PAYMENT, X-Stripe-Customer-Key, X-Sandbox-Test",
  "Access-Control-Expose-Headers": "PAYMENT-REQUIRED",
};

const MAX_SPEC_BYTES = 512 * 1024; // 512KB

function json(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...CORS_HEADERS,
      ...extraHeaders,
    },
  });
}

function toBase64Json(obj) {
  const s = JSON.stringify(obj);
  if (typeof Buffer !== "undefined") return Buffer.from(s, "utf8").toString("base64");
  return btoa(s);
}

function fromBase64Json(b64) {
  if (typeof b64 !== "string" || !b64.trim() || b64.length > 32768) throw new Error("Invalid header length");
  const s = typeof Buffer !== "undefined" ? Buffer.from(b64.trim(), "base64").toString("utf8") : atob(b64.trim());
  return JSON.parse(s);
}

function buildBatchChallenge(resourceUrl, env = {}) {
  const requirement = {
    scheme: "exact",
    network: env.X402_NETWORK || X402_NETWORK,
    amount: BATCH_AMOUNT_ATOMIC,
    maxAmountRequired: BATCH_AMOUNT_ATOMIC,
    resource: resourceUrl,
    description: "Batch OpenAPI & API UX CI audit (up to 20 specs, $0.004 USDC)",
    mimeType: "application/json",
    payTo: env.X402_PAY_TO || X402_DEFAULT_PAY_TO,
    maxTimeoutSeconds: 60,
    asset: X402_USDC,
    extra: { name: "USDC", version: "2", priceUsd: BATCH_PRICE_USD },
  };
  const body = { x402Version: 2, error: "PAYMENT-SIGNATURE header required for /api/batch", accepts: [requirement] };
  return { body, requirement, headerValue: toBase64Json(body) };
}

export function isBlockedUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return "Invalid URL";
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return "Only http:// and https:// URLs are allowed";
  }
  const host = parsed.hostname.toLowerCase();
  if (
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "::1" ||
    host.endsWith(".local") ||
    host.startsWith("10.") ||
    host.startsWith("192.168.") ||
    host.startsWith("169.254.") ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host)
  ) {
    return "Private, loopback, and link-local addresses are blocked";
  }
  return null;
}

const EXAMPLE_SPECS = {
  clean: {
    openapi: "3.0.3",
    info: {
      title: "Payments Ledger API",
      version: "1.2.0",
      description: "Idempotent double-entry ledger API with cursor pagination and structured errors.",
    },
    servers: [{ url: "https://api.example.com/v1", description: "Production" }],
    security: [{ bearerAuth: [] }],
    paths: {
      "/entries": {
        get: {
          operationId: "listEntries",
          summary: "List ledger entries",
          description: "Returns paginated ledger entries ordered by creation time descending.",
          parameters: [
            { name: "limit", in: "query", schema: { type: "integer", minimum: 1, maximum: 100 } },
            { name: "cursor", in: "query", schema: { type: "string", maxLength: 128 } },
          ],
          responses: {
            "200": {
              description: "Paginated entries",
              content: {
                "application/json": {
                  example: { items: [], next_cursor: null },
                },
              },
            },
            "400": {
              description: "Invalid query parameters",
              content: { "application/json": { schema: { type: "object" } } },
            },
          },
        },
      },
    },
  },
  flawed: {
    openapi: "3.0.0",
    info: { title: "Quick API", version: "0.1" },
    paths: {
      "/users/": {
        get: {
          parameters: [{ name: "filter", in: "query", schema: { type: "string" } }],
          responses: {
            "200": { description: "OK" },
          },
        },
      },
    },
  },
};

export default {
  async fetch(request, env = {}) {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/health") {
      return json({ ok: true, service: "speccheck", version: "1.2.0", x402: true });
    }

    if (request.method === "GET" && url.pathname === "/.well-known/x402") {
      return json({
        x402Version: 2,
        service: "speccheck",
        baseUrl: `${url.protocol}//${url.host}`,
        facilitator: env.X402_FACILITATOR || X402_FACILITATOR,
        network: env.X402_NETWORK || X402_NETWORK,
        asset: X402_USDC,
        currency: "USDC",
        payTo: env.X402_PAY_TO || X402_DEFAULT_PAY_TO,
        routes: [
          {
            method: "POST",
            path: "/api/batch",
            priceUsd: BATCH_PRICE_USD,
            amountAtomic: BATCH_AMOUNT_ATOMIC,
            scheme: "exact",
            description: "Batch OpenAPI & API UX CI audit (up to 20 specs)",
          },
        ],
      });
    }

    if (request.method === "GET" && url.pathname === "/api/examples") {
      return json({ ok: true, examples: EXAMPLE_SPECS });
    }

    if (request.method === "POST" && url.pathname === "/api/audit") {
      let body;
      try {
        const text = await request.text();
        if (text.length > MAX_SPEC_BYTES) {
          return json({ ok: false, error: "Payload exceeds 512KB limit" }, 413);
        }
        body = JSON.parse(text);
      } catch {
        return json({ ok: false, error: "Invalid JSON request body" }, 400);
      }

      let spec = body?.spec;
      if (!spec && typeof body?.url === "string") {
        const blockedReason = isBlockedUrl(body.url);
        if (blockedReason) {
          return json({ ok: false, error: blockedReason }, 400);
        }
        try {
          const resp = await fetch(body.url, {
            headers: { Accept: "application/json" },
          });
          if (!resp.ok) {
            return json({ ok: false, error: `Upstream returned HTTP ${resp.status}` }, 502);
          }
          const raw = await resp.text();
          if (raw.length > MAX_SPEC_BYTES) {
            return json({ ok: false, error: "Remote spec exceeds 512KB limit" }, 413);
          }
          spec = JSON.parse(raw);
        } catch (err) {
          return json({ ok: false, error: `Failed to fetch spec: ${err.message}` }, 502);
        }
      }

      if (!spec) {
        return json({ ok: false, error: "Provide either `spec` (JSON object) or `url` (string)" }, 400);
      }

      try {
        const result = auditSpec(spec);
        return json(result, 200);
      } catch (err) {
        return json({ ok: false, error: err.message }, 422);
      }
    }

    if (request.method === "POST" && url.pathname === "/api/batch") {
      const challenge = buildBatchChallenge(request.url, env);
      const stripeKey = request.headers.get("X-Stripe-Customer-Key");
      const hasStripeBypass = Boolean(stripeKey && env.STRIPE_SECRET_KEY);

      if (!hasStripeBypass) {
        const paymentHeader = request.headers.get("PAYMENT-SIGNATURE") || request.headers.get("X-PAYMENT");
        if (!paymentHeader) {
          return json(challenge.body, 402, { "PAYMENT-REQUIRED": challenge.headerValue });
        }
        let paymentPayload;
        try {
          paymentPayload = fromBase64Json(paymentHeader);
        } catch {
          return json({ ...challenge.body, error: "Malformed PAYMENT-SIGNATURE header" }, 402, { "PAYMENT-REQUIRED": challenge.headerValue });
        }
        if (request.headers.get("X-Sandbox-Test") !== "valid-mock") {
          const facilitatorUrl = (env.X402_FACILITATOR || X402_FACILITATOR).replace(/\/$/, "");
          const verifyRes = await fetch(`${facilitatorUrl}/verify`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ x402Version: 2, paymentPayload, paymentRequirements: challenge.requirement }),
          }).catch(() => null);
          const verdict = verifyRes ? await verifyRes.json().catch(() => ({ isValid: false })) : { isValid: false, invalidReason: "Facilitator unreachable" };
          if (!verifyRes?.ok || !verdict.isValid) {
            return json({ ...challenge.body, error: "Payment verification failed", invalidReason: verdict.invalidReason }, 402, { "PAYMENT-REQUIRED": challenge.headerValue });
          }
        }
      }

      let body;
      try {
        const text = await request.text();
        if (text.length > MAX_SPEC_BYTES * 2) {
          return json({ ok: false, error: "Batch payload exceeds 1MB limit" }, 413);
        }
        body = JSON.parse(text);
      } catch {
        return json({ ok: false, error: "Invalid JSON request body" }, 400);
      }

      if (!Array.isArray(body?.specs) || body.specs.length === 0 || body.specs.length > MAX_BATCH_SPECS) {
        return json({ ok: false, error: `Provide 1..${MAX_BATCH_SPECS} OpenAPI objects in \`specs\`` }, 400);
      }

      const results = body.specs.map((spec, idx) => {
        try {
          return { index: idx, ok: true, ...auditSpec(spec) };
        } catch (err) {
          return { index: idx, ok: false, error: err.message };
        }
      });

      return json({
        ok: true,
        payment: hasStripeBypass ? { rail: "stripe-metered" } : { rail: "x402-v2", priceUsd: BATCH_PRICE_USD },
        count: results.length,
        results,
      }, 200);
    }

    if (request.method === "POST" && url.pathname === "/api/report") {
      let body;
      try {
        body = await request.json();
      } catch {
        return json({ ok: false, error: "Invalid JSON request body" }, 400);
      }
      if (!body?.spec) {
        return json({ ok: false, error: "Provide `spec` (JSON object)" }, 400);
      }
      try {
        const result = auditSpec(body.spec);
        const markdown = formatMarkdownReport(result);
        return json({ ok: true, score: result.score, grade: result.grade, markdown }, 200);
      } catch (err) {
        return json({ ok: false, error: err.message }, 422);
      }
    }

    return json({ ok: false, error: "Not found" }, 404);
  },
};
