import test from "node:test";
import assert from "node:assert/strict";
import { auditSpec, formatMarkdownReport } from "../worker/audit.js";
import { isBlockedUrl } from "../worker/index.js";

test("auditSpec scores a clean OpenAPI 3.0 spec >= 90 (Grade A)", () => {
  const clean = {
    openapi: "3.0.3",
    info: {
      title: "Ledger API",
      version: "1.0.0",
      description: "Idempotent double-entry ledger API with cursor pagination.",
    },
    servers: [{ url: "https://api.example.com/v1" }],
    security: [{ bearerAuth: [] }],
    paths: {
      "/entries": {
        get: {
          operationId: "listEntries",
          summary: "List ledger entries",
          parameters: [
            { name: "limit", in: "query", schema: { type: "integer", maximum: 100 } },
          ],
          responses: {
            "200": {
              description: "OK",
              content: { "application/json": { example: { items: [] } } },
            },
            "400": {
              description: "Bad Request",
              content: { "application/json": { schema: { type: "object" } } },
            },
          },
        },
      },
    },
  };

  const res = auditSpec(clean);
  assert.equal(res.ok, true);
  assert.equal(res.grade, "A");
  assert.ok(res.score >= 90, `Expected score >= 90, got ${res.score}`);
  assert.equal(res.findings.length, 0);
});

test("auditSpec flags missing 4xx, pagination, trailing slash, and unbounded strings", () => {
  const flawed = {
    openapi: "3.0.0",
    info: { title: "Quick API", version: "0.1" },
    paths: {
      "/users/": {
        get: {
          parameters: [{ name: "q", in: "query", schema: { type: "string" } }],
          responses: { "200": { description: "OK" } },
        },
      },
    },
  };

  const res = auditSpec(flawed);
  assert.equal(res.ok, true);
  assert.ok(res.score < 60, `Expected score < 60, got ${res.score}`);
  const ids = new Set(res.findings.map((f) => f.id));
  assert.ok(ids.has("OP_MISSING_4XX"));
  assert.ok(ids.has("LIST_NO_PAGINATION"));
  assert.ok(ids.has("PATH_TRAILING_SLASH"));
  assert.ok(ids.has("UNBOUNDED_STRING_PARAMS"));
  assert.ok(ids.has("MISSING_OPERATION_ID"));
});

test("isBlockedUrl blocks localhost, private IPs, and non-http protocols", () => {
  assert.ok(isBlockedUrl("http://localhost:8080/openapi.json"));
  assert.ok(isBlockedUrl("http://127.0.0.1/spec.json"));
  assert.ok(isBlockedUrl("http://169.254.169.254/latest/meta-data"));
  assert.ok(isBlockedUrl("http://10.0.0.1/spec.json"));
  assert.ok(isBlockedUrl("file:///etc/passwd"));
  assert.equal(isBlockedUrl("https://petstore3.swagger.io/api/v3/openapi.json"), null);
});

test("formatMarkdownReport produces a clean GitHub PR markdown summary", () => {
  const res = auditSpec({
    openapi: "3.0.0",
    info: { title: "Demo API", version: "0.1" },
    paths: { "/items": { get: { responses: { "200": { description: "OK" } } } } },
  });
  const md = formatMarkdownReport(res);
  assert.ok(md.includes("## speccheck Audit: Demo API (v0.1)"));
  assert.ok(md.includes("| Error Handling |"));
  assert.ok(md.includes("OP_MISSING_4XX") || md.includes("4xx"));
});
