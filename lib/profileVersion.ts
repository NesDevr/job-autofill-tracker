// Stable fingerprints detect edits made by every writer, including legacy UI code.
export function snapshot(value: unknown): string {
  return JSON.stringify(value, (_key, item) => item && typeof item === "object" && !Array.isArray(item)
    ? Object.fromEntries(Object.keys(item).sort().map((key) => [key, item[key]])) : item);
}

export async function versionOf(value: unknown): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(snapshot(value)));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function requireVersion(value: unknown): asserts value is string {
  if (typeof value !== "string" || !/^[a-f0-9]{64}$/.test(value)) throw new Error("A valid expectedVersion is required. Fetch application_profile again.");
}

// Call only from extension-origin pages/workers. Content scripts route saves
// through the background worker because page-origin Web Locks are separate.
export function withProfileLock<T>(work: () => Promise<T>): Promise<T> {
  return navigator.locks.request("jobtracker-profile", work);
}
