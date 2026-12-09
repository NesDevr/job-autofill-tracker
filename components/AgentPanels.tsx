import React, { useEffect, useState } from "react";
import { db } from "../lib/db";
import type { ApplicationActivity } from "../lib/schema";
import { groupActivityEvents } from "../lib/activity";

export function ActivityTimeline({ applicationId, revision }: { applicationId?: number; revision?: number }) {
  const [events, setEvents] = useState<ApplicationActivity[]>([]);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    setError("");
    if (applicationId) void db.activities.where("applicationId").equals(applicationId).sortBy("occurredAt").then((rows) => { if (active) setEvents(groupActivityEvents(rows)); }).catch(() => { if (active) setError("Activity history could not be loaded."); });
    return () => { active = false; };
  }, [applicationId, revision]);
  return <section className="agentTimeline" aria-label="Activity timeline">
    <div className="agentSectionHeading"><h3>Activity</h3><span>{events.length} {events.length === 1 ? "event" : "events"}</span></div>
    {error && <p role="alert">{error}</p>}
    {!events.length && !error && <p className="agentMuted">New updates and application attempts will appear here.</p>}
    <ol>{events.map((event) => <li key={event.id}>
      <div><strong>{event.summary}</strong><time dateTime={event.occurredAt}>{new Date(event.occurredAt).toLocaleString()}</time></div>
      <span className="agentMuted">{event.source}{event.changes.length ? ` · ${event.changes.join(", ")}` : ""}</span>
      {event.sourceUrl && /^https?:\/\//.test(event.sourceUrl) && <a href={event.sourceUrl} target="_blank" rel="noreferrer">View source</a>}
    </li>)}</ol>
  </section>;
}

export function AgentConnectionPanel() {
  const [enabled, setEnabled] = useState(false);
  const [state, setState] = useState("Disabled");
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    const refresh = () => { void chrome.storage.local.get(["agentConnectionEnabled", "agentConnectionStatus"]).then((values) => {
      if (active) { setEnabled(values.agentConnectionEnabled === true); setState(values.agentConnectionStatus?.state ?? "Disabled"); }
    }); };
    refresh();
    chrome.storage.onChanged.addListener(refresh);
    return () => { active = false; chrome.storage.onChanged.removeListener(refresh); };
  }, []);
  return <section className="agentConnection" aria-label="Agent connection">
    <div className="agentSectionHeading"><h3>Agent connection</h3><span role="status">{state}</span></div>
    <p>Let Codex read and update your tracker through the local JobTracker bridge.</p>
    <label><input type="checkbox" checked={enabled} onChange={(event) => {
      const value = event.target.checked;
      void chrome.storage.local.set({ agentConnectionEnabled: value }).then(() => setError("")).catch(() => setError("Could not change the connection setting."));
    }} /> Enable local agent access</label>
    <p className="agentMuted">Use the project README to set up the local bridge. Keep Chrome running. Enabling this connection does not start searches or applications.</p>
    <details><summary>Setup information</summary><p>Extension ID: <code>{chrome.runtime.id}</code></p><p>Give this ID to the agent setting up the local bridge. Then enable access here.</p></details>
    {error && <p role="alert">{error}</p>}
  </section>;
}
