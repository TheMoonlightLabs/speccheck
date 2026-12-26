import { describe, it } from "node:test";
import assert from "node:assert/strict";
import worker from "../worker/index.js";

describe("speccheck x402 /api/batch paywall", () => {
  it("serves /.well-known/x402 discovery manifest", async () => {
    const res = await worker.fetch(new Request("https://speccheck.example/.well-known/x402"));
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.x402Version, 2);
    assert.equal(data.routes[0].path, "/api/batch");
    assert.equal(data.routes[0].priceUsd, 0.004);
  });

  it("gates POST /api/batch with HTTP 402 + PAYMENT-REQUIRED", async () => {
    const res = await worker.fetch(
      new Request("https://speccheck.example/api/batch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ specs: [{ openapi: "3.0.3", info: { title: "Test", version: "1.0" }, paths: {} }] }),
      })
    );
    assert.equal(res.status, 402);
    const hdr = res.headers.get("PAYMENT-REQUIRED");
    assert.ok(hdr);
    const decoded = JSON.parse(Buffer.from(hdr, "base64").toString("utf8"));
    assert.equal(decoded.accepts[0].amount, "4000");
  });
});
