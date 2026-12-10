import { test } from "node:test";
import assert from "node:assert/strict";
import { format, percent, split } from "../src/money.ts";
import { addDays, createPlan, lateFeeFor, outstanding, pay, refund, StateError } from "../src/plan.ts";

test("split always adds up and front-loads the remainder", () => {
  assert.deepEqual(split(10000, 4), [2500, 2500, 2500, 2500]);
  assert.deepEqual(split(10003, 4), [2501, 2501, 2501, 2500]);
  for (let total = 1; total < 5000; total += 7) {
    const parts = split(total, 4);
    assert.equal(parts.reduce((a, b) => a + b, 0), total);
    assert.ok(Math.max(...parts) - Math.min(...parts) <= 1);
  }
});

test("split rejects floats and non-positive totals", () => {
  assert.throws(() => split(99.99, 4), RangeError);
  assert.throws(() => split(0, 4), RangeError);
});

test("percent rounds half up in basis points", () => {
  assert.equal(percent(2505, 1000), 251);  // 250.5 -> 251
  assert.equal(percent(2504, 1000), 250);
});

test("format", () => {
  assert.equal(format(123456, "TRY"), "1234.56 TRY");
  assert.equal(format(-5, "USD"), "-0.05 USD");
});

test("dates cross month, year and leap day correctly", () => {
  assert.equal(addDays("2026-12-25", 14), "2027-01-08");
  assert.equal(addDays("2028-02-20", 14), "2028-03-05");  // 2028 is a leap year
});

test("a plan has 4 installments two weeks apart, first paid at checkout", () => {
  const plan = createPlan("p1", "o1", 100001, "TRY", "2026-12-10");
  assert.deepEqual(plan.installments.map((i) => i.dueDate), ["2026-12-10", "2026-12-24", "2027-01-07", "2027-01-21"]);
  assert.deepEqual(plan.installments.map((i) => i.amount), [25001, 25000, 25000, 25000]);
  assert.equal(plan.installments[0].status, "paid");
  assert.equal(outstanding(plan), 75000);
});

test("installments must be paid in order and only once", () => {
  const plan = createPlan("p1", "o1", 10000, "TRY", "2026-12-10");
  assert.throws(() => pay(plan, 2, "2026-12-11"), StateError);
  pay(plan, 1, "2026-12-11");
  assert.throws(() => pay(plan, 1, "2026-12-12"), StateError);
});

test("late fee only after the grace period, 10% capped at 100.00", () => {
  const plan = createPlan("p1", "o1", 10000, "TRY", "2026-12-10");
  const second = plan.installments[1]; // due 2026-12-24, grace until 12-27
  assert.equal(lateFeeFor(second, "2026-12-27"), 0);
  assert.equal(lateFeeFor(second, "2026-12-28"), 250);
  const big = createPlan("p2", "o2", 4_000_000, "TRY", "2026-12-10");
  assert.equal(lateFeeFor(big.installments[1], "2027-02-01"), 10000);
  const paid = pay(plan, 1, "2026-12-30");
  assert.equal(paid.paidAmount, 2750);
});

test("partial refund cancels the last installments first", () => {
  const plan = createPlan("p1", "o1", 10000, "TRY", "2026-12-10");
  const r = refund(plan, 3000);
  assert.deepEqual(r, { reducedFromUnpaid: 3000, returnedToCustomer: 0 });
  assert.deepEqual(plan.installments.map((i) => [i.amount, i.status]),
    [[2500, "paid"], [2500, "due"], [2000, "due"], [0, "refunded"]]);
});

test("full refund returns only what was actually paid", () => {
  const plan = createPlan("p1", "o1", 10000, "TRY", "2026-12-10");
  pay(plan, 1, "2026-12-24");
  const r = refund(plan, 10000);
  assert.deepEqual(r, { reducedFromUnpaid: 5000, returnedToCustomer: 5000 });
  assert.equal(outstanding(plan), 0);
  assert.throws(() => refund(plan, 1), RangeError);
});

test("invariant: paid + outstanding + refunded-from-unpaid equals the total", () => {
  for (let seed = 1; seed <= 200; seed++) {
    const total = 400 + ((seed * 7919) % 500000);
    const plan = createPlan(`p${seed}`, "o", total, "TRY", "2026-12-10");
    let cancelled = 0;
    if (seed % 2) pay(plan, 1, "2026-12-24");
    const amount = 1 + ((seed * 104729) % total);
    cancelled += refund(plan, amount).reducedFromUnpaid;
    const purchasePaid = plan.installments.filter((i) => i.status === "paid").reduce((s, i) => s + i.amount, 0);
    assert.equal(purchasePaid + outstanding(plan) + cancelled, total, `seed ${seed}`);
  }
});
