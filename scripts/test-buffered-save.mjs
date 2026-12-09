import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";
import vm from "node:vm";
import { createRequire } from "node:module";
import { parseHTML } from "linkedom";
import React, { act } from "react";
import { createRoot } from "react-dom/client";

const require = createRequire(import.meta.url);
async function load(entry) {
  const result = await build({ entryPoints: [entry], bundle: true, packages: "external", platform: "node", format: "cjs", write: false });
  const module = { exports: {} };
  vm.runInNewContext(result.outputFiles[0].text, { module, exports: module.exports, require, crypto: globalThis.crypto, setTimeout: (...args) => setTimeout(...args), clearTimeout: (...args) => clearTimeout(...args), window: new Proxy({}, { get: (_target, key) => globalThis.window?.[key] }) });
  return module.exports;
}
const { createBufferedApplicationSave } = await load("lib/bufferedApplicationSave.ts");
const { useApplicationDraft } = await load("components/useApplicationDraft.ts");

test("a typing burst performs no persistence until idle, then saves only the final patch", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const writes = [];
  const buffer = createBufferedApplicationSave(async (patch) => { writes.push(patch); }, assert.fail);
  for (let index = 1; index <= 50; index++) buffer.queue({ notes: "Synthetic typing ".repeat(index) });
  assert.equal(writes.length, 0);
  t.mock.timers.tick(749);
  assert.equal(writes.length, 0);
  t.mock.timers.tick(1);
  await buffer.flush();
  assert.equal(writes.length, 1);
  assert.equal(writes[0].notes, "Synthetic typing ".repeat(50));
});

test("blur flush merges fields and cancels the delayed duplicate write", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const writes = [];
  const buffer = createBufferedApplicationSave(async (patch) => { writes.push(patch); }, assert.fail);
  buffer.queue({ notes: "Synthetic note" });
  buffer.queue({ company: "Synthetic Example" });
  await buffer.flush();
  t.mock.timers.tick(1000);
  await buffer.flush();
  assert.deepEqual(writes.map((row) => ({ ...row })), [{ notes: "Synthetic note", company: "Synthetic Example" }]);
});

test("slow saves serialize and preserve newer edits arriving in flight", async () => {
  let release;
  const writes = [];
  const buffer = createBufferedApplicationSave(async (patch) => {
    writes.push(patch.notes);
    if (writes.length === 1) await new Promise((resolve) => { release = resolve; });
  }, assert.fail);
  buffer.queue({ notes: "First" });
  const first = buffer.flush();
  await Promise.resolve();
  buffer.queue({ notes: "Latest" });
  assert.equal(buffer.overlay().notes, "Latest");
  const second = buffer.flush();
  release();
  await Promise.all([first, second]);
  assert.deepEqual(writes, ["First", "Latest"]);
});

test("queued focus sessions retain their identity across slow saves and rapid field changes", async () => {
  let release;
  const writes = [];
  const buffer = createBufferedApplicationSave(async (patch, session) => {
    writes.push({ notes: patch.notes, session });
    if (writes.length === 1) await new Promise((resolve) => { release = resolve; });
  }, assert.fail);
  buffer.queue({ notes: "First session text" }, false, "one");
  const first = buffer.flush();
  await Promise.resolve();
  buffer.queue({ notes: "Later first session text" }, false, "one");
  buffer.queue({ notes: "New session text" }, false, "two");
  const finish = buffer.flush();
  release();
  await Promise.all([first, finish]);
  assert.deepEqual(writes, [
    { notes: "First session text", session: "one" },
    { notes: "Later first session text", session: "one" },
    { notes: "New session text", session: "two" }
  ]);
});

test("failed saves retain the draft and can be retried with the latest text", async () => {
  let fail = true;
  const writes = [];
  const buffer = createBufferedApplicationSave((patch) => {
    if (fail) throw new Error("Synthetic save failure");
    writes.push(patch.notes); return Promise.resolve();
  }, assert.fail);
  buffer.queue({ notes: "Original" });
  await assert.rejects(buffer.flush(), /Synthetic save failure/);
  assert.equal(buffer.overlay().notes, "Original");
  buffer.queue({ notes: "Recovered latest" });
  fail = false;
  await buffer.flush();
  assert.deepEqual(writes, ["Recovered latest"]);
});

test("React draft stays local, retains a focus session across autosaves, and flushes on unmount", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { window, document } = parseHTML("<html><body><div id='root'></div></body></html>");
  const previousWindow = globalThis.window;
  const previousDocument = globalThis.document;
  globalThis.window = window; globalThis.document = document;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  let latest;
  let parentRenders = 0;
  const writes = [];
  const sessions = [];
  const saved = { id: 1, notes: "Initial", company: "Synthetic Example" };
  const persist = async (patch, session) => { writes.push(patch); sessions.push(session); };
  function Card({ application }) {
    latest = useApplicationDraft(application, persist);
    return React.createElement("textarea", { value: latest.draft.notes, onChange() {} });
  }
  function Dashboard({ application }) { parentRenders++; return React.createElement(Card, { application }); }
  const root = createRoot(document.getElementById("root"));
  try {
    await act(async () => { root.render(React.createElement(Dashboard, { application: saved })); });
    await act(async () => { for (const notes of ["N", "Ne", "New note"]) latest.update({ notes }); });
    assert.equal(parentRenders, 1);
    assert.equal(writes.length, 0);
    assert.equal(document.querySelector("textarea").value, "New note");
    await act(async () => { root.render(React.createElement(Dashboard, { application: { ...saved, company: "Updated synthetic company" } })); });
    assert.equal(latest.draft.notes, "New note");
    assert.equal(latest.draft.company, "Updated synthetic company");
    await act(async () => { t.mock.timers.tick(750); });
    assert.equal(writes.length, 1);
    await act(async () => { t.mock.timers.tick(15_000); latest.update({ notes: "More text in the same focused field" }); });
    await act(async () => { t.mock.timers.tick(750); });
    assert.equal(writes.length, 2);
    assert.equal(sessions[0], sessions[1], "autosave and elapsed time do not end the editing session");
    await act(async () => { await latest.flush(); latest.update({ notes: "Separate focused edit" }); });
    await act(async () => { root.unmount(); });
    assert.equal(writes.length, 3);
    assert.equal(writes[0].notes, "New note");
    assert.notEqual(sessions[1], sessions[2], "leaving the field ends its edit session");
  } finally {
    globalThis.window = previousWindow; globalThis.document = previousDocument;
    delete globalThis.IS_REACT_ACT_ENVIRONMENT;
  }
});
