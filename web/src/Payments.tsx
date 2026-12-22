import { useState } from "react";
import { moveMoney, type Inst, type PlanView, type State } from "./api.ts";
import { day, daysUntil, dollars, money } from "./format.ts";
import { Lamp, type Quarter } from "./Lamp.tsx";

function statusOf(i: Inst, today: string): { text: string; quarter: Quarter } {
  if (i.status === "paid") return { text: `Paid ${day(i.paidOn!)}${i.lateFee ? `, with a ${money(i.lateFee)} late fee` : ""}`, quarter: "on" };
  if (i.status === "refunded") return { text: "Canceled by a refund", quarter: "gone" };
  if (i.lateFeeToday) return { text: `Late. ${money(i.lateFeeToday)} fee added`, quarter: "late" };
  const left = daysUntil(today, i.dueDate);
  if (left < 0) return { text: `Missed. Pay by ${day(new Date(Date.parse(i.dueDate) + 3 * 86_400_000).toISOString().slice(0, 10))} to avoid a fee`, quarter: "late" };
  return { text: left === 0 ? "Due today" : `Due ${day(i.dueDate)}`, quarter: "off" };
}

export function Payments({ state, refresh }: { state: State; refresh: () => Promise<void> }) {
  return (
    <div className="payments">
      <h1>My payments</h1>
      {state.plans.length === 0 ? (
        <p className="empty">No orders yet. <a href="#shop">Pick a lamp</a> and come back to watch it light up.</p>
      ) : (
        <div className="columns">
          <div className="plans">{state.plans.map((p) => <Order key={p.id} plan={p} state={state} refresh={refresh} />)}</div>
          <aside aria-label="Messages">
            <h2>Messages</h2>
            {state.notices.length === 0 ? <p className="none">Move the clock forward to get reminders and automatic payments.</p> : (
              <ul className="notices">
                {state.notices.map((n) => (
                  <li key={n.id} className={n.kind}>
                    <time>{day(n.day)}</time>
                    <span>{state.plans.find((p) => p.id === n.planId)?.orderId}: {dollars(n.message)}</span>
                  </li>
                ))}
              </ul>
            )}
          </aside>
        </div>
      )}
    </div>
  );
}

function Order({ plan, state, refresh }: { plan: PlanView; state: State; refresh: () => Promise<void> }) {
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState<{ text: string; bad?: boolean } | null>(null);
  const [refundText, setRefundText] = useState("");
  const rows = plan.installments.map((i) => ({ ...i, ...statusOf(i, state.today) }));
  const next = plan.state === "active" ? rows.find((i) => i.status === "due") : undefined;
  const waiting = state.pending.filter((p) => p.planId === plan.id);
  const waitingFor = waiting.find((p) => p.kind === "charge")?.installment;
  const fees = rows.reduce((sum, i) => sum + i.lateFeeToday, 0);
  const refundable = plan.total - plan.refundedTotal;
  const customer = state.customers.find((c) => c.id === plan.customerId)?.name;

  async function send(path: string, body: unknown, done: (body: any) => string) {
    setBusy("Working…"); setMessage(null);
    try {
      const answer = await moveMoney(`/plans/${plan.id}/${path}`, body, () => setBusy("Waiting for the bank…"));
      setMessage(answer.status < 300 && answer.status !== 202 ? { text: done(answer.body) } : { text: answer.body.error ?? answer.body.message, bad: true });
      await refresh();
    } catch (err) { setMessage({ text: (err as Error).message, bad: true }); }
    setBusy("");
  }

  function refund(e: React.FormEvent) {
    e.preventDefault();
    const typed = refundText.trim().replace(",", ".");   // many phone keyboards only have a comma
    if (!/^\d+(\.\d{1,2})?$/.test(typed)) return setMessage({ text: "Type an amount like 12.50.", bad: true });
    const [whole, cents = ""] = typed.split(".");
    const amount = Number(whole) * 100 + Number(cents.padEnd(2, "0"));   // no float math with money
    if (amount < 1 || amount > refundable) return setMessage({ text: `Type an amount between $0.01 and ${money(refundable)}.`, bad: true });
    void send("refunds", { amount }, (r) => {
      setRefundText("");
      return `Refunded ${money(amount)}: ${money(r.reducedFromUnpaid)} off future payments, ${money(r.returnedToCustomer)} back to the card.`;
    });
  }

  return (
    <article className="order">
      <Lamp kind={plan.productId ?? "mushroom"} quarters={rows.map((r) => r.quarter)}
        title={`${rows.filter((r) => r.quarter === "on").length} of 4 payments made`} />
      <div>
        <h2>{plan.orderId}</h2>
        <p className="sub">{money(plan.total)}{customer ? `, bought by ${customer}` : ""}. {plan.outstanding ? `${money(plan.outstanding + fees)} left to pay${fees ? `, with ${money(fees)} in late fees` : ""}.` : "Nothing left to pay."}
          {plan.refundedTotal > 0 && ` ${money(plan.refundedTotal)} refunded.`}</p>
        <ol className="schedule">
          {rows.map((i) => <li key={i.index} className={i.quarter}><span>{i.index === waitingFor ? "Waiting for the bank to answer" : i.text}</span><b>{money(i.status === "paid" ? i.paidAmount : i.amount + i.lateFeeToday)}</b></li>)}
        </ol>
        <div className="actions">
          {next && waitingFor === undefined && (
            <button className="button" disabled={busy !== ""}
              onClick={() => send(`installments/${next.index}/pay`, {}, (r) => `Paid ${money(r.installment.paidAmount)}.`)}>
              {busy || `Pay ${money(next.amount + next.lateFeeToday)} now`}
            </button>
          )}
          {plan.state === "active" && refundable > 0 && waitingFor === undefined && (
            <details>
              <summary>Refund</summary>
              <form onSubmit={refund}>
                <label>Amount in dollars, up to {money(refundable)}
                  <input inputMode="decimal" autoComplete="off" value={refundText} onChange={(e) => setRefundText(e.target.value)} />
                </label>
                <button disabled={busy !== ""}>Send refund</button>
                <button type="button" className="quiet" onClick={() => setRefundText((refundable / 100).toFixed(2))}>All of it</button>
              </form>
            </details>
          )}
        </div>
        {waiting.some((p) => p.kind === "refund") && <p className="sub">The bank has not confirmed the refund yet. Checking again.</p>}
        <p role="status" className={message?.bad ? "problem" : "good"}>{message?.text}</p>
      </div>
    </article>
  );
}
