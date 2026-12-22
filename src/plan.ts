import { assertMinor, percent, split } from "./money.ts";

export const INSTALLMENTS = 4;
export const DAYS_BETWEEN = 14;
export const GRACE_DAYS = 3;
export const LATE_FEE_BP = 1000;        // 10%
export const LATE_FEE_CAP = 10000;      // max 100.00

export type Status = "due" | "paid" | "refunded";

export interface Installment {
  index: number;
  dueDate: string;       // YYYY-MM-DD (UTC)
  amount: number;        // minor units
  lateFee: number;
  paidAmount: number;
  paidOn: string | null;
  status: Status;
}

export interface Plan {
  id: string;
  orderId: string;
  currency: string;
  total: number;
  refundedTotal: number;
  installments: Installment[];
}

export function addDays(isoDate: string, days: number): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  const t = Date.UTC(y, m - 1, d) + days * 86_400_000;
  return new Date(t).toISOString().slice(0, 10);
}

function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);
}

// a plan where nothing is paid yet
export function newPlan(id: string, orderId: string, total: number, currency: string, checkoutDate: string): Plan {
  assertMinor(total, "total");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(checkoutDate)) throw new RangeError("checkoutDate must be YYYY-MM-DD");
  const amounts = split(total, INSTALLMENTS);
  return {
    id, orderId, currency, total, refundedTotal: 0,
    installments: amounts.map((amount, index) => ({
      index,
      dueDate: addDays(checkoutDate, index * DAYS_BETWEEN),
      amount, lateFee: 0, paidAmount: 0, paidOn: null, status: "due" as Status,
    })),
  };
}

// first installment is paid at checkout
export function createPlan(id: string, orderId: string, total: number, currency: string, checkoutDate: string): Plan {
  const plan = newPlan(id, orderId, total, currency, checkoutDate);
  pay(plan, 0, checkoutDate);
  return plan;
}

// late fee if paid on `day` (after the grace period)
export function lateFeeFor(inst: Installment, day: string): number {
  if (inst.status !== "due" || inst.amount === 0) return 0;
  if (daysBetween(inst.dueDate, day) <= GRACE_DAYS) return 0;
  return Math.min(percent(inst.amount, LATE_FEE_BP), LATE_FEE_CAP);
}

export function pay(plan: Plan, index: number, day: string): Installment {
  const inst = plan.installments[index];
  if (!inst) throw new RangeError(`no installment ${index}`);
  if (inst.status !== "due") throw new StateError(`installment ${index} is already ${inst.status}`);
  const earlierUnpaid = plan.installments.find((i) => i.index < index && i.status === "due");
  if (earlierUnpaid) throw new StateError(`installment ${earlierUnpaid.index} must be paid first`);
  inst.lateFee = lateFeeFor(inst, day);
  inst.paidAmount = inst.amount + inst.lateFee;
  inst.paidOn = day;
  inst.status = "paid";
  return inst;
}

export interface RefundResult {
  reducedFromUnpaid: number;
  returnedToCustomer: number;
}

// Refunds reduce unpaid installments first, starting from the last one.
// Whatever is left is returned to the customer. Late fees are not refunded.
export function refund(plan: Plan, amount: number): RefundResult {
  assertMinor(amount);
  if (amount <= 0) throw new RangeError("refund must be positive");
  if (plan.refundedTotal + amount > plan.total) throw new RangeError("refund is larger than what remains of the order");
  let left = amount;
  let reduced = 0;
  for (const inst of [...plan.installments].reverse()) {
    if (left === 0) break;
    if (inst.status !== "due") continue;
    const cut = Math.min(inst.amount, left);
    inst.amount -= cut;
    left -= cut;
    reduced += cut;
    if (inst.amount === 0) inst.status = "refunded";
  }
  plan.refundedTotal += amount;
  return { reducedFromUnpaid: reduced, returnedToCustomer: left };
}

export function outstanding(plan: Plan): number {
  return plan.installments.filter((i) => i.status === "due").reduce((s, i) => s + i.amount, 0);
}

export class StateError extends Error {}
