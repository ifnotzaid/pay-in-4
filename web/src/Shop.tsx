import { useEffect, useRef, useState } from "react";
import { newPlan } from "../../src/plan.ts";
import { moveMoney, type Product, type Rule, type State } from "./api.ts";
import { day, dollars, money } from "./format.ts";
import { Sign } from "./Brand.tsx";
import { Lamp } from "./Lamp.tsx";

export function Shop({ state, refresh }: { state: State; refresh: () => Promise<void> }) {
  const [customerId, setCustomerId] = useState(state.customers[0].id);
  const [product, setProduct] = useState<Product | null>(null);

  return (
    <div className="shop">
      <h1>Lamps for people who are still up</h1>
      <p className="lead">A made-up lamp shop that takes Fourlight. Take one home today and pay in 4, every two weeks. Each payment lights a quarter of your lamp.</p>

      <fieldset className="shoppers">
        <legend>Shop as a made-up person</legend>
        {state.customers.map((c) => (
          <label key={c.id}>
            <input type="radio" name="customer" checked={customerId === c.id} onChange={() => setCustomerId(c.id)} />
            <span><strong>{c.name}</strong>{c.about}</span>
          </label>
        ))}
      </fieldset>

      <ul className="lamps">
        {state.products.map((p) => (
          <li key={p.id}>
            <button onClick={() => setProduct(p)} aria-label={`${p.name}, ${p.kind}, ${money(p.price)}. Pay in 4`}>
              <Lamp kind={p.id} quarters={["off", "off", "off", "off"]} />
              <span className="name">{p.name}</span>
              <span className="kind">{p.kind}</span>
              <span className="price">{money(p.price)}</span>
              <span className="split">4 payments from {money(Math.floor(p.price / 4))}</span>
            </button>
          </li>
        ))}
      </ul>

      {product && <Checkout key={product.id} product={product} customer={state.customers.find((c) => c.id === customerId)!}
        today={state.today} close={() => setProduct(null)} refresh={refresh} />}
    </div>
  );
}

// Enter and Space on a button also send a click, at position 0,0. Those have detail 0.
const isOutside = (e: { detail: number; clientX: number; clientY: number }, box: DOMRect) =>
  e.detail > 0 && (e.clientX < box.left || e.clientX > box.right || e.clientY < box.top || e.clientY > box.bottom);

function Checkout({ product, customer, today, close, refresh }: {
  product: Product; customer: { id: string; name: string }; today: string; close: () => void; refresh: () => Promise<void>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [rules, setRules] = useState<Rule[] | null>(null);
  const [done, setDone] = useState(false);
  useEffect(() => { dialog.current?.showModal(); }, []);

  // The same code the server uses, so the preview always matches the real plan.
  const { installments } = newPlan("preview", product.name, product.price, "USD", today);

  async function pay() {
    setBusy("Paying…"); setError(""); setRules(null);
    try {
      const { status, body } = await moveMoney("/checkout", { customerId: customer.id, productId: product.id },
        () => setBusy("Waiting for the bank…"));
      if (status === 201) { setDone(true); await refresh(); }
      else if (status === 403) setRules(body.decision.rules);
      else setError(body.error ?? body.message);
    } catch (err) { setError((err as Error).message); }
    setBusy("");
  }

  return (
    <dialog ref={dialog} className="checkout" onClose={close}
      onClick={(e) => { if (isOutside(e, e.currentTarget.getBoundingClientRect())) e.currentTarget.close(); }} aria-labelledby="checkout-title">
      <button className="x" aria-label="Close" onClick={() => dialog.current?.close()}>×</button>
      <Lamp kind={product.id} quarters={[done ? "on" : "off", "off", "off", "off"]} />
      <div>
        <p className="with"><Sign />Pay with <b>Fourlight</b></p>
        <h2 id="checkout-title">{done ? `${product.name} is yours` : `${product.name}, in 4 payments`}</h2>
        <ol className="schedule">
          {installments.map((i) => (
            <li key={i.index}><span>{i.index === 0 ? (done ? "Paid today" : "Today") : day(i.dueDate)}</span><b>{money(i.amount)}</b></li>
          ))}
        </ol>
        <p className="total"><span>Total</span><b>{money(product.price)}</b></p>
        {!done && !rules && <p className="note">No interest. A payment more than 3 days late costs 10% extra, at most $100.</p>}
        <div role="status">
          {error && <p className="problem">{error}</p>}
          {rules && (
            <div className="refusal">
              <h3>Not approved for {customer.name}</h3>
              <ul>{rules.map((r) => <li key={r.name} className={r.passed ? "pass" : "fail"}><b>{r.passed ? "OK" : "No"}</b><span><strong>{r.name}.</strong> {dollars(r.detail)}</span></li>)}</ul>
            </div>
          )}
        </div>
        {done ? <a className="button" href="#payments">See my payments</a>
          : rules ? <button className="button" onClick={() => dialog.current?.close()}>Back to the lamps</button>
          : <button className="button" disabled={busy !== ""} onClick={pay}>{busy || `Pay ${money(installments[0].amount)} as ${customer.name}`}</button>}
      </div>
    </dialog>
  );
}
