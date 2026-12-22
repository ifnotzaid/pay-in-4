import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import pg from "pg";
import type { Bank, BankAnswer, Transfer } from "../src/bank.ts";
import { FakeBank } from "../src/bank.ts";
import { connect, migrate } from "../src/db.ts";
import { RateLimit } from "../src/limit.ts";
import { createApp } from "../src/server.ts";

const ADMIN_URL = process.env.TEST_DATABASE_URL ?? "postgres://postgres:local-demo-only@127.0.0.1:5433/postgres";

// Each test file gets its own new, real PostgreSQL database, removed at the end.
export async function testDatabase() {
  const name = `pay_in_4_test_${randomUUID().slice(0, 8)}`;
  const admin = new pg.Client({ connectionString: ADMIN_URL });
  await admin.connect();
  await admin.query(`create database ${name}`);
  const url = new URL(ADMIN_URL);
  url.pathname = `/${name}`;
  const pool = connect(url.href);
  await migrate(pool);
  return {
    pool,
    async drop() {
      await pool.end();
      await admin.query(`drop database ${name} with (force)`);
      await admin.end();
    },
  };
}

// A bank that runs `beforeAnswer` after the money moved but before we hear about it.
export class BankWithHook implements Bank {
  beforeAnswer: ((t: Transfer) => void) | null = null;
  private real: FakeBank;
  constructor(real: FakeBank) { this.real = real; }
  async send(t: Transfer): Promise<BankAnswer> {
    const answer = await this.real.send(t);
    this.beforeAnswer?.(t);
    return answer;
  }
}

export async function startApp(options: { day?: string; limit?: RateLimit } = {}) {
  const db = await testDatabase();
  const clock = { day: options.day ?? "2026-12-10" };
  const bank = new BankWithHook(new FakeBank(db.pool, { delay: 30, patience: 120 }));
  const app = await createApp({ pool: db.pool, bank, today: () => clock.day, limit: options.limit ?? new RateLimit(Infinity, Infinity) });
  await new Promise<void>((resolve) => app.server.listen(0, resolve));
  const base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;

  // One browser: keeps its own cookie.
  function client() {
    let cookie = "";
    async function call(method: string, path: string, body?: unknown, key?: string, signal?: AbortSignal) {
      const res = await fetch(base + path, {
        method, signal,
        headers: { "content-type": "application/json", cookie, ...(key ? { "idempotency-key": key } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      cookie = res.headers.get("set-cookie")?.split(";")[0] ?? cookie;
      return { status: res.status, repeated: res.headers.get("idempotent-replay") === "true", body: await res.json() };
    }
    return {
      get: (path: string) => call("GET", path),
      post: (path: string, body: unknown = {}, key?: string, signal?: AbortSignal) => call("POST", path, body, key, signal),
    };
  }

  async function visitor() {
    const c = client();
    await c.post("/demo/visitor");
    return c;
  }

  // Run the background job until nothing is pending.
  async function recoverAll() {
    for (let i = 0; i < 50; i++) {
      await db.pool.query("update attempts set next_try_at = now() where status = 'pending'");
      await app.payments.recover();
      const { rowCount } = await db.pool.query("select 1 from attempts where status = 'pending'");
      if (!rowCount) return;
    }
    throw new Error("payments are still pending");
  }

  // How often the bank really charged for one installment.
  async function chargesFor(planId: string, installment: number): Promise<number> {
    const { rows } = await db.pool.query(
      `select count(*) as n from bank.transfers t join attempts a on a.id = t.reference
       where a.plan_id = $1 and a.installment = $2 and t.kind = 'charge' and t.result = 'done'`, [planId, installment]);
    return rows[0].n;
  }

  async function ledgerPayments(planId: string): Promise<number> {
    const { rows } = await db.pool.query("select count(*) as n from ledger_transactions where plan_id = $1 and kind = 'payment'", [planId]);
    return rows[0].n;
  }

  return {
    ...app, pool: db.pool, clock, bank, base, client, visitor, recoverAll, chargesFor, ledgerPayments,
    async stop() {
      app.server.closeAllConnections();
      await new Promise((resolve) => app.server.close(resolve));
      await db.drop();
    },
  };
}
