import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { decide } from "../src/approval.ts";
import { startApp } from "./helpers.ts";

let app: Awaited<ReturnType<typeof startApp>>;
before(async () => { app = await startApp(); });
after(() => app.stop());

let n = 0;
const newKey = () => `demo-key-${++n}`;
const facts = { amount: 10000, currency: "USD", onTimePayments: 0, latePayments: 0, alreadyOwed: 0 };

test("approval rules give a clear reason", () => {
  assert.equal(decide(facts).approved, true);
  assert.match(decide({ ...facts, amount: 1999 }).reason, /Orders start at 20.00 USD/);
  assert.match(decide({ ...facts, latePayments: 1 }).reason, /must be paid first/);
  assert.equal(decide({ ...facts, amount: 20000 }).approved, true);
  assert.match(decide({ ...facts, amount: 20001 }).reason, /Limit is 200.00 USD/);
  assert.equal(decide({ ...facts, amount: 20000, alreadyOwed: 1 }).approved, false);
  assert.equal(decide({ ...facts, onTimePayments: 2 }).limit, 30000);
  assert.equal(decide({ ...facts, onTimePayments: 99 }).limit, 80000);
});

test("two checkouts at once cannot both fit under the same limit", async () => {
  const c = await app.visitor();
  const buy = (productId: string) => c.post("/checkout", { customerId: "wren", productId }, newKey());
  const replies = await Promise.all([buy("cone"), buy("cone")]);   // 119.99 each, limit 200.00
  assert.deepEqual(replies.map((r) => r.status).sort(), [201, 403]);
  assert.match(replies.find((r) => r.status === 403)!.body.error, /Limit is 200.00 USD/);
});

test("a shopper with a late payment is refused, and the server sets the price", async () => {
  const c = await app.visitor();
  assert.equal((await c.post("/checkout", { customerId: "otis", productId: "globe" }, newKey())).status, 403);
  const { body } = await c.post("/checkout", { customerId: "juno", productId: "globe", price: 1, amount: 1 }, newKey());
  assert.equal(body.total, 8950);
});

test("time machine: reminder, automatic payment, missed payment, late fee, then paid", async () => {
  const c = await app.visitor();
  const { body: plan } = await c.post("/checkout", { customerId: "wren", productId: "mushroom" }, newKey());
  const kinds = (state: { notices: { kind: string; installment: number }[] }) => state.notices.map((x) => `${x.kind} ${x.installment}`).reverse();

  let state = (await c.post("/demo/clock", { days: 14 })).body;
  assert.equal(state.today, "2026-12-24");
  assert.deepEqual(kinds(state), ["reminder 1", "autopay 1"]);
  assert.equal(state.plans[0].installments[1].status, "paid");

  await c.post("/demo/card", { card: "decline" });
  state = (await c.post("/demo/clock", { days: 17 })).body;           // due day + 3: still in the grace period
  assert.equal(state.plans[0].installments[2].status, "due");
  assert.equal(state.plans[0].installments[2].lateFeeToday, 0);
  state = (await c.post("/demo/clock", { days: 1 })).body;
  assert.equal(state.plans[0].installments[2].lateFeeToday, 160);
  assert.deepEqual(kinds(state).slice(2), ["reminder 2", "autopay 2", "late_fee 2"]);
  assert.equal((await c.get("/demo/dashboard")).body.late, 1600);
  assert.equal((await c.post("/checkout", { customerId: "wren", productId: "mushroom" }, newKey())).status, 403);

  await c.post("/demo/card", { card: "ok" });
  const paid = await c.post(`/plans/${plan.id}/installments/2/pay`, {}, newKey());
  assert.equal(paid.body.installment.paidAmount, 1760);
  const { body } = await c.get("/demo/dashboard");
  assert.deepEqual([body.fees, body.late, body.bank.ok], [160, 0, true]);
});

test("moving the clock from two tabs runs each day's job once", async () => {
  const c = await app.visitor();
  const { body: plan } = await c.post("/checkout", { customerId: "wren", productId: "mushroom" }, newKey());
  await Promise.all([c.post("/demo/clock", { days: 14 }), c.post("/demo/clock", { days: 14 })]);
  const { body: state } = await c.get("/demo/state");
  assert.equal(state.daysAhead, 28);
  assert.equal(await app.chargesFor(plan.id, 1), 1);
  assert.equal(await app.chargesFor(plan.id, 2), 1);
  assert.equal(state.notices.length, 4);
});

test("a payment that comes due behind a missed one is explained in the shopper's words", async () => {
  const c = await app.visitor();
  await c.post("/checkout", { customerId: "wren", productId: "mushroom" }, newKey());
  await c.post("/demo/card", { card: "decline" });
  const { body: state } = await c.post("/demo/clock", { days: 28 });
  assert.equal(state.notices.find((x: { kind: string; installment: number }) => x.kind === "autopay" && x.installment === 2).message,
    "Payment 3 of 16.00 USD was not charged, because an earlier payment is still open.");
});

test("visitors have their own clock and cannot see or pay each other's plans", async () => {
  const [a, b] = [await app.visitor(), await app.visitor()];
  const { body: plan } = await a.post("/checkout", { customerId: "wren", productId: "mushroom" }, newKey());
  await a.post("/demo/clock", { days: 5 });
  const { body: other } = await b.get("/demo/state");
  assert.equal(other.today, "2026-12-10");
  assert.equal(other.plans.length, 0);
  for (const stranger of [b, app.client()]) {
    assert.equal((await stranger.get(`/plans/${plan.id}`)).status, 404);
    assert.equal((await stranger.post(`/plans/${plan.id}/installments/1/pay`, {}, newKey())).status, 404);
    assert.equal((await stranger.post(`/plans/${plan.id}/refunds`, { amount: 1 }, newKey())).status, 404);
  }
  assert.equal((await b.get("/demo/dashboard")).body.sold, 0);
  assert.equal((await app.client().get("/demo/dashboard")).status, 401);
});
