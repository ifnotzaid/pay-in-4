// Real HTTP requests against a real PostgreSQL, many at the same time.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { startApp } from "./helpers.ts";

let app: Awaited<ReturnType<typeof startApp>>;
before(async () => { app = await startApp(); });
after(() => app.stop());

type Client = ReturnType<typeof app.client>;
let n = 0;
const newKey = () => `test-key-${++n}`;
async function newPlan(c: Client, amount = 10000) {
  const res = await c.post("/plans", { orderId: `T-${n}`, amount, currency: "USD" }, newKey());
  assert.equal(res.status, 201);
  return res.body.id as string;
}
const count = (list: { status: number }[], status: number) => list.filter((r) => r.status === status).length;

test("double click: 10 requests at once with the same key charge once and all get the same answer", async () => {
  const c = await app.visitor();
  const id = await newPlan(c);
  const key = newKey();
  const replies = await Promise.all(Array.from({ length: 10 }, () => c.post(`/plans/${id}/installments/1/pay`, {}, key)));
  assert.equal(count(replies, 200), 10);
  assert.equal(replies.filter((r) => !r.repeated).length, 1);
  for (const r of replies) assert.deepEqual(r.body, replies[0].body);
  assert.equal(await app.chargesFor(id, 1), 1);
  assert.equal(await app.ledgerPayments(id), 2);   // checkout + this one
});

test("two tabs: 10 requests at once with different keys, only one goes through", async () => {
  const c = await app.visitor();
  const id = await newPlan(c);
  const replies = await Promise.all(Array.from({ length: 10 }, () => c.post(`/plans/${id}/installments/1/pay`, {}, newKey())));
  assert.equal(count(replies, 200), 1);
  assert.equal(count(replies, 409), 9);
  assert.equal(await app.chargesFor(id, 1), 1);
});

test("double click on checkout creates one plan", async () => {
  const c = await app.visitor();
  const key = newKey();
  const replies = await Promise.all(Array.from({ length: 5 }, () => c.post("/checkout", { customerId: "wren", productId: "globe" }, key)));
  assert.equal(new Set(replies.map((r) => r.body.id)).size, 1);
  assert.equal((await c.get("/demo/state")).body.plans.length, 1);
});

test("the bank charges but its answer is lost: recovered without a second charge", async () => {
  const c = await app.visitor();
  const id = await newPlan(c);
  await c.post("/demo/card", { card: "lose_reply" });
  const key = newKey();
  const first = await c.post(`/plans/${id}/installments/1/pay`, {}, key);
  assert.equal(first.status, 202);
  assert.equal(await app.chargesFor(id, 1), 1);       // the money moved...
  assert.equal(await app.ledgerPayments(id), 1);      // ...but we do not know it yet
  assert.equal((await c.post(`/plans/${id}/installments/1/pay`, {}, newKey())).status, 409);

  await app.recoverAll();
  const retry = await c.post(`/plans/${id}/installments/1/pay`, {}, key);
  assert.equal(retry.status, 200);
  assert.equal(await app.chargesFor(id, 1), 1);
  assert.equal(await app.ledgerPayments(id), 2);
});

test("the request never reaches the bank: recovery charges once", async () => {
  const c = await app.visitor();
  const id = await newPlan(c);
  await c.post("/demo/card", { card: "timeout" });
  assert.equal((await c.post(`/plans/${id}/installments/1/pay`, {}, newKey())).status, 202);
  assert.equal(await app.chargesFor(id, 1), 0);
  await app.recoverAll();
  assert.equal(await app.chargesFor(id, 1), 1);
  assert.equal(await app.ledgerPayments(id), 2);
});

test("a declined card charges nothing, and paying again with a new key works", async () => {
  const c = await app.visitor();
  const id = await newPlan(c);
  await c.post("/demo/card", { card: "decline" });
  const key = newKey();
  assert.equal((await c.post(`/plans/${id}/installments/1/pay`, {}, key)).status, 402);
  assert.equal((await c.post(`/plans/${id}/installments/1/pay`, {}, key)).repeated, true);
  assert.equal(await app.ledgerPayments(id), 1);
  await c.post("/demo/card", { card: "ok" });
  assert.equal((await c.post(`/plans/${id}/installments/1/pay`, {}, newKey())).status, 200);
  assert.equal(await app.chargesFor(id, 1), 1);
});

test("a declined checkout leaves no order and an empty ledger", async () => {
  const c = await app.visitor();
  await c.post("/demo/card", { card: "decline" });
  assert.equal((await c.post("/checkout", { customerId: "wren", productId: "globe" }, newKey())).status, 402);
  const { body } = await c.get("/demo/dashboard");
  assert.deepEqual([body.orders, body.sold, body.ledger.cash, body.transactions.length], [0, 0, 0, 0]);
});

test("the shopper's connection drops: the payment still finishes, and a retry gets its answer", async () => {
  const c = await app.visitor();
  const id = await newPlan(c);
  const key = newKey();
  await assert.rejects(c.post(`/plans/${id}/installments/1/pay`, {}, key, AbortSignal.timeout(15)));
  const retry = await c.post(`/plans/${id}/installments/1/pay`, {}, key);
  assert.equal(retry.status, 200);
  assert.equal(await app.chargesFor(id, 1), 1);
});

test("crash after the bank charged: nothing half-saved, and two workers recover it once", async () => {
  const c = await app.visitor();
  const id = await newPlan(c);
  // Make the final transaction fail after some of its writes, like a crash would.
  await app.pool.query("alter table ledger_entries add constraint simulated_crash check (false) not valid");
  const log = console.error;
  console.error = () => {};
  try {
    assert.equal((await c.post(`/plans/${id}/installments/1/pay`, {}, newKey())).status, 202);
  } finally {
    console.error = log;
    await app.pool.query("alter table ledger_entries drop constraint simulated_crash");
  }
  assert.equal(await app.chargesFor(id, 1), 1);
  assert.equal((await c.get(`/plans/${id}`)).body.installments[1].status, "due");   // rolled back
  assert.equal(await app.ledgerPayments(id), 1);

  await app.pool.query("update attempts set next_try_at = now() where status = 'pending'");
  const picked = await Promise.all([app.payments.recover(), app.payments.recover()]);
  assert.equal(picked[0] + picked[1], 1);
  assert.equal((await c.get(`/plans/${id}`)).body.installments[1].status, "paid");
  assert.equal(await app.chargesFor(id, 1), 1);
  assert.equal(await app.ledgerPayments(id), 2);
});

test("crash the server button: the browser gets no answer, then recovery and a retry charge nothing more", async () => {
  const c = app.client();   // plain API calls, no cookie
  const id = await newPlan(c);
  const key = newKey();
  const pay = (headers = {}) => fetch(`${app.base}/plans/${id}/installments/1/pay`, {
    method: "POST", body: "{}", headers: { "content-type": "application/json", "idempotency-key": key, ...headers },
  });
  await assert.rejects(pay({ "x-demo-crash": "yes" }).then((r) => r.json()));
  assert.equal(await app.chargesFor(id, 1), 1);          // the bank has the money
  assert.equal(await app.ledgerPayments(id), 1);         // we saved nothing about it
  assert.equal((await c.get(`/plans/${id}`)).body.installments[1].status, "due");

  await app.recoverAll();
  const retry = await pay();
  assert.deepEqual([retry.status, retry.headers.get("idempotent-replay")], [200, "true"]);
  assert.deepEqual([await app.chargesFor(id, 1), await app.ledgerPayments(id)], [1, 2]);
});

test("two full refunds at once: only one is accepted", async () => {
  const c = await app.visitor();
  const id = await newPlan(c);
  const replies = await Promise.all([1, 2].map(() => c.post(`/plans/${id}/refunds`, { amount: 10000 }, newKey())));
  assert.deepEqual(replies.map((r) => r.status).sort(), [200, 400]);
  const { body } = await c.get("/demo/dashboard");
  assert.equal(body.refunded, 10000);
  assert.equal(body.ledger.cash, 0);
  assert.equal(body.bank.statement, 0);
});

test("a refund and a payment at once cannot both use the same installment", async () => {
  for (let i = 0; i < 5; i++) {
    const c = await app.visitor();
    const id = await newPlan(c);
    const [payment, refund] = await Promise.all([
      c.post(`/plans/${id}/installments/1/pay`, {}, newKey()),
      c.post(`/plans/${id}/refunds`, { amount: 10000 }, newKey()),
    ]);
    assert.deepEqual([payment.status, refund.status].sort(), [200, 409]);
    const { body } = await c.get("/demo/dashboard");
    assert.ok(body.checks.every((x: { ok: boolean }) => x.ok) && body.bank.ok);
  }
});

test("a refund whose answer is lost is sent once", async () => {
  const c = await app.visitor();
  const id = await newPlan(c);
  await c.post("/demo/card", { card: "lose_reply" });
  const refund = await c.post(`/plans/${id}/refunds`, { amount: 9000 }, newKey());
  assert.deepEqual([refund.status, refund.body.returnedToCustomer], [200, 1500]);
  assert.equal((await c.get("/demo/dashboard")).body.ledger.refunds_to_send, -1500);
  await app.recoverAll();
  const { body } = await c.get("/demo/dashboard");
  assert.deepEqual([body.ledger.refunds_to_send, body.ledger.cash, body.bank.statement], [0, 1000, 1000]);
});
