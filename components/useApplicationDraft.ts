import { useEffect, useRef, useState } from "react";
import type { Application } from "../lib/schema";
import { createBufferedApplicationSave } from "../lib/bufferedApplicationSave";

export function useApplicationDraft(saved: Application, persist: (patch: Partial<Application>, editSessionId?: string) => Promise<void>) {
  const [draft, setDraft] = useState(saved);
  const [error, setError] = useState("");
  const persistRef = useRef(persist);
  const sessionRef = useRef<{ fields: string; id: string } | null>(null);
  persistRef.current = persist;
  const bufferRef = useRef<ReturnType<typeof createBufferedApplicationSave> | null>(null);
  if (!bufferRef.current) bufferRef.current = createBufferedApplicationSave(async (patch, editSessionId) => {
    await persistRef.current(patch, editSessionId);
    setError("");
  }, (failure) => setError(failure instanceof Error ? failure.message : "Could not save changes."));
  const buffer = bufferRef.current;

  useEffect(() => { setDraft({ ...saved, ...buffer.overlay() }); }, [saved, buffer]);
  useEffect(() => {
    const flush = () => { void buffer.flush().catch((failure) => setError(failure instanceof Error ? failure.message : "Could not save changes.")); };
    window.addEventListener("pagehide", flush);
    return () => { window.removeEventListener("pagehide", flush); flush(); };
  }, [buffer]);

  return {
    draft, error,
    update(patch: Partial<Application>) {
      setDraft((current) => ({ ...current, ...patch }));
      const immediate = "status" in patch || "interviewRound" in patch || "workMode" in patch || "nextActionDate" in patch || "dateApplied" in patch || "upwork" in patch || "outreach" in patch;
      const fields = Object.keys(patch).sort().join(",");
      if (immediate) sessionRef.current = null;
      else if (!sessionRef.current || sessionRef.current.fields !== fields) sessionRef.current = { fields, id: crypto.randomUUID() };
      buffer.queue(patch, immediate, sessionRef.current?.id);
    },
    flush: () => {
      sessionRef.current = null;
      return buffer.flush().catch((failure) => { setError(failure instanceof Error ? failure.message : "Could not save changes."); throw failure; });
    }
  };
}
