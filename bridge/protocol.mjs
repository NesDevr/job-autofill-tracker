export const MAX_MESSAGE = 900_000;

// Chrome native messaging uses binary length-prefixed JSON, not MCP JSON lines.
export function encodeNative(value) {
  const body = Buffer.from(JSON.stringify(value), "utf8");
  if (body.length > MAX_MESSAGE) throw new Error("Response too large. Narrow the search or request attachment chunks.");
  const header = Buffer.alloc(4);
  header.writeUInt32LE(body.length);
  return Buffer.concat([header, body]);
}
export function nativeDecoder(onMessage) {
  let pending = Buffer.alloc(0);
  return (chunk) => {
    pending = Buffer.concat([pending, chunk]);
    while (pending.length >= 4) {
      const length = pending.readUInt32LE(0);
      if (length > MAX_MESSAGE) throw new Error("Native message too large.");
      if (pending.length < length + 4) return;
      const body = pending.subarray(4, length + 4);
      pending = pending.subarray(length + 4);
      onMessage(JSON.parse(body.toString("utf8")));
    }
  };
}
export function lineDecoder(onMessage) {
  let pending = "";
  return (chunk) => {
    pending += chunk;
    if (Buffer.byteLength(pending) > MAX_MESSAGE) { pending = ""; throw new Error("Message too large."); }
    let end;
    while ((end = pending.indexOf("\n")) !== -1) {
      const line = pending.slice(0, end); pending = pending.slice(end + 1);
      if (line.trim()) onMessage(JSON.parse(line));
    }
  };
}
