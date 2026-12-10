import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { createApp } from "../src/server.ts";

let day = "2026-12-10";
const app = createApp(() => day);
let base = "";

before(async () => {
  await new Promise<void>((resolve) => app.server.listen(0, resolve));
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
});
after(() => app.server.close());

async function post(path: string, body: unknown, key?: string) {
  const res = await fetch(base + path, {
    method: "POST",
    headers: { "content-type": "application/json", ...(key ? { "idempotency-key": key } : {}) },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

test("create, pay, refund through the API", async () => {
  const created = await post("/plans", { orderId: "A-1", amount: 12999, currency: "TRY" }, "key-create-1");
  assert.equal(created.status, 201);
  assert.equal(created.body.outstanding, 9749);
  const id = created.body.id;

  day = "2026-12-24";
  const paid = await post(`/plans/${id}/installments/1/pay`, {}, "key-pay-1");
  assert.equal(paid.status, 200);
  assert.equal(paid.body.outstanding, 6499);

  const refunded = await post(`/plans/${id}/refunds`, { amount: 5000 }, "key-refund-1");
  assert.equal(refunded.body.reducedFromUnpaid, 5000);
  assert.equal(refunded.body.plan.outstanding, 1499);

  const got = await (await fetch(`${base}/plans/${id}`)).json();
  assert.equal(got.refundedTotal, 5000);
});

test("retrying with the same Idempotency-Key does not create a second plan", async () => {
  const before = app.plans.size;
  const a = await post("/plans", { orderId: "B-1", amount: 4000, currency: "TRY" }, "key-retry-123");
  const b = await post("/plans", { orderId: "B-1", amount: 4000, currency: "TRY" }, "key-retry-123");
  assert.equal(a.body.id, b.body.id);
  assert.equal(app.plans.size, before + 1);
});

test("same key with a different body is rejected", async () => {
  await post("/plans", { orderId: "C-1", amount: 4000, currency: "TRY" }, "key-conflict-1");
  const res = await post("/plans", { orderId: "C-1", amount: 9000, currency: "TRY" }, "key-conflict-1");
  assert.equal(res.status, 422);
});

test("money-moving requests need a key", async () => {
  const res = await post("/plans", { orderId: "D-1", amount: 4000, currency: "TRY" });
  assert.equal(res.status, 400);
});

test("validation and state errors map to clear status codes", async () => {
  assert.equal((await post("/plans", { orderId: "E", amount: 49.99, currency: "TRY" }, "key-float-1")).status, 400);
  assert.equal((await post("/plans", { orderId: "E", amount: 5000, currency: "lira" }, "key-cur-1")).status, 400);
  const plan = await post("/plans", { orderId: "E", amount: 5000, currency: "TRY" }, "key-e-create-1");
  const early = await post(`/plans/${plan.body.id}/installments/3/pay`, {}, "key-e-pay3");
  assert.equal(early.status, 409);
  assert.equal((await fetch(`${base}/plans/nope`)).status, 404);
});
