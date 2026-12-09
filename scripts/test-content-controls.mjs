import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { parseHTML } from "linkedom";
import { build } from "esbuild";
import "./test-dismiss-jobs.mjs";

const bundles = await Promise.all(["engine", "cardBadges"].map(async (name) => {
  const result = await build({ entryPoints: [`entrypoints/content/${name}.ts`], bundle: true, format: "iife", globalName: name, write: false });
  return result.outputFiles[0].text;
}));

function fixture(html = "", site = "linkedin", shared = { values: {}, listeners: new Set() }) {
  const { window, document } = parseHTML(`<html><head></head><body>${html}</body></html>`);
  let mutation;
  let timer;
  let refreshStorage;
  const settings = {};
  let applications = [];
  let clicks = 0;
  const warnings = [];
  window.HTMLElement.prototype.getBoundingClientRect = function () { return { width: this.hasAttribute("hidden") ? 0 : 100, height: 20 }; };
  window.HTMLElement.prototype.click = () => { clicks++; };
  const context = vm.createContext({
    document, location: new URL(`https://www.${site}.com/jobs/search-results/?keywords=synthetic`),
    window: { setTimeout(fn) { timer = fn; return 1; } },
    HTMLElement: window.HTMLElement, HTMLInputElement: window.HTMLInputElement, HTMLLabelElement: window.HTMLLabelElement,
    MutationObserver: class { constructor(fn) { mutation = fn; } observe() {} },
    Event: window.Event, File, atob, URL,
    DataTransfer: class { files = []; items = { add: (file) => this.files.push(file) }; },
    console: { warn: (...args) => warnings.push(args) },
    chrome: {
      runtime: { async sendMessage() { return { ok: true, applications }; } },
      storage: {
        local: {
          async get(key) { return key === "hideFlaggedJobs" ? { ...shared.values } : { settings }; },
          async set(values) {
            for (const [key, newValue] of Object.entries(values)) {
              const oldValue = shared.values[key];
              if (oldValue === newValue) continue;
              shared.values[key] = newValue;
              for (const listener of shared.listeners) listener({ [key]: { oldValue, newValue } }, "local");
            }
          }
        },
        onChanged: { addListener(listener) { refreshStorage = listener; shared.listeners.add(listener); } }
      }
    }
  });
  for (const code of bundles) vm.runInContext(code, context);
  return {
    document, engine: context.engine, cards: context.cardBadges, warnings, clicks: () => clicks,
    update: () => { mutation(); timer?.(); },
    async updateSettings(patch) {
      Object.assign(settings, patch);
      refreshStorage({ settings: {} }, "local");
      await new Promise(setImmediate);
    },
    async updateApplications(next) {
      applications = next;
      refreshStorage({ applicationsRev: {} }, "local");
      await new Promise(setImmediate);
    }
  };
}

test("empty search pages remain quiet and badge cards arriving after load", () => {
  const page = fixture();
  page.cards.initCardBadges(undefined, [], ["Synthetic Employer"]);
  assert.equal(page.warnings.length, 0);
  page.document.body.innerHTML = `<article role="listitem"><a href="/jobs/view/123">Example Engineer</a><a href="/company/synthetic">Synthetic Employer</a></article>`;
  page.update();
  assert.equal(page.document.querySelectorAll(".jtIgnoredCompanyBadge").length, 1);
  assert.equal(page.warnings.length, 0);
});

test("semantic cards are bounded per posting and nested known containers do not duplicate", () => {
  const page = fixture(`<main><ul>
    <li data-occludable-job-id="1"><div componentkey="job-card-component-ref-1"><a href="/jobs/view/1">Example A</a><a href="/company/a">Synthetic A</a></div></li>
    <li><article><a href="/jobs/view/2">Example B</a><a href="/company/b">Synthetic B</a></article></li>
    </ul></main>`);
  const cards = page.cards.findJobCards("linkedin");
  assert.equal(cards.length, 2);
  assert.ok(cards.every((card) => card.querySelectorAll("a[href*='/jobs/view/']").length === 1));
});

test("Indeed legacy and renamed provider containers remain supported", () => {
  const page = fixture(`<div id="mosaic-provider-jobcards-extra"><div data-testid="slider_item"><div class="job_seen_beacon"><span data-testid="company-name">Synthetic Employer</span></div></div></div>`);
  assert.equal(page.cards.findJobCards("indeed").length, 1);
});

test("confidential employer labels have no company badges on LinkedIn or Indeed", () => {
  const labels = ["Confidential", " (CONFIDENTIAL–Company) ", "CONFIDENCIAL", "Empresa   Confidencial"];
  for (const site of ["linkedin", "indeed"]) {
    const page = fixture(labels.map((label, id) => site === "linkedin"
      ? `<li data-job-id="${id + 1}"><a href="/jobs/view/${id + 1}">Example Engineer</a><a href="/company/example">${label}</a></li>`
      : `<div class="job_seen_beacon" data-jk="${id + 1}"><h2 class="jobTitle">Example Engineer</h2><span data-testid="company-name">${label}</span></div>`).join(""), site);
    page.cards.initCardBadges(undefined, labels.map((company) => ({ company, status: "Applied" })), labels);
    assert.equal(page.document.querySelectorAll(".jtIgnoredCompanyBadge, .jtCompanyHistoryBadge, [data-jt-flagged-job]").length, 0);
  }
});

test("title rules match whole words and literal phrases in LinkedIn titles only", () => {
  const page = fixture(`
    <li data-job-id="1"><a href="/jobs/view/1"><span aria-hidden="true">Senior SALES  Engineer</span><span class="visually-hidden">Senior SALES  Engineer</span></a></li>
    <li data-job-id="2"><a href="/jobs/view/2">Salesforce Developer</a><a href="/company/synthetic">Sales Engineering</a></li>
    <div componentkey="job-card-component-ref-3"><p>C++ Developer</p><p>Synthetic Employer</p></div>`);
  page.cards.initCardBadges(undefined, [], [], ["sales engineer", "sales", "C++"]);
  assert.equal(page.document.querySelector('[data-job-id="1"] .jtIgnoredTitleBadge')?.textContent, "Ignored title");
  assert.match(page.document.querySelector('[data-job-id="1"] .jtIgnoredTitleBadge').title, /sales engineer/);
  assert.equal(page.document.querySelector('[data-job-id="2"] .jtIgnoredTitleBadge'), null);
  assert.match(page.document.querySelector('[componentkey] .jtIgnoredTitleBadge').title, /C\+\+/);
});

test("Indeed title badges refresh when rules or card titles change", async () => {
  const page = fixture(`<div class="job_seen_beacon" data-jk="1"><h2 class="jobTitle"><a data-jk="1">Sales Engineer</a></h2><span data-testid="company-name">Synthetic Employer</span></div>`, "indeed");
  const selectBadge = () => page.document.querySelector(".jtIgnoredTitleBadge");
  page.cards.initCardBadges(undefined, [], ["Synthetic Employer"], []);
  assert.equal(selectBadge(), null);
  await page.updateSettings({ ignoredTitleKeywords: [" SALES  engineer "], ignoredCompanies: ["Synthetic Employer"] });
  assert.ok(selectBadge());
  assert.ok(page.document.querySelector(".jtIgnoredCompanyBadge"));
  page.document.querySelector("a").textContent = "Software Engineer";
  page.update();
  assert.equal(selectBadge(), null);
  await page.updateSettings({ ignoredTitleKeywords: ["Software"] });
  assert.ok(selectBadge());
  selectBadge().remove();
  page.update();
  assert.ok(selectBadge());
  await page.updateSettings({ ignoredTitleKeywords: [] });
  assert.equal(selectBadge(), null);
});

test("filter mode marks only warning cards and restores the same rows without dismissing them", async () => {
  const page = fixture(`<ul>
    <li data-job-id="1"><a href="/jobs/view/1">Sales Engineer</a></li>
    <li data-job-id="2"><a href="/jobs/view/2">Developer</a><a href="/company/ignored">Synthetic Ignored</a></li>
    <li data-job-id="3"><a href="/jobs/view/3">Developer</a><a href="/company/prior">Synthetic Prior</a></li>
    <li data-job-id="4"><a href="/jobs/view/4">Developer</a><a href="/company/saved">Synthetic Saved</a></li>
    </ul>`);
  const { cards, document } = page;
  const applied = { company: "Synthetic Prior", status: "Applied" };
  const saved = { company: "Synthetic Saved", status: "Saved" };
  cards.initCardBadges(undefined, [applied, saved], ["Synthetic Ignored"], ["Sales Engineer"]);
  await new Promise(setImmediate);
  const hiddenRows = () => [...document.querySelectorAll('[data-jt-hide-flagged-jobs] [data-jt-flagged-job]')].map((card) => card.dataset.jobId);

  assert.equal(cards.getHideFlaggedJobs(), false);
  assert.deepEqual(hiddenRows(), []);
  await cards.setHideFlaggedJobs(true);
  assert.equal(cards.getHideFlaggedJobs(), true);
  assert.deepEqual(hiddenRows(), ["1", "2", "3"]);
  const css = document.querySelector("#jt-card-badge-style").textContent;
  assert.match(css, /\[data-jt-hide-flagged-jobs\] \[data-jt-flagged-job\],[^{}]+\{\s*display: none !important;/);
  await page.updateApplications([applied, { ...saved, status: "Applied" }]);
  assert.ok(hiddenRows().includes("4"));
  const rows = [...document.querySelectorAll("li")];
  await cards.setHideFlaggedJobs(false);
  assert.deepEqual(hiddenRows(), []);
  assert.deepEqual([...document.querySelectorAll("li")], rows);
  assert.equal(page.clicks(), 0);
});

test("filter mode collapses the list wrapper around a semantic card", async () => {
  const page = fixture(`<ul><li><div componentkey="job-card-component-ref-1"><p>Sales Engineer</p><p>Synthetic Employer</p></div></li></ul>`);
  const { cards, document } = page;
  cards.initCardBadges(undefined, [], [], ["Sales Engineer"]);
  await cards.setHideFlaggedJobs(true);
  const css = document.querySelector("#jt-card-badge-style").textContent;
  const wrapperSelector = css.split("{")[0].trim().split(",\n")[1];
  assert.equal(document.querySelector(wrapperSelector), document.querySelector("li"));
});

test("filter mode handles new and reused result cards and updates when ignore rules change", async () => {
  const page = fixture();
  const { cards, document } = page;
  cards.initCardBadges(undefined, [], [], ["Sales Engineer"]);
  await cards.setHideFlaggedJobs(true);
  document.body.innerHTML = '<li data-job-id="1"><a href="/jobs/view/1">Sales Engineer</a></li>';
  const row = document.querySelector("li");
  const link = row.querySelector("a");
  page.update();
  assert.ok(row.hasAttribute("data-jt-flagged-job"));
  link.textContent = "Developer";
  page.update();
  assert.equal(row.hasAttribute("data-jt-flagged-job"), false);
  await page.updateSettings({ ignoredTitleKeywords: ["Developer"] });
  assert.ok(row.hasAttribute("data-jt-flagged-job"));
  row.removeAttribute("data-job-id");
  link.href = "/unrelated";
  page.update();
  assert.equal(row.hasAttribute("data-jt-flagged-job"), false);
});

test("results view follows the saved choice in open tabs and newly loaded pages", async () => {
  const shared = { values: {}, listeners: new Set() };
  const linkedInResult = '<li data-job-id="1"><a href="/jobs/view/1">Sales Engineer</a></li>';
  const first = fixture(linkedInResult, "linkedin", shared);
  const second = fixture('<div class="job_seen_beacon" data-jk="1"><a data-jk="1">Sales Engineer</a></div>', "indeed", shared);
  const hiddenCard = (page) => page.document.querySelector('[data-jt-hide-flagged-jobs] [data-jt-flagged-job]');
  const changes = [];
  second.cards.subscribeHideFlaggedJobs(() => changes.push(second.cards.getHideFlaggedJobs()));
  for (const page of [first, second]) page.cards.initCardBadges(undefined, [], [], ["Sales Engineer"]);

  // The initial empty read is still pending when the other tab saves its choice.
  await first.cards.setHideFlaggedJobs(true);
  assert.ok(hiddenCard(first));
  assert.ok(hiddenCard(second));
  assert.deepEqual(changes, [true]);

  const reloaded = fixture(linkedInResult, "linkedin", shared);
  reloaded.cards.initCardBadges(undefined, [], [], ["Sales Engineer"]);
  await new Promise(setImmediate);
  assert.ok(hiddenCard(reloaded));

  await second.cards.setHideFlaggedJobs(false);
  for (const page of [first, second, reloaded]) assert.equal(hiddenCard(page), null);
  assert.deepEqual(changes, [true, false]);
});

test("no saved resume requests direct user upload without clicking a file chooser", async () => {
  const page = fixture(`<input type="file" name="resume" hidden><label>Upload resume</label>`);
  const result = await page.engine.attachStoredResume({});
  assert.equal(result.opened, false);
  assert.equal(result.review.status, "confirmation");
  assert.equal(page.clicks(), 0);
});

test("saved files attach to hidden inputs without clicking or opening a chooser", async () => {
  const page = fixture(`<input type="file" name="resume" hidden><input type="file" name="coverLetter" hidden>`);
  const profile = {
    resumeFile: { name: "synthetic.pdf", type: "application/pdf", dataUrl: "data:application/pdf;base64,JVBERg==" },
    coverLetterFile: { name: "synthetic-letter.pdf", type: "application/pdf", dataUrl: "data:application/pdf;base64,JVBERg==" }
  };
  assert.equal((await page.engine.attachStoredResume(profile)).review.status, "filled");
  assert.equal((await page.engine.attachStoredCoverLetter(profile)).review.status, "filled");
  assert.equal(page.document.querySelector('[name="resume"]').files[0].name, "synthetic.pdf");
  assert.equal(page.document.querySelector('[name="coverLetter"]').files[0].name, "synthetic-letter.pdf");
  assert.equal(page.clicks(), 0);
});

test("lazy upload controls request manual action instead of opening a blocked chooser", async () => {
  const page = fixture(`<button>Upload resume</button><button>Upload cover letter</button>`);
  const file = { name: "synthetic.pdf", type: "application/pdf", dataUrl: "data:application/pdf;base64,JVBERg==" };
  assert.equal((await page.engine.attachStoredResume({ resumeFile: file })).review.status, "confirmation");
  assert.equal((await page.engine.attachStoredCoverLetter({ coverLetterFile: file })).review.status, "confirmation");
  assert.equal(page.clicks(), 0);
});
