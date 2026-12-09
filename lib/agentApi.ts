import { db } from "./db";
import { mutateApplication, signalApplications, type MutationContext } from "./applications";
import { canonicalCompanyName, canonicalJobUrl, companyNameMatches, isConfidentialCompanyName, isFollowUpDue, isJobDetailUrl, localTodayISO } from "./jobs";
import { getProfile, getSettings } from "./storage";
import { SAVED_SEARCHES } from "./savedSearches";
import type { Application, ApplicationAttempt } from "./schema";
import { autofillAgentTab } from "./tabAutofill";
import { versionOf } from "./profileVersion";
import { updateProfile, updateSavedAnswer, updateResumeAttachment } from "./profileEdits";

function object(value: unknown): Record<string, any> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Expected an object.");
  return value as Record<string, any>;
}
function text(value: unknown, name: string, max = 100_000): string {
  if (typeof value !== "string" || !value.trim() || value.length > max) throw new Error(`Invalid ${name}.`);
  return value;
}
function number(value: unknown): number {
  if (!Number.isSafeInteger(value) || (value as number) < 1) throw new Error("Invalid application ID.");
  return value as number;
}
function page(args: Record<string, any>) {
  const offset = args.offset ?? 0;
  const limit = args.limit ?? 50;
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new Error("Invalid pagination.");
  return { offset, limit };
}
function context(args: Record<string, any>): MutationContext {
  const operationId = text(args.operationId, "operationId", 200);
  const source = args.source ?? "agent";
  if (!["agent", "gmail", "interview", "browser"].includes(source)) throw new Error("Invalid source.");
  if (args.sourceUrl && !/^https?:\/\//.test(text(args.sourceUrl, "sourceUrl", 4000))) throw new Error("Invalid source URL.");
  if (args.sourceId !== undefined) text(args.sourceId, "sourceId", 1000);
  if (["gmail", "interview"].includes(source) && !args.sourceId) throw new Error("Source ID is required for imported events.");
  if (args.expectedRevision !== undefined && (!Number.isSafeInteger(args.expectedRevision) || args.expectedRevision < 0)) throw new Error("Invalid revision.");
  return { operationId, source, sourceId: args.sourceId, sourceUrl: args.sourceUrl, expectedRevision: args.expectedRevision,
    occurredAt: args.occurredAt === undefined ? undefined : text(args.occurredAt, "occurredAt", 100), summary: text(args.summary, "summary", 4000) };
}
const writable = new Set(["company", "role", "jobUrl", "source", "dateApplied", "status", "interviewRound", "location", "workMode", "compensation", "jobDescription", "resumeVersion", "answersUsed", "notes", "nextActionDate"]);
function patch(value: unknown): Partial<Application> {
  const result = object(value);
  if (Object.keys(result).some((key) => !writable.has(key))) throw new Error("Unsupported application field.");
  return result;
}

export async function handleAgentTool(name: string, input: unknown): Promise<unknown> {
  const args = object(input ?? {});
  if ((await getSettings()).demoMode) throw new Error("Agent access is disabled in demo mode.");
  if (name === "autofill_tab") return autofillAgentTab(args.tabId, args.expectedUrl);
  if (name === "update_profile") return updateProfile(args);
  if (name === "update_saved_answer") return updateSavedAnswer(args);
  if (name === "update_resume_attachment") return updateResumeAttachment(args);
  if (name === "search_applications" || name === "due_followups") {
    const rows = await db.applications.toArray();
    const query = String(args.query ?? "").toLowerCase();
    const { offset, limit } = page(args);
    const matched = rows.filter((row) => name === "due_followups" ? isFollowUpDue(row, localTodayISO())
      : `${row.company} ${row.role} ${row.status}`.toLowerCase().includes(query));
    return { applications: matched.slice(offset, offset + limit).map(({ id, revision, company, role, status, interviewRound, jobUrl, source, nextActionDate }) => ({ id, revision: revision ?? 0, company, role, status, interviewRound, jobUrl, source, nextActionDate })), total: matched.length, nextOffset: offset + limit < matched.length ? offset + limit : null };
  }
  if (name === "get_application") {
    const id = number(args.id);
    const application = await db.applications.get(id);
    if (!application) throw new Error("Application not found.");
    const { offset, limit } = page(args);
    const activities = await db.activities.where("applicationId").equals(id).sortBy("occurredAt");
    return { application: { ...application, revision: application.revision ?? 0 }, activities: activities.slice(offset, offset + limit), nextOffset: offset + limit < activities.length ? offset + limit : null, attempts: await db.attempts.where("applicationId").equals(id).toArray() };
  }
  if (name === "search_context") {
    const settings = await getSettings();
    const applications = await db.applications.toArray();
    const submitted = await db.attempts.where("state").equals("submitted").toArray();
    const submittedIds = new Set(submitted.map((row) => row.applicationId));
    const pendingIds = new Set((await db.attempts.toArray()).filter((row) => ["started", "uncertain"].includes(row.state)).map((row) => row.applicationId));
    const identifiedEmployers = applications.filter((row) => !isConfidentialCompanyName(row.company));
    const applied = identifiedEmployers.filter((row) => !row.upwork && !row.outreach && (row.status !== "Saved" || row.submittedAt || submittedIds.has(row.id!)));
    const { offset, limit } = page(args);
    return { searches: [...SAVED_SEARCHES.filter((row) => !settings.hiddenPresetSearches.includes(row.id)), ...settings.customSearches],
      ignoredCompanies: settings.ignoredCompanies.filter((company) => !isConfidentialCompanyName(company)),
      appliedCompanies: [...new Set(applied.map((row) => canonicalCompanyName(row.company)))],
      pendingCompanies: [...new Set(identifiedEmployers.filter((row) => pendingIds.has(row.id!)).map((row) => canonicalCompanyName(row.company)))],
      applications: applications.slice(offset, offset + limit).map(({ id, company, role, jobUrl, status, jobDescription, workMode, location, compensation, revision }) => ({ id, company, role, jobUrl, status, jobDescription: jobDescription?.slice(0, 4000), workMode, location, compensation, revision: revision ?? 0 })),
      total: applications.length, nextOffset: offset + limit < applications.length ? offset + limit : null,
      workflow: await db.workflow.toArray() };
  }
  if (name === "application_profile") {
    const fullProfile = await getProfile();
    const { resumeFile, coverLetterFile, ...profile } = fullProfile;
    const answers = await Promise.all((await db.answerMemory.toArray()).map(async (answer) => ({ ...answer, version: await versionOf(answer) })));
    return { profile, version: await versionOf(fullProfile), answers, attachments: { resume: resumeFile ? { name: resumeFile.name, type: resumeFile.type } : null, coverLetter: coverLetterFile ? { name: coverLetterFile.name, type: coverLetterFile.type } : null } };
  }
  if (name === "application_attachment") {
    if (!["resume", "coverLetter"].includes(args.kind)) throw new Error("Choose resume or coverLetter.");
    const profile = await getProfile();
    const file = args.kind === "resume" ? profile.resumeFile : profile.coverLetterFile;
    if (!file) throw new Error("No saved attachment.");
    // Small chunks remain below Chrome native messaging's 1 MB response limit.
    const offset = args.offset ?? 0;
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > file.dataUrl.length) throw new Error("Invalid attachment offset.");
    return { name: file.name, type: file.type, chunk: file.dataUrl.slice(offset, offset + 200_000), offset, total: file.dataUrl.length };
  }
  if (name === "remove_note_edit_events") {
    const id = number(args.id);
    if (!Number.isSafeInteger(args.expectedRevision) || args.expectedRevision < 0) throw new Error("expectedRevision is required.");
    if (!Array.isArray(args.eventIds) || args.eventIds.length < 1 || args.eventIds.length > 100) throw new Error("Choose between 1 and 100 event IDs.");
    const eventIds = [...new Set<number>(args.eventIds.map(number))];
    const result = await db.transaction("rw", [db.applications, db.activities], async () => {
      const application = await db.applications.get(id);
      if (!application) throw new Error("Application not found.");
      if ((application.revision ?? 0) !== args.expectedRevision) throw new Error("Revision conflict: fetch the application again.");
      const events = await db.activities.bulkGet(eventIds);
      if (events.some((event) => !event || event.applicationId !== id || event.source !== "manual" || event.sourceId || event.summary !== "Application updated" || event.changes.length !== 1 || event.changes[0] !== "notes")) {
        throw new Error("Only the selected application's manual notes-edit events can be removed.");
      }
      await db.activities.bulkDelete(eventIds);
      const revision = (application.revision ?? 0) + 1;
      await db.applications.update(id, { revision });
      return { deleted: eventIds.length, revision };
    });
    await signalApplications();
    return result;
  }
  if (name === "create_application" || name === "update_application" || name === "append_activity") {
    const ctx = context(args);
    const id = name === "create_application" ? undefined : number(args.id);
    if (id !== undefined && ctx.expectedRevision === undefined) throw new Error("expectedRevision is required.");
    const changes = name === "append_activity" ? {} : patch(args.application ?? args.patch);
    if (ctx.source === "browser" && changes.status && changes.status !== "Saved") throw new Error("Use application_attempt to confirm browser submissions.");
    if (id === undefined) return mutateApplication(undefined, { company: "", role: "", jobUrl: "", source: "Agent", dateApplied: new Date().toISOString(), status: "Saved", answersUsed: [], notes: "", ...changes }, ctx);
    return mutateApplication(id, changes, ctx);
  }
  if (name === "application_attempt") {
    const id = number(args.id);
    const ctx = context({ ...args, source: "browser" });
    if (ctx.expectedRevision === undefined) throw new Error("expectedRevision is required.");
    if (!["started", "incomplete", "uncertain", "submitted"].includes(args.state)) throw new Error("Invalid attempt state.");
    if (args.state === "submitted") text(args.confirmation, "submission confirmation", 4000);
    const settings = await getSettings();
    const result = await db.transaction("rw", [db.applications, db.attempts, db.activities], async () => {
      const app = await db.applications.get(id);
      if (!app) throw new Error("Application not found.");
      const attempts = await db.attempts.where("applicationId").equals(id).toArray();
      const existing = attempts.find((row) => row.operationId === args.attemptId);
      const priorOperation = await db.activities.where("operationId").equals(ctx.operationId!).first();
      if (priorOperation) {
        if (priorOperation.applicationId !== id || existing?.state !== args.state) throw new Error("Operation ID already used for a different transition.");
        return { application: app, duplicate: true };
      }
      if (args.state === "started") {
        if (!app.company.trim() || settings.ignoredCompanies.some((company) => companyNameMatches(company, app.company))) throw new Error("Missing or ignored company.");
        const rows = await db.applications.toArray();
        const blockedIds = new Set((await db.attempts.toArray()).filter((row) => ["started", "uncertain", "submitted"].includes(row.state)).map((row) => row.applicationId));
        const confidential = isConfidentialCompanyName(app.company);
        const company = canonicalCompanyName(app.company);
        const posting = isJobDetailUrl(app.jobUrl) ? canonicalJobUrl(app.jobUrl) : undefined;
        const hasBlockedMatch = rows.some((row) => {
          if (row.id === id || row.upwork || row.outreach) return false;
          if (row.status === "Saved" && !row.submittedAt && !blockedIds.has(row.id!)) return false;
          if (confidential || isConfidentialCompanyName(row.company)) {
            return posting !== undefined && isJobDetailUrl(row.jobUrl) && canonicalJobUrl(row.jobUrl) === posting;
          }
          return canonicalCompanyName(row.company) === company;
        });
        if (blockedIds.has(id) || app.status !== "Saved" || app.submittedAt || hasBlockedMatch) throw new Error("Application or company already applied, pending, or uncertain.");
      } else if (!existing) throw new Error("Start an attempt before recording its outcome.");
      if (existing?.state === "submitted") throw new Error("A submitted attempt cannot be changed.");
      const attempt: ApplicationAttempt = { id: existing?.id, applicationId: id, operationId: text(args.attemptId, "attemptId", 200), state: args.state, updatedAt: new Date().toISOString(), ...(args.confirmation ? { confirmation: args.confirmation } : {}) };
      if (existing) await db.attempts.put(attempt); else await db.attempts.add(attempt);
      const changes = args.state === "submitted" ? { status: "Applied" as const, submittedAt: attempt.updatedAt, dateApplied: attempt.updatedAt } : {};
      // A caller cannot downgrade an uncertain result into a new retry; reconciliation uses the same attempt.
      return mutateApplication(id, changes, { ...ctx, occurredAt: attempt.updatedAt, deferSignal: true });
    });
    await signalApplications(result.application.status);
    return result;
  }
  if (name === "workflow_state") {
    if (!["sync:gmail", "sync:interview"].includes(args.key)) throw new Error("Unsupported workflow key.");
    if (args.value !== undefined) {
      if (!Number.isFinite(Date.parse(text(args.value, "sync timestamp", 100)))) throw new Error("Invalid timestamp.");
      await db.workflow.put({ key: args.key, value: args.value });
    }
    return await db.workflow.get(args.key) ?? null;
  }
  throw new Error("Unknown JobTracker tool.");
}
