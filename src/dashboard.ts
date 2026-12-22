import { bankStatement } from "./bank.ts";
import { SHOP_CURRENCY } from "./catalog.ts";
import type { Pool } from "./db.ts";
import { balances } from "./ledger.ts";

// Every total is worked out twice: once from the orders, once from the ledger.
// They come from different tables, so a bug in one of them shows up as a mismatch.
export async function dashboard(pool: Pool, visitorId: string, day: string) {
  const args = [visitorId, SHOP_CURRENCY];
  const [{ rows: [plans] }, { rows: [inst] }, { rows: [booked] }, ledger, bank, { rows: [waiting] }, { rows: decisions }] = await Promise.all([
    pool.query(
      `select count(*) as orders, coalesce(sum(total), 0)::bigint as sold, coalesce(sum(refunded_total), 0)::bigint as refunded
       from plans where visitor_id = $1 and currency = $2 and state = 'active'`, args),
    pool.query(
      `select coalesce(sum(paid_amount), 0)::bigint as collected, coalesce(sum(late_fee), 0)::bigint as fees,
         coalesce(sum(i.amount) filter (where status = 'due'), 0)::bigint as owed,
         coalesce(sum(i.amount) filter (where status = 'due' and due_date < $3), 0)::bigint as late,
         count(*) filter (where status = 'due' and due_date < $3) as late_count
       from installments i join plans p on p.id = i.plan_id
       where visitor_id = $1 and currency = $2 and state = 'active'`, [...args, day]),
    pool.query(
      `select coalesce(sum(-e.amount) filter (where t.kind = 'purchase' and account = 'owed_to_shop'), 0)::bigint as sold,
         coalesce(sum(e.amount) filter (where t.kind = 'refund' and account = 'owed_to_shop'), 0)::bigint as refunded,
         coalesce(sum(e.amount) filter (where t.kind = 'payment' and account = 'cash'), 0)::bigint as collected
       from ledger_entries e join ledger_transactions t on t.id = e.transaction_id
       where visitor_id = $1 and currency = $2`, args),
    balances(pool, visitorId, SHOP_CURRENCY),
    bankStatement(pool, visitorId, SHOP_CURRENCY),
    pool.query("select count(*) as n from attempts where visitor_id = $1 and status = 'pending'", [visitorId]),
    pool.query(
      `select customer_id as "customerId", amount, approved, reason, day from decisions where visitor_id = $1 order by id desc limit 8`, [visitorId]),
  ]);

  const check = (name: string, orders: number, inLedger: number) => ({ name, orders, ledger: inLedger, ok: orders === inLedger });
  return {
    currency: SHOP_CURRENCY,
    orders: plans.orders, sold: plans.sold, collected: inst.collected, owed: inst.owed,
    late: inst.late, lateCount: inst.late_count, refunded: plans.refunded, fees: inst.fees,
    checks: [
      check("Sold", plans.sold, booked.sold),
      check("Collected", inst.collected, booked.collected),
      check("Still owed", inst.owed, ledger.shopper_owes),
      check("Refunded", plans.refunded, booked.refunded),
      check("Late fees paid", inst.fees, -ledger.late_fee_income),
    ],
    bank: { statement: bank, ledger: ledger.cash, waiting: waiting.n, ok: bank === ledger.cash },
    ledger,
    decisions,
  };
}

export async function recentLedger(pool: Pool, visitorId: string) {
  const { rows } = await pool.query(
    `select t.id, t.kind, t.day, t.currency, p.order_id as "orderId",
       json_agg(json_build_object('account', e.account, 'amount', e.amount) order by e.amount desc) as entries
     from ledger_transactions t join ledger_entries e on e.transaction_id = t.id join plans p on p.id = t.plan_id
     where t.visitor_id = $1 group by t.id, p.order_id order by t.id desc limit 12`, [visitorId]);
  return rows;
}
