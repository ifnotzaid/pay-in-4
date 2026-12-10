import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { createHash, randomUUID } from "node:crypto";
import { createPlan, outstanding, pay, refund, StateError, type Plan } from "./plan.ts";

interface Stored { fingerprint: string; status: number; body: unknown }

export interface App {
  server: Server;
  plans: Map<string, Plan>;
  today: () => string;
}

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  let raw = "";
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 64_000) throw new HttpError(413, "body too large");
  }
  if (!raw) return {};
  try { return JSON.parse(raw); } catch { throw new HttpError(400, "invalid JSON"); }
}

function view(plan: Plan) {
  return { ...plan, outstanding: outstanding(plan) };
}

export function createApp(today: () => string = () => new Date().toISOString().slice(0, 10)): App {
  const plans = new Map<string, Plan>();
  const idempotency = new Map<string, Stored>();

  // Same Idempotency-Key + same body -> return the saved response instead of running it again.
  async function once(req: IncomingMessage, body: unknown, work: () => [number, unknown]): Promise<[number, unknown]> {
    const key = req.headers["idempotency-key"];
    if (typeof key !== "string" || key.length < 8) throw new HttpError(400, "Idempotency-Key header (8+ chars) is required");
    const fingerprint = createHash("sha256").update(`${req.method} ${req.url} ${JSON.stringify(body)}`).digest("hex");
    const seen = idempotency.get(key);
    if (seen) {
      if (seen.fingerprint !== fingerprint) throw new HttpError(422, "Idempotency-Key was already used for a different request");
      return [seen.status, seen.body];
    }
    const [status, result] = work();
    idempotency.set(key, { fingerprint, status, body: result });
    return [status, result];
  }

  async function route(req: IncomingMessage): Promise<[number, unknown]> {
    const url = new URL(req.url ?? "/", "http://local");
    const parts = url.pathname.split("/").filter(Boolean);

    if (req.method === "POST" && parts.length === 1 && parts[0] === "plans") {
      const body = await readJson(req);
      const { orderId, amount, currency } = body;
      if (typeof orderId !== "string" || !orderId) throw new HttpError(400, "orderId is required");
      if (typeof currency !== "string" || !/^[A-Z]{3}$/.test(currency)) throw new HttpError(400, "currency must be a 3-letter code");
      if (!Number.isSafeInteger(amount) || (amount as number) < 400) {
        throw new HttpError(400, "amount must be an integer in minor units, at least 400");
      }
      return once(req, body, () => {
        const plan = createPlan(randomUUID(), orderId, amount as number, currency, today());
        plans.set(plan.id, plan);
        return [201, view(plan)];
      });
    }

    const plan = parts[0] === "plans" && parts[1] ? plans.get(parts[1]) : undefined;
    if (parts[0] === "plans" && parts[1] && !plan) throw new HttpError(404, "plan not found");

    if (req.method === "GET" && plan && parts.length === 2) return [200, view(plan)];

    if (req.method === "POST" && plan && parts.length === 5 && parts[2] === "installments" && parts[4] === "pay") {
      const index = Number(parts[3]);
      const body = await readJson(req);
      return once(req, body, () => {
        const inst = pay(plan, index, today());
        return [200, { installment: inst, outstanding: outstanding(plan) }];
      });
    }

    if (req.method === "POST" && plan && parts.length === 3 && parts[2] === "refunds") {
      const body = await readJson(req);
      if (!Number.isSafeInteger(body.amount)) throw new HttpError(400, "amount must be an integer in minor units");
      return once(req, body, () => [200, { ...refund(plan, body.amount as number), plan: view(plan) }]);
    }

    throw new HttpError(404, "not found");
  }

  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    let status = 500;
    let body: unknown = { error: "internal error" };
    try {
      [status, body] = await route(req);
    } catch (err) {
      if (err instanceof HttpError) [status, body] = [err.status, { error: err.message }];
      else if (err instanceof StateError) [status, body] = [409, { error: err.message }];
      else if (err instanceof RangeError) [status, body] = [400, { error: err.message }];
      else console.error(err);
    }
    const data = JSON.stringify(body);
    res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(data) });
    res.end(data);
  });

  return { server, plans, today };
}
