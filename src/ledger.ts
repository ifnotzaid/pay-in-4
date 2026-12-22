import type { Queryable } from "./db.ts";

export type Account = "cash" | "shopper_owes" | "owed_to_shop" | "late_fee_income" | "refunds_to_send";
export type Kind = "purchase" | "payment" | "refund" | "refund_sent";

export interface Booking {
  visitorId: string;
  planId: string;
  attemptId: string | null;
  kind: Kind;
  currency: string;
  day: string;
  entries: Partial<Record<Account, number>>;   // debit is positive, credit is negative
}

// Must be called inside the same database transaction as the change it describes.
export async function book(db: Queryable, b: Booking): Promise<void> {
  const entries = Object.entries(b.entries).filter(([, amount]) => amount !== 0);
  const { rows: [t] } = await db.query(
    `insert into ledger_transactions (visitor_id, plan_id, attempt_id, kind, currency, day)
     values ($1, $2, $3, $4, $5, $6) returning id`,
    [b.visitorId, b.planId, b.attemptId, b.kind, b.currency, b.day]);
  await db.query(
    "insert into ledger_entries (transaction_id, account, amount) select $1::bigint, * from unnest($2::text[], $3::bigint[])",
    [t.id, entries.map(([account]) => account), entries.map(([, amount]) => amount)]);
}

export async function balances(db: Queryable, visitorId: string, currency: string): Promise<Record<Account, number>> {
  const { rows } = await db.query(
    `select account, sum(amount)::bigint as balance
     from ledger_entries e join ledger_transactions t on t.id = e.transaction_id
     where t.visitor_id = $1 and t.currency = $2 group by account`, [visitorId, currency]);
  const result: Record<Account, number> = { cash: 0, shopper_owes: 0, owed_to_shop: 0, late_fee_income: 0, refunds_to_send: 0 };
  for (const row of rows) result[row.account as Account] = row.balance;
  return result;
}
