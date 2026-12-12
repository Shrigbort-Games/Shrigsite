// Local dev server: serves the site like Vercel (cleanUrls) and reloads open
// pages whenever a file changes. No dependencies.
//   node tools/dev-server.mjs [port]
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PORT = Number(process.argv[2] || 5173);
const TYPES = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".mjs": "text/javascript",
  ".css": "text/css", ".json": "application/json", ".png": "image/png", ".jpg": "image/jpeg",
  ".svg": "image/svg+xml", ".mp4": "video/mp4", ".ttf": "font/ttf", ".woff2": "font/woff2",
  ".wasm": "application/wasm", ".glsl": "text/plain",
};
const RELOAD = `<script>new EventSource("/__reload").onmessage=()=>location.reload()</script>`;
const clients = new Set();

let timer;
fs.watch(ROOT, { recursive: true }, (_e, file) => {
  if (!file || file.startsWith(".git") || file.includes("node_modules")) return;
  clearTimeout(timer);
  timer = setTimeout(() => { for (const c of clients) c.write("data: reload\n\n"); }, 80);
});

function resolve(urlPath) {
  const p = path.join(ROOT, decodeURIComponent(urlPath));
  if (!p.startsWith(ROOT)) return null;
  for (const c of [p, p + ".html", path.join(p, "index.html")]) {
    try { if (fs.statSync(c).isFile()) return c; } catch {}
  }
  return null;
}

http.createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  if (url.pathname === "/__reload") {
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
    res.write("\n");
    clients.add(res);
    req.on("close", () => clients.delete(res));
    return;
  }
  const file = resolve(url.pathname);
  if (!file) { res.writeHead(404); res.end("404"); return; }
  const type = TYPES[path.extname(file)] || "application/octet-stream";
  res.writeHead(200, { "Content-Type": type, "Cache-Control": "no-store" });
  if (type.startsWith("text/html")) {
    res.end(fs.readFileSync(file, "utf8").replace("</body>", RELOAD + "</body>"));
  } else {
    fs.createReadStream(file).pipe(res);
  }
}).listen(PORT, () => console.log(`http://localhost:${PORT}`));
