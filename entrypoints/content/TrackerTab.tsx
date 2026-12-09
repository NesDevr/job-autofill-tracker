import { useCallback, useEffect, useState } from "react";
import { CvVersionSelect } from "../../components/CvVersionSelect";
import type { JobPostingDraft } from "../../lib/ai";
import { normalizeCompensationCurrency } from "../../lib/compensation";
import { applicationToClipboardText, isFollowUpDue, localDateISO, localTodayISO } from "../../lib/jobs";
import { changeUpworkStatus, UPWORK_PROPOSAL_STATUSES } from "../../lib/upwork";
import { changeOutreachStatus, opportunityStatus } from "../../lib/outreach";
import {
  APPLICATION_STATUSES,
  OUTREACH_STATUSES,
  type Application,
  type ApplicationStatus,
  type CompensationCurrency,
  type CompensationPeriod,
  type ExtensionMessage,
  type OutreachStatus,
  type UpworkProposalStatus
} from "../../lib/schema";

type TrackerStatusFilter = ApplicationStatus | OutreachStatus | "All";

const emptyManualDraft = {
  company: "",
  role: "",
  jobUrl: "",
  source: "Manual",
  status: "Applied" as ApplicationStatus,
  resumeVersion: "",
  compensationText: "",
  compensationCurrency: "" as CompensationCurrency,
  compensationMin: "",
  compensationMax: "",
  compensationPeriod: "" as CompensationPeriod
};

export default function TrackerTab({
  demoMode,
  freelanceOptions,
  onAddIgnoredCompany,
  ignoredTitleKeywords,
  onUpdateIgnoredTitleKeyword,
  onOpenDashboard
}: {
  demoMode: boolean;
  freelanceOptions: boolean;
  onAddIgnoredCompany: (company: string) => Promise<boolean>;
  ignoredTitleKeywords: string[];
  onUpdateIgnoredTitleKeyword: (value: string, remove?: boolean) => Promise<boolean>;
  onOpenDashboard: (applicationId?: number) => void;
}) {
  const [applications, setApplications] = useState<Application[]>([]);
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<TrackerStatusFilter>("All");
  const [manualOpen, setManualOpen] = useState(false);
  const [manualDraft, setManualDraft] = useState(emptyManualDraft);
  const [pasteOpen, setPasteOpen] = useState(false);
  const [postingText, setPostingText] = useState("");
  const [pasteCreating, setPasteCreating] = useState(false);
  const [dueOnly, setDueOnly] = useState(false);
  const [notice, setNotice] = useState("");
  const [ignoreDraft, setIgnoreDraft] = useState("");
  const [titleKeywordDraft, setTitleKeywordDraft] = useState("");
  const [savingIgnoreRule, setSavingIgnoreRule] = useState(false);

  const load = useCallback(async () => {
    const response = await chrome.runtime.sendMessage({ kind: "LIST_APPLICATIONS" } satisfies ExtensionMessage);
    if (!response?.ok) throw new Error(response?.error ?? "Loading tracked jobs failed.");
    setApplications(response.applications as Application[]);
  }, []);

  useEffect(() => {
    load().catch((error: unknown) => setNotice(error instanceof Error ? error.message : String(error)));
    const onStorage = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area !== "local") return;
      if (changes.applicationsRev) {
        void load().catch((error: unknown) => setNotice(error instanceof Error ? error.message : String(error)));
      }
    };
    chrome.storage.onChanged.addListener(onStorage);
    return () => chrome.storage.onChanged.removeListener(onStorage);
  }, [load]);

  async function addManual() {
    if (!freelanceOptions && manualDraft.source.trim().toLowerCase() === "upwork") {
      setNotice("Enable freelance options in Settings to add Upwork proposals.");
      return;
    }
    if (!manualDraft.company.trim() || !manualDraft.role.trim()) {
      setNotice("Company and role are required.");
      return;
    }
    setNotice("Creating...");
    try {
      const application: Application = {
        company: manualDraft.company.trim(),
        role: manualDraft.role.trim(),
        jobUrl: manualDraft.jobUrl.trim(),
        source: manualDraft.source.trim(),
        ...(manualDraft.resumeVersion ? { resumeVersion: manualDraft.resumeVersion } : {}),
        dateApplied: new Date().toISOString(),
        status: manualDraft.status,
        location: "",
        workMode: "",
        compensation: compensationFromDraft(manualDraft),
        jobDescription: "",
        interviewRound: 0,
        answersUsed: [],
        notes: "",
        upwork: manualDraft.source.trim().toLowerCase() === "upwork" ? {
          status: "Submitted",
          contractType: manualDraft.compensationPeriod === "hour" ? "hourly" : manualDraft.compensationPeriod === "one-time" ? "fixed" : "",
          proposedAmount: numberOrUndefined(manualDraft.compensationMin) ?? null,
          currency: manualDraft.compensationCurrency,
          baseConnects: null,
          boostBid: null,
          boostCharged: null
        } : undefined
      };
      const response = await chrome.runtime.sendMessage({ kind: "LOG_APPLICATION", application } satisfies ExtensionMessage);
      if (!response?.ok) throw new Error(response?.error ?? "Creating the tracker row failed.");
      setManualDraft(emptyManualDraft);
      setManualOpen(false);
      setNotice(demoMode ? "Demo mode: not saved." : "Manual tracker row created.");
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error));
    }
  }

  async function addPasted() {
    if (pasteCreating) return;
    setPasteCreating(true);
    setNotice("Reading posting...");
    try {
      const draftResponse = await chrome.runtime.sendMessage({
        kind: "AI_DRAFT_APPLICATION",
        postingText
      } satisfies ExtensionMessage);
      if (!draftResponse?.ok) throw new Error(draftResponse?.error ?? "Reading the posting failed.");
      const draft = draftResponse.draft as JobPostingDraft;
      if (draft.upwork && !freelanceOptions) throw new Error("Enable freelance options in Settings to add Upwork proposals.");
      const application: Application = {
        company: draft.company,
        role: draft.role,
        jobUrl: draft.jobUrl,
        source: draft.source || "Pasted",
        dateApplied: new Date().toISOString(),
        status: "Applied",
        location: draft.location,
        workMode: draft.workMode,
        compensation: draft.compensation,
        jobDescription: draft.jobDescription,
        upwork: draft.upwork,
        interviewRound: 0,
        answersUsed: [],
        notes: ""
      };
      const response = await chrome.runtime.sendMessage({ kind: "LOG_APPLICATION", application } satisfies ExtensionMessage);
      if (!response?.ok) throw new Error(response?.error ?? "Creating the tracker row failed.");
      setPostingText("");
      setPasteOpen(false);
      setNotice(demoMode ? "Demo mode: not saved." : `Tracked ${draft.company || "Company"} - ${draft.role || "Role"}.`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error));
    } finally {
      setPasteCreating(false);
    }
  }

  async function updateApplication(app: Application, patch: Partial<Application>) {
    try {
      if (!app.id) throw new Error("Tracked job is missing an id.");
      const response = await chrome.runtime.sendMessage({ kind: "UPDATE_APPLICATION", id: app.id, patch } satisfies ExtensionMessage);
      if (!response?.ok) throw new Error(response?.error ?? "Updating the tracked job failed.");
      setNotice(demoMode ? "Demo mode: not saved." : "Tracked job updated.");
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error));
    }
  }

  async function deleteApplication(app: Application) {
    try {
      if (!app.id) throw new Error("Tracked job is missing an id.");
      const response = await chrome.runtime.sendMessage({ kind: "DELETE_APPLICATION", id: app.id } satisfies ExtensionMessage);
      if (!response?.ok) throw new Error(response?.error ?? "Deleting the tracked job failed.");
      setNotice(demoMode ? "Demo mode: not saved." : "Tracked job deleted.");
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error));
    }
  }

  const now = Date.now();
  const today = new Date();
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  const shownApplications = freelanceOptions ? applications : applications.filter((app) => !app.upwork && !app.outreach);
  const stats = {
    dayCount: shownApplications.filter((app) => isSameLocalDay(new Date(app.dateApplied), today)).length,
    yesterdayCount: shownApplications.filter((app) => isSameLocalDay(new Date(app.dateApplied), yesterday)).length,
    weekCount: shownApplications.filter((app) => now - new Date(app.dateApplied).getTime() < 7 * 24 * 60 * 60 * 1000).length
  };

  const todayISO = localTodayISO();
  const dueApplications = shownApplications.filter((app) => isFollowUpDue(app, todayISO));

  const visibleApplications = shownApplications.filter((app) => {
    const trimmed = query.trim().toLowerCase();
    const matchesQuery = !trimmed || `${app.company} ${app.role} ${app.source} ${app.outreach?.status ?? app.status} ${app.outreach?.contactName ?? ""} ${app.outreach?.contactDetails ?? ""} ${app.notes}`.toLowerCase().includes(trimmed);
    const matchesStatus = statusFilter === "All" || opportunityStatus(app) === statusFilter;
    const matchesDue = !dueOnly || isFollowUpDue(app, todayISO);
    return matchesQuery && matchesStatus && matchesDue;
  });

  async function saveIgnoreRule(save: () => Promise<boolean>) {
    if (savingIgnoreRule) return false;
    setSavingIgnoreRule(true);
    try {
      return await save();
    } finally {
      setSavingIgnoreRule(false);
    }
  }

  return (
    <div className="jtMatch">
      {dueApplications.length > 0 && (
        <button className={dueOnly ? "jtDueBanner jtDueBannerActive" : "jtDueBanner"} onClick={() => setDueOnly(!dueOnly)}>
          {dueApplications.length} follow-up{dueApplications.length === 1 ? "" : "s"} due
          {dueOnly ? " - showing only these" : " - click to filter"}
        </button>
      )}
      <div className="jtStatRow">
        <Stat label="Today" value={stats.dayCount} />
        <Stat label="Yesterday" value={stats.yesterdayCount} />
        <Stat label="Last 7 days" value={stats.weekCount} />
      </div>
      <div className="jtRow">
        <button
          className={manualOpen ? "jtButton" : "jtButtonGhost"}
          onClick={() => {
            setManualOpen(!manualOpen);
            if (!manualOpen) setPasteOpen(false);
          }}
        >
          + New job
        </button>
        <button
          className={pasteOpen ? "jtButton" : "jtButtonGhost"}
          onClick={() => {
            setPasteOpen(!pasteOpen);
            if (!pasteOpen) setManualOpen(false);
          }}
        >
          Paste AI
        </button>
      </div>
      {manualOpen && (
        <div className="jtMatch">
          <label className="jtField">
            <span>Company</span>
            <input value={manualDraft.company} onChange={(event) => setManualDraft({ ...manualDraft, company: event.target.value })} />
          </label>
          <label className="jtField">
            <span>Role</span>
            <input value={manualDraft.role} onChange={(event) => setManualDraft({ ...manualDraft, role: event.target.value })} />
          </label>
          <label className="jtField">
            <span>Job URL</span>
            <input value={manualDraft.jobUrl} onChange={(event) => setManualDraft({ ...manualDraft, jobUrl: event.target.value })} />
          </label>
          <label className="jtField">
            <span>Compensation</span>
            <input value={manualDraft.compensationText} onChange={(event) => setManualDraft({ ...manualDraft, compensationText: event.target.value })} />
          </label>
          <div className="jtGrid2">
            <label className="jtField">
              <span>Source</span>
              <input value={manualDraft.source} onChange={(event) => setManualDraft({ ...manualDraft, source: event.target.value })} />
            </label>
            <label className="jtField">
              <span>CV version</span>
              <CvVersionSelect defaultLatest value={manualDraft.resumeVersion} onChange={(resumeVersion) => setManualDraft({ ...manualDraft, resumeVersion })} />
            </label>
            <label className="jtField">
              <span>Status</span>
              <select value={manualDraft.status} onChange={(event) => setManualDraft({ ...manualDraft, status: event.target.value as ApplicationStatus })}>
                {APPLICATION_STATUSES.map((status) => (
                  <option key={status}>{status}</option>
                ))}
              </select>
            </label>
          </div>
          <div className="jtGrid3">
            <label className="jtField">
              <span>Currency</span>
              <select
                value={manualDraft.compensationCurrency}
                onChange={(event) => setManualDraft({ ...manualDraft, compensationCurrency: event.target.value as CompensationCurrency })}
              >
                <option value="">Not set</option>
                <option value="MXN">MXN</option>
                <option value="USD">USD</option>
                <option value="EUR">EUR</option>
              </select>
            </label>
            <label className="jtField">
              <span>Min</span>
              <input
                inputMode="decimal"
                value={manualDraft.compensationMin}
                onChange={(event) => setManualDraft({ ...manualDraft, compensationMin: event.target.value })}
              />
            </label>
            <label className="jtField">
              <span>Max</span>
              <input
                inputMode="decimal"
                value={manualDraft.compensationMax}
                onChange={(event) => setManualDraft({ ...manualDraft, compensationMax: event.target.value })}
              />
            </label>
          </div>
          <label className="jtField">
            <span>Period</span>
            <select
              value={manualDraft.compensationPeriod}
              onChange={(event) => setManualDraft({ ...manualDraft, compensationPeriod: event.target.value as CompensationPeriod })}
            >
              <option value="">Not set</option>
              <option value="year">Year</option>
              <option value="month">Month</option>
              <option value="hour">Hour</option>
              <option value="one-time">One-time</option>
            </select>
          </label>
          <button className="jtButton" onClick={() => void addManual()}>
            Create tracker row
          </button>
        </div>
      )}
      {pasteOpen && (
        <div className="jtMatch">
          <textarea
            className="jtTextarea"
            rows={5}
            placeholder={freelanceOptions ? "Paste a job posting or Upwork proposal summary" : "Paste a job posting"}
            value={postingText}
            onChange={(event) => setPostingText(event.target.value)}
          />
          <button className="jtButton" disabled={pasteCreating || !postingText.trim()} onClick={() => void addPasted()}>
            {pasteCreating ? "Reading..." : "Create with AI"}
          </button>
        </div>
      )}
      <div className="jtRow">
        <input
          className="jtTextarea"
          aria-label="Search tracked jobs"
          placeholder="Search jobs"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <select
          className="jtTextarea"
          aria-label="Filter tracked jobs by status"
          value={statusFilter}
          onChange={(event) => setStatusFilter(event.target.value as TrackerStatusFilter)}
        >
          <option value="All">All</option>
          <optgroup label="Jobs">
            {APPLICATION_STATUSES.map((status) => <option key={status}>{status}</option>)}
          </optgroup>
          {freelanceOptions && <optgroup label="Local outreach">
            {OUTREACH_STATUSES.map((status) => <option key={status}>{status}</option>)}
          </optgroup>}
        </select>
      </div>
      <div className="jtTrackerSummary">
        <p className="jtMuted">{visibleApplications.length} tracked</p>
        <form
          className="jtIgnoreCompanyForm"
          onSubmit={(event) => {
            event.preventDefault();
            if (ignoreDraft.trim()) {
              void saveIgnoreRule(() => onAddIgnoredCompany(ignoreDraft)).then((saved) => {
                if (saved) setIgnoreDraft("");
              });
            }
          }}
        >
          <input
            aria-label="Company to ignore"
            placeholder="Company to ignore"
            value={ignoreDraft}
            disabled={savingIgnoreRule}
            onChange={(event) => setIgnoreDraft(event.target.value)}
          />
          <button
            className="jtIgnoreCompany"
            type="submit"
            disabled={savingIgnoreRule || !ignoreDraft.trim()}
          >
            Add
          </button>
        </form>
      </div>
      <div className="jtTitleIgnoreRules">
        <form
          className="jtIgnoreCompanyForm"
          onSubmit={(event) => {
            event.preventDefault();
            if (titleKeywordDraft.trim()) {
              void saveIgnoreRule(() => onUpdateIgnoredTitleKeyword(titleKeywordDraft)).then((saved) => {
                if (saved) setTitleKeywordDraft("");
              });
            }
          }}
        >
          <input
            aria-label="Job title word or phrase to ignore"
            placeholder="Title word or phrase to ignore"
            value={titleKeywordDraft}
            disabled={savingIgnoreRule}
            onChange={(event) => setTitleKeywordDraft(event.target.value)}
          />
          <button className="jtIgnoreCompany" type="submit" disabled={savingIgnoreRule || !titleKeywordDraft.trim()}>Add</button>
        </form>
        {ignoredTitleKeywords.length > 0 && (
          <ul className="jtIgnoredTitleKeywords" aria-label="Ignored title keywords">
            {ignoredTitleKeywords.map((keyword, index) => (
              <li key={`${index}:${keyword}`}>
                <button
                  className="jtIgnoreCompany"
                  type="button"
                  aria-label={`Remove ignored title keyword ${keyword}`}
                  disabled={savingIgnoreRule}
                  onClick={() => void saveIgnoreRule(() => onUpdateIgnoredTitleKeyword(keyword, true))}
                >
                  {keyword} <span aria-hidden="true">×</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      {shownApplications.length === 0 && <p className="jtMuted">New and tracked jobs will show here.</p>}
      {shownApplications.length > 0 && visibleApplications.length === 0 && <p className="jtMuted">No tracked jobs match this view.</p>}
      {visibleApplications.map((app) => (
        <TrackedJob
          app={app}
          key={app.id ?? `${app.company}-${app.role}-${app.dateApplied}`}
          onUpdate={(patch) => void updateApplication(app, patch)}
          onDelete={() => void deleteApplication(app)}
          onOpenDashboard={() => onOpenDashboard(app.id)}
        />
      ))}
      {notice && <p className="jtNotice">{notice}</p>}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <div className="jtStat">
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  );
}

function TrackedJob({
  app,
  onUpdate,
  onDelete,
  onOpenDashboard
}: {
  app: Application;
  onUpdate: (patch: Partial<Application>) => void;
  onDelete: () => void;
  onOpenDashboard: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [copied, setCopied] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1500);
    return () => window.clearTimeout(timer);
  }, [copied]);

  useEffect(() => {
    if (!confirmingDelete) return;
    const timer = window.setTimeout(() => setConfirmingDelete(false), 3000);
    return () => window.clearTimeout(timer);
  }, [confirmingDelete]);

  async function copyJob() {
    await navigator.clipboard.writeText(applicationToClipboardText(app));
    setCopied(true);
  }

  return (
    <article className="jtJobRow">
      <div className="jtJobRowTop">
        <button className="jtMiniButton" type="button" title={expanded ? "Collapse job" : "Expand job"} onClick={() => setExpanded(!expanded)}>
          {expanded ? "-" : "+"}
        </button>
        <div className="jtJobRowMain">
          <div className="jtJobRowTitle">
          <strong>{app.role || (app.outreach ? "Service" : "Role")}</strong>
            {app.outreach ? (
              <select
                aria-label={`Outreach status for ${app.company || "local business"}`}
                value={app.outreach.status}
                onChange={(event) => onUpdate(changeOutreachStatus(app, event.target.value as OutreachStatus))}
              >
                {OUTREACH_STATUSES.map((status) => <option key={status}>{status}</option>)}
              </select>
            ) : (
              <select
                aria-label={`Status for ${app.role || "tracked job"}`}
                value={app.status}
                onChange={(event) => onUpdate({ status: event.target.value as ApplicationStatus })}
              >
                {APPLICATION_STATUSES.map((status) => <option key={status}>{status}</option>)}
              </select>
            )}
          </div>
          <p className="jtJobRowCompany">{app.company || (app.outreach ? "Business" : "Company")}</p>
          {!app.outreach && <p className="jtJobRowCompany">Interview round: {app.interviewRound ?? 0}</p>}
          {app.upwork && <span className="jtUpworkBadge">Upwork · {app.upwork.status}</span>}
          {app.outreach && <span className="jtOutreachBadge">Local outreach · {app.outreach.status}</span>}
          {app.nextActionDate && <p className="jtJobRowCompany">Due {app.nextActionDate.slice(0, 10)}</p>}
        </div>
        <div className="jtJobRowActions">
          <button className="jtMiniButton" type="button" title="Copy all job details" onClick={() => void copyJob()}>
            {copied ? "Copied" : "Copy all"}
          </button>
          {app.jobUrl ? (
            <a className="jtMiniButton" href={app.jobUrl} target="_blank" rel="noreferrer" title="Open job">
              Open
            </a>
          ) : null}
        </div>
      </div>
      {expanded && (
        <div className="jtJobRowExpanded">
          <dl className="jtJobDetails">
            <div>
              <dt>Source</dt>
              <dd>{app.source || "Not set"}</dd>
            </div>
            <div>
              <dt>{app.outreach ? "Added" : "Applied"}</dt>
              <dd>{app.dateApplied ? localDateISO(app.dateApplied) : "Not set"}</dd>
            </div>
            <div>
              <dt>Location</dt>
              <dd>{app.location || "Not set"}</dd>
            </div>
            <div>
              <dt>Work mode</dt>
              <dd>{app.workMode || "Not set"}</dd>
            </div>
            <div className="jtJobDetailWide">
              <dt>Compensation</dt>
              <dd>{formatCompensation(app.compensation)}</dd>
            </div>
            <div>
              <dt>CV version</dt>
              <dd><CvVersionSelect value={app.resumeVersion} onChange={(resumeVersion) => onUpdate({ resumeVersion })} /></dd>
            </div>
            <div className="jtJobDetailWide">
              <dt>Job URL</dt>
              <dd>
                {app.jobUrl ? <a href={app.jobUrl} target="_blank" rel="noreferrer">{app.jobUrl}</a> : "Not set"}
              </dd>
            </div>
          </dl>
          {app.outreach && (
            <dl className="jtJobDetails">
              <div><dt>Contact</dt><dd>{app.outreach.contactName || "Not set"}</dd></div>
              <div><dt>Method</dt><dd>{app.outreach.contactMethod || "Not set"}</dd></div>
              <div className="jtJobDetailWide"><dt>Contact details</dt><dd>{app.outreach.contactDetails || "Not set"}</dd></div>
              <div><dt>First contacted</dt><dd>{app.outreach.contactedAt?.slice(0, 10) || "Not set"}</dd></div>
            </dl>
          )}
          {app.jobDescription && (
            <section className="jtJobTextBlock">
              <strong>Job description</strong>
              <p>{app.jobDescription}</p>
            </section>
          )}
          {app.answersUsed.length > 0 && (
            <section className="jtJobTextBlock">
              <strong>Application answers</strong>
              {app.answersUsed.map((answer, index) => (
                <div className="jtJobAnswer" key={`${answer.question}-${index}`}>
                  <span>{answer.question}</span>
                  <p>{answer.answer}</p>
                </div>
              ))}
            </section>
          )}
          {!app.outreach && <label className="jtField">
            <span>Interview round</span>
            <input type="number" min="0" step="1" value={app.interviewRound ?? 0} onChange={(event) => {
              const value = event.target.valueAsNumber;
              if (Number.isSafeInteger(value) && value >= 0) onUpdate({ interviewRound: value });
            }} />
          </label>}
          <label className="jtField">
            <span>Follow-up date</span>
            <input
              type="date"
              value={app.nextActionDate?.slice(0, 10) ?? ""}
              onChange={(event) => onUpdate({ nextActionDate: event.target.value })}
            />
          </label>
          {app.upwork && (
            <>
              <label className="jtField">
                <span>Upwork proposal status</span>
                <select
                  value={app.upwork.status}
                  onChange={(event) => onUpdate(changeUpworkStatus(app, event.target.value as UpworkProposalStatus))}
                >
                  {UPWORK_PROPOSAL_STATUSES.map((proposalStatus) => (
                    <option key={proposalStatus}>{proposalStatus}</option>
                  ))}
                </select>
              </label>
              <div className="jtGrid2">
                <label className="jtField">
                  <span>Base Connects</span>
                  <input
                    type="number"
                    min="0"
                    value={app.upwork.baseConnects ?? ""}
                    onChange={(event) => onUpdate({ upwork: { ...app.upwork!, baseConnects: nullableNumber(event.target.value) } })}
                  />
                </label>
                <label className="jtField">
                  <span>Boost charged</span>
                  <input
                    type="number"
                    min="0"
                    value={app.upwork.boostCharged ?? ""}
                    onChange={(event) => onUpdate({ upwork: { ...app.upwork!, boostCharged: nullableNumber(event.target.value) } })}
                  />
                </label>
              </div>
              <dl className="jtJobDetails">
                <div>
                  <dt>Contract type</dt>
                  <dd>{app.upwork.contractType || "Not set"}</dd>
                </div>
                <div>
                  <dt>Proposed amount</dt>
                  <dd>{app.upwork.proposedAmount == null ? "Not set" : `${app.upwork.currency || ""} ${app.upwork.proposedAmount}`.trim()}</dd>
                </div>
                <div>
                  <dt>Boost bid</dt>
                  <dd>{app.upwork.boostBid ?? "Not set"}</dd>
                </div>
                <div>
                  <dt>Responded</dt>
                  <dd>{app.upwork.respondedAt?.slice(0, 10) || "Not set"}</dd>
                </div>
                <div>
                  <dt>Interviewed</dt>
                  <dd>{app.upwork.interviewedAt?.slice(0, 10) || "Not set"}</dd>
                </div>
                <div>
                  <dt>Offered</dt>
                  <dd>{app.upwork.offeredAt?.slice(0, 10) || "Not set"}</dd>
                </div>
                <div>
                  <dt>Hired</dt>
                  <dd>{app.upwork.hiredAt?.slice(0, 10) || "Not set"}</dd>
                </div>
              </dl>
            </>
          )}
          <label className="jtField">
            <span>Notes</span>
            <textarea
              className="jtTextarea"
              rows={2}
              defaultValue={app.notes ?? ""}
              onBlur={(event) => {
                if (event.target.value !== (app.notes ?? "")) onUpdate({ notes: event.target.value });
              }}
            />
          </label>
          <div className="jtRow">
            <button className="jtMiniButton" type="button" onClick={onOpenDashboard}>
              Edit in dashboard
            </button>
            <button
              className="jtMiniButton jtMiniDanger"
              type="button"
              onClick={() => {
                if (confirmingDelete) {
                  setConfirmingDelete(false);
                  onDelete();
                } else {
                  setConfirmingDelete(true);
                }
              }}
            >
              {confirmingDelete ? "Confirm delete?" : "Delete"}
            </button>
          </div>
        </div>
      )}
    </article>
  );
}

function compensationFromDraft(draft: typeof emptyManualDraft) {
  const text = draft.compensationText.trim();
  const currency = draft.compensationCurrency;
  const min = numberOrUndefined(draft.compensationMin);
  const max = numberOrUndefined(draft.compensationMax);
  if (!text && !currency && min === undefined && max === undefined && !draft.compensationPeriod) return undefined;
  return normalizeCompensationCurrency({
    text,
    currency,
    min,
    max,
    period: draft.compensationPeriod
  });
}

function formatCompensation(compensation: Application["compensation"]): string {
  if (!compensation) return "Not set";
  const range = compensation.min == null && compensation.max == null
    ? ""
    : [compensation.min, compensation.max].filter((value) => value != null).join(" – ");
  const structured = [compensation.currency, range, compensation.period ? `per ${compensation.period}` : ""].filter(Boolean).join(" ");
  return [compensation.text, structured].filter(Boolean).join(" · ") || "Not set";
}

function numberOrUndefined(value: string): number | undefined {
  if (!value.trim()) return undefined;
  const parsed = Number(value.replaceAll(",", ""));
  if (!Number.isFinite(parsed)) throw new Error(`Invalid number: ${value}`);
  return parsed;
}

function nullableNumber(value: string): number | null {
  if (!value.trim()) return null;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) throw new Error(`Invalid non-negative number: ${value}`);
  return parsed;
}

function isSameLocalDay(left: Date, right: Date): boolean {
  return left.getFullYear() === right.getFullYear()
    && left.getMonth() === right.getMonth()
    && left.getDate() === right.getDate();
}
