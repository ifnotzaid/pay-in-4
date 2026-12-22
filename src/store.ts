import type { Client, Pool, Queryable } from "./db.ts";
import { HttpError } from "./errors.ts";
import { GRACE_DAYS, addDays, lateFeeFor, outstanding, type Installment, type Plan } from "./plan.ts";

export interface StoredPlan extends Plan {
  visitorId: string;
  customerId: string | null;
  productId: string | null;
  state: "pending" | "active" | "declined";
}

const PLAN = `select id, visitor_id as "visitorId", order_id as "orderId", customer_id as "customerId", product_id as "productId",
  currency, total, refunded_total as "refundedTotal", state from plans`;
const INSTALLMENT = `select plan_id, index, due_date as "dueDate", amount, late_fee as "lateFee",
  paid_amount as "paidAmount", paid_on as "paidOn", status from installments`;

async function withInstallments(db: Queryable, plans: StoredPlan[]): Promise<StoredPlan[]> {
  const { rows } = await db.query(`${INSTALLMENT} where plan_id = any($1) order by index`, [plans.map((p) => p.id)]);
  for (const plan of plans) {
    plan.installments = rows.filter((r) => r.plan_id === plan.id).map(({ plan_id, ...inst }) => inst as Installment);
  }
  return plans;
}

export async function insertPlan(db: Client, p: StoredPlan): Promise<void> {
  await db.query(
    `insert into plans (id, visitor_id, order_id, customer_id, product_id, currency, total, state)
     values ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [p.id, p.visitorId, p.orderId, p.customerId, p.productId, p.currency, p.total, p.state]);
  for (const i of p.installments) {
    await db.query("insert into installments (plan_id, index, due_date, amount, status) values ($1, $2, $3, $4, $5)",
      [p.id, i.index, i.dueDate, i.amount, i.status]);
  }
}

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
export const isUuid = (v: unknown): v is string => typeof v === "string" && UUID.test(v);

export async function getPlan(db: Queryable, visitorId: string, id: string, lock = false): Promise<StoredPlan> {
  const { rows } = isUuid(id)
    ? await db.query(`${PLAN} where id = $1 and visitor_id = $2 ${lock ? "for update" : ""}`, [id, visitorId])
    : { rows: [] };
  if (!rows[0]) throw new HttpError(404, "plan not found");
  return (await withInstallments(db, rows))[0];
}

// Until the transaction ends, nobody else can change this plan.
export const lockPlan = (db: Client, visitorId: string, id: string) => getPlan(db, visitorId, id, true);

export async function savePlan(db: Client, p: StoredPlan): Promise<void> {
  await db.query("update plans set refunded_total = $2, state = $3 where id = $1", [p.id, p.refundedTotal, p.state]);
  for (const i of p.installments) {
    await db.query(
      "update installments set amount = $3, late_fee = $4, paid_amount = $5, paid_on = $6, status = $7 where plan_id = $1 and index = $2",
      [p.id, i.index, i.amount, i.lateFee, i.paidAmount, i.paidOn, i.status]);
  }
}

export async function listPlans(pool: Pool, visitorId: string): Promise<StoredPlan[]> {
  const { rows } = await pool.query(`${PLAN} where visitor_id = $1 and state <> 'declined' order by created_at desc`, [visitorId]);
  return withInstallments(pool, rows);
}

export const isLate = (i: Installment, day: string) => i.status === "due" && addDays(i.dueDate, GRACE_DAYS) < day;

export function view(plan: StoredPlan, day: string) {
  const { visitorId, ...rest } = plan;
  return {
    ...rest,
    installments: plan.installments.map((i) => ({ ...i, lateFeeToday: lateFeeFor(i, day) })),
    outstanding: outstanding(plan),
  };
}
