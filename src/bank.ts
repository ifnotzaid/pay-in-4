import { setTimeout as sleep } from "node:timers/promises";
import type { Pool } from "./db.ts";

// A fake bank. No real money and no real card numbers: a "card" is just the name of a behavior.
export const CARDS = ["ok", "decline", "timeout", "lose_reply"] as const;
export type Card = (typeof CARDS)[number];

export interface Transfer {
  reference: string;     // our attempt id. The bank handles each reference once
  account: string;       // the demo visitor
  kind: "charge" | "refund";
  amount: number;
  currency: string;
  card: Card;
}
export interface BankAnswer { result: "done" | "declined"; repeated: boolean }

// We got no answer. The money may or may not have moved.
export class NoAnswer extends Error {}

export interface Bank { send(t: Transfer): Promise<BankAnswer> }

export class FakeBank implements Bank {
  private pool: Pool;
  private delay: number;
  private patience: number;
  private failedOnce = new Set<string>();

  constructor(pool: Pool, { delay = 350, patience = 1500 } = {}) {
    this.pool = pool;
    this.delay = delay;
    this.patience = patience;
  }

  async send(t: Transfer): Promise<BankAnswer> {
    // "timeout" and "lose_reply" only break the first try of each reference.
    const breakNow = (t.card === "timeout" || t.card === "lose_reply") && !this.failedOnce.has(t.reference);
    if (breakNow) this.failedOnce.add(t.reference);
    else this.failedOnce.delete(t.reference);

    if (breakNow && t.card === "timeout") {
      await sleep(this.patience);
      throw new NoAnswer("the bank did not answer");
    }

    await sleep(this.delay);
    const wanted = t.kind === "charge" && t.card === "decline" ? "declined" : "done";
    const inserted = await this.pool.query(
      `insert into bank.transfers (reference, account, kind, amount, currency, result)
       values ($1, $2, $3, $4, $5, $6) on conflict (reference) do nothing`,
      [t.reference, t.account, t.kind, t.amount, t.currency, wanted]);
    const { rows: [saved] } = await this.pool.query(
      "select kind, amount, currency, result from bank.transfers where reference = $1", [t.reference]);
    if (saved.kind !== t.kind || saved.amount !== t.amount || saved.currency !== t.currency) {
      throw new Error(`bank reference ${t.reference} was used for a different transfer`);
    }

    if (breakNow) {
      await sleep(this.patience - this.delay);
      throw new NoAnswer("the bank did not answer");
    }
    return { result: saved.result, repeated: inserted.rowCount === 0 };
  }
}

// The bank's own statement: what it really moved for this visitor.
export async function bankStatement(pool: Pool, account: string, currency: string): Promise<number> {
  const { rows } = await pool.query(
    `select coalesce(sum(case kind when 'charge' then amount else -amount end), 0)::bigint as net
     from bank.transfers where account = $1 and currency = $2 and result = 'done'`, [account, currency]);
  return rows[0].net;
}

export async function timesCharged(pool: Pool, references: string[]): Promise<number> {
  const { rows } = await pool.query(
    "select count(*) as n from bank.transfers where reference = any($1) and kind = 'charge' and result = 'done'", [references]);
  return rows[0].n;
}
