import type { ApplicationActivity } from "./schema";

const TEXT_EDIT_FIELDS = new Set(["company", "role", "jobUrl", "source", "location", "jobDescription", "resumeVersion", "notes", "compensation"]);
const EDIT_PAUSE_MS = 10_000;

export function canCombineTextEdits(previous: ApplicationActivity, next: ApplicationActivity): boolean {
  const elapsed = Date.parse(next.recordedAt) - Date.parse(previous.recordedAt);
  return previous.applicationId === next.applicationId
    && previous.source === "manual" && next.source === "manual"
    && !previous.sourceId && !next.sourceId
    && previous.summary === "Application updated" && next.summary === previous.summary
    && next.changes.length > 0 && next.changes.every((field) => TEXT_EDIT_FIELDS.has(field))
    && previous.changes.length === next.changes.length
    && previous.changes.every((field) => next.changes.includes(field))
    && elapsed >= 0
    && (previous.editSessionId || next.editSessionId
      ? Boolean(previous.editSessionId && previous.editSessionId === next.editSessionId)
      : elapsed <= EDIT_PAUSE_MS);
}

// Collapse older per-keystroke entries for display without deleting stored history.
export function groupActivityEvents(events: ApplicationActivity[]): ApplicationActivity[] {
  const grouped: ApplicationActivity[] = [];
  for (const event of [...events].sort((a, b) => a.recordedAt.localeCompare(b.recordedAt) || (a.id ?? 0) - (b.id ?? 0))) {
    const previous = grouped.at(-1);
    if (previous && canCombineTextEdits(previous, event)) grouped[grouped.length - 1] = event;
    else grouped.push(event);
  }
  return grouped.sort((a, b) => b.occurredAt.localeCompare(a.occurredAt));
}
