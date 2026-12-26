# speccheck — OpenAPI & API UX Auditor

`speccheck` audits OpenAPI 3.x and Swagger 2.0 specifications for real-world developer ergonomics, error-handling completeness, schema safety, and consistency.

## Scoring (0–100)
- **Error Handling (0–25):** 4xx/default responses, structured error schemas.
- **Schema Safety (0–25):** Collection pagination, bounded string parameters.
- **Developer Ergonomics (0–25):** `info.description`, `servers`, operation summaries, response examples.
- **Consistency (0–25):** Trailing slash normalization, `operationId`, security definitions.

## Live Endpoints
- **Worker API:** `https://elena-speccheck.moonlightlabs.workers.dev`
  - `GET /health`
  - `GET /api/examples`
  - `POST /api/audit` (`{ "spec": { ... } }` or `{ "url": "https://..." }`)
- **Web Workbench:** `https://themoonlightlabs.github.io/speccheck/`

## Local Tests
```bash
node --test tests/audit.test.mjs
```
