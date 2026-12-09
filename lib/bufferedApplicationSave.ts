import type { Application } from "./schema";

// Keystrokes stay in memory; persistence and cross-context notifications happen after idle/blur.
export function createBufferedApplicationSave(save: (patch: Partial<Application>, editSessionId?: string) => Promise<void>, onError: (error: unknown) => void, delay = 750) {
  type Batch = { patch: Partial<Application>; editSessionId?: string };
  let pending: Batch[] = [];
  let active: Batch[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running: Promise<void> | undefined;

  async function flush(): Promise<void> {
    clearTimeout(timer);
    timer = undefined;
    if (running) { await running; return flush(); }
    if (pending.length === 0) return;
    active = pending;
    pending = [];
    running = Promise.resolve().then(async () => {
      while (active.length) {
        const batch = active[0];
        await save(batch.patch, batch.editSessionId);
        active.shift();
      }
    }).catch((error) => { pending = [...active, ...pending]; throw error; })
      .finally(() => { active = []; running = undefined; });
    await running;
  }

  return {
    queue(patch: Partial<Application>, immediate = false, editSessionId?: string) {
      const last = pending.at(-1);
      if (last && last.editSessionId === editSessionId) last.patch = { ...last.patch, ...patch };
      else pending.push({ patch, editSessionId });
      clearTimeout(timer);
      if (immediate) void flush().catch(onError);
      else timer = setTimeout(() => { void flush().catch(onError); }, delay);
    },
    flush,
    overlay: () => Object.assign({}, ...active.map((batch) => batch.patch), ...pending.map((batch) => batch.patch)) as Partial<Application>
  };
}
