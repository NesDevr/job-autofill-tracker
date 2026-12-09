import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { parseHTML } from "linkedom";
import { build } from "esbuild";

const { outputFiles } = await build({
  stdin: {
    contents: `export { DismissController, matchingCards } from "./entrypoints/content/dismissController.ts";
      export { titleRules } from "./entrypoints/content/jobCards.ts";`,
    resolveDir: process.cwd()
  },
  bundle: true, format: "iife", globalName: "dismiss", write: false
});
const linkedin = (id, company = "Synthetic Ignored", control = '<button aria-label="Dismiss Example Engineer job">×</button>') => `<li data-job-id="${id}"><a href="/jobs/view/${id}">Example Engineer</a><a href="/company/synthetic">${company}</a>${control}</li>`;
const indeed = (id, control) => `<div class="job_seen_beacon" data-jk="${id}"><span data-testid="company-name">Synthetic Ignored</span>${control}</div>`;
const indeedHome = (control) => `<div id="mosaic-provider-jobcards"><ul>${["a", "b"].map(id => `<li><div><div data-testid="slider_item">${indeed(id, control)}</div></div></li>`).join("")}</ul></div>`;

function fixture(html, site = "linkedin", random = .5) {
  const { window, document } = parseHTML(`<html><body>${html}</body></html>`);
  const location = new URL(`https://www.${site}.com/jobs/search`);
  let now = 0, nextId = 0;
  const timers = new Map();
  const clicks = [], reports = [];
  const data = { applications: [], ignoredCompanies: ["Synthetic Ignored"], ignoredTitles: [], demoMode: false };
  const math = Object.create(Math);
  math.random = () => random;
  window.HTMLElement.prototype.getBoundingClientRect = function () { return { width: this.hasAttribute("hidden") ? 0 : 100 }; };
  let onClick = (el) => el.closest('li, .job_seen_beacon')?.remove();
  window.HTMLElement.prototype.click = function () { clicks.push({ element: this, time: now }); onClick(this); };
  const context = vm.createContext({
    window, document, location, URL, Math: math, AbortController, getComputedStyle: () => ({ visibility: "visible" }),
    setTimeout(fn, delay) { const id = ++nextId; timers.set(id, { fn, due: now + delay, delay }); return id; },
    clearTimeout(id) { timers.delete(id); }
  });
  vm.runInContext(outputFiles[0].text, context);
  const controller = new context.dismiss.DismissController();
  const flush = async () => { for (let i = 0; i < 15; i++) await Promise.resolve(); };
  return {
    document, window, location, data, clicks, reports, controller, timers,
    match: () => context.dismiss.matchingCards(data),
    setIgnoredTitles: (keywords) => { data.ignoredTitles = context.dismiss.titleRules(keywords); },
    setClick(fn) { onClick = fn; },
    start: () => controller.start(() => data, (progress) => reports.push(progress)),
    async tick() {
      await flush();
      const timer = [...timers.entries()].sort((a, b) => a[1].due - b[1].due)[0];
      if (timer) { timers.delete(timer[0]); now = timer[1].due; timer[1].fn(); }
      await flush();
    },
    async drain() { for (let i = 0; i < 80; i++) { await flush(); if (!timers.size) break; await this.tick(); } }
  };
}

test("matches ignored and prior-company cards, excluding Saved/outreach and duplicate identities", () => {
  const page = fixture(linkedin(1) + linkedin(1) + linkedin(2, "Synthetic Prior") + linkedin(3, "Synthetic Saved") + linkedin(4, "Synthetic Outreach") + linkedin(5, "Synthetic Other"));
  page.data.applications = [
    { company: "Synthetic Prior", status: "Applied" },
    { company: "Synthetic Saved", status: "Saved" },
    { company: "Synthetic Outreach", status: "Applied", outreach: {} }
  ];
  assert.equal(page.match().length, 2);
  page.data.demoMode = true;
  assert.equal(page.match().length, 0);
});

test("dismisses title-only matches and counts jobs matching both rules once", async () => {
  const page = fixture(`
    <li data-job-id="1"><a href="/jobs/view/1">Senior SALES Engineer</a><button aria-label="Dismiss job">×</button></li>
    <li data-job-id="2"><a href="/jobs/view/2">Sales Engineer</a><a href="/company/synthetic">Synthetic Ignored</a><button aria-label="Dismiss job">×</button></li>
    <li data-job-id="3"><a href="/jobs/view/3">Presales Engineer</a><a href="/company/sales">Sales Engineer Co</a><button aria-label="Dismiss job">×</button></li>
    <li data-job-id="4"><a href="/jobs/view/4">Developer</a><span class="jtIgnoredTitleBadge">Ignored title</span><button aria-label="Dismiss job">×</button></li>
    <article data-testid="job-card"><span data-test-job-card-title>Sales Engineer</span><button aria-label="Dismiss job">×</button></article>
  `);
  page.setIgnoredTitles(["sales engineer", "ignored title"]);
  assert.equal(page.match().length, 2);
  const run = page.start();
  await page.drain();
  await run;
  assert.equal(page.reports.at(-1).dismissed, 2);
  assert.deepEqual(Array.from(page.document.querySelectorAll("li"), (card) => card.dataset.jobId), ["3", "4"]);
});

test("confidential postings remain eligible for title-based dismissal only", () => {
  const page = fixture(linkedin(1, "Empresa Confidencial") + linkedin(2, "Empresa CONFIDENCIAL"));
  page.data.ignoredCompanies = ["Empresa Confidencial"];
  page.data.applications = [{ company: "Empresa Confidencial", status: "Applied" }];
  assert.equal(page.match().length, 0);
  page.setIgnoredTitles(["example engineer"]);
  assert.equal(page.match().length, 2);
});

test("rechecks a pending Indeed title match before dismissing", async () => {
  const page = fixture(`
    <div class="job_seen_beacon" data-jk="1"><h2 class="jobTitle">Sales Engineer</h2><button aria-label="Dismiss job">×</button></div>
    <div class="job_seen_beacon" data-jk="2"><h2 class="jobTitle">Sales Engineer</h2><button aria-label="Dismiss job">×</button></div>
  `, "indeed");
  page.setIgnoredTitles(["Sales Engineer"]);
  const run = page.start();
  assert.equal(page.clicks.length, 1);
  page.document.querySelector('[data-jk="2"] h2').textContent = "Software Engineer";
  await page.drain();
  await run;
  assert.equal(page.reports.at(-1).dismissed, 1);
  assert.equal(page.reports.at(-1).skipped, 1);
  assert.ok(page.document.querySelector('[data-jk="2"]'));
});

test("a replacement card losing its title match does not confirm dismissal", async () => {
  const page = fixture(linkedin(1, "Synthetic Other"));
  page.setIgnoredTitles(["example engineer"]);
  page.setClick((element) => {
    element.closest("li").outerHTML = linkedin(1, "Synthetic Other").replaceAll("Example Engineer", "Updated Title");
  });
  const run = page.start();
  await page.drain();
  await run;
  assert.equal(page.clicks.length, 1);
  assert.equal(page.reports.at(-1).dismissed, 0);
  assert.match(page.reports.at(-1).message, /did not confirm/);
});

test("sequential 1–2 second pacing snapshots loaded identities and prevents concurrent runs", async () => {
  const page = fixture(linkedin(1) + linkedin(2));
  const run = page.start();
  await page.controller.start(() => page.data, () => assert.fail("second run started"));
  page.document.body.insertAdjacentHTML("beforeend", linkedin(3));
  await page.drain();
  await run;
  assert.equal(page.clicks.length, 2);
  assert.equal(page.clicks[1].time - page.clicks[0].time, 1500);
  assert.equal(page.reports.at(-1).dismissed, 2);
  assert.equal(page.match().length, 1);
});

test("random pacing reaches the 1-second and 2-second bounds", async () => {
  for (const [random, delay] of [[0, 1000], [.999999, 2000]]) {
    const page = fixture(linkedin(1) + linkedin(2), "linkedin", random);
    const run = page.start(); await page.drain(); await run;
    assert.equal(page.clicks[1].time - page.clicks[0].time, delay);
  }
});

test("semantic LinkedIn cards use the inner dismiss button and company fallback", async () => {
  const page = fixture('<div role="button" componentkey="job-card-component-ref-123"><p>Example Engineer</p><p>Synthetic Ignored<span class="jtIgnoredCompanyBadge">Ignored company</span></p><button aria-label="Dismiss Example Engineer job">×</button></div>');
  page.setClick((el) => el.parentElement.remove());
  await page.start();
  assert.equal(page.clicks.length, 1);
  assert.equal(page.clicks[0].element.tagName, "BUTTON");
  assert.equal(page.reports.at(-1).dismissed, 1);
});

test("badge text alone cannot make a company eligible", () => {
  const page = fixture(linkedin(1, 'Synthetic Other<span class="jtIgnoredCompanyBadge">Ignored company</span>'));
  assert.equal(page.match().length, 0);
});

test("a card replaced after clicking requires actual dismissal confirmation", async () => {
  const page = fixture(linkedin(1) + linkedin(2));
  page.setClick((el) => { el.closest("li").outerHTML = linkedin(1); });
  const run = page.start(); await page.drain(); await run;
  assert.equal(page.clicks.length, 1);
  assert.equal(page.reports.at(-1).dismissed, 0);
  assert.match(page.reports.at(-1).message, /did not confirm/);
});

test("Stop interrupts pending delay, and another click can start a new run", async () => {
  const page = fixture(linkedin(1) + linkedin(2));
  const run = page.start();
  await Promise.resolve();
  page.controller.stop();
  await run;
  assert.equal(page.clicks.length, 1);
  assert.equal(page.timers.size, 0);
  await page.start();
  assert.equal(page.clicks.length, 2);
});

test("re-rendered cards are reacquired, and recycled identities are never clicked", async () => {
  const page = fixture(linkedin(1) + linkedin(2) + linkedin(3));
  const run = page.start();
  page.document.querySelector('[data-job-id="2"]').outerHTML = linkedin(2);
  page.document.querySelector('[data-job-id="3"]').outerHTML = linkedin(99);
  await page.drain(); await run;
  assert.equal(page.clicks.length, 2);
  assert.equal(page.reports.at(-1).skipped, 1);
});

test("missing or unlabeled controls stop the batch without unrelated clicks", async () => {
  const page = fixture(linkedin(1, "Synthetic Ignored", '<button>×</button><button>Apply</button>') + linkedin(2));
  await page.start();
  assert.equal(page.clicks.length, 0);
  assert.match(page.reports.at(-1).message, /no recognized/);
});

test("unconfirmed dismissal stops without retries or further dismissals", async () => {
  const page = fixture(linkedin(1) + linkedin(2));
  page.setClick(() => {});
  const run = page.start(); await page.drain(); await run;
  assert.equal(page.clicks.length, 1);
  assert.match(page.reports.at(-1).message, /did not confirm/);
});

test("site dismissed state also confirms success", async () => {
  const page = fixture(linkedin(1));
  page.setClick((el) => { el.closest("li").innerHTML = "Job dismissed"; });
  await page.start();
  assert.equal(page.reports.at(-1).dismissed, 1);
});

test("LinkedIn recommendation confirmation advances the batch and excludes dismissed cards on restart", async () => {
  for (const apostrophe of ["'", "’"]) {
    const page = fixture(linkedin(1) + linkedin(2));
    page.setClick((el) => {
      const card = el.closest("li");
      el.remove();
      card.insertAdjacentHTML("beforeend", `<p>We won${apostrophe}t recommend this job anymore.</p><button aria-label="Undo dismissal">↶</button>`);
    });
    const run = page.start(); await page.drain(); await run;
    assert.equal(page.clicks.length, 2);
    assert.equal(page.clicks[1].time - page.clicks[0].time, 1500);
    assert.equal(page.reports.at(-1).dismissed, 2);
    assert.equal(page.reports.at(-1).message, "Finished loaded results.");
    assert.equal(page.match().length, 0);
    await page.start();
    assert.equal(page.clicks.length, 2);
  }
});

test("Indeed home confirms dismissal outside the retained slider card", async () => {
  const control = '<button aria-label="No me interesa">×</button>';
  const page = fixture(indeedHome(control), "indeed");
  page.setClick((el) => {
    el.closest("li").insertAdjacentHTML("beforeend", '<div><strong>Empleo oculto</strong><p>No te volveremos a mostrar este empleo.</p><button>Deshacer</button></div>');
  });
  const run = page.start(); await page.drain(); await run;
  assert.equal(page.clicks.length, 2);
  assert.equal(page.reports.at(-1).dismissed, 2);
  assert.equal(page.match().length, 0);
});

test("Indeed home ignores Spanish confirmation in another result row", async () => {
  const control = '<button aria-label="No me interesa">×</button>';
  const page = fixture(indeedHome(control), "indeed");
  page.setClick(() => {
    page.document.querySelector('[data-jk="b"]').closest("li").insertAdjacentHTML("beforeend", '<p>No te volveremos a mostrar este empleo.</p>');
  });
  const run = page.start(); await page.drain(); await run;
  assert.equal(page.clicks.length, 1);
  assert.equal(page.reports.at(-1).dismissed, 0);
  assert.match(page.reports.at(-1).message, /did not confirm/);
});

test("Indeed supports direct dismiss and an associated menu", async () => {
  for (const portal of [false, true]) {
    const page = fixture(indeed("a", '<button>Not interested</button>') + indeed("b", `<button aria-haspopup="menu" ${portal ? '' : 'aria-controls="actions"'} aria-label="Job actions">…</button>`), "indeed");
    page.setClick((el) => {
      if (el.hasAttribute("aria-haspopup")) {
        page.document.body.insertAdjacentHTML("beforeend", '<div id="actions" role="menu"><button role="menuitem">Not interested</button></div>');
      } else if (el.closest('[role="menu"]')) {
        page.document.querySelector('[data-jk="b"]').remove();
        el.closest('[role="menu"]').remove();
      } else el.closest('.job_seen_beacon').remove();
    });
    const run = page.start(); await page.drain(); await run;
    assert.equal(page.reports.at(-1).dismissed, 2);
    assert.equal(page.clicks.length, 3);
  }
});

test("navigation, page exit and changed eligibility stop pending actions", async () => {
  for (const reason of ["navigation", "pagehide", "eligibility"]) {
    const page = fixture(linkedin(1) + linkedin(2));
    const run = page.start();
    if (reason === "navigation") page.location.pathname = "/other";
    if (reason === "pagehide") page.window.dispatchEvent(new page.window.Event("pagehide"));
    if (reason === "eligibility") page.data.ignoredCompanies = [];
    await page.drain(); await run;
    assert.equal(page.clicks.length, 1, reason);
  }
});

test("selecting another job and switching away from the tab preserve the loaded batch", async () => {
  for (const site of ["linkedin", "indeed"]) {
    const html = site === "linkedin" ? linkedin(1) + linkedin(2) : indeed("a", '<button>Not interested</button>') + indeed("b", '<button>Not interested</button>');
    const page = fixture(html, site);
    page.location.search = site === "linkedin" ? "?keywords=synthetic&currentJobId=1" : "?q=synthetic&vjk=a";
    const run = page.start();
    page.location.searchParams.set(site === "linkedin" ? "currentJobId" : "vjk", "other");
    page.location.searchParams.set("trackingId", "synthetic-tracking");
    page.document.hidden = true;
    page.document.dispatchEvent(new page.window.Event("visibilitychange"));
    await page.drain(); await run;
    assert.equal(page.clicks.length, 2, site);
    assert.equal(page.reports.at(-1).dismissed, 2);
  }
});

test("query, filters and results-page changes still stop a running batch", async () => {
  for (const [site, name] of [["linkedin", "keywords"], ["linkedin", "f_WT"], ["linkedin", "start"], ["indeed", "q"], ["indeed", "fromage"], ["indeed", "start"]]) {
    const html = site === "linkedin" ? linkedin(1) + linkedin(2) : indeed("a", '<button>Not interested</button>') + indeed("b", '<button>Not interested</button>');
    const page = fixture(html, site);
    const run = page.start();
    page.location.searchParams.set(name, "changed");
    await page.drain(); await run;
    assert.equal(page.clicks.length, 1, `${site}: ${name}`);
  }
});

test("Stop cancels immediately even while the tab is hidden", async () => {
  const page = fixture(linkedin(1) + linkedin(2));
  const run = page.start();
  page.document.hidden = true;
  await Promise.resolve();
  page.controller.stop();
  await run;
  assert.equal(page.clicks.length, 1);
  assert.equal(page.timers.size, 0);
});

test("application refreshes recheck eligibility without adding newly eligible jobs to the batch", async () => {
  const page = fixture(linkedin(1) + linkedin(2) + linkedin(3, "Synthetic Newly Applied"));
  const run = page.start();
  page.data.applications = [{ company: "Synthetic Newly Applied", status: "Applied" }];
  page.document.hidden = true;
  await page.drain(); await run;
  assert.equal(page.reports.at(-1).dismissed, 2);
  assert.equal(page.clicks.length, 2);
  assert.equal(page.match().length, 1);
});

test("unexpected dialogs stop processing and demo mode never acts", async () => {
  const page = fixture(linkedin(1) + '<div role="dialog">Review</div>');
  await page.start();
  assert.equal(page.clicks.length, 0);
  assert.match(page.reports.at(-1).message, /dialog/);
  page.document.querySelector('[role="dialog"]').remove();
  page.data.demoMode = true;
  await page.start();
  assert.equal(page.clicks.length, 0);
});
