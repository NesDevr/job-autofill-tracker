import net from "node:net";
import { pathToFileURL } from "node:url";
import { readConfig } from "./config.mjs";
import { tools } from "./tools.mjs";
import { lineDecoder } from "./protocol.mjs";

export function callBridge(method, params) {
  return new Promise((resolve, reject) => {
    let config;
    try { config = readConfig(); } catch { reject(new Error("Local bridge configuration unavailable. See the optional Codex MCP setup in README.md.")); return; }
    const socket = net.createConnection(config.endpoint);
    const timer = setTimeout(() => finish(new Error("JobTracker timed out. Fetch state before retrying any write.")), 35_000);
    function finish(error, value) { clearTimeout(timer); socket.destroy(); if (error) reject(error); else resolve(value); }
    socket.setEncoding("utf8");
    socket.on("connect", () => socket.write(`${JSON.stringify({ token: config.token })}\n`));
    socket.on("error", () => finish(new Error("JobTracker disconnected. Keep Chrome open and enable Agent connection in Settings.")));
    socket.on("end", () => finish(new Error("JobTracker disconnected during the request. Fetch state before retrying.")));
    const decode = lineDecoder((message) => {
      if (message.ready) socket.write(`${JSON.stringify({ id: "1", method, params })}\n`);
      else if (message.id === "1") finish(message.error ? new Error(message.error) : undefined, message.result);
    });
    socket.on("data", (chunk) => { try { decode(chunk); } catch { finish(new Error("Invalid bridge response.")); } });
  });
}

export async function handleMcp(request, invoke = callBridge) {
  if (request.id === undefined) return;
  const reply = (result) => ({ jsonrpc: "2.0", id: request.id, result });
  if (request.method === "initialize") return reply({ protocolVersion: ["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25"].includes(request.params?.protocolVersion) ? request.params.protocolVersion : "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "jobtracker", version: "1.0.0" }, instructions: "JobTracker is private local application data. Never log personal content. No job-search or applying workflow starts merely by connecting. Follow the user's current authorization." });
  if (request.method === "ping") return reply({});
  if (request.method === "tools/list") return reply({ tools });
  if (request.method === "tools/call") {
    const name = request.params?.name;
    if (!tools.some((tool) => tool.name === name)) return { jsonrpc: "2.0", id: request.id, error: { code: -32602, message: "Unknown tool." } };
    try { return reply({ content: [{ type: "text", text: JSON.stringify(await invoke(name, request.params.arguments ?? {})) }] }); }
    catch (error) { return reply({ isError: true, content: [{ type: "text", text: error.message }] }); }
  }
  return { jsonrpc: "2.0", id: request.id, error: { code: -32601, message: "Method not found." } };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.stdin.setEncoding("utf8");
  const decode = lineDecoder((request) => { void handleMcp(request).then((response) => { if (response) process.stdout.write(`${JSON.stringify(response)}\n`); }); });
  process.stdin.on("data", (chunk) => { try { decode(chunk); } catch { process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Invalid JSON message." } })}\n`); } });
}
