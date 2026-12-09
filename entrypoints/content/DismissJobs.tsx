import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { ExtensionMessage } from "../../lib/schema";
import { getSettings } from "../../lib/storage";
import {
  getHideFlaggedJobs,
  setHideFlaggedJobs,
  subscribeHideFlaggedJobs,
} from "./cardBadges";
import {
  dismissController,
  matchingCards,
  type DismissData,
  type DismissProgress,
} from "./dismissController";
import { searchContextKey, siteKey, titleRules } from "./jobCards";

export default function DismissJobs() {
  const data = useRef<DismissData>({
    applications: [],
    ignoredCompanies: [],
    ignoredTitles: [],
    demoMode: true,
  });
  const [ready, setReady] = useState(false);
  const [count, setCount] = useState(0);
  const [demo, setDemo] = useState(false);
  const hideFlagged = useSyncExternalStore(
    subscribeHideFlaggedJobs,
    getHideFlaggedJobs,
  );
  const [savingView, setSavingView] = useState(false);
  const [viewError, setViewError] = useState("");
  const [progress, setProgress] = useState<DismissProgress>({
    running: false,
    total: 0,
    dismissed: 0,
    skipped: 0,
    message: "",
  });
  const supported = !!siteKey();

  useEffect(() => {
    if (hideFlagged) dismissController.stop();
  }, [hideFlagged]);

  const saveView = async (hide: boolean) => {
    setSavingView(true);
    setViewError("");
    try {
      await setHideFlaggedJobs(hide);
    } catch {
      setViewError("Could not save the results view. Try again.");
    } finally {
      setSavingView(false);
    }
  };

  useEffect(() => {
    if (!supported) return;
    let disposed = false;
    let revision = 0;
    let timer = 0;
    const initialSearch = searchContextKey(location.href);
    const refreshCount = () => setCount(matchingCards(data.current).length);
    const load = async () => {
      const request = ++revision;
      setReady(false);
      try {
        const [settings, response] = await Promise.all([
          getSettings(),
          chrome.runtime.sendMessage({
            kind: "LIST_APPLICATIONS",
          } satisfies ExtensionMessage),
        ]);
        if (disposed || request !== revision) return;
        if (!response?.ok) throw new Error("Could not load matching rules.");
        data.current = {
          applications: response.applications,
          ignoredCompanies: settings.ignoredCompanies,
          ignoredTitles: titleRules(settings.ignoredTitleKeywords),
          demoMode: settings.demoMode,
        };
        setDemo(settings.demoMode);
        setReady(true);
        refreshCount();
      } catch {
        if (!disposed && request === revision) {
          dismissController.stop();
          setProgress((current) => ({
            ...current,
            message:
              "Could not load matching rules. Reopen the sidebar to retry.",
          }));
        }
      }
    };
    const onStorage = (
      changes: Record<string, chrome.storage.StorageChange>,
      area: string,
    ) => {
      if (area !== "local" || (!changes.settings && !changes.applicationsRev))
        return;
      // Tracking a new application in another tab refreshes eligibility without
      // cancelling the original batch. Settings changes still stop the run.
      if (changes.settings) dismissController.stop();
      void load();
    };
    const observer = new MutationObserver(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(refreshCount, 150);
    });
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
    });
    const navigationTimer = window.setInterval(() => {
      if (searchContextKey(location.href) !== initialSearch)
        dismissController.stop();
    }, 100);
    chrome.storage.onChanged.addListener(onStorage);
    void load();
    return () => {
      disposed = true;
      dismissController.stop();
      observer.disconnect();
      window.clearTimeout(timer);
      window.clearInterval(navigationTimer);
      chrome.storage.onChanged.removeListener(onStorage);
    };
  }, [supported]);

  if (!supported) return null;
  return (
    <section className="jtDismiss" aria-label="Job results controls">
      <div className="jtDismissHeading">
        <strong>Clean up results</strong>
        <span>{ready ? `${count} matching` : "Loading…"}</span>
      </div>
      <label className="jtField jtResultVisibility">
        <span>Results view</span>
        <select
          value={hideFlagged ? "hide" : "all"}
          disabled={hideFlagged === undefined || savingView || progress.running}
          onChange={(event) =>
            void saveView(event.currentTarget.value === "hide")
          }
        >
          <option value="all">Show all jobs</option>
          <option value="hide">Hide flagged jobs</option>
        </select>
      </label>
      {viewError && (
        <p className="jtError" role="status">
          {viewError}
        </p>
      )}
      <p>
        Flagged jobs have an ignored title, ignored company, or an employer you
        applied to before.
      </p>
      <div className="jtDismissActions">
        {progress.running ? (
          <button className="jtButton" onClick={() => dismissController.stop()}>
            Stop dismissing
          </button>
        ) : (
          <button
            className="jtButton"
            disabled={
              !ready || demo || !count || savingView || hideFlagged !== false
            }
            onClick={() =>
              void dismissController.start(() => data.current, setProgress)
            }
          >
            Dismiss matching jobs
          </button>
        )}
        <small>
          {hideFlagged
            ? "Switch to Show all jobs to dismiss"
            : "Changes site results · 1–2 seconds apart"}
        </small>
      </div>
      <p role="status" aria-live="polite">
        {demo ? "Unavailable in demo mode." : progress.message}
        {progress.total > 0 &&
          ` ${progress.dismissed}/${progress.total} dismissed${progress.skipped ? ` · ${progress.skipped} skipped` : ""}.`}
      </p>
    </section>
  );
}
