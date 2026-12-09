import type { Application } from "../../lib/schema";
import {
  cardKey,
  cardTitle,
  classifyCompany,
  companyElementForCard,
  companyText,
  findJobCards,
  matchingTitleRule,
  searchContextKey,
  siteKey,
  titleElementForCard,
  titleRules,
} from "./jobCards";

export type DismissData = {
  applications: Application[];
  ignoredCompanies: string[];
  ignoredTitles: ReturnType<typeof titleRules>;
  demoMode: boolean;
};
export type DismissProgress = {
  running: boolean;
  total: number;
  dismissed: number;
  skipped: number;
  message: string;
};

function visible(element: HTMLElement): boolean {
  return (
    !element.closest('[hidden], [aria-hidden="true"]') &&
    getComputedStyle(element).visibility !== "hidden" &&
    element.getBoundingClientRect().width > 0
  );
}

function label(element: HTMLElement): string {
  return [
    element.getAttribute("aria-label"),
    element.getAttribute("title"),
    element.textContent,
  ]
    .filter(Boolean)
    .join(" ")
    .trim();
}

const DISMISS_LABEL =
  /\bdismiss\b.*\bjob\b|^dismiss$|\b(not interested|hide(?: this)? job)\b|descartar(?: empleo)?|no me interesa|ocultar empleo/i;

function dismissControl(root: ParentNode): HTMLElement | undefined {
  return Array.from(
    root.querySelectorAll<HTMLElement>(
      'button, [role="menuitem"], [role="button"]',
    ),
  ).find(
    (el) =>
      visible(el) &&
      !el.querySelector('button, [role="button"]') &&
      !el.matches(':disabled, [aria-disabled="true"]') &&
      DISMISS_LABEL.test(label(el)),
  );
}

function dismissed(card: HTMLElement, site: string): boolean {
  if (!card.isConnected) return true;
  if (
    /job dismissed|job hidden|job has been hidden|you won['’]t see this job|we won['’]t (?:show you this job|recommend this job anymore)|no longer interested|empleo descartado|empleo oculto|no volveremos a mostrarte este empleo/i.test(
      card.textContent ?? "",
    )
  ) return true;

  if (site !== "indeed") return false;
  // Indeed Home renders the confirmation outside the slider, inside the result list item.
  const row = card.closest<HTMLElement>('li, [role="listitem"]')
    ?? card.closest<HTMLElement>('[data-testid="slider_item"]')
    ?? card;
  return /no\s+te\s+volveremos\s+a\s+mostrar\s+este\s+empleo/i.test(
    row.textContent ?? "",
  );
}

function cardCompany(card: HTMLElement, site: string): string {
  const element = companyElementForCard(card, site);
  return element ? companyText(element) : "";
}

export function matchingCards(data: DismissData, site = siteKey()) {
  if (!site || data.demoMode) return [];
  const seen = new Set<string>();
  return findJobCards(site).flatMap((card) => {
    const company = cardCompany(card, site);
    const key = cardKey(card, company);
    if (!key || seen.has(key) || dismissed(card, site)) return [];
    const match = company
      ? classifyCompany(company, data.applications, data.ignoredCompanies)
      : undefined;
    const ignoredTitle =
      data.ignoredTitles.length &&
      matchingTitleRule(
        cardTitle(titleElementForCard(card, site)),
        data.ignoredTitles,
      );
    if (!ignoredTitle && !match?.ignored && !match?.priorApplications.length)
      return [];
    seen.add(key);
    return [{ key, card }];
  });
}

// A single controller is shared by sidebar mounts in this top-frame content script.
export class DismissController {
  private abort?: AbortController;
  stop() {
    this.abort?.abort();
  }

  async start(
    getData: () => DismissData,
    report: (progress: DismissProgress) => void,
  ): Promise<void> {
    if (this.abort || getData().demoMode) return;
    const site = siteKey();
    if (!site) return;
    const batch = matchingCards(getData(), site).map(({ key }) => key);
    const abort = new AbortController();
    this.abort = abort;
    const initialSearch = searchContextKey(location.href);
    const progress: DismissProgress = {
      running: true,
      total: batch.length,
      dismissed: 0,
      skipped: 0,
      message: "Dismissing loaded results…",
    };
    const check = () => {
      if (
        abort.signal.aborted ||
        searchContextKey(location.href) !== initialSearch ||
        getData().demoMode
      )
        throw new Error("Stopped.");
      if (
        Array.from(
          document.querySelectorAll<HTMLElement>(
            '[role="dialog"], [role="alertdialog"], dialog[open]',
          ),
        ).some(visible)
      ) {
        throw new Error(
          "Stopped: close the site's dialog before starting again.",
        );
      }
    };
    const wait = (ms: number) =>
      new Promise<void>((resolve, reject) => {
        const cancel = () => {
          clearTimeout(timer);
          reject(new Error("Stopped."));
        };
        const timer = setTimeout(() => {
          abort.signal.removeEventListener("abort", cancel);
          resolve();
        }, ms);
        abort.signal.addEventListener("abort", cancel, { once: true });
        if (abort.signal.aborted) cancel();
      });
    const until = async (predicate: () => boolean) => {
      for (let i = 0; i < 20; i++) {
        check();
        if (predicate()) return;
        await wait(100);
      }
      throw new Error(
        "Stopped: the site did not confirm the action. Review the result before restarting.",
      );
    };
    const stopOnExit = () => this.stop();
    window.addEventListener("pagehide", stopOnExit);
    report({ ...progress });
    try {
      for (const key of batch) {
        check();
        const current = matchingCards(getData(), site).find(
          (item) => item.key === key,
        );
        if (!current) {
          progress.skipped++;
          report({ ...progress });
          continue;
        }
        if (progress.dismissed)
          await wait(1000 + Math.floor(Math.random() * 1001));
        check();
        const target = matchingCards(getData(), site).find(
          (item) => item.key === key,
        );
        if (!target) {
          progress.skipped++;
          report({ ...progress });
          continue;
        }
        let control = dismissControl(target.card);
        if (!control && site === "indeed") {
          const menu = Array.from(
            target.card.querySelectorAll<HTMLElement>(
              "button[aria-haspopup], button[aria-controls]",
            ),
          ).find(
            (el) =>
              visible(el) &&
              !el.matches(':disabled, [aria-disabled="true"]') &&
              /more|options|menu|job actions|acciones|opciones|menú/i.test(
                label(el),
              ),
          );
          const menuId = menu?.getAttribute("aria-controls");
          if (!menu)
            throw new Error(
              "Stopped: this Indeed card has no recognized dismiss control.",
            );
          const existingMenus = new Set(
            Array.from(
              document.querySelectorAll<HTMLElement>('[role="menu"]'),
            ).filter(visible),
          );
          const openedMenu = () => {
            if (menuId) {
              const element = document.getElementById(menuId);
              return element && visible(element) ? element : undefined;
            }
            const menus = Array.from(
              document.querySelectorAll<HTMLElement>('[role="menu"]'),
            ).filter(
              (element) => visible(element) && !existingMenus.has(element),
            );
            return menus.length === 1 ? menus[0] : undefined;
          };
          check();
          menu.click();
          await until(() => !!openedMenu());
          control = dismissControl(openedMenu()!);
        }
        if (!control)
          throw new Error(
            "Stopped: this card has no recognized dismiss control.",
          );
        check();
        if (
          !matchingCards(getData(), site).some(
            (item) => item.key === key && item.card === target.card,
          )
        ) {
          throw new Error(
            "Stopped: the job card changed while its menu was open.",
          );
        }
        control.click();
        await until(() => {
          if (target.card.isConnected) return dismissed(target.card, site);
          return !findJobCards(site).some(
            (card) =>
              cardKey(card, cardCompany(card, site)) === key &&
              !dismissed(card, site),
          );
        });
        progress.dismissed++;
        report({ ...progress });
      }
      progress.message = batch.length
        ? "Finished loaded results."
        : "No matching loaded results.";
    } catch (error) {
      progress.message =
        error instanceof Error ? error.message : "Dismissal stopped.";
    } finally {
      window.removeEventListener("pagehide", stopOnExit);
      this.abort = undefined;
      report({ ...progress, running: false });
    }
  }
}

export const dismissController = new DismissController();
