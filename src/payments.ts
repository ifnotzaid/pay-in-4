import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { decide, type Decision } from "./approval.ts";
import { NoAnswer, type Bank, type BankAnswer, type Card } from "./bank.ts";
import { CUSTOMERS } from "./catalog.ts";
import { transaction, type Client, type Pool } from "./db.ts";
import { HttpError, SimulatedCrash } from "./errors.ts";
import { book } from "./ledger.ts";
import { format } from "./money.ts";
import { GRACE_DAYS, addDays, newPlan, outstanding, pay, refund, StateError } from "./plan.ts";
import { insertPlan, isLate, lockPlan, savePlan, view, type StoredPlan } from "./store.ts";

export interface Request {
  visitorId: string;
  day: string;            // the visitor's demo date
  card: Card;
  key: string;            // Idempotency-Key
  fingerprint: string;    // hash of method + path + body
  run?: string;           // set by the "Break it" page
  label?: string;
  crash?: boolean;        // "Break it" page: stop right after the bank charged
}
export interface Reply { status: number; body: unknown; repeated?: boolean }
export interface Order { orderId: string; amount: number; currency: string; customerId?: string; productId?: string }

// What the first transaction decided: a final reply, a bank transfer to send, or both.
interface Started { reply?: Reply; attemptId?: string }

const WAIT_FOR_TWIN_MS = 5000;
const PENDING: Reply = {
  status: 202,
  body: { status: "pending", message: "The bank did not answer. We are checking, and you will not be charged twice." },
};

export class Payments {
  private pool: Pool;
  private bank: Bank;
  constructor(pool: Pool, bank: Bank) { this.pool = pool; this.bank = bank; }

  // ---- the three things a shopper can do ----

  checkout(req: Request, order: Order): Promise<Reply> {
    return this.once(req, async (db) => {
      if (order.customerId) {
        const decision = await this.approve(db, req, order, order.customerId);
        if (!decision.approved) return { reply: { status: 403, body: { error: decision.reason, decision } } };
      }
      const plan: StoredPlan = {
        ...newPlan(randomUUID(), order.orderId, order.amount, order.currency, req.day),
        visitorId: req.visitorId, customerId: order.customerId ?? null, productId: order.productId ?? null, state: "pending",
      };
      await insertPlan(db, plan);
      return { attemptId: await this.newAttempt(db, req, plan.id, "charge", plan.installments[0].amount, 0) };
    });
  }

  payInstallment(req: Request, planId: string, index: number): Promise<Reply> {
    return this.once(req, async (db) => {
      const plan = await lockPlan(db, req.visitorId, planId);
      await this.refuseIfBusy(db, plan);
      const { paidAmount } = pay(structuredClone(plan), index, req.day);   // checks the rules, changes nothing yet
      return { attemptId: await this.newAttempt(db, req, plan.id, "charge", paidAmount, index) };
    });
  }

  refund(req: Request, planId: string, amount: number): Promise<Reply> {
    return this.once(req, async (db) => {
      const plan = await lockPlan(db, req.visitorId, planId);
      await this.refuseIfBusy(db, plan);
      const result = refund(plan, amount);
      await savePlan(db, plan);
      await book(db, {
        visitorId: plan.visitorId, planId: plan.id, attemptId: null, kind: "refund", currency: plan.currency, day: req.day,
        entries: { owed_to_shop: amount, shopper_owes: -result.reducedFromUnpaid, refunds_to_send: -result.returnedToCustomer },
      });
      const attemptId = result.returnedToCustomer > 0
        ? await this.newAttempt(db, req, plan.id, "refund", result.returnedToCustomer, null) : undefined;
      return { attemptId, reply: { status: 200, body: { ...result, plan: view(plan, req.day) } } };
    });
  }

  // ---- step 1: save the idempotency key and the plan to charge, together ----

  private async once(req: Request, start: (db: Client) => Promise<Started>): Promise<Reply> {
    await this.trace(req, "server", "Request received.");
    const started = await transaction(this.pool, async (db) => {
      // If a twin request is inserting the same key right now, this line waits for it to commit.
      const inserted = await db.query(
        "insert into idempotency_keys (visitor_id, key, fingerprint) values ($1, $2, $3) on conflict do nothing",
        [req.visitorId, req.key, req.fingerprint]);
      if (inserted.rowCount === 0) return null;
      const result = await start(db);
      await db.query("update idempotency_keys set attempt_id = $3, status = $4, body = $5 where visitor_id = $1 and key = $2",
        [req.visitorId, req.key, result.attemptId, result.reply?.status, result.reply && JSON.stringify(result.reply.body)]);
      return result;
    });

    if (!started) return this.answerOfTwin(req);
    await this.trace(req, "database", "Row locked, rules checked. Saved together: idempotency key and pending payment.");
    if (started.attemptId) await this.send(started.attemptId, req.label, req.crash);
    return started.reply ?? await this.savedReply(req) ?? PENDING;
  }

  private async savedReply(req: Request): Promise<Reply | null> {
    const { rows: [saved] } = await this.pool.query(
      "select fingerprint, status, body from idempotency_keys where visitor_id = $1 and key = $2", [req.visitorId, req.key]);
    if (saved.fingerprint !== req.fingerprint) throw new HttpError(422, "Idempotency-Key was already used for a different request");
    return saved.status === null ? null : { status: saved.status, body: saved.body };
  }

  private async answerOfTwin(req: Request): Promise<Reply> {
    await this.trace(req, "database", "This idempotency key is already saved. Not charging. Waiting for the first result.");
    for (const giveUp = Date.now() + WAIT_FOR_TWIN_MS; Date.now() < giveUp; await sleep(100)) {
      const reply = await this.savedReply(req);
      if (reply) {
        await this.trace(req, "server", "Returned the saved response of the first request.");
        return { ...reply, repeated: true };
      }
    }
    return PENDING;
  }

  // ---- step 2: ask the bank, holding no locks ----

  private async send(attemptId: string, label = "job", crash = false): Promise<void> {
    const { rows: [a] } = await this.pool.query(
      `select a.id, a.visitor_id, a.kind, a.amount, a.card, a.run, p.currency
       from attempts a join plans p on p.id = a.plan_id where a.id = $1`, [attemptId]);
    const log = (actor: string, message: string) => this.trace({ visitorId: a.visitor_id, run: a.run, label }, actor, message);
    const ref = attemptId.slice(0, 8);
    let answer: BankAnswer;
    try {
      await log("server", `Asking the bank to ${a.kind} ${format(a.amount, a.currency)}, reference ${ref}.`);
      answer = await this.bank.send({
        reference: a.id, account: a.visitor_id, kind: a.kind, amount: a.amount, currency: a.currency, card: a.card,
      });
    } catch (err) {
      // The attempt stays pending, so recover() will send the same reference again.
      if (!(err instanceof NoAnswer)) console.error(err);
      await this.pool.query("update attempts set next_try_at = now() + interval '1 second' * least(tries, 60) where id = $1", [attemptId]);
      await log("server", "No answer from the bank. The payment stays pending: we do not know if it charged.");
      return;
    }
    await log("bank", answer.repeated ? `Reference ${ref} was already handled. Same answer as before, no new charge.`
      : answer.result === "done" ? `Reference ${ref} done.` : `Reference ${ref} declined.`);
    if (crash) {
      // Like a real crash, this leaves only the pending attempt behind. recover() finds it.
      await log("server", "Crashed before saving the result. The bank has the money, and the browser gets no answer.");
      throw new SimulatedCrash();
    }
    try {
      if (await this.finish(attemptId, answer) && answer.result === "done") {
        await log("database", "Saved together: payment result, ledger entries, response for this key.");
      }
    } catch (err) {
      console.error(err);   // nothing was saved, so the attempt is still pending and will be retried
    }
  }

  // ---- step 3: record the result, all in one transaction ----

  // Returns false if someone else had already recorded it.
  private finish(attemptId: string, answer: BankAnswer): Promise<boolean> {
    return transaction(this.pool, async (db) => {
      const { rows: [owner] } = await db.query("select plan_id, visitor_id from attempts where id = $1", [attemptId]);
      const plan = await lockPlan(db, owner.visitor_id, owner.plan_id);
      // Read again now that we hold the lock: someone else may have finished it.
      const { rows: [a] } = await db.query("select kind, installment, amount, day, status from attempts where id = $1", [attemptId]);
      if (a.status !== "pending") return false;

      await db.query("update attempts set status = $2 where id = $1", [attemptId, answer.result === "done" ? "succeeded" : "declined"]);
      const entry = { visitorId: plan.visitorId, planId: plan.id, attemptId, currency: plan.currency, day: a.day };

      if (a.kind === "refund") {
        if (answer.result !== "done") throw new Error("the bank refused a refund");
        await book(db, { ...entry, kind: "refund_sent", entries: { refunds_to_send: a.amount, cash: -a.amount } });
        return true;
      }

      const atCheckout = plan.state === "pending";
      if (answer.result === "declined") {
        if (atCheckout) plan.state = "declined";
        await savePlan(db, plan);
        await this.saveReply(db, attemptId, 402, { error: "The bank declined the card. Nothing was charged." });
        return true;
      }

      if (atCheckout) {
        plan.state = "active";
        await book(db, { ...entry, kind: "purchase", entries: { shopper_owes: plan.total, owed_to_shop: -plan.total } });
      }
      const inst = pay(plan, a.installment, a.day);
      if (inst.paidAmount !== a.amount) throw new Error("the charged amount does not match the installment");
      await savePlan(db, plan);
      await book(db, {
        ...entry, kind: "payment",
        entries: { cash: inst.paidAmount, shopper_owes: -inst.amount, late_fee_income: -inst.lateFee },
      });
      await (atCheckout
        ? this.saveReply(db, attemptId, 201, view(plan, a.day))
        : this.saveReply(db, attemptId, 200, { installment: inst, outstanding: outstanding(plan) }));
      return true;
    });
  }

  private async saveReply(db: Client, attemptId: string, status: number, body: unknown): Promise<void> {
    await db.query("update idempotency_keys set status = $2, body = $3 where attempt_id = $1", [attemptId, status, JSON.stringify(body)]);
  }

  // ---- background job: finish anything that was left pending ----

  async recover(): Promise<number> {
    // "skip locked" lets several servers share this work without picking the same row.
    const { rows } = await this.pool.query(
      `update attempts set tries = tries + 1, next_try_at = now() + interval '10 seconds'
       where id in (select id from attempts where status = 'pending' and next_try_at <= now()
                    order by next_try_at limit 10 for update skip locked)
       returning id`);
    await Promise.all(rows.map((r) => this.send(r.id)));
    return rows.length;
  }

  // ---- helpers ----

  private async newAttempt(db: Client, req: Request, planId: string, kind: "charge" | "refund", amount: number, installment: number | null) {
    const id = randomUUID();
    await db.query(
      `insert into attempts (id, visitor_id, plan_id, kind, installment, amount, day, card, run, next_try_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, now() + interval '1 second' * $10)`,
      // If this server dies, the job takes over after this many seconds. The crash demo should not take long.
      [id, req.visitorId, planId, kind, installment, amount, req.day, req.card, req.run, req.crash ? 3 : 10]);
    return id;
  }

  private async refuseIfBusy(db: Client, plan: StoredPlan): Promise<void> {
    if (plan.state === "declined") throw new StateError("this order was declined");
    const { rowCount } = await db.query("select 1 from attempts where plan_id = $1 and kind = 'charge' and status = 'pending'", [plan.id]);
    if (rowCount) throw new StateError("another payment for this order is already in progress");
  }

  private async approve(db: Client, req: Request, order: Order, customerId: string): Promise<Decision> {
    const customer = CUSTOMERS.find((c) => c.id === customerId);
    if (!customer) throw new HttpError(400, "unknown customer");
    // One checkout at a time per customer, so two together cannot both fit under the limit.
    await db.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [`${req.visitorId}/${customerId}`]);
    const { rows } = await db.query(
      `select i.due_date as "dueDate", i.amount, i.status, i.paid_on as "paidOn", i.index
       from installments i join plans p on p.id = i.plan_id
       where p.visitor_id = $1 and p.customer_id = $2 and p.state <> 'declined'`, [req.visitorId, customerId]);
    const decision = decide({
      amount: order.amount, currency: order.currency,
      // The first payment is made at checkout, so it says nothing about paying on time.
      onTimePayments: customer.history.onTime + rows.filter((i) => i.index > 0 && i.paidOn && i.paidOn <= addDays(i.dueDate, GRACE_DAYS)).length,
      latePayments: customer.history.late + rows.filter((i) => isLate(i, req.day)).length,
      alreadyOwed: rows.filter((i) => i.status === "due").reduce((sum, i) => sum + i.amount, 0),
    });
    await db.query("insert into decisions (visitor_id, customer_id, amount, approved, reason, day) values ($1, $2, $3, $4, $5, $6)",
      [req.visitorId, customerId, order.amount, decision.approved, decision.reason, req.day]);
    return decision;
  }

  // Never call this inside transaction(): it needs a second connection, and requests holding one
  // while waiting for another can block each other.
  async trace(req: { visitorId: string; run?: string | null; label?: string }, actor: string, message: string): Promise<void> {
    if (!req.run) return;
    await this.pool.query("insert into trace (visitor_id, run, request, actor, message) values ($1, $2, $3, $4, $5)",
      [req.visitorId, req.run, req.label ?? "", actor, message]);
  }
}
