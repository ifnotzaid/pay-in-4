import { readdir, readFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { extname, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const DIST = fileURLToPath(new URL("../dist", import.meta.url));
const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".jpg": "image/jpeg",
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

export async function serveFile(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
  const path = pathOf(req);
  const name = path === "/" ? "/index.html" : path;
  const file = (await (files ??= load())).get(name);
  if (!file) return false;
  res.writeHead(200, {
    "content-type": TYPES[extname(name)] ?? "application/octet-stream",
    "content-length": file.length,
    "cache-control": name.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-cache",
    "content-security-policy": "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'",
    "x-content-type-options": "nosniff",
  });
  res.end(req.method === "HEAD" ? undefined : file);
  return true;
}
