import type { IncomingMessage } from "node:http";

// Counts POST requests in memory, per address and in total, and starts again every minute.
export class RateLimit {
  private counts = new Map<string, number>();
  private total = 0;
  private resetAt = 0;
  private perAddress: number;
  private overall: number;
  constructor(perAddress = 120, overall = 600) { this.perAddress = perAddress; this.overall = overall; }

  allow(req: IncomingMessage, now = Date.now()): boolean {
    if (now >= this.resetAt) {
      this.counts.clear();
      this.total = 0;
      this.resetAt = now + 60_000;
    }
    // Behind a proxy every request comes from the proxy, so the host tells us which header to trust.
    const header = process.env.CLIENT_IP_HEADER;
    const address = String((header && req.headers[header]) || req.socket.remoteAddress);
    const count = (this.counts.get(address) ?? 0) + 1;
    if (count > this.perAddress || this.total >= this.overall) return false;
    this.counts.set(address, count);
    this.total++;
    return true;
  }
}
