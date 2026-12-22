import { removeOldVisitors } from "./cleanup.ts";
import { connect, migrate } from "./db.ts";
import { createApp } from "./server.ts";

const port = Number(process.env.PORT ?? 3000);
// The default is the local Docker database from compose.yaml.
const pool = connect(process.env.DATABASE_URL ?? "postgres://postgres:local-demo-only@127.0.0.1:5433/pay_in_4");
await migrate(pool);
const { server, payments } = await createApp({ pool });

// Look for payments the bank never answered, or that a crash left half done.
let working: Promise<unknown> = Promise.resolve();
let stopping = false;
const timer = setInterval(() => {
  working = working.then(async () => { if (!stopping) await payments.recover(); }).catch((err) => console.error("recovery failed:", err.message));
}, 1000);

// Demo data is kept for a week. Free hosts restart often, so clean at startup too.
const clean = () => removeOldVisitors(pool).catch((err) => console.error("cleanup failed:", err.message));
void clean();
const cleaner = setInterval(clean, 3_600_000);

server.listen(port, () => console.log(`pay-in-4 listening on http://localhost:${port}`));

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, () => {
    stopping = true;
    clearInterval(timer);
    clearInterval(cleaner);
    server.close(async () => { await working; await pool.end(); process.exit(0); });
    server.closeIdleConnections();
  });
}
