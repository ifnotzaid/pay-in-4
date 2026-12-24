import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { CARDS, FakeBank, timesCharged, type Bank, type Card } from "./bank.ts";
import { CUSTOMERS, PRODUCTS, SHOP_CURRENCY } from "./catalog.ts";
import { dashboard, recentLedger } from "./dashboard.ts";
import type { Pool } from "./db.ts";
import { HttpError, SimulatedCrash } from "./errors.ts";
import { RateLimit } from "./limit.ts";
import { Payments, type Reply, type Request } from "./payments.ts";
import { StateError } from "./plan.ts";
import { pathOf, serveFile } from "./static.ts";
import { getPlan, listPlans, view } from "./store.ts";
import { API_VISITOR, Visitors, type Visitor } from "./visitors.ts";

export interface App { server: Server; payments: Payments; visitors: Visitors }
export interface Options { pool: Pool; bank?: Bank; today?: () => string; limit?: RateLimit }

const MAX_ORDERS_PER_VISITOR = 100;

type Body = Record<string, unknown>;

async function readJson(req: IncomingMessage): Promise<Body> {
  req.setEncoding("utf8");   // so a letter split between two packets stays one letter
  let raw = "";
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 64_000) throw new HttpError(413, "body too large");
  }
  if (!raw) return {};
  let body: unknown;
  try { body = JSON.parse(raw); } catch { throw new HttpError(400, "invalid JSON"); }
  if (typeof body !== "object" || body === null || Array.isArray(body)) throw new HttpError(400, "body must be a JSON object");
  return body as Body;
}

function header(req: IncomingMessage, name: string, max: number): string | undefined {
  const value = req.headers[name];
  return typeof value === "string" ? value.slice(0, max) : undefined;
}

// Every request that moves money needs an Idempotency-Key.
function moneyRequest(req: IncomingMessage, visitor: Visitor, body: Body): Request {
  const key = req.headers["idempotency-key"];
  if (typeof key !== "string" || key.length < 8 || key.length > 200) throw new HttpError(400, "Idempotency-Key header (8+ chars) is required");
  return {
    visitorId: visitor.id, day: visitor.today, card: visitor.card, key,
    fingerprint: createHash("sha256").update(`${req.method} ${req.url} ${JSON.stringify(body)}`).digest("hex"),
    run: header(req, "x-demo-run", 64), label: header(req, "x-demo-request", 12), crash: req.headers["x-demo-crash"] === "yes",
  };
}

export async function createApp({ pool, bank = new FakeBank(pool), today = () => new Date().toISOString().slice(0, 10), limit = new RateLimit() }: Options): Promise<App> {
  const payments = new Payments(pool, bank);
  const visitors = new Visitors(pool, payments, today);
  await visitors.create(API_VISITOR);

  async function currentVisitor(req: IncomingMessage): Promise<Visitor | null> {
    return visitors.find(/(?:^|; )visitor=([^;]+)/.exec(req.headers.cookie ?? "")?.[1]);
  }

  // ---- the API: /plans and /checkout ----

  async function api(req: IncomingMessage, parts: string[]): Promise<Reply> {
    const visitor = await currentVisitor(req) ?? (await visitors.find(API_VISITOR))!;
    const [root, id, action, index, verb] = parts;

    if (req.method === "POST" && parts.length === 1 && visitor.id !== API_VISITOR) {
      const { rows } = await pool.query("select count(*) as n from plans where visitor_id = $1", [visitor.id]);
      if (rows[0].n >= MAX_ORDERS_PER_VISITOR) throw new HttpError(429, "This demo has too many orders. Press Reset in the shop to start over");
    }

    if (req.method === "POST" && root === "checkout" && parts.length === 1) {
      const body = await readJson(req);
      const product = PRODUCTS.find((p) => p.id === body.productId);
      if (!product) throw new HttpError(400, "unknown product");
      if (typeof body.customerId !== "string") throw new HttpError(400, "customerId is required");
      return payments.checkout(moneyRequest(req, visitor, body),
        { orderId: product.name, amount: product.price, currency: SHOP_CURRENCY, customerId: body.customerId, productId: product.id });
    }

    // Create a plan directly, without the shop's approval rules.
    if (req.method === "POST" && root === "plans" && parts.length === 1) {
      const body = await readJson(req);
      const { orderId, amount, currency } = body;
      if (typeof orderId !== "string" || !orderId) throw new HttpError(400, "orderId is required");
      if (orderId.length > 100 || /[\p{Cc}\p{Cs}]/u.test(orderId)) throw new HttpError(400, "orderId must be at most 100 normal characters");
      if (typeof currency !== "string" || !/^[A-Z]{3}$/.test(currency)) throw new HttpError(400, "currency must be a 3-letter code");
      if (!Number.isSafeInteger(amount) || (amount as number) < 400 || (amount as number) > 100_000_000) {
        throw new HttpError(400, "amount must be an integer in minor units, at least 400");
      }
      return payments.checkout(moneyRequest(req, visitor, body), { orderId, amount: amount as number, currency });
    }

    if (req.method === "GET" && root === "plans" && parts.length === 2) {
      return { status: 200, body: view(await getPlan(pool, visitor.id, id), visitor.today) };
    }
    if (req.method === "POST" && root === "plans" && parts.length === 5 && action === "installments" && verb === "pay") {
      return payments.payInstallment(moneyRequest(req, visitor, await readJson(req)), id, Number(index));
    }
    if (req.method === "POST" && root === "plans" && parts.length === 3 && action === "refunds") {
      const body = await readJson(req);
      if (!Number.isSafeInteger(body.amount)) throw new HttpError(400, "amount must be an integer in minor units");
      return payments.refund(moneyRequest(req, visitor, body), id, body.amount as number);
    }
    throw new HttpError(404, "not found");
  }

  // ---- what only the demo page needs: /demo/... ----

  async function state(v: Visitor) {
    const [plans, { rows: notices }, { rows: pending }] = await Promise.all([
      listPlans(pool, v.id),
      pool.query("select id, plan_id as \"planId\", installment, kind, day, message from notices where visitor_id = $1 order by id desc limit 30", [v.id]),
      pool.query("select plan_id as \"planId\", kind, installment from attempts where visitor_id = $1 and status = 'pending'", [v.id]),
    ]);
    return {
      today: v.today, daysAhead: v.daysAhead, card: v.card, currency: SHOP_CURRENCY,
      products: PRODUCTS, customers: CUSTOMERS.map(({ id, name, about }) => ({ id, name, about })),
      plans: plans.map((p) => view(p, v.today)), notices, pending,
    };
  }

  // What happened in one "Break it" run, read back from the server log, the bank and the ledger.
  async function runReport(v: Visitor, run: string) {
    const { rows: steps } = await pool.query(
      "select id, request, actor, message, at from trace where visitor_id = $1 and run = $2 order by id", [v.id, run]);
    // Count every charge for the same installment, not only the ones this run knows about.
    const { rows: attempts } = await pool.query(
      `select a.id, a.status from attempts a
       where a.kind = 'charge' and a.visitor_id = $1 and (a.plan_id, a.installment) in
         (select plan_id, installment from attempts where visitor_id = $1 and run = $2)`, [v.id, run]);
    const ids = attempts.map((a) => a.id);
    const { rows: entries } = await pool.query(
      `select e.account, e.amount from ledger_entries e join ledger_transactions t on t.id = e.transaction_id
       where t.attempt_id = any($1) and t.kind = 'payment' order by e.amount desc`, [ids]);
    return { steps, charges: await timesCharged(pool, ids), pending: attempts.some((a) => a.status === "pending"), entries };
  }

  async function demo(req: IncomingMessage, res: ServerResponse, parts: string[]): Promise<Reply> {
    const [, what, id] = parts;
    let visitor = await currentVisitor(req);
    if (req.method === "POST" && what === "visitor") {
      const body = await readJson(req);
      if (!visitor || body.fresh === true) {
        visitor = await visitors.create();
        const secure = req.headers["x-forwarded-proto"] === "https" ? "; Secure" : "";
        res.setHeader("set-cookie", `visitor=${visitor.id}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000${secure}`);
      }
      return { status: 200, body: await state(await visitors.catchUp(visitor.id)) };
    }
    if (!visitor) throw new HttpError(401, "This demo has ended, or your browser blocks cookies. Reload the page to start a new one");

    if (req.method === "GET" && what === "state") return { status: 200, body: await state(visitor) };
    if (req.method === "GET" && what === "dashboard") {
      return { status: 200, body: { ...await dashboard(pool, visitor.id, visitor.today), transactions: await recentLedger(pool, visitor.id) } };
    }
    if (req.method === "GET" && what === "runs" && id) return { status: 200, body: await runReport(visitor, id) };
    if (req.method === "POST" && what === "clock") {
      const { days } = await readJson(req);
      if (!Number.isInteger(days) || (days as number) < 1 || (days as number) > 31) throw new HttpError(400, "days must be between 1 and 31");
      return { status: 200, body: await state(await visitors.moveClock(visitor.id, days as number)) };
    }
    if (req.method === "POST" && what === "card") {
      const { card } = await readJson(req);
      if (!CARDS.includes(card as Card)) throw new HttpError(400, "unknown demo card");
      await visitors.useCard(visitor.id, card as Card);
      return { status: 200, body: { card } };
    }
    throw new HttpError(404, "not found");
  }

  const server = createServer(async (req, res) => {
    let reply: Reply = { status: 500, body: { error: "internal error" } };
    try {
      const parts = pathOf(req).split("/").filter(Boolean);
      if (req.method === "POST" && !limit.allow(req)) throw new HttpError(429, "Too many requests. Wait a minute and try again");
      if (parts[0] === "plans" || parts[0] === "checkout") reply = await api(req, parts);
      else if (parts[0] === "demo") reply = await demo(req, res, parts);
      else if (parts[0] === "health") { await pool.query("select 1"); reply = { status: 200, body: { ok: true } }; }
      else if ((req.method === "GET" || req.method === "HEAD") && await serveFile(req, res)) return;
      else if (req.method === "GET" && req.headers.accept?.includes("text/html")) {
        res.writeHead(302, { location: "/" }).end();   // a person followed an old or mistyped link
        return;
      }
      else throw new HttpError(404, "not found");
    } catch (err) {
      if (req.destroyed && !req.complete) return;   // the browser left before sending everything
      if (err instanceof SimulatedCrash) {
        // Cut the connection in the middle of the answer. If we cut it before the answer starts, Chrome quietly
        // sends the same POST again by itself. The key makes that safe, but the page could not show the crash.
        res.writeHead(500, { "content-length": 1 }).flushHeaders();
        res.socket?.end();
        return;
      }
      if (err instanceof HttpError) reply = { status: err.status, body: { error: err.message } };
      else if (err instanceof StateError) reply = { status: 409, body: { error: err.message } };
      else if (err instanceof RangeError) reply = { status: 400, body: { error: err.message } };
      else console.error(err);
      const run = header(req, "x-demo-run", 64);
      const visitor = run && reply.status === 409 ? await currentVisitor(req).catch(() => null) : null;
      if (run && visitor) {
        await payments.trace({ visitorId: visitor.id, run, label: header(req, "x-demo-request", 12) },
          "database", `Refused: ${(reply.body as { error: string }).error}.`).catch(console.error);
      }
    }
    const data = JSON.stringify(reply.body);
    res.writeHead(reply.status, {
      "content-type": "application/json", "content-length": Buffer.byteLength(data), "cache-control": "no-store",
      ...(reply.repeated ? { "idempotent-replay": "true" } : {}),
    });
    res.end(data);
  });

  return { server, payments, visitors };
}
