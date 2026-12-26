/**
 * speccheck — OpenAPI & API UX Auditing Engine
 * Scores OpenAPI 3.x / Swagger 2.0 specs across 4 dimensions:
 *   1. error_handling (0-25)
 *   2. schema_safety (0-25)
 *   3. developer_ergonomics (0-25)
 *   4. consistency (0-25)
 */

const HTTP_METHODS = new Set(["get", "post", "put", "patch", "delete", "head", "options"]);

function auditSpec(spec) {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error("Spec must be a JSON object");
  }

  const isOpenApi3 = typeof spec.openapi === "string" && spec.openapi.startsWith("3.");
  const isSwagger2 = spec.swagger === "2.0";
  if (!isOpenApi3 && !isSwagger2) {
    throw new Error("Unsupported spec: expected OpenAPI 3.x (`openapi`) or Swagger 2.0 (`swagger: '2.0'`)");
  }

  const findings = [];
  const addFinding = (id, severity, category, path, message, fix) => {
    findings.push({ id, severity, category, path, message, fix });
  };

  const paths = spec.paths && typeof spec.paths === "object" ? spec.paths : {};
  const pathEntries = Object.entries(paths);

  if (pathEntries.length === 0) {
    addFinding(
      "SPEC_NO_PATHS",
      "critical",
      "developer_ergonomics",
      "$.paths",
      "API spec defines zero paths.",
      "Add at least one endpoint under `paths`."
    );
  }

  if (!spec.info || !spec.info.description || String(spec.info.description).trim().length < 20) {
    addFinding(
      "INFO_DESCRIPTION_WEAK",
      "medium",
      "developer_ergonomics",
      "$.info.description",
      "API `info.description` is missing or too brief (<20 chars) for developers.",
      "Add a concise overview of what the API does, auth model, and base URL."
    );
  }

  if (isOpenApi3 && (!Array.isArray(spec.servers) || spec.servers.length === 0)) {
    addFinding(
      "SERVERS_MISSING",
      "medium",
      "developer_ergonomics",
      "$.servers",
      "No `servers` array defined; SDKs and interactive docs won't know the base URL.",
      "Add `servers: [{ url: 'https://api.example.com/v1', description: 'Production' }]`."
    );
  }

  let totalOps = 0;
  let opsWithErrorSchema = 0;
  let opsWith4xx = 0;
  let opsWithSummaryOrDesc = 0;
  let opsWithExamples = 0;
  let opsWithSecurityOrPublic = 0;
  let listOpsWithoutPagination = 0;
  let unvalidatedStringParams = 0;
  let unsafeVerbsWithoutId = 0;

  const hasGlobalSecurity = Array.isArray(spec.security) && spec.security.length > 0;

  for (const [pathKey, pathItem] of pathEntries) {
    if (!pathItem || typeof pathItem !== "object") continue;

    // Consistency: trailing slash check
    if (pathKey.length > 1 && pathKey.endsWith("/")) {
      addFinding(
        "PATH_TRAILING_SLASH",
        "low",
        "consistency",
        `$.paths['${pathKey}']`,
        `Path '${pathKey}' has a trailing slash, which causes routing inconsistencies.`,
        `Normalize to '${pathKey.slice(0, -1)}'.`
      );
    }

    for (const [method, op] of Object.entries(pathItem)) {
      if (!HTTP_METHODS.has(method.toLowerCase()) || !op || typeof op !== "object") continue;
      totalOps++;
      const opPath = `$.paths['${pathKey}'].${method}`;

      // 1. Summary / description
      if ((op.summary && op.summary.trim().length > 5) || (op.description && op.description.trim().length > 10)) {
        opsWithSummaryOrDesc++;
      } else {
        addFinding(
          "OP_MISSING_DOCS",
          "medium",
          "developer_ergonomics",
          opPath,
          `${method.toUpperCase()} ${pathKey} lacks a clear summary or description.`,
          "Add `summary` (<=10 words) and `description` explaining behavior and edge cases."
        );
      }

      // 2. Security
      if (hasGlobalSecurity || (Array.isArray(op.security) && op.security.length > 0)) {
        opsWithSecurityOrPublic++;
      }

      // 3. Responses & Error Handling
      const responses = op.responses && typeof op.responses === "object" ? op.responses : {};
      const statusCodes = Object.keys(responses);
      const has4xx = statusCodes.some((c) => c.startsWith("4") || c === "default");
      if (has4xx) {
        opsWith4xx++;
      } else {
        addFinding(
          "OP_MISSING_4XX",
          "high",
          "error_handling",
          `${opPath}.responses`,
          `${method.toUpperCase()} ${pathKey} defines no 4xx or default error response.`,
          "Document 400/401/404/422 responses with a structured `{ error, code, message }` schema."
        );
      }

      const errorResp = responses["400"] || responses["422"] || responses["default"];
      if (errorResp && (errorResp.content || errorResp.schema || errorResp.$ref)) {
        opsWithErrorSchema++;
      }

      // 4. Examples check
      const hasRespExample = Object.values(responses).some((r) => {
        if (!r || !r.content) return false;
        return Object.values(r.content).some((m) => m && (m.example || m.examples || m.schema?.example));
      });
      if (hasRespExample) {
        opsWithExamples++;
      }

      // 5. Pagination heuristic on GET collection endpoints
      if (method.toLowerCase() === "get" && !pathKey.includes("{")) {
        const params = [...(pathItem.parameters || []), ...(op.parameters || [])];
        const paramNames = new Set(params.map((p) => p?.name?.toLowerCase()).filter(Boolean));
        const hasPagination = ["limit", "cursor", "page", "offset", "per_page", "page_size"].some((k) =>
          paramNames.has(k)
        );
        if (!hasPagination && !pathKey.includes("health") && !pathKey.includes("status")) {
          listOpsWithoutPagination++;
          addFinding(
            "LIST_NO_PAGINATION",
            "medium",
            "schema_safety",
            `${opPath}.parameters`,
            `GET ${pathKey} appears to be a collection endpoint without pagination parameters.`,
            "Add `limit` (with `maximum`) and `cursor` or `offset` parameters to prevent unbounded payloads."
          );
        }
      }

      // 6. Unbounded string parameters
      const allParams = [...(pathItem.parameters || []), ...(op.parameters || [])];
      for (const p of allParams) {
        if (!p || !p.schema) continue;
        if (p.schema.type === "string" && !p.schema.maxLength && !p.schema.enum && !p.schema.format && !p.schema.pattern) {
          unvalidatedStringParams++;
        }
      }

      // 7. OperationId check
      if (!op.operationId) {
        unsafeVerbsWithoutId++;
      }
    }
  }

  if (unvalidatedStringParams > 0) {
    addFinding(
      "UNBOUNDED_STRING_PARAMS",
      "low",
      "schema_safety",
      "$.paths",
      `${unvalidatedStringParams} string parameter(s) lack maxLength, enum, format, or pattern constraints.`,
      "Add `maxLength`, `enum`, or `format` to string parameters for safer client & server validation."
    );
  }

  if (unsafeVerbsWithoutId > 0) {
    addFinding(
      "MISSING_OPERATION_ID",
      "low",
      "consistency",
      "$.paths",
      `${unsafeVerbsWithoutId} operation(s) are missing \`operationId\`, which degrades generated SDK method names.`,
      "Add unique camelCase `operationId` to every operation (e.g. `listUsers`, `createOrder`)."
    );
  }

  // Score calculation (4 dimensions x 25 = 100)
  const opsDenom = Math.max(totalOps, 1);
  const errorHandling = Math.round(
    (opsWith4xx / opsDenom) * 15 + (opsWithErrorSchema / opsDenom) * 10
  );
  const schemaSafety = Math.max(
    0,
    Math.min(
      25,
      25 - listOpsWithoutPagination * 4 - Math.min(unvalidatedStringParams, 5) * 2
    )
  );
  const developerErgonomics = Math.max(
    0,
    Math.min(
      25,
      (spec.info?.description?.trim().length >= 20 ? 5 : 0) +
        (isOpenApi3 ? (spec.servers?.length > 0 ? 5 : 0) : 5) +
        Math.round((opsWithSummaryOrDesc / opsDenom) * 10) +
        Math.round((opsWithExamples / opsDenom) * 5)
    )
  );
  const consistency = Math.max(
    0,
    Math.min(
      25,
      25 -
        findings.filter((f) => f.id === "PATH_TRAILING_SLASH").length * 3 -
        Math.min(unsafeVerbsWithoutId, 5) * 2 -
        (opsWithSecurityOrPublic === 0 && totalOps > 0 ? 5 : 0)
    )
  );

  const score = Math.max(0, Math.min(100, errorHandling + schemaSafety + developerErgonomics + consistency));
  const grade =
    score >= 90 ? "A" : score >= 80 ? "B" : score >= 70 ? "C" : score >= 60 ? "D" : "F";

  return {
    ok: true,
    spec_title: spec.info?.title || "Untitled API",
    spec_version: spec.info?.version || "unknown",
    openapi_version: spec.openapi || spec.swagger,
    operations_count: totalOps,
    score,
    grade,
    dimensions: {
      error_handling: errorHandling,
      schema_safety: schemaSafety,
      developer_ergonomics: developerErgonomics,
      consistency,
    },
    findings,
    summary: {
      critical: findings.filter((f) => f.severity === "critical").length,
      high: findings.filter((f) => f.severity === "high").length,
      medium: findings.filter((f) => f.severity === "medium").length,
      low: findings.filter((f) => f.severity === "low").length,
    },
  };
}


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
      return json({ ok: true, service: "speccheck", version: "1.0.0" });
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

    return json({ ok: false, error: "Not found" }, 404);
  },
};
