import { readFile } from "node:fs/promises";
import pg from "pg";

// Read DATE as "YYYY-MM-DD" (not a local-time Date) and BIGINT as a number.
pg.types.setTypeParser(pg.types.builtins.DATE, (v) => v);
pg.types.setTypeParser(pg.types.builtins.INT8, (v) => {
  const n = Number(v);
  if (!Number.isSafeInteger(n)) throw new RangeError(`${v} is too large`);
  return n;
});

export type Pool = pg.Pool;
export type Client = pg.PoolClient;
export type Queryable = Pool | Client;

export function connect(connectionString: string): Pool {
  const pool = new pg.Pool({ connectionString, max: 20 });
  pool.on("error", (err) => console.error("idle database connection failed:", err.message));
  return pool;
}

export async function transaction<T>(pool: Pool, work: (db: Client) => Promise<T>): Promise<T> {
  const db = await pool.connect();
  let broken = false;
  try {
    await db.query("begin");
    const result = await work(db);
    await db.query("commit");
    return result;
  } catch (err) {
    await db.query("rollback").catch(() => { broken = true; });
    throw err;
  } finally {
    db.release(broken);
  }
}

export async function migrate(pool: Pool): Promise<void> {
  const sql = await readFile(new URL("./schema.sql", import.meta.url), "utf8");
  await transaction(pool, async (db) => {
    await db.query("select pg_advisory_xact_lock(4)");   // two servers starting together take turns
    await db.query(sql);
  });
}
