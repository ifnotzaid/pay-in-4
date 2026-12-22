import { useEffect, useState } from "react";
import { load, type State } from "./api.ts";
import { day, dollars, money } from "./format.ts";

interface Check { name: string; orders: number; ledger: number; ok: boolean }
interface Dashboard {
  orders: number; sold: number; collected: number; owed: number; late: number; lateCount: number; refunded: number; fees: number;
  checks: Check[]; bank: { statement: number; ledger: number; waiting: number; ok: boolean };
  decisions: { customerId: string; amount: number; approved: boolean; reason: string; day: string }[];
  transactions: { id: number; kind: string; day: string; currency: string; orderId: string; entries: { account: string; amount: number }[] }[];
}
const KINDS: Record<string, string> = { purchase: "Purchase", payment: "Payment", refund: "Refund decided", refund_sent: "Refund sent" };
const ACCOUNTS: Record<string, string> = {
  cash: "Cash", shopper_owes: "Shopper owes", owed_to_shop: "Owed to shop", late_fee_income: "Late fees", refunds_to_send: "Refunds to send",
};
const signed = (n: number) => `${n > 0 ? "+" : "−"}${money(Math.abs(n))}`;

export function Owner({ state }: { state: State }) {
  const [d, setD] = useState<Dashboard | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    const read = () => load<Dashboard>("GET", "/demo/dashboard").then((x) => { if (live) { setD(x); setError(""); } }, (e: Error) => { if (live) setError(e.message); });
    void read();
    const timer = setInterval(read, 2000);
    return () => { live = false; clearInterval(timer); };
  }, [state]);

  if (!d) return <p className={error ? "problem" : "loading"}>{error || "Adding things up…"}</p>;
  const paid = d.sold - d.owed - d.refunded;
  const parts = [
    { id: "paid", name: "Paid", value: paid }, { id: "owed", name: "Still owed", value: d.owed }, { id: "refunded", name: "Refunded", value: d.refunded },
  ];
  const allOk = d.checks.every((c) => c.ok);

  return (
    <div className="owner">
      <h1>Shop owner</h1>
      {d.orders === 0 && <p className="empty">Nothing sold yet. <a href="#shop">Buy a lamp</a> or <a href="#break">break something</a> first.</p>}

      <dl className="totals">
        <div><dt>Orders</dt><dd>{d.orders}</dd></div>
        <div><dt>Sold</dt><dd>{money(d.sold)}</dd></div>
        <div><dt>Collected</dt><dd>{money(d.collected)}</dd><dd className="more">{d.fees ? `with ${money(d.fees)} late fees` : "no late fees"}</dd></div>
        <div><dt>Still owed</dt><dd>{money(d.owed)}</dd></div>
        <div className={d.late ? "late" : ""}><dt>Past due</dt><dd>{money(d.late)}</dd><dd className="more">{d.lateCount} payment{d.lateCount === 1 ? "" : "s"}</dd></div>
        <div><dt>Refunded</dt><dd>{money(d.refunded)}</dd></div>
      </dl>

      {d.sold > 0 && (
        <figure className="where">
          <figcaption>Where the {money(d.sold)} stands</figcaption>
          <div className="bar" aria-hidden="true">
            {parts.filter((p) => p.value > 0).map((p) => <i key={p.id} className={p.id} style={{ flexGrow: p.value }} title={`${p.name}: ${money(p.value)}`} />)}
          </div>
          <ul>{parts.map((p) => <li key={p.id}><i className={p.id} />{p.name} <b>{money(p.value)}</b></li>)}</ul>
        </figure>
      )}

      <div className="columns">
        <section>
          <h2>Do the books agree?</h2>
          <p className="sub">Each total is added up twice, from the orders and from the ledger. They are separate tables.</p>
          <div className="scroll">
            <table>
              <thead><tr><th scope="col">Total</th><th scope="col">Orders</th><th scope="col">Ledger</th><th scope="col">Same?</th></tr></thead>
              <tbody>
                {d.checks.map((c) => (
                  <tr key={c.name}><th scope="row">{c.name}</th><td>{money(c.orders)}</td><td>{money(c.ledger)}</td><td className={c.ok ? "yes" : "no"}>{c.ok ? "Yes" : "No"}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className={allOk && d.bank.ok ? "bank good" : "bank problem"}>
            Bank statement {money(d.bank.statement)}, cash in the ledger {money(d.bank.ledger)}.{" "}
            {d.bank.ok ? "They match." : d.bank.waiting ? "The bank has not confirmed everything yet. Checking again." : "They do not match."}
          </p>

          <h2>Approval decisions</h2>
          {d.decisions.length === 0 ? <p className="none">No checkouts yet.</p> : (
            <ul className="decisions">
              {d.decisions.map((x, i) => (
                <li key={i}><b className={x.approved ? "yes" : "no"}>{x.approved ? "Approved" : "Refused"}</b>
                  <span>{state.customers.find((c) => c.id === x.customerId)?.name}, {money(x.amount)}. {dollars(x.reason)}</span></li>
              ))}
            </ul>
          )}
        </section>
        <section>
          <h2>Latest ledger entries</h2>
          <p className="sub">Every group adds up to zero. PostgreSQL refuses it otherwise.</p>
          {d.transactions.length === 0 ? <p className="none">The ledger is empty.</p> : (
            <ul className="ledger">
              {d.transactions.map((t) => (
                <li key={t.id}>
                  <p><b>{KINDS[t.kind]}</b> {t.orderId} <time>{day(t.day)}</time></p>
                  <ul>{t.entries.map((e) => <li key={e.account}><span>{ACCOUNTS[e.account]}</span><b>{signed(e.amount)}</b></li>)}</ul>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
