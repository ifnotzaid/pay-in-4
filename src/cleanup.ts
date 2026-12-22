import { transaction, type Pool } from "./db.ts";
import { API_VISITOR } from "./visitors.ts";

// Delete visitors who have not been here for `days`, with everything that belongs to them.
// The shared API visitor is never "seen" again, so its data starts fresh every `days` too.
export async function removeOldVisitors(pool: Pool, days = 7): Promise<number> {
  return transaction(pool, async (db) => {
    const { rows } = await db.query(
      "select id from visitors where last_seen < now() - $1 * interval '1 day' order by id limit 200 for update skip locked", [days]);
    const ids = rows.map((r) => r.id);
    if (!ids.length) return 0;
    await db.query("set local demo.removing_visitors = 'on'");
    await db.query("delete from ledger_entries where transaction_id in (select id from ledger_transactions where visitor_id = any($1))", [ids]);
    await db.query("delete from installments where plan_id in (select id from plans where visitor_id = any($1))", [ids]);
    for (const table of ["notices", "trace", "decisions", "idempotency_keys", "ledger_transactions", "attempts", "plans"]) {
      await db.query(`delete from ${table} where visitor_id = any($1)`, [ids]);
    }
    await db.query("delete from bank.transfers where account = any($1)", [ids]);
    await db.query("delete from visitors where id = any($1)", [ids]);
    if (ids.includes(API_VISITOR)) {
      await db.query("insert into visitors (id, last_job_day) values ($1, current_date)", [API_VISITOR]);
    }
    return ids.length;
  });
}
