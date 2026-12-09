import { scoreAffinity } from "../../lib/affinity";
import { cardKey, cardTitle, classifyCompany, companyElementForCard, companyText, findJobCards, matchingTitleRule, siteKey, titleElementForCard, titleRules } from "./jobCards";
export { findJobCards } from "./jobCards";
import { getSettings } from "../../lib/storage";
import type { Application, ExtensionMessage, Profile } from "../../lib/schema";

// Injects Simplify-style match-score pills onto job list cards on LinkedIn and
// Indeed search pages. Badges live in the page DOM (not the widget's shadow
// root), so styling is one prefixed <style> tag to avoid host-page collisions.

const STYLE_ID = "jt-card-badge-style";
const SCORED_ATTR = "data-jt-scored";
const FLAGGED_ATTR = "data-jt-flagged-job";
const HIDE_FLAGGED_ATTR = "data-jt-hide-flagged-jobs";
const HIDE_FLAGGED_KEY = "hideFlaggedJobs";
const RULE_BADGES = ".jtCompanyHistoryBadge, .jtIgnoredCompanyBadge, .jtIgnoredTitleBadge";

const BADGE_CSS = `
[${HIDE_FLAGGED_ATTR}] [${FLAGGED_ATTR}],
[${HIDE_FLAGGED_ATTR}] :is(li, [role="listitem"]):has(> [${FLAGGED_ATTR}]:only-child) {
  display: none !important;
}
.jtCardBadge {
  position: absolute;
  top: 8px;
  right: 8px;
  z-index: 5;
  padding: 2px 8px;
  border-radius: 999px;
  font: 700 11px/1.4 system-ui, sans-serif;
  color: #fff;
  pointer-events: none;
}
.jtCardBadgeHigh { background: #27745f; }
.jtCardBadgeMid { background: #b87918; }
.jtCardBadgeLow { background: #51606d; }
.jtCompanyHistoryBadge {
  display: inline-flex;
  align-items: center;
  margin-left: 6px;
  padding: 1px 6px;
  border: 1px solid #d09132;
  border-radius: 999px;
  background: #fff7e7;
  color: #7a4700;
  font: 800 10px/1.5 system-ui, sans-serif;
  letter-spacing: .01em;
  vertical-align: 1px;
  pointer-events: none;
}
.jtIgnoredCompanyBadge, .jtIgnoredTitleBadge {
  display: inline-flex;
  align-items: center;
  margin-left: 6px;
  padding: 1px 6px;
  border: 1px solid #c66161;
  border-radius: 999px;
  background: #fff0f0;
  color: #8b2525;
  font: 800 10px/1.5 system-ui, sans-serif;
  letter-spacing: .01em;
  vertical-align: 1px;
  pointer-events: none;
}
.jtIgnoredTitleBadge {
  width: fit-content;
}
@media (prefers-color-scheme: dark) {
  .jtCompanyHistoryBadge {
    border-color: #9a6a27;
    background: #302414;
    color: #f0bd66;
  }
  .jtIgnoredCompanyBadge, .jtIgnoredTitleBadge {
    border-color: #934848;
    background: #321b1b;
    color: #f19a9a;
  }
}
`;

let hideFlaggedJobs: boolean | undefined;
const visibilityListeners = new Set<() => void>();

export function getHideFlaggedJobs(): boolean | undefined {
  return hideFlaggedJobs;
}

export function subscribeHideFlaggedJobs(listener: () => void): () => void {
  visibilityListeners.add(listener);
  return () => { visibilityListeners.delete(listener); };
}

export async function setHideFlaggedJobs(hide: boolean): Promise<void> {
  await chrome.storage.local.set({ [HIDE_FLAGGED_KEY]: hide });
}

function applyHideFlaggedJobs(hide: boolean): void {
  if (hideFlaggedJobs === hide) return;
  hideFlaggedJobs = hide;
  document.documentElement.toggleAttribute(HIDE_FLAGGED_ATTR, hide);
  visibilityListeners.forEach((listener) => listener());
}

function badgeTier(score: number): string {
  if (score >= 70) return "jtCardBadgeHigh";
  if (score >= 40) return "jtCardBadgeMid";
  return "jtCardBadgeLow";
}

export function initCardBadges(profile: Profile | undefined, initialApplications: Application[], initialIgnoredCompanies: string[], initialIgnoredTitleKeywords: string[] = []): void {
  const site = siteKey();
  if (!site) return;
  let applications = initialApplications;
  let ignoredCompanies = initialIgnoredCompanies;
  let ignoredTitles = titleRules(initialIgnoredTitleKeywords);
  const titleBadges = new WeakMap<HTMLElement, HTMLElement>();
  let refreshRevision = 0;

  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = BADGE_CSS;
  document.head.appendChild(style);

  const scanCards = () => {
    // Empty, loading, and no-results searches are normal. The observer picks up cards later.
    const cards = new Set(findJobCards(site));
    for (const card of document.querySelectorAll<HTMLElement>(`[${FLAGGED_ATTR}]`)) {
      if (!cards.has(card)) {
        card.removeAttribute(FLAGGED_ATTR);
        card.removeAttribute(SCORED_ATTR);
      }
    }
    for (const card of cards) {
      const companyElement = companyElementForCard(card, site);
      const company = companyElement ? companyText(companyElement) : "";
      const titleElement = ignoredTitles.length ? titleElementForCard(card, site) : undefined;
      const title = cardTitle(titleElement);
      if (!company && !title && !card.hasAttribute(SCORED_ATTR)) continue;
      const key = JSON.stringify([cardKey(card, company), company, title]);
      const previousTitleBadge = titleBadges.get(card);
      if (card.getAttribute(SCORED_ATTR) === key && (!previousTitleBadge || previousTitleBadge.previousElementSibling === titleElement)) continue;
      card.querySelectorAll(`.jtCardBadge, ${RULE_BADGES}`).forEach((badge) => badge.remove());
      titleBadges.delete(card);
      card.removeAttribute(FLAGGED_ATTR);

      const text = profile && company ? card.innerText.slice(0, 1000) : "";
      const ignoredTitle = matchingTitleRule(title, ignoredTitles);
      if (titleElement && ignoredTitle) {
        const badge = document.createElement("span");
        badge.className = "jtIgnoredTitleBadge";
        badge.textContent = "Ignored title";
        badge.title = `Job title matches “${ignoredTitle.keyword}”`;
        titleElement.insertAdjacentElement("afterend", badge);
        titleBadges.set(card, badge);
      }
      const { ignored, priorApplications } = classifyCompany(company, applications, ignoredCompanies);
      if (companyElement && ignored) {
        const ignoredBadge = document.createElement("span");
        ignoredBadge.className = "jtIgnoredCompanyBadge";
        ignoredBadge.textContent = "Ignored company";
        ignoredBadge.title = `${company} is on your ignored-company list`;
        companyElement.appendChild(ignoredBadge);
      }

      if (companyElement && priorApplications.length > 0) {
        const historyBadge = document.createElement("span");
        historyBadge.className = "jtCompanyHistoryBadge";
        historyBadge.textContent = priorApplications.length === 1 ? "Applied before" : `Applied before · ${priorApplications.length}`;
        historyBadge.title = `${priorApplications.length} previous application${priorApplications.length === 1 ? "" : "s"} at ${company}`;
        companyElement.appendChild(historyBadge);
      }

      if (profile && text.trim()) {
        const { score, jobTermCount } = scoreAffinity(profile, text);
        // Cards without recognizable skill terms are common (title + company +
        // location only) — no badge is the honest signal there.
        if (jobTermCount > 0) {
          if (!card.style.position) card.style.position = "relative";
          const badge = document.createElement("span");
          badge.className = `jtCardBadge ${badgeTier(score)}`;
          badge.textContent = String(score);
          badge.title = "JobTracker skill match score";
          card.appendChild(badge);
        }
      }
      card.toggleAttribute(FLAGGED_ATTR, !!ignoredTitle || ignored || priorApplications.length > 0);
      card.setAttribute(SCORED_ATTR, key);
    }
  };

  let scanTimer = 0;
  const observer = new MutationObserver(() => {
    if (scanTimer) return;
    scanTimer = window.setTimeout(() => {
      scanTimer = 0;
      scanCards();
    }, 150);
  });
  observer.observe(document.body, {
    childList: true, subtree: true, characterData: true,
    attributeFilter: ["data-job-id", "data-occludable-job-id", "data-jk", "componentkey", "data-testid", "href"]
  });
  scanCards();

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    if (changes[HIDE_FLAGGED_KEY]) applyHideFlaggedJobs(changes[HIDE_FLAGGED_KEY].newValue === true);
    if (!changes.applicationsRev && !changes.settings) return;
    const revision = ++refreshRevision;
    void Promise.all([
      chrome.runtime.sendMessage({ kind: "LIST_APPLICATIONS" } satisfies ExtensionMessage),
      getSettings()
    ]).then(([response, settings]) => {
      if (revision !== refreshRevision) return;
      if (!response?.ok) throw new Error(response?.error ?? "Refreshing tracked companies failed.");
      applications = response.applications as Application[];
      ignoredCompanies = settings.ignoredCompanies;
      ignoredTitles = titleRules(settings.ignoredTitleKeywords);
      document.querySelectorAll(RULE_BADGES).forEach((badge) => badge.remove());
      document.querySelectorAll(`[${SCORED_ATTR}]`).forEach((card) => card.removeAttribute(SCORED_ATTR));
      scanCards();
    }).catch(() => {
      // Extension reloads invalidate the old content script; keep existing badges until page reload.
    });
  });

  // A change received during startup takes precedence over the initial read.
  void chrome.storage.local.get(HIDE_FLAGGED_KEY).then((result) => {
    if (hideFlaggedJobs === undefined) applyHideFlaggedJobs(result[HIDE_FLAGGED_KEY] === true);
  }).catch(() => {
    if (hideFlaggedJobs === undefined) applyHideFlaggedJobs(false);
  });
}
