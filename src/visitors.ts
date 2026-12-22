import { randomUUID } from "node:crypto";
import type { Card } from "./bank.ts";
import type { Pool } from "./db.ts";
import { HttpError } from "./errors.ts";
import { format } from "./money.ts";
import type { Payments } from "./payments.ts";
import { GRACE_DAYS, StateError, addDays, lateFeeFor } from "./plan.ts";
import { getPlan, isUuid } from "./store.ts";

export const REMIND_DAYS_BEFORE = 2;
const MAX_DAYS_AHEAD = 365;

export interface Visitor { id: string; daysAhead: number; today: string; card: Card; lastJobDay: string }

// Plain API calls without a visitor cookie share this visitor. Its clock is always the real date.
export const API_VISITOR = "00000000-0000-4000-8000-000000000000";

const COLUMNS = `id, days_ahead as "daysAhead", card, last_job_day as "lastJobDay"`;

export class Visitors {
  private pool: Pool;
  private payments: Payments;
  private realToday: () => string;
  constructor(pool: Pool, payments: Payments, realToday: () => string) {
    this.pool = pool; this.payments = payments; this.realToday = realToday;
  }

  async create(id: string = randomUUID()): Promise<Visitor> {
    await this.pool.query("insert into visitors (id, last_job_day) values ($1, $2) on conflict do nothing", [id, this.realToday()]);
    return (await this.find(id))!;
  }

  async find(id: string | undefined): Promise<Visitor | null> {
    if (!isUuid(id)) return null;
    const { rows: [v] } = await this.pool.query(`select ${COLUMNS} from visitors where id = $1`, [id]);
    return v ? { ...v, today: addDays(this.realToday(), v.daysAhead) } : null;
  }

  async useCard(id: string, card: Card): Promise<void> {
    await this.pool.query("update visitors set card = $2 where id = $1", [id, card]);
  }

  async moveClock(id: string, days: number): Promise<Visitor> {
    const { rowCount } = await this.pool.query(
      "update visitors set days_ahead = days_ahead + $2 where id = $1 and days_ahead + $2 <= $3", [id, days, MAX_DAYS_AHEAD]);
    if (!rowCount) throw new HttpError(400, "the demo clock stops one year ahead");
    return this.catchUp(id);
  }

  // Run the daily job for each day that has not run yet. Safe to run twice for the same day.
  async catchUp(id: string): Promise<Visitor> {
    const v = (await this.find(id))!;
    for (let day = addDays(v.lastJobDay, 1); day <= v.today; day = addDays(day, 1)) await this.dailyJob(v, day);
    await this.pool.query("update visitors set last_job_day = greatest(last_job_day, $2), last_seen = now() where id = $1", [id, v.today]);
    return v;
  }

  private async dailyJob(v: Visitor, day: string): Promise<void> {
    const { rows } = await this.pool.query(
      `select i.plan_id as "planId", i.index, i.amount, i.due_date as "dueDate", p.currency
       from installments i join plans p on p.id = i.plan_id
       where p.visitor_id = $1 and p.state = 'active' and i.status = 'due' and i.due_date = any($2::date[])`,
      [v.id, [addDays(day, REMIND_DAYS_BEFORE), day, addDays(day, -GRACE_DAYS - 1)]]);

    await Promise.all(rows.map(async (i) => {
      const money = format(i.amount, i.currency);
      if (i.dueDate > day) return this.notify(v.id, i, "reminder", day, `Payment ${i.index + 1} of ${money} is due in ${REMIND_DAYS_BEFORE} days.`);
      if (i.dueDate === day) return this.notify(v.id, i, "autopay", day, await this.autopay(v, i, day));
      const { installments } = await getPlan(this.pool, v.id, i.planId);
      const fee = lateFeeFor(installments[i.index], day);
      if (fee) await this.notify(v.id, i, "late_fee", day, `Payment ${i.index + 1} is late. A fee of ${format(fee, i.currency)} was added.`);
    }));
  }

  private async autopay(v: Visitor, i: { planId: string; index: number; amount: number; currency: string }, day: string): Promise<string> {
    const name = `Payment ${i.index + 1} of ${format(i.amount, i.currency)}`;
    const key = `autopay-${i.planId}-${i.index}`;
    try {
      const { status } = await this.payments.payInstallment(
        { visitorId: v.id, day, card: v.card, key, fingerprint: key }, i.planId, i.index);
      if (status === 200) return `${name} was paid automatically.`;
      if (status === 202) return `${name} was sent to the bank, but it has not answered yet.`;
      return `${name} failed: the bank declined the card. Pay within ${GRACE_DAYS} days to avoid a late fee.`;
    } catch (err) {
      if (err instanceof StateError || err instanceof HttpError) {
        return `${name} was not charged, because an earlier payment is still open.`;
      }
      throw err;
    }
  }

  private async notify(visitorId: string, i: { planId: string; index: number }, kind: string, day: string, message: string): Promise<void> {
    await this.pool.query(
      `insert into notices (visitor_id, plan_id, installment, kind, day, message) values ($1, $2, $3, $4, $5, $6) on conflict do nothing`,
      [visitorId, i.planId, i.index, kind, day, message]);
  }
}
