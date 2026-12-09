import type { ExtensionMessage } from "./schema";

export async function sendMessageToTabWithInjection(tabId: number, request: ExtensionMessage): Promise<unknown> {
  try {
    return await chrome.tabs.sendMessage(tabId, request);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    if (!detail.includes("Receiving end does not exist")) throw error;
  }
  await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, files: ["content-scripts/content.js"] });
  await new Promise((resolve) => setTimeout(resolve, 150));
  return chrome.tabs.sendMessage(tabId, request);
}

export async function sendAutofillToTab(tabId: number, expectedUrl?: string): Promise<unknown> {
  const response = await sendMessageToTabWithInjection(tabId, { kind: "AUTOFILL_CURRENT_FORM", ...(expectedUrl ? { expectedUrl } : {}) });
  return response ?? { ok: false, error: "The page did not respond to autofill. Reload the application page and try again." };
}

export async function autofillAgentTab(tabId: unknown, expectedUrl: unknown): Promise<unknown> {
  if (!Number.isSafeInteger(tabId) || (tabId as number) < 1) throw new Error("Invalid tab ID.");
  if (typeof expectedUrl !== "string" || expectedUrl.length > 8000) throw new Error("Expected an HTTPS application URL.");
  const url = new URL(expectedUrl);
  if (url.protocol !== "https:" || url.username || url.password) throw new Error("Expected an HTTPS application URL.");
  const tab = await chrome.tabs.get(tabId as number);
  if (tab.url !== url.href || (tab.pendingUrl && tab.pendingUrl !== url.href)) throw new Error("Tab URL changed. Inspect the application tab before autofilling.");
  return sendAutofillToTab(tabId as number, url.href);
}
