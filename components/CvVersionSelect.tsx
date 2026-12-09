import { useEffect, useState } from "react";
import { DEFAULT_SETTINGS } from "../lib/schema";
import { getSettings } from "../lib/storage";

export function CvVersionSelect({ value, onChange, defaultLatest = false }: { value?: string; onChange: (value: string) => void; defaultLatest?: boolean }) {
  const [versions, setVersions] = useState(DEFAULT_SETTINGS.resumeVersions);
  useEffect(() => {
    let active = true;
    const load = () => { void getSettings().then((settings) => { if (active) setVersions(settings.resumeVersions); }); };
    const changed = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area === "local" && changes.settings) load();
    };
    load();
    chrome.storage.onChanged.addListener(changed);
    return () => { active = false; chrome.storage.onChanged.removeListener(changed); };
  }, []);
  return <select aria-label="CV version" value={value ?? ""} onChange={(event) => onChange(event.target.value)}>
    <option value="">{defaultLatest ? `Latest (${versions.at(-1)})` : "Not set"}</option>
    {[...new Set([...versions, ...(value ? [value] : [])])].map((version) => <option key={version}>{version}</option>)}
  </select>;
}
