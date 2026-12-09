import { handleAgentTool } from "./agentApi";

export function startAgentConnection() {
  let port: chrome.runtime.Port | undefined;
  let connecting = false;
  let generation = 0;
  const status = (state: string) => chrome.storage.local.set({ agentConnectionStatus: { state, updatedAt: new Date().toISOString() } });
  const connect = async () => {
    const current = ++generation;
    const { agentConnectionEnabled } = await chrome.storage.local.get("agentConnectionEnabled");
    if (current !== generation) return;
    if (!agentConnectionEnabled) {
      port?.disconnect(); port = undefined;
      await status("Disabled");
      return;
    }
    if (port || connecting) return;
    connecting = true;
    try {
      const native = chrome.runtime.connectNative("com.jobtracker.agent");
      port = native;
      native.onDisconnect.addListener(() => {
        void chrome.runtime.lastError;
        if (port === native) port = undefined;
        void status("Disconnected — check local bridge installation");
      });
      native.onMessage.addListener((message: unknown) => {
        void (async () => {
          if (!message || typeof message !== "object") return;
          const request = message as { id?: string; method?: string; params?: unknown; ready?: boolean };
          if (request.ready) { await status("Connected"); return; }
          if (typeof request.id !== "string" || typeof request.method !== "string") return;
          const { agentConnectionEnabled: enabled } = await chrome.storage.local.get("agentConnectionEnabled");
          if (!enabled || port !== native) return;
          try {
            const result = await handleAgentTool(request.method, request.params);
            const response = { id: request.id, result };
            if (new TextEncoder().encode(JSON.stringify(response)).byteLength > 900_000) throw new Error("Response too large. Use pagination or attachment chunks.");
            native.postMessage(response);
          } catch (error) {
            native.postMessage({ id: request.id, error: error instanceof Error ? error.message : "JobTracker operation failed." });
          }
        })();
      });
      await status("Connecting");
    } catch { await status("Disconnected — check local bridge installation"); }
    finally { connecting = false; }
  };
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes.agentConnectionEnabled) void connect();
  });
  chrome.alarms.create("agentReconnect", { periodInMinutes: 1 });
  chrome.alarms.onAlarm.addListener((alarm) => { if (alarm.name === "agentReconnect") void connect(); });
  void connect();
}
