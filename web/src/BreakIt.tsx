import { useEffect, useRef, useState } from "react";
import { call, load, newId, wait, type Answer, type PlanView, type RunReport, type State } from "./api.ts";
import { CODE } from "./links.ts";
import { dollars, money } from "./format.ts";
import { calm } from "./motion.ts";
import { Lamp } from "./Lamp.tsx";

type Id = "double" | "tabs" | "drop" | "bank" | "crash";
const WAYS: Record<Id, { button: string; hint: string; why: string }> = {
  double: {
    button: "Double-click Pay", hint: "Same payment, sent twice at once",
    why: "Both clicks carry the same idempotency key. PostgreSQL accepts a key once, so the second request waits and gets the first answer.",
  },
  tabs: {
    button: "Pay from two tabs", hint: "Two different payments at once",
    why: "The keys are different, so the key cannot help. The first request locks the plan row, and the second one is refused because a payment is already in progress.",
  },
  drop: {
    button: "Lose the connection", hint: "The browser hangs up, then retries",
    why: "The server finishes the payment even though nobody is listening. The retry carries the same key and gets the saved answer.",
  },
  bank: {
    button: "Lose the bank's answer", hint: "The bank charges, we never hear back",
    why: "The server does not guess. It keeps the payment pending and asks again with the same bank reference. The bank recognizes it and does not charge again.",
  },
  crash: {
    button: "Crash the server", hint: "The bank charges, then the server stops before saving it",
    why: "The pending payment was saved before the bank was asked, so it survives the crash. A background job finds it and asks again with the same bank reference. To keep the demo running for other visitors, only this request is stopped, not the whole server.",
  },
};
const ACCOUNTS: Record<string, string> = { cash: "Cash", shopper_owes: "Shopper owes", late_fee_income: "Late fees" };

interface Sent { label: string; result: string; good: boolean }
interface Run { way: Id; sent: Sent[]; report: RunReport | null; done: boolean; error?: string }

function describe(a: Answer): { result: string; good: boolean } {
  if (a.status === 200) return { result: a.repeated ? "200 Paid (saved answer)" : `200 Paid ${money(a.body.installment.paidAmount)}`, good: true };
  if (a.status === 202) return { result: "202 Not sure yet, checking", good: true };
  return { result: `${a.status} ${a.body.error}`, good: false };
}

// Reuse the last test order until all its payments are made.
async function testOrder(): Promise<{ plan: PlanView; installment: number }> {
  const { plans, pending } = await load<State>("GET", "/demo/state");
  const ready = (p: PlanView) => p.orderId === "Test order" && p.state === "active"
    && p.installments.some((i) => i.status === "due") && !pending.some((x) => x.planId === p.id);
  let plan = plans.find(ready);
  if (!plan) {
    const created = await call("POST", "/plans", { orderId: "Test order", amount: 4800, currency: "USD" }, { key: newId() });
    if (created.status !== 201) throw new Error(created.body.error ?? "Could not prepare the test order. Try again");
    plan = created.body as PlanView;
  }
  return { plan, installment: plan.installments.find((i) => i.status === "due")!.index };
}

// onDown tells the page to go dark while the server is down.
export function BreakIt({ state, refresh, onDown }: { state: State; refresh: () => Promise<void>; onDown: (down: boolean) => void }) {
  const [current, setCurrent] = useState<Run | null>(null);
  const score = useRef<HTMLDivElement>(null);
  const busy = current !== null && !current.done;

  async function start(way: Id) {
    const run = newId();
    const key = newId();
    const sent: Sent[] = [];
    let report: RunReport | null = null;
    let done = false;
    let error: string | undefined;
    const show = () => setCurrent({ way, sent: [...sent], report, done, error });
    // On a phone the numbers sit below the buttons, often off the screen. Bring them up so the tap shows something.
    if (score.current && score.current.getBoundingClientRect().bottom > window.innerHeight - 100) {
      score.current.scrollIntoView({ block: "start", behavior: calm() ? "auto" : "smooth" });
    }
    show();

    try {
      const before = performance.now();
      await load("POST", "/demo/card", { card: "ok" });
      const roundTrip = performance.now() - before;
      const { plan, installment } = await testOrder();
      const url = `/plans/${plan.id}/installments/${installment}/pay`;

      const send = async (label: string, useKey: string, extra: { signal?: AbortSignal; crash?: boolean } = {}): Promise<number> => {
        const line: Sent = { label, result: "waiting…", good: true };
        sent.push(line);
        show();
        try {
          const answer = await call("POST", url, {}, { key: useKey, run, label, ...extra });
          Object.assign(line, describe(answer));
          return answer.status;
        } catch {
          Object.assign(line, { result: "Connection lost, no answer", good: false });
          return 0;
        } finally { show(); }
      };
      const readReport = async () => { report = await load<RunReport>("GET", `/demo/runs/${run}`); show(); };

      const watch = (async () => { while (!done) { await wait(250); await readReport().catch(() => {}); } })();
      try {
        if (way === "double") await Promise.all([send("A", key), send("B", key)]);
        if (way === "tabs") await Promise.all([send("A", key), send("B", newId())]);
        if (way === "drop") {
          // Hang up after the server got the request, but before the bank (350 ms) is done.
          await send("A", key, { signal: AbortSignal.timeout(roundTrip + 120) });
          await wait(500);
          await send("B", key);
        }
        if (way === "bank") {
          await load("POST", "/demo/card", { card: "lose_reply" });
          let status = await send("A", key);
          for (let i = 1; status === 202 && i < 6; i++) {
            await wait(900);
            status = await send(`A retry ${i}`, key);
          }
        }
        if (way === "crash") {
          let status = await send("A", key, { crash: true });
          for (let i = 1; status !== 200 && i < 6; i++) {
            await wait(900);
            status = await send(`A retry ${i}`, key);
          }
        }
        await wait(150);
      } finally { done = true; await watch; }
      await readReport();
    } catch (err) {
      done = true;
      error = (err as Error).message;
      show();
    }
    await load("POST", "/demo/card", { card: state.card }).catch(() => {});
    await refresh().catch(() => {});
  }

  const charges = current?.report?.charges ?? 0;
  const headline = !current ? "" : busy ? `${WAYS[current.way].button}…`
    : current.error ? `${current.error}.`
    : charges === 0 ? "Nothing was charged. Try again."
    : charges > 1 ? `Charged ${charges} times. That is a bug!`
    : current.report?.pending ? "Charged once. Still waiting for the bank to confirm." : "Charged once.";
  const lit = charges > 0;
  // From the server's own report: the bank has the money, and the result is not saved yet.
  const down = busy && current.way === "crash" && lit && current.report?.pending === true;
  useEffect(() => {
    onDown(down);
    return () => onDown(false);
  }, [down, onDown]);
  return (
    <div className="break">
      <section className="hero">
        <div className="pitch">
          <h1>Try to get charged twice</h1>
          <p className="lead">
            Fourlight splits a purchase into 4 payments, with fake money. Each button below sends real requests to a real
            server and PostgreSQL database, then shows what they did.
          </p>
          <div className="ways">
            {(Object.keys(WAYS) as Id[]).map((id) => (
              <button key={id} aria-disabled={busy} className={current?.way === id ? "way chosen" : "way"} onClick={() => { if (!busy) void start(id); }}>
                <strong>{WAYS[id].button}</strong><span>{WAYS[id].hint}</span>
              </button>
            ))}
          </div>
        </div>
        <div ref={score} className={lit ? "score lit" : "score"}>
          <Lamp kind="mushroom" quarters={Array(4).fill(lit ? "on" : "off")} />
          <dl>
            <div><dt>{current?.sent.length === 1 ? "request sent" : "requests sent"}</dt><dd key={current?.sent.length} className={current?.sent.length ? "pop" : ""}>{current?.sent.length ?? 0}</dd></div>
            <div className="charges"><dt>{charges === 1 ? "charge at the bank" : "charges at the bank"}</dt><dd key={charges} className={charges ? "land" : ""}>{charges}</dd></div>
          </dl>
        </div>
      </section>

      <section className="result" aria-busy={busy}>
        {current && (
          <>
            <h2>{headline}</h2>
            {current.done && charges === 1 && <p className="why">{WAYS[current.way].why}</p>}
            {!current.error && <div className="evidence">
              <div>
                <h3>What the server did</h3>
                <Log report={current.report} />
              </div>
              <div>
                <h3>What the browser got back</h3>
                <ul className="answers">
                  {current.sent.map((s) => (
                    <li key={s.label}><b className={`who ${s.label[0]}`}>{s.label}</b><span className={s.good ? "" : "refused"}>{s.result}</span></li>
                  ))}
                </ul>
                <h3>What the ledger recorded</h3>
                {current.report?.entries.length ? (
                  <table className="entries">
                    <tbody>
                      {current.report.entries.map((e, i) => (
                        <tr key={i}><th scope="row">{ACCOUNTS[e.account] ?? e.account}</th><td>{e.amount > 0 ? "+" : "−"}{money(Math.abs(e.amount))}</td></tr>
                      ))}
                      <tr className="sum"><th scope="row">Adds up to</th><td>{money(current.report.entries.reduce((s, e) => s + e.amount, 0))}</td></tr>
                    </tbody>
                  </table>
                ) : <p className="none">Nothing yet.</p>}
              </div>
            </div>}
          </>
        )}
      </section>
      <p className="unseen" role="status">{busy ? "" : headline}</p>

      <section className="how">
        <h2>How one payment works</h2>
        <ol>
          <li><h3>Save the plan</h3><p>Lock the order. Save the idempotency key and a pending payment together.</p></li>
          <li><h3>Ask the bank</h3><p>No lock is held while waiting. The bank gets a reference it handles only once.</p></li>
          <li><h3>Save the result</h3><p>The payment, the ledger entries and the answer are saved together, or not at all.</p></li>
        </ol>
        <p>If anything breaks in between, the payment is still pending, and a job finishes it. <a href={`${CODE}/blob/main/docs/DESIGN.md`}>Read the one-page design</a></p>
      </section>
    </div>
  );
}

const ACTORS = { server: "Server", database: "PostgreSQL", bank: "Bank" };

function Log({ report }: { report: RunReport | null }) {
  // The report arrives in lumps. Show it line by line, so it can be followed.
  const total = report?.steps.length ?? 0;
  const [shown, setShown] = useState(0);
  useEffect(() => {
    if (shown === total) return;
    if (shown > total || calm()) return setShown(total);
    const timer = setTimeout(() => setShown(shown + 1), 80);
    return () => clearTimeout(timer);
  }, [shown, total]);
  if (!report?.steps.length) return <p className="none">Waiting for the first request…</p>;
  const began = Date.parse(report.steps[0].at);
  return (
    <ol className="log">
      {report.steps.slice(0, shown).map((s) => (
        <li key={s.id} className={s.actor}>
          <time>{Date.parse(s.at) - began} ms</time>
          <b className={`who ${s.request === "job" ? "job" : s.request[0]}`}>{s.request === "job" ? "Retry job" : s.request}</b>
          <span><em>{ACTORS[s.actor]}</em> {dollars(s.message)}</span>
        </li>
      ))}
    </ol>
  );
}
