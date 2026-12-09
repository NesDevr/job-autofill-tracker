import { applicationsAtCompany, canonicalCompanyName, companyNameMatches, normalizeTitleKeyword } from "../../lib/jobs";
import type { Application } from "../../lib/schema";

const CARD_SELECTORS: Record<string, string> = {
  linkedin: "li[data-occludable-job-id], li[data-job-id], [componentkey^='job-card-component-ref-'], [data-testid='job-card']",
  indeed: "[id^='mosaic-provider-jobcards'] [data-testid='slider_item'], .job_seen_beacon, .jobsearch-ResultsList > li"
};

const COMPANY_SELECTORS: Record<string, string> = {
  linkedin: ".artdeco-entity-lockup__subtitle, .job-card-container__primary-description, .job-card-list__company-name, [data-test-job-card-company-name], a[href*='/company/']",
  indeed: "[data-testid='company-name'], .companyName"
};

const TITLE_SELECTORS: Record<string, string> = {
  linkedin: ".job-card-list__title, .job-card-container__link, [data-test-job-card-title], a[href*='/jobs/view/']",
  indeed: "a[data-jk], a[data-testid='job-title'], a.jcs-JobTitle, h2.jobTitle, [data-testid='job-title']"
};

export function siteKey(): string | undefined {
  if (location.hostname === "linkedin.com" || location.hostname.endsWith(".linkedin.com")) return "linkedin";
  if (location.hostname === "indeed.com" || location.hostname.endsWith(".indeed.com")) return "indeed";
  return undefined;
}

// Selection and attribution change while browsing the same results. Every other
// query parameter remains significant, including unknown/new search filters.
export function searchContextKey(href: string): string {
  const url = new URL(href);
  const ignored = new Set([
    "trackingId", "refId", "trk", "eBP", "origin", "originToLandingJobPostings"
  ]);
  if (url.hostname === "linkedin.com" || url.hostname.endsWith(".linkedin.com")) {
    ignored.add("currentJobId");
  }
  if (url.hostname === "indeed.com" || url.hostname.endsWith(".indeed.com")) {
    for (const name of ["vjk", "jk", "jobKey", "from", "tk", "advn"]) ignored.add(name);
  }
  for (const name of Array.from(url.searchParams.keys())) {
    if (ignored.has(name) || name.startsWith("utm_")) url.searchParams.delete(name);
  }
  url.searchParams.sort();
  url.hash = "";
  return url.href;
}

export function companyText(element: HTMLElement): string {
  const copy = element.cloneNode(true) as HTMLElement;
  copy.querySelectorAll(".jtCompanyHistoryBadge, .jtIgnoredCompanyBadge").forEach((badge) => badge.remove());
  return (copy.textContent ?? "").trim().split("\n")[0].trim();
}

export function cardKey(card: HTMLElement, company: string): string {
  const componentKey = card.getAttribute("componentkey") ?? "";
  const linkIds = new Set(Array.from(card.querySelectorAll<HTMLAnchorElement>("a[href*='/jobs/view/'], a[href*='jk=']")).map((link) => {
    const url = new URL(link.getAttribute("href")!, location.href);
    return url.pathname.match(/\/jobs\/view\/([^/?#]+)/)?.[1] ?? url.searchParams.get("jk") ?? url.searchParams.get("vjk");
  }).filter(Boolean));
  if (linkIds.size > 1) return "";
  const jobId = card.getAttribute("data-occludable-job-id")
    ?? card.getAttribute("data-job-id")
    ?? card.getAttribute("data-jk")
    ?? card.querySelector("[data-jk]")?.getAttribute("data-jk")
    ?? Array.from(linkIds)[0]
    ?? componentKey.replace("job-card-component-ref-", "");
  return jobId ? `${jobId}:${canonicalCompanyName(company)}` : "";
}

export function findJobCards(site: string): HTMLElement[] {
  const cards = new Set(document.querySelectorAll<HTMLElement>(CARD_SELECTORS[site]));
  if (site === "linkedin") {
    // Semantic-search layouts change CSS classes independently of the traditional list.
    // Anchor identity plus a bounded card ancestor works without treating the entire list as a card.
    for (const link of document.querySelectorAll<HTMLAnchorElement>("a[href*='/jobs/view/']")) {
      if (Array.from(cards).some((card) => card.contains(link))) continue;
      let parent = link.parentElement;
      for (let depth = 0; parent && depth < 6; depth++, parent = parent.parentElement) {
        if (parent.matches("body, main, [role='main'], ul, ol, [role='list']")) break;
        const jobLinks = Array.from(parent.querySelectorAll<HTMLAnchorElement>("a[href*='/jobs/view/']"));
        const ids = new Set(jobLinks.map((anchor) => anchor.getAttribute("href")?.match(/\/jobs\/view\/([^/?#]+)/)?.[1]).filter(Boolean));
        if (ids.size > 1) break;
        if (parent.matches("li, article, [role='listitem']") || parent.querySelector(COMPANY_SELECTORS.linkedin)) {
          cards.add(parent);
          break;
        }
      }
    }
  }
  const candidates = Array.from(cards);
  return candidates.filter((card) => !candidates.some((other) => other !== card && other.contains(card)));
}

export function companyElementForCard(card: HTMLElement, site: string): HTMLElement | undefined {
  const knownElement = card.querySelector<HTMLElement>(COMPANY_SELECTORS[site]);
  if (knownElement) return knownElement;
  if (site !== "linkedin" || !card.getAttribute("componentkey")?.startsWith("job-card-component-ref-")) return undefined;
  return Array.from(card.querySelectorAll<HTMLElement>("p")).filter((element) => companyText(element))[1];
}

export function titleElementForCard(card: HTMLElement, site: string): HTMLElement | undefined {
  const knownElement = card.querySelector<HTMLElement>(TITLE_SELECTORS[site]);
  if (knownElement) return knownElement;
  if (site !== "linkedin" || !card.getAttribute("componentkey")?.startsWith("job-card-component-ref-")) return undefined;
  return Array.from(card.querySelectorAll<HTMLElement>("p")).find((element) => element.textContent?.trim());
}

export function cardTitle(element: HTMLElement | undefined): string {
  if (!element) return "";
  const hiddenText = ".visually-hidden, .sr-only";
  if (!element.querySelector(hiddenText)) return element.innerText || element.textContent || "";
  const copy = element.cloneNode(true) as HTMLElement;
  copy.querySelectorAll(hiddenText).forEach((node) => node.remove());
  return copy.textContent ?? "";
}

export function titleRules(keywords: string[]) {
  return keywords.flatMap((keyword) => {
    const normalized = normalizeTitleKeyword(keyword);
    if (!normalized) return [];
    const literal = normalized.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return [{ keyword, pattern: new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])${literal}(?![\\p{L}\\p{M}\\p{N}])`, "u") }];
  });
}

export function matchingTitleRule(title: string, rules: ReturnType<typeof titleRules>) {
  const normalized = normalizeTitleKeyword(title);
  return rules.find(({ pattern }) => pattern.test(normalized));
}

export function classifyCompany(company: string, applications: Application[], ignoredCompanies: string[]) {
  return {
    ignored: ignoredCompanies.some((ignored) => companyNameMatches(ignored, company)),
    priorApplications: applicationsAtCompany(applications, company)
  };
}
