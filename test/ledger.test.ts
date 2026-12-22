import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { startApp } from "./helpers.ts";
import { transaction } from "../src/db.ts";
import { book } from "../src/ledger.ts";

let app: Awaited<ReturnType<typeof startApp>>;
before(async () => { app = await startApp(); });
after(() => app.stop());

test("PostgreSQL rejects ledger entries that do not add up to zero", async () => {
  const c = await app.visitor();
  const { body: plan } = await c.post("/plans", { orderId: "L-1", amount: 10000, currency: "USD" }, "ledger-key-1");
  const { rows: [{ visitor_id }] } = await app.pool.query("select visitor_id from plans where id = $1", [plan.id]);
  await assert.rejects(transaction(app.pool, (db) => book(db, {
    visitorId: visitor_id, planId: plan.id, attemptId: null, kind: "refund", currency: "USD", day: "2026-12-10",
    entries: { cash: 100, shopper_owes: -99 },
  })), /does not add up to zero/);
});

test("PostgreSQL rejects changing or deleting ledger rows", async () => {
  await assert.rejects(app.pool.query("update ledger_entries set amount = amount + 1"), /append-only/);
  await assert.rejects(app.pool.query("delete from ledger_entries"), /append-only/);
  await assert.rejects(app.pool.query("delete from ledger_transactions"), /append-only/);
});

test("after a random mix of actions, orders, ledger and bank all agree", async () => {
  const c = await app.visitor();
  let seed = 42;
  const random = (max: number) => (seed = (seed * 48271) % 2147483647) % max;
  const cards = ["ok", "ok", "decline", "timeout", "lose_reply"];
  const plans: string[] = [];
  const seen = new Set<number>();
  for (let i = 0; i < 60; i++) {
    await c.post("/demo/card", { card: cards[random(cards.length)] });
    const id = plans[random(plans.length || 1)];
    const action = random(10);
    let status = 200;
    if (!id || action < 3) {
      const res = await c.post("/plans", { orderId: `R-${i}`, amount: 400 + random(90000), currency: "USD" }, `random-${i}-create`);
      if (res.status === 201) plans.push(res.body.id);
      status = res.status;
    } else if (action < 7) {
      const plan = (await c.get(`/plans/${id}`)).body;
      const next = plan.installments.find((x: { status: string }) => x.status === "due")?.index ?? 3;
      const twice = await Promise.all([1, 2].map((k) => c.post(`/plans/${id}/installments/${next}/pay`, {}, `random-${i}-pay-${k}`)));
      status = Math.min(...twice.map((r) => r.status));
    } else if (action < 9) {
      status = (await c.post(`/plans/${id}/refunds`, { amount: 1 + random(30000) }, `random-${i}-refund`)).status;
    } else {
      status = (await c.post("/demo/clock", { days: 1 + random(9) })).status;
    }
    seen.add(status);
    assert.ok(status < 500);
    if (random(3) === 0) await app.recoverAll();
  }
  await app.recoverAll();

  // Automatic payments make late fees rare in the mix, so add one that is certain.
  await c.post("/demo/card", { card: "ok" });
  const late = (await c.post("/plans", { orderId: "R-late", amount: 20000, currency: "USD" }, "random-late-create")).body;
  await c.post("/demo/card", { card: "decline" });
  await c.post("/demo/clock", { days: 18 });
  await c.post("/demo/card", { card: "ok" });
  assert.equal((await c.post(`/plans/${late.id}/installments/1/pay`, {}, "random-late-pay")).body.installment.lateFee, 500);

  const { body } = await c.get("/demo/dashboard");
  for (const check of body.checks) assert.equal(check.orders, check.ledger, check.name);
  assert.equal(body.bank.statement, body.bank.ledger);
  assert.ok(body.orders > 5 && body.refunded > 0 && body.fees > 0, "the mix should cover refunds and late fees");
  assert.ok(seen.has(202) && seen.has(402), "the mix should cover timeouts and declines");
});
