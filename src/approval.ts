import { format } from "./money.ts";

// Simple made-up rules. They only look at the order and at payment history,
// never at who the person is (name, age, gender, address and so on).
export const MIN_ORDER = 2000;            // 20.00
export const STARTING_LIMIT = 20000;      // 200.00
export const LIMIT_PER_ON_TIME = 5000;    // +50.00 for each payment made on time
export const MAX_LIMIT = 80000;           // 800.00

export interface Facts {
  amount: number;
  currency: string;
  onTimePayments: number;
  latePayments: number;     // unpaid installments past the grace period, right now
  alreadyOwed: number;
}
export interface Rule { name: string; passed: boolean; detail: string }
export interface Decision { approved: boolean; reason: string; limit: number; rules: Rule[] }

export function decide(f: Facts): Decision {
  const money = (n: number) => format(n, f.currency);
  const limit = Math.min(STARTING_LIMIT + f.onTimePayments * LIMIT_PER_ON_TIME, MAX_LIMIT);
  const rules: Rule[] = [
    {
      name: "Order size", passed: f.amount >= MIN_ORDER,
      detail: `Orders start at ${money(MIN_ORDER)}. This one is ${money(f.amount)}.`,
    },
    {
      name: "Nothing late", passed: f.latePayments === 0,
      detail: f.latePayments === 0 ? "No late payments right now." : `${f.latePayments} late payment${f.latePayments > 1 ? "s" : ""} must be paid first.`,
    },
    {
      name: "Spending limit", passed: f.alreadyOwed + f.amount <= limit,
      detail: `Limit is ${money(limit)} (${f.onTimePayments} on-time payments). Owed ${money(f.alreadyOwed)} + this order ${money(f.amount)} = ${money(f.alreadyOwed + f.amount)}.`,
    },
  ];
  const failed = rules.find((r) => !r.passed);
  return { approved: !failed, reason: failed ? failed.detail : "All three rules passed.", limit, rules };
}
