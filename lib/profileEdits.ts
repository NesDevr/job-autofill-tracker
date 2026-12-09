import { db } from "./db";
import { parseProfileJson } from "./profileImport";
import { requireVersion, snapshot, versionOf, withProfileLock } from "./profileVersion";
import { getSettings, getStoredProfile, mutateStoredProfile } from "./storage";
import type { Profile } from "./schema";

const profileFields = new Set(["experience", "summary", "skills", "education", "careerNotes", "additionalKnowledge"]);
const UPLOAD_KEY = "agentResumeUpload";
const MAX_UPLOAD = 20_000_000; // Data-URL characters; approximately 15 MB decoded.
const UPLOAD_TTL = 30 * 60_000;
type Upload = { uploadId: string; expectedVersion: string; name: string; type: string; total: number; data: string; expires: number };

function object(value: unknown): Record<string, any> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Expected an object.");
  return value as Record<string, any>;
}

function allowed(args: Record<string, any>, keys: string[]) {
  if (Object.keys(args).some((key) => !keys.includes(key))) throw new Error("Unsupported edit argument.");
}

export async function updateProfile(args: Record<string, any>) {
  allowed(args, ["expectedVersion", "patch"]);
  const patch = object(args.patch);
  if (!Object.keys(patch).length || Object.keys(patch).some((key) => !profileFields.has(key))) throw new Error("Choose supported profile fields to update.");
  let changes: string[] = [];
  const next = await mutateStoredProfile(args.expectedVersion, (current) => {
    // Skills are merged by name; arrays replace the supplied section. No
    // attachment or identity data is accepted through this tool.
    const merged = { ...current, ...patch, ...(patch.skills === undefined ? {} : { skills: { ...current.skills, ...object(patch.skills) } }) };
    const { resumeFile, coverLetterFile, ...facts } = merged;
    parseProfileJson(JSON.stringify(facts), current);
    changes = Object.keys(patch).filter((key) => snapshot(current[key as keyof Profile]) !== snapshot(merged[key as keyof Profile]));
    return merged;
  });
  return { version: await versionOf(next), changes, summary: changes.length ? "Profile fields updated." : "No changes." };
}

export async function updateSavedAnswer(args: Record<string, any>) {
  allowed(args, ["id", "expectedVersion", "answer"]);
  requireVersion(args.expectedVersion);
  if (!Number.isSafeInteger(args.id) || args.id < 1) throw new Error("Invalid saved answer ID.");
  if (typeof args.answer !== "string" || !args.answer.trim() || args.answer.length > 100_000) throw new Error("Answer must contain between 1 and 100000 characters.");
  return withProfileLock(async () => {
    if ((await getSettings()).demoMode) throw new Error("Agent access is disabled in demo mode.");
    const before = await db.answerMemory.get(args.id);
    if (!before) throw new Error("Saved answer not found.");
    if (await versionOf(before) !== args.expectedVersion) throw new Error("Saved answer conflict: fetch application_profile again.");
    const next = { ...before, answer: args.answer };
    const version = await versionOf(next);
    // Hashing stays outside IndexedDB's transaction lifetime. Recheck the
    // exact row inside the atomic write, including changes by manual UI code.
    await db.transaction("rw", db.answerMemory, async () => {
      if (snapshot(await db.answerMemory.get(args.id)) !== snapshot(before)) throw new Error("Saved answer conflict: fetch application_profile again.");
      await db.answerMemory.put(next);
    });
    const changes = before.answer === next.answer ? [] : ["answer"];
    return { id: next.id, version, changes, summary: changes.length ? "Saved answer updated." : "No changes." };
  });
}

function validateResume(name: string, type: string, dataUrl: string) {
  const extensions: Record<string, string> = {
    "application/pdf": ".pdf", "application/msword": ".doc",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx"
  };
  if (typeof name !== "string" || !name.trim() || name.length > 255 || /[\\/\x00-\x1f\x7f]/.test(name)
    || !Object.hasOwn(extensions, type) || !name.toLowerCase().endsWith(extensions[type])) throw new Error("Resume name and PDF/Word MIME type must match.");
  const prefix = `data:${type};base64,`;
  const encoded = dataUrl.slice(prefix.length);
  if (!dataUrl.startsWith(prefix) || !encoded.length || encoded.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) throw new Error("Invalid resume data URL.");
  const binary = atob(encoded);
  if (btoa(binary) !== encoded) throw new Error("Invalid resume base64 encoding.");
  const signature = type === "application/pdf" ? "%PDF-" : type === "application/msword" ? "\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1" : "PK\x03\x04";
  if (!binary.startsWith(signature)) throw new Error("Resume content does not match its PDF/Word MIME type.");
}

export async function updateResumeAttachment(args: Record<string, any>) {
  allowed(args, ["uploadId", "expectedVersion", "name", "type", "chunk", "offset", "total"]);
  requireVersion(args.expectedVersion);
  if (typeof args.uploadId !== "string" || !/^[a-zA-Z0-9_-]{1,100}$/.test(args.uploadId)) throw new Error("Invalid upload ID.");
  if (typeof args.name !== "string" || args.name.length > 255 || typeof args.type !== "string" || args.type.length > 100) throw new Error("Invalid resume metadata.");
  if (typeof args.chunk !== "string" || !args.chunk.length || args.chunk.length > 200_000 || /[^\x20-\x7e]/.test(args.chunk)
    || !Number.isSafeInteger(args.offset) || args.offset < 0 || !Number.isSafeInteger(args.total) || args.total < 1 || args.total > MAX_UPLOAD
    || args.offset + args.chunk.length > args.total) throw new Error("Invalid resume chunk, offset, or total (maximum 200000 characters per chunk, 20000000 total).");
  return withProfileLock(async () => {
    if ((await getSettings()).demoMode) throw new Error("Agent access is disabled in demo mode.");
    const current = await getStoredProfile();
    if (await versionOf(current) !== args.expectedVersion) throw new Error("Profile conflict: fetch application_profile and restart the upload.");
    let upload = (await chrome.storage.local.get(UPLOAD_KEY))[UPLOAD_KEY] as Upload | undefined;
    if (upload && upload.expires <= Date.now()) {
      await chrome.storage.local.remove(UPLOAD_KEY);
      upload = undefined;
    }
    // A new ID at offset zero explicitly replaces interrupted staging. It
    // never changes the currently saved CV until final validation succeeds.
    if (!upload || (args.offset === 0 && upload.uploadId !== args.uploadId)) {
      if (args.offset !== 0) throw new Error("Upload missing or expired; restart at offset 0.");
      upload = { uploadId: args.uploadId, expectedVersion: args.expectedVersion, name: args.name, type: args.type, total: args.total, data: "", expires: Date.now() + UPLOAD_TTL };
    }
    if (["uploadId", "expectedVersion", "name", "type", "total"].some((key) => upload![key as keyof Upload] !== args[key])) {
      throw new Error("Another resume upload is active, or upload metadata changed.");
    }
    if (args.offset === upload.data.length) upload.data += args.chunk;
    else if (args.offset > upload.data.length || upload.data.slice(args.offset, args.offset + args.chunk.length) !== args.chunk) throw new Error("Resume chunk conflict: use the returned nextOffset.");
    if (upload.data.length < upload.total) {
      await chrome.storage.local.set({ [UPLOAD_KEY]: upload });
      return { uploadId: upload.uploadId, complete: false, nextOffset: upload.data.length, changes: [], summary: "Resume chunk staged; saved CV unchanged." };
    }
    validateResume(upload.name, upload.type, upload.data);
    const next = { ...current, resumeFileRef: upload.name, resumeFile: { name: upload.name, type: upload.type, dataUrl: upload.data } };
    const changes = ["resumeFile", "resumeFileRef"].filter((key) => snapshot(current[key as keyof Profile]) !== snapshot(next[key as keyof Profile]));
    const version = await versionOf(next);
    await chrome.storage.local.set({ profile: next });
    // A cleanup error must not report a committed replacement as failed.
    await chrome.storage.local.remove(UPLOAD_KEY).catch(() => undefined);
    return { uploadId: upload.uploadId, complete: true, nextOffset: upload.total, version, changes, attachment: { name: upload.name, type: upload.type }, summary: changes.length ? "Resume attachment replaced." : "No changes." };
  });
}
