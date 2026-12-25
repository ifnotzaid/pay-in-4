import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { load, type Card, type State } from "./api.ts";
import { Sign } from "./Brand.tsx";
import { BreakIt } from "./BreakIt.tsx";
import { day, daysUntil } from "./format.ts";
import { CODE } from "./links.ts";
import { Film } from "./Film.tsx";
import { calm } from "./motion.ts";
import { Owner } from "./Owner.tsx";
import { Payments } from "./Payments.tsx";
import { Shop } from "./Shop.tsx";

const PAGES = [["break", "Break it"], ["shop", "Shop"], ["payments", "My payments"], ["owner", "Shop owner"]] as const;
type Page = (typeof PAGES)[number][0];
const pageFromUrl = (): Page => PAGES.find(([id]) => `#${id}` === location.hash)?.[0] ?? "break";
const place = (page: Page) => PAGES.findIndex(([id]) => id === page);

// Slide to the next page: to a tab on the right, the page comes in from the right.
// Without support for this in the browser, or with less motion asked for, the page just changes.
function slide(from: Page, to: Page, change: () => void) {
  if (from === to || !document.startViewTransition || calm()) return change();
  document.documentElement.dataset.slide = place(to) > place(from) ? "forward" : "back";
  const move = document.startViewTransition(change);
  // During the slide the browser sends clicks to the document, not to the tab under the pointer. Pass them on.
  const pass = (e: MouseEvent) => {
    if (e.target !== document.documentElement) return;
    for (const tab of document.querySelectorAll<HTMLElement>(".top nav a")) {
      const box = tab.getBoundingClientRect();
      if (e.clientX >= box.left && e.clientX <= box.right && e.clientY >= box.top && e.clientY <= box.bottom) tab.click();
    }
  };
  document.addEventListener("click", pass);
  void move.finished.finally(() => document.removeEventListener("click", pass));
  // The next slide skips the rest of this one. That is not an error.
  move.ready.catch(() => {});
}

export function App() {
  const [page, setPage] = useState(pageFromUrl);
  const [state, setState] = useState<State | null>(null);
  const [error, setError] = useState("");
  const [lampOff, setLampOff] = useState(false);   // in the video
  const [down, setDown] = useState(false);         // "Crash the server"
  const dark = lampOff || down;
  const main = useRef<HTMLElement>(null);

  const refresh = useCallback(async () => setState(await load<State>("GET", "/demo/state")), []);

  // Look again while the bank still owes us an answer, and when the visitor comes back to this tab.
  useEffect(() => {
    if (!state?.pending.length) return;
    const timer = setTimeout(() => void refresh().catch(() => {}), 1000);
    return () => clearTimeout(timer);
  }, [state, refresh]);
  useEffect(() => {
    const onShow = () => { if (document.visibilityState === "visible") void refresh().catch(() => {}); };
    document.addEventListener("visibilitychange", onShow);
    return () => document.removeEventListener("visibilitychange", onShow);
  }, [refresh]);
  useEffect(() => {
    document.title = page === "break" ? "Fourlight: try to get charged twice" : `${PAGES.find(([id]) => id === page)![1]} | Fourlight`;
  }, [page]);

  // The bar around the page on phones.
  useEffect(() => { document.querySelector("meta[name=theme-color]")?.setAttribute("content", dark ? "#000000" : "#0d2b25"); }, [dark]);

  useEffect(() => {
    load<State>("POST", "/demo/visitor").then(setState, (err) =>
      setError(err instanceof TypeError ? "The demo server is not answering. Reload the page in a moment." : `${err.message}.`));
    let shown = pageFromUrl();
    const onHash = () => {
      const next = pageFromUrl();
      slide(shown, next, () => {
        flushSync(() => setPage(next));
        window.scrollTo(0, 0);
        main.current?.focus({ preventScroll: true });
      });
      shown = next;
    };
    addEventListener("hashchange", onHash);
    return () => removeEventListener("hashchange", onHash);
  }, []);

  return (
    <div className={`app page-${page}${dark ? " dark" : ""}${down ? " down" : ""}`}>
      <header className="top">
        <a className="brand" href="#break">
          <Sign />
          <span>Fourlight</span>
        </a>
        <Tabs page={page} />
        <p className="fake">Demo with fake money. <a href={CODE}>See the code</a></p>
      </header>

      {page === "break" && <Film onDark={setLampOff} />}

      <main ref={main} tabIndex={-1}>
        {error && <p className="problem" role="alert">{error}</p>}
        {!state && !error && <p className="loading">Turning the lights on…</p>}
        {state && page === "break" && <BreakIt state={state} refresh={refresh} onDown={setDown} />}
        {state && page === "shop" && <Shop state={state} refresh={refresh} />}
        {state && page === "payments" && <Payments state={state} refresh={refresh} />}
        {state && page === "owner" && <Owner state={state} />}
      </main>

      {state && page !== "break" && <TimeMachine state={state} setState={setState} />}
    </div>
  );
}

// One pill glides behind the names to the page that is open.
function Tabs({ page }: { page: Page }) {
  const nav = useRef<HTMLElement>(null);
  const pill = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const put = () => {
      const tab = nav.current!.querySelector<HTMLElement>("[aria-current]")!;
      Object.assign(pill.current!.style, { width: `${tab.offsetWidth}px`, height: `${tab.offsetHeight}px`, translate: `${tab.offsetLeft}px ${tab.offsetTop}px` });
    };
    put();
    // The names change size when the font arrives and when the window does.
    const watcher = new ResizeObserver(put);
    for (const el of nav.current!.children) if (el !== pill.current) watcher.observe(el);
    watcher.observe(nav.current!);
    return () => watcher.disconnect();
  }, [page]);
  return (
    <nav ref={nav} aria-label="Pages">
      <span ref={pill} className="pill" aria-hidden="true" />
      {PAGES.map(([id, name]) => <a key={id} href={`#${id}`} aria-current={page === id ? "page" : undefined}>{name}</a>)}
    </nav>
  );
}

const CARDS: [Card, string][] = [
  ["ok", "Works"], ["decline", "Gets declined"], ["timeout", "Bank never gets it"], ["lose_reply", "Bank's answer gets lost"],
];

function TimeMachine({ state, setState }: { state: State; setState: (s: State) => void }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const opened = useRef(state.today);   // the date only flips when it changes

  const nextDue = state.plans.flatMap((p) => (p.state === "active" ? p.installments : []))
    .filter((i) => i.status === "due" && i.dueDate > state.today).map((i) => i.dueDate).sort()[0];
  const untilDue = nextDue ? Math.min(daysUntil(state.today, nextDue), 31) : 0;

  async function run(work: () => Promise<State>, done: (s: State) => string) {
    setBusy(true);
    try {
      const next = await work();
      setState(next);
      setMessage(done(next));
    } catch (err) { setMessage((err as Error).message); }
    setBusy(false);
  }
  const jump = (days: number) => run(() => load<State>("POST", "/demo/clock", { days }), (next) => {
    const lastSeen = state.notices[0]?.id ?? 0;
    const fresh = next.notices.filter((n) => n.id > lastSeen).length;
    return `It is now ${day(next.today)}. ${fresh ? `${fresh} new message${fresh > 1 ? "s" : ""} in My payments.` : "Nothing was due."}`;
  });

  return (
    <section className="time" aria-label="Time machine">
      <div key={state.today} className={state.today === opened.current ? "date" : "date flip"}>
        <strong>{day(state.today, true)}</strong>
        <span>{state.daysAhead ? `${state.daysAhead} day${state.daysAhead > 1 ? "s" : ""} ahead` : "Today (UTC)"}</span>
      </div>
      <div className="jumps">
        <button disabled={busy} onClick={() => jump(1)}>+1 day</button>
        <button disabled={busy} onClick={() => jump(7)}>+1 week</button>
        <button disabled={busy || !untilDue} onClick={() => jump(untilDue)}>Next due date</button>
      </div>
      <label className="card-choice">
        <span>Demo card</span>
        <select value={state.card} disabled={busy} onChange={(e) => {
          const card = e.target.value as Card;
          void run(async () => { await load("POST", "/demo/card", { card }); return { ...state, card }; },
            () => `Demo card: ${CARDS.find(([id]) => id === card)![1].toLowerCase()}.`);
        }}>
          {CARDS.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select>
      </label>
      <button className="quiet" disabled={busy}
        onClick={() => run(() => load<State>("POST", "/demo/visitor", { fresh: true }), () => "New demo started. Everything is empty again.")}>
        Reset
      </button>
      <p className="said" role="status">{message}</p>
    </section>
  );
}
