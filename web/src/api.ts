import type { Rule } from "../../src/approval.ts";
import type { Card } from "../../src/bank.ts";
import type { Installment } from "../../src/plan.ts";

export type { Card, Rule };
export type Inst = Installment & { lateFeeToday: number };
export interface PlanView {
  id: string; orderId: string; customerId: string | null; productId: string | null; currency: string;
  total: number; refundedTotal: number; outstanding: number; state: "pending" | "active" | "declined"; installments: Inst[];
}
export interface Product { id: string; name: string; kind: string; price: number }
export interface Customer { id: string; name: string; about: string }
export interface Notice { id: number; planId: string; installment: number; kind: "reminder" | "autopay" | "late_fee"; day: string; message: string }
export interface State {
  today: string; daysAhead: number; card: Card; products: Product[]; customers: Customer[];
  plans: PlanView[]; notices: Notice[]; pending: { planId: string; kind: string; installment: number | null }[];
}
export interface Step { id: number; request: string; actor: "server" | "database" | "bank"; message: string; at: string }
export interface RunReport { steps: Step[]; charges: number; pending: boolean; entries: { account: string; amount: number }[] }

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export interface Answer { status: number; repeated: boolean; body: any }

interface Extra { key?: string; run?: string; label?: string; signal?: AbortSignal; crash?: boolean }

export async function call(method: "GET" | "POST", path: string, body?: unknown, extra: Extra = {}): Promise<Answer> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (extra.key) headers["idempotency-key"] = extra.key;
  if (extra.run) headers["x-demo-run"] = extra.run;
  if (extra.label) headers["x-demo-request"] = extra.label;
  if (extra.crash) headers["x-demo-crash"] = "yes";
  const res = await fetch(path, { method, headers, signal: extra.signal, body: method === "POST" ? JSON.stringify(body ?? {}) : undefined });
  // The host in front of the server answers for it when it is down, with a large error page.
  // That is not an answer from us. Waiting for the page to download would only delay the retry.
  if ([502, 503, 504].includes(res.status)) {
    void res.body?.cancel();
    throw new Error("The server did not answer. Please try again.");
  }
  return { status: res.status, repeated: res.headers.get("idempotent-replay") === "true", body: await res.json() };
}

export async function load<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
  const answer = await call(method, path, body);
  if (answer.status >= 400) throw new Error(answer.body.error ?? "Something went wrong");
  return answer.body as T;
}

export const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export const newId = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");

// One key per action. If the connection drops or the bank is slow, ask again with the same key.
export async function moveMoney(path: string, body: unknown = {}, onSlow?: () => void): Promise<Answer> {
  const key = newId();
  let last: Answer | null = null;
  for (let attempt = 0; attempt < 6; attempt++) {
    if (attempt) { onSlow?.(); await wait(700); }
    try {
      last = await call("POST", path, body, { key });
      if (last.status !== 202 && last.status < 500) return last;
    } catch { /* connection lost: try again */ }
  }
  if (last) return last;
  throw new Error("The server cannot be reached. Check your connection and try again.");
}
