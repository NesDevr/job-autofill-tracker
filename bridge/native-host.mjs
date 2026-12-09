import net from "node:net";
import { timingSafeEqual } from "node:crypto";
import { readConfig } from "./config.mjs";
import { encodeNative, nativeDecoder, lineDecoder } from "./protocol.mjs";
import { tools } from "./tools.mjs";

let config;
try { config = readConfig(); } catch { process.stderr.write("JobTracker bridge configuration unavailable. See the optional Codex MCP setup in README.md.\n"); process.exit(1); }
if (process.argv[2] !== `chrome-extension://${config.extensionId}/`) process.exit(1);
const methods = new Set(tools.map((tool) => tool.name));
const waiting = new Map();
const clients = new Set();
let sequence = 0;
const sendNative = (value) => process.stdout.write(encodeNative(value));
const reply = (socket, value) => { if (!socket.destroyed) socket.write(`${JSON.stringify(value)}\n`); };
const server = net.createServer((socket) => {
  clients.add(socket);
  socket.setEncoding("utf8");
  let authenticated = false;
  const authTimer = setTimeout(() => socket.destroy(), 5000);
  socket.on("close", () => { clients.delete(socket); clearTimeout(authTimer); for (const [id, entry] of waiting) if (entry.socket === socket) { clearTimeout(entry.timer); waiting.delete(id); } });
  socket.on("error", () => socket.destroy());
  const decode = lineDecoder((message) => {
    if (!authenticated) {
      if (typeof message.token !== "string" || message.token.length !== config.token.length || !timingSafeEqual(Buffer.from(message.token), Buffer.from(config.token))) { socket.destroy(); return; }
      authenticated = true; clearTimeout(authTimer);
      reply(socket, { ready: true }); return;
    }
    if (typeof message.id !== "string" || !methods.has(message.method) || waiting.size >= 100) { socket.destroy(); return; }
    const id = String(++sequence);
    const timer = setTimeout(() => {
      waiting.delete(id);
      reply(socket, { id: message.id, error: "Extension request timed out; fetch state before retrying a write." });
    }, 30_000);
    waiting.set(id, { socket, clientId: message.id, timer });
    try { sendNative({ id, method: message.method, params: message.params }); }
    catch { clearTimeout(timer); waiting.delete(id); reply(socket, { id: message.id, error: "Request exceeds bridge message limit." }); }
  });
  socket.on("data", (chunk) => { try { decode(chunk); } catch { socket.destroy(); } });
});
const decode = nativeDecoder((message) => {
  const entry = waiting.get(message.id);
  if (!entry) return;
  waiting.delete(message.id); clearTimeout(entry.timer);
  reply(entry.socket, { ...message, id: entry.clientId });
});
process.stdin.on("data", (chunk) => { try { decode(chunk); } catch { process.exit(1); } });
process.stdin.on("end", () => { for (const socket of clients) socket.destroy(); server.close(); });
server.on("error", () => { process.stderr.write("JobTracker socket or pipe unavailable; another browser profile may be connected.\n"); process.exit(1); });
server.listen(config.endpoint, () => sendNative({ ready: true }));
