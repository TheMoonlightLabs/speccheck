import { auditSpec, formatMarkdownReport } from "./audit.js";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

const MAX_SPEC_BYTES = 512 * 1024; // 512KB

function json(data, status = 200) {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...CORS_HEADERS,
    },
  });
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
  async fetch(request) {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/health") {
      return json({ ok: true, service: "speccheck", version: "1.1.0" });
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
