import net from "node:net";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { removeOldVisitors } from "../src/cleanup.ts";
import { RateLimit } from "../src/limit.ts";
import { API_VISITOR } from "../src/visitors.ts";
import { startApp } from "./helpers.ts";

let app: Awaited<ReturnType<typeof startApp>>;
before(async () => { app = await startApp(); });
after(() => app.stop());

test("cleanup removes visitors who left, keeps the others, and the ledger stays append-only", async () => {
  const [old, active, api] = [await app.visitor(), await app.visitor(), app.client()];
  const plans = [];
  for (const [i, c] of [old, active, api].entries()) {
    const { body } = await c.post("/plans", { orderId: "C", amount: 10000, currency: "USD" }, `cleanup-new-${i}`);
    await c.post(`/plans/${body.id}/refunds`, { amount: 9000 }, `cleanup-refund-${i}`);
    plans.push(body.id);
  }
  await old.post("/demo/clock", { days: 14 });
  assert.equal(await removeOldVisitors(app.pool), 0);

  await app.pool.query(
    "update visitors set last_seen = now() - interval '8 days' where id = $1 or id = (select visitor_id from plans where id = $2)", [API_VISITOR, plans[0]]);
  assert.equal(await removeOldVisitors(app.pool), 2);
  assert.equal((await old.get("/demo/state")).status, 401);
  assert.equal((await active.get("/demo/dashboard")).body.bank.statement, 1000);
  assert.equal((await api.get(`/plans/${plans[2]}`)).status, 404);
  assert.equal((await api.post("/plans", { orderId: "C", amount: 10000, currency: "USD" }, "cleanup-again")).status, 201);
  await assert.rejects(app.pool.query("delete from ledger_entries"), /append-only/);
});

test("one visitor cannot create endless orders", async () => {
  const c = await app.visitor();
  const { body } = await c.post("/plans", { orderId: "M", amount: 10000, currency: "USD" }, "many-orders-1");
  await app.pool.query(
    `insert into plans (id, visitor_id, order_id, currency, total, state)
     select gen_random_uuid(), visitor_id, 'M', 'USD', 10000, 'declined' from plans, generate_series(1, 99) where id = $1`, [body.id]);
  assert.equal((await c.post("/plans", { orderId: "M", amount: 10000, currency: "USD" }, "many-orders-2")).status, 429);
});

test("too many POST requests in a minute are refused, reading still works", async () => {
  const limited = await startApp({ limit: new RateLimit(3, 100) });
  try {
    const c = limited.client();
    const statuses = [];
    for (let i = 0; i < 5; i++) statuses.push((await c.post("/demo/visitor")).status);
    assert.deepEqual(statuses, [200, 200, 200, 429, 429]);
    assert.equal((await c.get("/demo/state")).status, 200);
  } finally { await limited.stop(); }
});

// Send bytes by hand, one packet at a time.
function sendRaw(packets: (string | Buffer)[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const { port, hostname } = new URL(app.base);
    let answer = "";
    const socket = net.connect(Number(port), hostname, async () => {
      for (const p of packets) { socket.write(p); await new Promise((r) => setTimeout(r, 30)); }
    });
    socket.on("data", (d) => { answer += d; });
    socket.on("end", () => resolve(answer)).on("error", reject);
  });
}

test("strange requests get a clear answer, not a crash", async () => {
  const c = await app.visitor();
  for (const [i, orderId] of ["a\u0000b", "\ud800", "x".repeat(101)].entries()) {
    assert.equal((await c.post("/plans", { orderId, amount: 1000, currency: "USD" }, `strange-${i}-key`)).status, 400);
  }
  assert.match(await sendRaw(["GET // HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n"]), /^HTTP\/1.1 404/);
  const page = await fetch(`${app.base}/old-link`, { headers: { accept: "text/html" }, redirect: "manual" });
  assert.deepEqual([page.status, page.headers.get("location")], [302, "/"]);
});

test("a letter split between two network packets is not damaged", async () => {
  const body = Buffer.from(JSON.stringify({ orderId: "Şık", amount: 1000, currency: "USD" }));
  const middle = body.indexOf(0xc5) + 1;   // Ş is two bytes, c5 9e
  const answer = await sendRaw([
    `POST /plans HTTP/1.1\r\nHost: x\r\nConnection: close\r\nIdempotency-Key: split-letter\r\nContent-Length: ${body.length}\r\n\r\n`,
    body.subarray(0, middle), body.subarray(middle),
  ]);
  assert.match(answer, /"orderId":"Şık"/);
});
