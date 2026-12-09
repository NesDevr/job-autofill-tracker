import "fake-indexeddb/auto";
import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";
import Dexie from "dexie";
import { db, JobTrackerDb } from "../lib/db";
import { addApplication, DuplicatePostingError, mutateApplication, updateApplication } from "../lib/applications";
import { groupActivityEvents } from "../lib/activity";
import { createBackup, parseBackupJson, restoreBackup } from "../lib/backup";
import { APPLICATION_STATUSES, DEFAULT_SETTINGS, EMPTY_PROFILE, type Application, type ApplicationActivity } from "../lib/schema";
import { companyNameMatches, isConfidentialCompanyName, isFollowUpDue } from "../lib/jobs";
import { getStoredProfile, mutateStoredProfile, saveProfile } from "../lib/storage";
import { enrichProfileFromText, importProfileFromCv } from "../lib/ai";
import { parseProfileJson } from "../lib/profileImport";

let storage: Record<string, any> = {};
Object.assign(globalThis, { chrome: { storage: { local: {
  async get(keys: string | string[]) { return Object.fromEntries((Array.isArray(keys) ? keys : [keys]).filter((key) => key in storage).map((key) => [key, structuredClone(storage[key])])); },
  async set(values: Record<string, unknown>) { Object.assign(storage, structuredClone(values)); },
  async remove(keys: string | string[]) { for (const key of Array.isArray(keys) ? keys : [keys]) delete storage[key]; }
} } } });
const fixture = (company = "Synthetic Example Labs"): Application => ({ company, role: "Example Engineer", jobUrl: `https://example.com/jobs/${encodeURIComponent(company)}`, source: "Synthetic", dateApplied: "2026-01-01T00:00:00Z", status: "Saved", interviewRound: 0, answersUsed: [], notes: "" });
beforeEach(async () => {
  await Promise.all([db.applications.clear(), db.activities.clear(), db.attempts.clear(), db.workflow.clear(), db.answerMemory.clear()]);
  storage = { settings: structuredClone(DEFAULT_SETTINGS), profile: structuredClone(EMPTY_PROFILE) };
  Object.assign(chrome, { runtime: { async sendMessage(message: any) {
    try { await mutateStoredProfile(message.expectedVersion, () => message.profile); return { ok: true }; }
    catch (error) { return { ok: false, error: (error as Error).message }; }
  } } });
});
after(async () => { await db.delete(); });

const syntheticPdf = "data:application/pdf;base64,JVBERi0xLjQK";

test("CV version defaults to the latest registered version only on creation", async () => {
  const first = await mutateApplication(undefined, fixture());
  assert.equal(first.application.resumeVersion, "CV 3");
  storage.settings.resumeVersions.push("CV 4");
  const second = await mutateApplication(undefined, fixture("Synthetic Second"));
  assert.equal(second.application.resumeVersion, "CV 4");
  const changed = await updateApplication(first.application.id!, { notes: "Synthetic edit" });
  assert.equal(changed.application.resumeVersion, "CV 3");
  const explicit = await mutateApplication(undefined, { ...fixture("Synthetic Explicit"), resumeVersion: "CV 1" });
  assert.equal(explicit.application.resumeVersion, "CV 1");
  const cleared = await updateApplication(explicit.application.id!, { resumeVersion: "" });
  assert.equal(cleared.application.resumeVersion, "");
  delete storage.settings.resumeVersions;
  const legacy = await mutateApplication(undefined, fixture("Synthetic Legacy Settings"));
  assert.equal(legacy.application.resumeVersion, "CV 3");
});

test("typing saves every change but creates one activity for consecutive text edits", async () => {
  const id = await addApplication(fixture());
  for (const notes of ["S", "Sy", "Synthetic note"]) {
    await updateApplication(id, { notes });
    assert.equal((await db.applications.get(id))?.notes, notes);
  }
  assert.equal(await db.activities.count(), 2, "creation plus a single notes edit");
  assert.equal((await db.applications.get(id))?.revision, 4);
  await updateApplication(id, { notes: "Synthetic note" });
  assert.equal((await db.applications.get(id))?.revision, 4, "unchanged inputs do not bump the revision");
  assert.equal(await db.activities.count(), 2);
});

test("one focused text session stays one event across long saves, while refocusing starts a new event", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-01-01T00:00:00Z").getTime() });
  const id = await addApplication(fixture());
  await updateApplication(id, { notes: "Synthetic first text" }, "focus-session-one");
  t.mock.timers.tick(15_000);
  await updateApplication(id, { notes: "Synthetic text after fifteen seconds" }, "focus-session-one");
  t.mock.timers.tick(120_000);
  await updateApplication(id, { notes: "Synthetic text after two more minutes" }, "focus-session-one");
  assert.equal(await db.activities.count(), 2, "creation plus one event for the entire focus session");
  assert.equal((await db.applications.get(id))?.notes, "Synthetic text after two more minutes");
  await updateApplication(id, { notes: "Synthetic separate edit" }, "focus-session-two");
  assert.equal(await db.activities.count(), 3, "a new focus session is a distinct edit even without a long pause");
});

test("status transitions and intervening events are not merged with typing", async () => {
  const id = await addApplication(fixture());
  await updateApplication(id, { notes: "First note" });
  await updateApplication(id, { status: "Interview" });
  await updateApplication(id, { status: "Offer" });
  await updateApplication(id, { notes: "New note" });
  assert.equal(await db.activities.count(), 5);
});

test("older keystroke activity is grouped for display without modifying stored rows", () => {
  const event = (id: number, seconds: number, changes = ["notes"]): ApplicationActivity => ({ id, applicationId: 1, operationId: `synthetic-${id}`, source: "manual", summary: "Application updated", changes, occurredAt: new Date(Date.UTC(2026, 0, 1, 0, 0, seconds)).toISOString(), recordedAt: new Date(Date.UTC(2026, 0, 1, 0, 0, seconds)).toISOString() });
  const events = [event(1, 0), event(2, 1), event(3, 2), event(4, 15), event(5, 16, ["status"]), event(6, 17)];
  const before = structuredClone(events);
  const grouped = groupActivityEvents(events);
  assert.deepEqual(grouped.map((row) => row.id), [6, 5, 4, 3]);
  assert.deepEqual(events, before);
});

test("confidential company matching uses full labels before stripping business suffixes", () => {
  for (const company of ["Confidential", " (CONFIDENTIAL–Company) ", "CONFIDENCIAL", "Empresa   Confidencial"]) {
    assert.equal(isConfidentialCompanyName(company), true);
    assert.equal(companyNameMatches(company, company), false);
  }
  assert.equal(isConfidentialCompanyName("Confidential Records LLC"), false);
  assert.equal(companyNameMatches("Confidential Records LLC", "Confidential Records"), true);
  assert.equal(companyNameMatches("Confidential Records LLC", "Confidential…"), false);
  assert.equal(companyNameMatches("Confidential", "Confidential LLC"), false);
});

test("Talenteca distinguishes posting IDs and only an explicit override creates a duplicate", async () => {
  const first = { ...fixture(), jobUrl: "https://www.talenteca.com/anuncio?j_id=synthetic-1&source=indeed" };
  const same = { ...fixture("Synthetic Alternate Name"), jobUrl: "https://talenteca.com/anuncio?j_id=synthetic-1" };
  const other = { ...fixture(), jobUrl: "https://www.talenteca.com/anuncio?j_id=synthetic-2&source=indeed" };
  const originalId = await addApplication(first);
  await addApplication(other);

  await assert.rejects(addApplication(same), (error) =>
    error instanceof DuplicatePostingError && error.existing.company === first.company && error.existing.role === first.role
  );

  const newId = await addApplication(same, { allowDuplicatePosting: true });
  assert.notEqual(newId, originalId);
  assert.equal((await db.applications.get(originalId))?.jobUrl, first.jobUrl);
  assert.equal((await db.applications.get(newId))?.jobUrl, same.jobUrl);
  assert.equal(await db.activities.where("applicationId").equals(newId).count(), 1);
});

test("all statuses round-trip through v2 backup and v1 import clears history", async () => {
  for (const status of APPLICATION_STATUSES) await addApplication({ ...fixture(`Synthetic ${status}`), status });
  await db.workflow.put({ key: "sync:gmail", value: "2026-01-01T00:00:00Z" });
  const backup = await createBackup(EMPTY_PROFILE, DEFAULT_SETTINGS);
  assert.equal(backup.version, 2);
  await restoreBackup(parseBackupJson(JSON.stringify(backup)));
  assert.equal(await db.activities.count(), APPLICATION_STATUSES.length);
  const legacy = { ...backup, version: 1 };
  delete legacy.activities; delete legacy.attempts; delete legacy.workflow;
  await restoreBackup(parseBackupJson(JSON.stringify(legacy)));
  assert.equal(await db.activities.count(), 0);
  assert.equal(await db.workflow.count(), 0);
  assert.equal(isFollowUpDue({ ...fixture(), status: "Withdrawn", nextActionDate: "2020-01-01" }, "2026-01-01"), false);
  assert.equal(isFollowUpDue({ ...fixture(), status: "On Hold", nextActionDate: "2020-01-01" }, "2026-01-01"), true);
  const unvalidatedLegacy = { ...legacy, activities: [{ invalid: true }], attempts: [{ invalid: true }], workflow: [{ invalid: true }] };
  assert.equal(parseBackupJson(JSON.stringify(unvalidatedLegacy)).activities, undefined);
});

test("profile fields round-trip through backups and survive legacy JSON imports", async () => {
  storage.profile.summary = "Synthetic summary";
  storage.profile.careerNotes = "Synthetic notes";
  const current = await getStoredProfile();
  const backup = await createBackup(current, storage.settings);
  await restoreBackup(parseBackupJson(JSON.stringify(backup)));
  assert.equal(storage.profile.summary, current.summary);
  assert.equal(storage.profile.careerNotes, current.careerNotes);
  const { summary, careerNotes, ...legacy } = current;
  const imported = parseProfileJson(JSON.stringify(legacy), current).profile;
  assert.equal(imported.summary, summary);
  assert.equal(imported.careerNotes, careerNotes);
});

test("AI profile imports and enrichment preserve separate summary and career notes", async (t) => {
  const current = { ...structuredClone(EMPTY_PROFILE), summary: "Synthetic summary", careerNotes: "Synthetic notes" };
  t.mock.method(globalThis, "fetch", async () => new Response(JSON.stringify({ output_text: JSON.stringify({ ...EMPTY_PROFILE, skills: [] }) }), { status: 200 }));
  for (const next of [await importProfileFromCv("synthetic.pdf", syntheticPdf, current, { ...DEFAULT_SETTINGS, apiKey: "synthetic" }),
    await enrichProfileFromText("Synthetic facts", current, { ...DEFAULT_SETTINGS, apiKey: "synthetic" })]) {
    assert.equal(next.summary, current.summary);
    assert.equal(next.careerNotes, current.careerNotes);
  }
});

test("v1 database upgrade preserves records and initializes revision", async () => {
  // Use an isolated synthetic database rather than touching the production instance.
  const name = "synthetic-upgrade-test";
  const old = new Dexie(name);
  old.version(1).stores({ applications: "++id, dateApplied, status, company, role, nextActionDate", answerMemory: "++id, questionHash, lastUsed" });
  await old.table("applications").add({ ...fixture(), id: 1 }); old.close();
  const upgraded = new JobTrackerDb(name);
  assert.equal((await upgraded.table("applications").get(1)).company, fixture().company);
  assert.equal((await upgraded.table("applications").get(1)).revision, 0);
  await upgraded.delete();
});

test("v2 migration merges all interview stages and defaults rounds without changing other fields", async () => {
  const name = "synthetic-interview-migration";
  const old = new Dexie(name);
  old.version(2).stores({ applications: "++id, dateApplied, status, company, role, nextActionDate", answerMemory: "++id, questionHash, lastUsed", activities: "++id, applicationId, &operationId, &sourceKey, occurredAt", attempts: "++id, applicationId, &operationId, state", workflow: "key" });
  const stages = ["Screen", "Assessment", "Interview", "Technical Interview", "Final Interview", "Applied"];
  for (const [index, status] of stages.entries()) {
    const { interviewRound, ...legacy } = fixture();
    await old.table("applications").add({ ...legacy, id: index + 1, status, revision: 7, notes: "Synthetic preserved note" });
  }
  old.close();
  const upgraded = new JobTrackerDb(name);
  try {
    const rows = await upgraded.applications.toArray();
    assert.deepEqual(rows.map((row) => row.status), ["Interview", "Interview", "Interview", "Interview", "Interview", "Applied"]);
    assert.ok(rows.every((row) => row.interviewRound === 0 && row.revision === 7 && row.notes === "Synthetic preserved note"));
  } finally { await upgraded.delete(); }
});

test("interview round defaults to zero, persists through tracker edits and rejects invalid values", async () => {
  const { interviewRound, ...legacy } = fixture();
  const created = await mutateApplication(undefined, legacy);
  assert.equal(created.application.interviewRound, 0);
  const id = created.application.id;
  await updateApplication(id!, { status: "Interview", interviewRound: 3 });
  for (const value of [-1, 1.5, "2", null]) {
    await assert.rejects(updateApplication(id!, { interviewRound: value as number }), /non-negative integer/);
  }
  assert.equal((await db.applications.get(id!))?.interviewRound, 3);
});
