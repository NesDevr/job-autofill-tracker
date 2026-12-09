import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { build } from "esbuild";

const bundle = await build({
  entryPoints: ["entrypoints/content/engine.ts"],
  bundle: true,
  format: "iife",
  globalName: "engine",
  write: false
});

function linkedInPage() {
  const location = new URL("https://www.linkedin.com/jobs/search/?currentJobId=100");
  const node = (innerText, visible = true) => ({
    innerText,
    getBoundingClientRect: () => ({ width: visible ? 100 : 0, height: visible ? 20 : 0 })
  });
  const detailNodes = new Map([
    ["h1", [node("Example Platform Engineer")]],
    ["a[href*='/company/']", [node("Example Labs")]]
  ]);
  const detail = { querySelectorAll: (selector) => detailNodes.get(selector) ?? [] };
  const document = {
    title: "Example Database Engineer | LinkedIn",
    querySelector: () => detail,
    // Other cards precede the detail pane and must never supply its title/company.
    querySelectorAll: () => [node("Unselected Example Job")]
  };
  let tick;
  const window = {
    setInterval(callback, delay) { assert.equal(delay, 500); tick = callback; return 1; },
    clearInterval(timer) { assert.equal(timer, 1); tick = undefined; }
  };
  const context = vm.createContext({ document, location, window, URL });
  vm.runInContext(bundle.outputFiles[0].text, context);
  return {
    engine: context.engine, location, document, detailNodes, node,
    tick: () => tick?.(),
    isWatching: () => !!tick
  };
}

test("reads the selected detail pane instead of other cards or the stale browser title", () => {
  const page = linkedInPage();
  const context = page.engine.getPageContext();
  assert.equal(context.role, "Example Platform Engineer");
  assert.equal(context.company, "Example Labs");
});

test("refreshes when details arrive after the URL changes, without scoring or a profile", () => {
  const page = linkedInPage();
  const updates = [];
  const stop = page.engine.watchPageContext((context) => updates.push(context));
  assert.equal(updates.length, 1);

  page.location.search = "?currentJobId=200";
  page.tick();
  assert.equal(updates.at(-1).role, "Example Platform Engineer");
  assert.equal(updates.at(-1).url, page.location.href);

  // LinkedIn replaces the pane later while its document title remains stale.
  page.detailNodes.set("h1", [page.node("Example Automation Engineer")]);
  page.detailNodes.set("a[href*='/company/']", [page.node("Example Systems")]);
  page.tick();
  assert.equal(updates.at(-1).role, "Example Automation Engineer");
  assert.equal(updates.at(-1).company, "Example Systems");
  assert.equal(updates.length, 3);

  page.tick();
  assert.equal(updates.length, 3, "unchanged context must not trigger another render");
  stop();
  assert.equal(page.isWatching(), false);
  page.tick();
  assert.equal(updates.length, 3);
});

test("detects same-URL title changes and skips hidden stale headings", () => {
  const page = linkedInPage();
  const updates = [];
  const stop = page.engine.watchPageContext((context) => updates.push(context));
  page.detailNodes.set("h1", [page.node("Hidden Example Job", false), page.node("Example UI Engineer")]);
  page.tick();
  assert.equal(updates.at(-1).role, "Example UI Engineer");
  assert.equal(updates.length, 2);
  page.document.title = "Example UI Engineer | LinkedIn";
  page.tick();
  assert.equal(updates.at(-1).title, page.document.title);
  stop();
});
