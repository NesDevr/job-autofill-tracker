import { db } from "./db";
import { parseProfileJson } from "./profileImport";
import { withProfileLock } from "./profileVersion";
import { normalizeApplicationStatus, APPLICATION_STATUSES, EMPTY_PROFILE, OUTREACH_CONTACT_METHODS, OUTREACH_STATUSES, type AnswerMemory, type Application, type ApplicationActivity, type ApplicationAttempt, type WorkflowState, type Profile, type Settings } from "./schema";
import { UPWORK_PROPOSAL_STATUSES } from "./upwork";

export const MAX_BACKUP_BYTES = 50 * 1024 * 1024;
const BACKUP_FORMAT = "job-autofill-tracker-backup";

export type FullBackup = {
  format: typeof BACKUP_FORMAT;
  version: 1 | 2;
  exportedAt: string;
  profile: Profile;
  settings: Settings;
  applications: Application[];
  answerMemory: AnswerMemory[];
  activities?: ApplicationActivity[];
  attempts?: ApplicationAttempt[];
  workflow?: WorkflowState[];
};

type JsonObject = Record<string, unknown>;

function object(value: unknown, path: string): JsonObject {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${path} must be an object.`);
  return value as JsonObject;
}

function array(value: unknown, path: string): unknown[] {
  if (!Array.isArray(value) || value.length > 100_000) throw new Error(`${path} must be an array with at most 100,000 items.`);
  return value;
}

function string(value: unknown, path: string): asserts value is string {
  if (typeof value !== "string") throw new Error(`${path} must be text.`);
}

function boolean(value: unknown, path: string) {
  if (typeof value !== "boolean") throw new Error(`${path} must be true or false.`);
}

function choice(value: unknown, choices: readonly string[], path: string) {
  if (typeof value !== "string" || !choices.includes(value)) throw new Error(`${path} has an unsupported value.`);
}

function strings(item: JsonObject, keys: readonly string[], path: string, optional = false) {
  for (const key of keys) if (!optional || item[key] !== undefined) string(item[key], `${path}.${key}`);
}

function stringList(value: unknown, path: string) {
  array(value, path).forEach((item, index) => string(item, `${path}[${index}]`));
}

function optionalNumbers(item: JsonObject, keys: readonly string[], path: string) {
  for (const key of keys) {
    const value = item[key];
    if (value !== undefined && value !== null && (typeof value !== "number" || !Number.isFinite(value) || value < 0)) {
      throw new Error(`${path}.${key} must be a non-negative number or null.`);
    }
  }
}

function webUrl(value: unknown, path: string) {
  string(value, path);
  if (!value) return;
  try {
    if (["http:", "https:"].includes(new URL(value).protocol)) return;
  } catch { /* Show the same useful error for malformed URLs and unsafe schemes. */ }
  throw new Error(`${path} must be an http or https URL.`);
}

function validateFile(value: unknown, path: string) {
  if (value === undefined) return;
  const file = object(value, path);
  strings(file, ["name", "type", "dataUrl"], path);
  const dataUrl = file.dataUrl as string;
  // FileReader-generated binary data only; never restore executable data URLs.
  const match = /^data:(application\/(?:pdf|msword|vnd\.openxmlformats-officedocument\.wordprocessingml\.document));base64,([A-Za-z0-9+/]*={0,2})$/.exec(dataUrl);
  if (!match || match[1] !== file.type || match[2].length % 4 !== 0) throw new Error(`${path} must contain a valid PDF or Word file.`);
}

function validateProfile(value: unknown) {
  const profile = object(value, "profile");
  const { resumeFile, coverLetterFile, ...facts } = profile;
  parseProfileJson(JSON.stringify(facts), EMPTY_PROFILE);
  validateFile(resumeFile, "profile.resumeFile");
  validateFile(coverLetterFile, "profile.coverLetterFile");
}

function validateSettings(value: unknown) {
  const settings = object(value, "settings");
  if (settings.resumeVersions !== undefined) {
    stringList(settings.resumeVersions, "settings.resumeVersions");
    const versions = settings.resumeVersions as string[];
    if (!versions.length || versions.some((version) => !version.trim())) throw new Error("settings.resumeVersions must contain nonempty version names");
  }
  strings(settings, ["apiKey", "model"], "settings");
  for (const key of ["demoMode", "matchScoring", "freelanceOptions"]) boolean(settings[key], `settings.${key}`);
  // Backups created before probe protection inherit its default setting.
  if (settings.blockLinkedInExtensionProbes !== undefined) boolean(settings.blockLinkedInExtensionProbes, "settings.blockLinkedInExtensionProbes");
  choice(settings.provider, ["openai"], "settings.provider");
  choice(settings.theme, ["light", "dark"], "settings.theme");
  choice(settings.trackingEntryMode, ["manual", "ai"], "settings.trackingEntryMode");
  for (const key of ["hiddenPresetSearches", "ignoredCompanies"]) stringList(settings[key], `settings.${key}`);
  if (settings.ignoredTitleKeywords === undefined) settings.ignoredTitleKeywords = [];
  else stringList(settings.ignoredTitleKeywords, "settings.ignoredTitleKeywords");
  settings.visibleBoardStatuses = [...new Set(array(settings.visibleBoardStatuses, "settings.visibleBoardStatuses").map((value) => {
    string(value, "settings.visibleBoardStatuses");
    const status = normalizeApplicationStatus(value);
    choice(status, APPLICATION_STATUSES, "settings.visibleBoardStatuses");
    return status;
  }))];
  const sites = object(settings.enabledSites, "settings.enabledSites");
  for (const key of ["greenhouse", "lever", "ashby", "linkedin"]) boolean(sites[key], `settings.enabledSites.${key}`);
  array(settings.customSearches, "settings.customSearches").forEach((value, index) => {
    const path = `settings.customSearches[${index}]`;
    const search = object(value, path);
    strings(search, ["id", "label"], path);
    webUrl(search.url, `${path}.url`);
  });
}

function validateRows(value: unknown, path: string, validate: (row: JsonObject, path: string) => void) {
  const ids = new Set<number>();
  array(value, path).forEach((value, index) => {
    const rowPath = `${path}[${index}]`;
    const row = object(value, rowPath);
    if (typeof row.id !== "number" || !Number.isSafeInteger(row.id) || row.id < 1 || ids.has(row.id)) {
      throw new Error(`${rowPath}.id must be a unique positive integer.`);
    }
    ids.add(row.id);
    validate(row, rowPath);
  });
}

export function validateApplication(row: JsonObject, path = "application") {
  strings(row, ["company", "role", "source", "dateApplied", "notes"], path);
  strings(row, ["location", "jobDescription", "resumeVersion", "nextActionDate"], path, true);
  webUrl(row.jobUrl, `${path}.jobUrl`);
  if (typeof row.status === "string") row.status = normalizeApplicationStatus(row.status);
  choice(row.status, APPLICATION_STATUSES, `${path}.status`);
  if (row.interviewRound === undefined) row.interviewRound = 0;
  if (!Number.isSafeInteger(row.interviewRound) || (row.interviewRound as number) < 0) throw new Error(`${path}.interviewRound must be a non-negative integer.`);
  if (row.revision !== undefined && (!Number.isSafeInteger(row.revision) || (row.revision as number) < 0)) throw new Error("Invalid record revision.");
  strings(row, ["lastEventAt", "submittedAt"], path, true);
  if (row.fieldUpdatedAt !== undefined) {
    for (const date of Object.values(object(row.fieldUpdatedAt, `${path}.fieldUpdatedAt`))) {
      if (typeof date !== "string" || !Number.isFinite(Date.parse(date))) throw new Error("Invalid field update date.");
    }
  }
  if (row.workMode !== undefined) choice(row.workMode, ["", "Remote", "Hybrid", "On-site"], `${path}.workMode`);
  array(row.answersUsed, `${path}.answersUsed`).forEach((value, index) => strings(object(value, `${path}.answersUsed[${index}]`), ["question", "answer"], `${path}.answersUsed[${index}]`));
  if (row.compensation !== undefined) {
    const item = object(row.compensation, `${path}.compensation`);
    strings(item, ["text"], `${path}.compensation`);
    choice(item.currency, ["", "MXN", "USD", "EUR"], `${path}.compensation.currency`);
    choice(item.period, ["", "year", "month", "hour", "one-time"], `${path}.compensation.period`);
    optionalNumbers(item, ["min", "max"], `${path}.compensation`);
  }
  if (row.upwork !== undefined) {
    const item = object(row.upwork, `${path}.upwork`);
    choice(item.status, UPWORK_PROPOSAL_STATUSES, `${path}.upwork.status`);
    choice(item.contractType, ["", "hourly", "fixed"], `${path}.upwork.contractType`);
    choice(item.currency, ["", "MXN", "USD", "EUR"], `${path}.upwork.currency`);
    optionalNumbers(item, ["proposedAmount", "baseConnects", "boostBid", "boostCharged"], `${path}.upwork`);
    strings(item, ["respondedAt", "interviewedAt", "offeredAt", "hiredAt"], `${path}.upwork`, true);
  }
  if (row.outreach !== undefined) {
    const item = object(row.outreach, `${path}.outreach`);
    choice(item.status, OUTREACH_STATUSES, `${path}.outreach.status`);
    choice(item.contactMethod, ["", ...OUTREACH_CONTACT_METHODS], `${path}.outreach.contactMethod`);
    strings(item, ["contactName", "contactDetails"], `${path}.outreach`);
    strings(item, ["contactedAt"], `${path}.outreach`, true);
  }
}

export function parseBackupJson(text: string): FullBackup {
  if (new TextEncoder().encode(text).byteLength > MAX_BACKUP_BYTES) throw new Error("Backup is larger than 50 MB.");
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { throw new Error("Backup is not valid JSON."); }
  // Iterative traversal also handles deeply nested hostile input without recursion.
  const pending: unknown[] = [parsed];
  while (pending.length) {
    const value = pending.pop();
    if (!value || typeof value !== "object") continue;
    for (const [key, child] of Object.entries(value)) {
      if (["__proto__", "prototype", "constructor"].includes(key)) throw new Error(`Backup contains a forbidden key: ${key}.`);
      if (child && typeof child === "object") pending.push(child);
    }
  }
  const root = object(parsed, "backup");
  if (root.format !== BACKUP_FORMAT || ![1, 2].includes(root.version as number)) throw new Error("Choose a supported full Job Autofill + Tracker backup (version 1 or 2).");
  string(root.exportedAt, "exportedAt");
  if (!Number.isFinite(Date.parse(root.exportedAt))) throw new Error("Backup export date is invalid.");
  validateProfile(root.profile);
  validateSettings(root.settings);
  validateRows(root.applications, "applications", validateApplication);
  validateRows(root.answerMemory, "answerMemory", (row, path) => {
    strings(row, ["questionHash", "questionText", "answer", "lastUsed"], path);
    boolean(row.editable, `${path}.editable`);
  });
  if (root.version === 1) {
    // Version 1 never defined these fields; do not restore unvalidated extensions.
    delete root.activities; delete root.attempts; delete root.workflow;
  } else {
    const applicationIds = new Set((root.applications as Application[]).map((row) => row.id));
    const operations = new Set<string>();
    const sources = new Set<string>();
    validateRows(root.activities, "activities", (row, path) => {
      if (!applicationIds.has(row.applicationId as number)) throw new Error("Activity refers to a missing application.");
      strings(row, ["operationId", "occurredAt", "recordedAt", "summary"], path);
      strings(row, ["sourceKey", "sourceId", "sourceUrl", "editSessionId"], path, true);
      choice(row.source, ["manual", "gmail", "interview", "browser", "agent"], `${path}.source`);
      stringList(row.changes, `${path}.changes`);
      if (!Number.isFinite(Date.parse(row.occurredAt as string)) || !Number.isFinite(Date.parse(row.recordedAt as string))) throw new Error("Invalid activity date.");
      if (operations.has(row.operationId as string) || (row.sourceKey && sources.has(row.sourceKey as string))) throw new Error("Duplicate activity source or operation.");
      operations.add(row.operationId as string);
      if (row.sourceKey) sources.add(row.sourceKey as string);
      if (row.sourceUrl) webUrl(row.sourceUrl, `${path}.sourceUrl`);
    });
    const attemptOperations = new Set<string>();
    validateRows(root.attempts, "attempts", (row, path) => {
      if (!applicationIds.has(row.applicationId as number)) throw new Error("Attempt refers to a missing application.");
      strings(row, ["operationId", "updatedAt"], path);
      strings(row, ["confirmation"], path, true);
      choice(row.state, ["started", "incomplete", "uncertain", "submitted"], `${path}.state`);
      if (attemptOperations.has(row.operationId as string) || !Number.isFinite(Date.parse(row.updatedAt as string))) throw new Error("Invalid or duplicate attempt.");
      attemptOperations.add(row.operationId as string);
    });
    const keys = new Set<string>();
    array(root.workflow, "workflow").forEach((value) => {
      const row = object(value, "workflow");
      strings(row, ["key", "value"], "workflow");
      if (!["sync:gmail", "sync:interview"].includes(row.key as string) || !Number.isFinite(Date.parse(row.value as string))) throw new Error("Invalid workflow checkpoint.");
      if (keys.has(row.key as string)) throw new Error("Duplicate workflow key.");
      keys.add(row.key as string);
    });
  }
  return root as FullBackup;
}

export async function createBackup(profile: Profile, settings: Settings): Promise<FullBackup> {
  const records = await db.transaction("r", [db.applications, db.answerMemory, db.activities, db.attempts, db.workflow], async () => ({
    applications: await db.applications.toArray(),
    answerMemory: await db.answerMemory.toArray(),
    activities: await db.activities.toArray(),
    attempts: await db.attempts.toArray(),
    workflow: await db.workflow.toArray()
  }));
  return parseBackupJson(JSON.stringify({ format: BACKUP_FORMAT, version: 2, exportedAt: new Date().toISOString(), profile, settings, ...records }));
}

async function replaceRecords(backup: Pick<FullBackup, "applications" | "answerMemory" | "activities" | "attempts" | "workflow">) {
  await db.applications.clear();
  await db.answerMemory.clear();
  await db.activities.clear();
  await db.attempts.clear();
  await db.workflow.clear();
  if (backup.applications.length) await db.applications.bulkAdd(backup.applications);
  if (backup.answerMemory.length) await db.answerMemory.bulkAdd(backup.answerMemory);
  if (backup.activities?.length) await db.activities.bulkAdd(backup.activities);
  if (backup.attempts?.length) await db.attempts.bulkAdd(backup.attempts);
  if (backup.workflow?.length) await db.workflow.bulkPut(backup.workflow);
}

export async function restoreBackup(backup: FullBackup): Promise<void> {
  return withProfileLock(() => restoreBackupLocked(backup));
}

async function restoreBackupLocked(backup: FullBackup): Promise<void> {
  const previousStorage = await chrome.storage.local.get(["profile", "settings"]);
  const previousRecords = await db.transaction("rw", [db.applications, db.answerMemory, db.activities, db.attempts, db.workflow], async () => {
    const records = { applications: await db.applications.toArray(), answerMemory: await db.answerMemory.toArray(), activities: await db.activities.toArray(), attempts: await db.attempts.toArray(), workflow: await db.workflow.toArray() };
    await replaceRecords(backup);
    return records;
  });
  try {
    await chrome.storage.local.set({ profile: backup.profile, settings: backup.settings });
  } catch (error) {
    try {
      await db.transaction("rw", [db.applications, db.answerMemory, db.activities, db.attempts, db.workflow], () => replaceRecords(previousRecords));
      await chrome.storage.local.set(previousStorage);
      const absentKeys = ["profile", "settings"].filter((key) => !(key in previousStorage));
      if (absentKeys.length) await chrome.storage.local.remove(absentKeys);
    } catch {
      throw new Error("Restore failed and the previous data could not be fully recovered. Keep your original backup; export the remaining data before retrying.");
    }
    throw new Error(`Restore failed; your previous data was recovered. ${error instanceof Error ? error.message : String(error)}`);
  }
}
