import { db } from "./db";
import { validateApplication } from "./backup";
import { canonicalJobUrl } from "./jobs";
import { bumpApplicationsRev, getSettings } from "./storage";
import { normalizeBoardStatuses, type Application, type ApplicationActivity } from "./schema";
import { canCombineTextEdits } from "./activity";

export type MutationContext = {
  operationId?: string;
  expectedRevision?: number;
  source?: ApplicationActivity["source"];
  sourceId?: string;
  sourceUrl?: string;
  occurredAt?: string;
  summary?: string;
  deferSignal?: boolean;
  editSessionId?: string;
  allowDuplicatePosting?: boolean;
};

export class DuplicatePostingError extends Error {
  constructor(readonly existing: Pick<Application, "company" | "role">) {
    super("Posting already tracked; fetch and update it instead.");
  }
}

export async function signalApplications(status?: Application["status"]) {
  // The committed IndexedDB operation must not appear to fail if the UI signal fails.
  try {
    if (status) {
      const { settings } = await chrome.storage.local.get("settings");
      const visible = normalizeBoardStatuses(settings?.visibleBoardStatuses ?? ["Applied", "Interview", "Rejected"]);
      if (!visible.includes(status)) await chrome.storage.local.set({ settings: { ...settings, visibleBoardStatuses: [...visible, status] } });
    }
    await bumpApplicationsRev();
  } catch { /* A reload still reads the committed records. */ }
}

export async function mutateApplication(id: number | undefined, patch: Partial<Application>, context: MutationContext = {}) {
  const recordedAt = new Date().toISOString();
  const occurredAt = context.occurredAt ?? recordedAt;
  if (!Number.isFinite(Date.parse(occurredAt))) throw new Error("Invalid event date.");
  const operationId = context.operationId ?? crypto.randomUUID();
  const source = context.source ?? "manual";
  const sourceKey = context.sourceId ? `${source}:${context.sourceId}` : undefined;
  // Resolve outside IndexedDB's transaction lifetime. Existing records keep their version.
  const defaultResumeVersion = id === undefined ? (await getSettings()).resumeVersions.at(-1) : undefined;
  const result = await db.transaction("rw", [db.applications, db.activities], async () => {
    const duplicate = await db.activities.where("operationId").equals(operationId).first()
      ?? (sourceKey ? await db.activities.where("sourceKey").equals(sourceKey).first() : undefined);
    if (duplicate) {
      if (id !== undefined && duplicate.applicationId !== id) throw new Error("Operation or source belongs to another application.");
      return { application: (await db.applications.get(duplicate.applicationId))!, duplicate: true };
    }
    const previous = id === undefined ? undefined : await db.applications.get(id);
    if (id !== undefined && !previous) throw new Error("Application not found.");
    if (context.expectedRevision !== undefined && context.expectedRevision !== (previous?.revision ?? 0)) throw new Error("Revision conflict: fetch the application again.");
    // Compare each field separately: editing notes today must not suppress yesterday's interview outcome.
    const fieldUpdatedAt = { ...previous?.fieldUpdatedAt };
    const accepted = Object.fromEntries(Object.entries(patch).filter(([key]) => {
      const changedAt = previous?.fieldUpdatedAt ? fieldUpdatedAt[key] : previous?.lastEventAt;
      return source === "manual" || !changedAt || Date.parse(occurredAt) >= Date.parse(changedAt);
    }));
    for (const key of Object.keys(accepted)) fieldUpdatedAt[key] = occurredAt;
    const lastEventAt = previous?.lastEventAt && Date.parse(previous.lastEventAt) > Date.parse(occurredAt) ? previous.lastEventAt : occurredAt;
    const next = { interviewRound: 0, ...(id === undefined ? { resumeVersion: defaultResumeVersion } : {}), ...previous, ...accepted, revision: (previous?.revision ?? 0) + 1, lastEventAt, fieldUpdatedAt } as Application;
    delete next.id;
    validateApplication(next as unknown as Record<string, unknown>);
    if (!previous && next.jobUrl && !context.allowDuplicatePosting) {
      const canonical = canonicalJobUrl(next.jobUrl);
      const existing = (await db.applications.toArray()).find((row) => canonicalJobUrl(row.jobUrl) === canonical);
      if (existing) throw new DuplicatePostingError({ company: existing.company, role: existing.role });
    }
    const changes = Object.keys(accepted).filter((key) => key !== "id" && JSON.stringify(previous?.[key as keyof Application]) !== JSON.stringify(next[key as keyof Application]));
    const automaticManualEdit = source === "manual" && !context.operationId && !context.sourceId && !context.summary;
    if (previous && automaticManualEdit && changes.length === 0) return { application: previous, duplicate: true };
    const applicationId = (id ?? await db.applications.add(next))!;
    if (id !== undefined) await db.applications.put({ ...next, id });
    const activity: ApplicationActivity = { applicationId, operationId, sourceKey, source, sourceId: context.sourceId, sourceUrl: context.sourceUrl, editSessionId: automaticManualEdit ? context.editSessionId : undefined,
      occurredAt, recordedAt, summary: context.summary ?? (previous ? "Application updated" : "Application created"), changes };
    const latest = automaticManualEdit && previous ? await db.activities.where("applicationId").equals(applicationId).reverse().first() : undefined;
    if (latest && canCombineTextEdits(latest, activity)) {
      await db.activities.update(latest.id!, { occurredAt, recordedAt });
    } else await db.activities.add(activity);
    return { application: { ...next, id: applicationId }, duplicate: false };
  });
  if (!result.duplicate && !context.deferSignal) await signalApplications(result.application.status);
  return result;
}

export async function addApplication(application: Application, options?: Pick<MutationContext, "allowDuplicatePosting">) {
  return (await mutateApplication(undefined, application, options)).application.id!;
}

export async function updateApplication(id: number, patch: Partial<Application>, editSessionId?: string) {
  return mutateApplication(id, patch, { editSessionId });
}

export async function deleteApplication(id: number) {
  await db.transaction("rw", [db.applications, db.activities, db.attempts], async () => {
    await db.activities.where("applicationId").equals(id).delete();
    await db.attempts.where("applicationId").equals(id).delete();
    await db.applications.delete(id);
  });
  await signalApplications();
}
