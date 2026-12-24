import { readdir, readFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { extname, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const DIST = fileURLToPath(new URL("../dist", import.meta.url));
const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".jpg": "image/jpeg", ".mp4": "video/mp4",
};

// Read once and kept in memory. Only files found here can be served, so "../" tricks go nowhere.
async function load(): Promise<Map<string, Buffer>> {
  const files = new Map<string, Buffer>();
  const found = await readdir(DIST, { recursive: true, withFileTypes: true }).catch(() => []);
  for (const f of found) {
    if (!f.isFile()) continue;
    const path = `${f.parentPath}${sep}${f.name}`;
    files.set("/" + relative(DIST, path).split(sep).join("/"), await readFile(path));
  }
  return files;
}
let files: Promise<Map<string, Buffer>> | undefined;

export const pathOf = (req: IncomingMessage) => (req.url ?? "/").split("?")[0];

// Safari only plays a video if it can ask for it in parts: "bytes=0-1", "bytes=500-" or "bytes=-500".
// Returns null when the whole file should be sent, and "bad" when the part is outside the file.
export function partOf(range: string | undefined, size: number): { start: number; end: number } | "bad" | null {
  const [, from, to] = /^bytes=(\d*)-(\d*)$/.exec(range ?? "") ?? [];
  if (!from && !to) return null;
  if (from && to && Number(to) < Number(from)) return null;
  const start = from ? Number(from) : Math.max(0, size - Number(to));
  const end = from && to ? Math.min(Number(to), size - 1) : size - 1;
  return start > end ? "bad" : { start, end };
}

export async function serveFile(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
  const path = pathOf(req);
  const name = path === "/" ? "/index.html" : path;
  const file = (await (files ??= load())).get(name);
  if (!file) return false;
  const part = req.method === "GET" ? partOf(req.headers.range, file.length) : null;
  if (part === "bad") {
    res.writeHead(416, { "content-range": `bytes */${file.length}` }).end();
    return true;
  }
  const body = part ? file.subarray(part.start, part.end + 1) : file;
  res.writeHead(part ? 206 : 200, {
    "content-type": TYPES[extname(name)] ?? "application/octet-stream",
    "content-length": body.length,
    "accept-ranges": "bytes",
    ...(part ? { "content-range": `bytes ${part.start}-${part.end}/${file.length}` } : {}),
    "cache-control": name.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-cache",
    "content-security-policy": "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'",
    "x-content-type-options": "nosniff",
  });
  res.end(req.method === "HEAD" ? undefined : body);
  return true;
}
