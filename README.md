# job-autofill-tracker

Local-first Chrome extension for filling job applications, drafting free-text screening answers from your profile, and tracking applications.

## Screenshots

## Dashboard

![JobTracker application dashboard](screenshots/Dashboard.webp)

## Sidebar

![JobTracker sidebar on a job page](screenshots/sidebar.webp)

## Popup

![JobTracker Chrome extension popup](screenshots/popup.webp)

## Features

- WXT Manifest V3 extension skeleton with background worker, content script, quick side panel, and full dashboard page.
- Deterministic profile-based field mapping for common application fields.
- React-safe input filling via native setters and input/change/blur events.
- Greenhouse, Lever, Ashby, LinkedIn, Indeed, and Comeet host detection with explicit click-to-fill.
- Upwork proposal capture from the current page, AI parsing from pasted proposal text, manual entry, proposal economics, and conversion metrics.
- Dedicated local freelance outreach pipeline with business contacts, outreach stages, follow-up dates, and conversion metrics.
- Upwork and local outreach views can be enabled in Settings; freelance options are hidden by default, and existing entries remain saved when disabled.
- Floating post-submit prompt to confirm whether a detected application should be saved to tracking.
- Side panel tracking panel for manual tracker rows or AI parsing from pasted job postings.
- Hybrid compensation tracking with a visible compensation field plus structured currency, range, and period fields.
- Local profile/settings in `chrome.storage.local`.
- Applications and answer memory in IndexedDB via Dexie.
- Optional BYO OpenAI API key for batched AI free-text answers with an anti-fabrication prompt.
- Full dashboard profile editor, tracker kanban/table hybrid, follow-up dates, answer memory view, settings, and CSV export.
- Safe Profile JSON import with strict schema/type checks, a 1 MB limit, URL validation, prototype-key rejection, and review-before-apply. Existing stored CV and cover-letter files are preserved.
- Settings → Portable backup exports and restores the real profile (including stored CV/cover-letter files), every job/Upwork/outreach record, answer memory, and all settings. Backups include the API key and private information. Import validates a versioned JSON file (up to 50 MB), previews counts, and requires confirmation before replacing existing data. Database writes are atomic, with recovery of previous records if extension storage fails. Demo mode exports real stored data; temporary demo edits are excluded.
- Screenshot-safe demo mode with fictional profile, tracker, and answer data that never overwrites the real local records.

## Privacy

The extension is local-first. Profile data, settings, tracked applications, and answer memory are stored in Chrome extension storage and IndexedDB on your device.

Settings → Block LinkedIn extension probes is enabled by default. An early page-context script rejects LinkedIn's `fetch()` calls to `chrome-extension:` resources, including in LinkedIn preload frames, before requests are issued. Ordinary web requests continue normally. Reload LinkedIn after loading/updating the extension or changing this setting. This blocks active fetch probes, not LinkedIn's separate scanning of extension references in page content, and does not guarantee a speed improvement.

AI features are opt-in and require your own OpenAI API key. When enabled, the extension sends the relevant profile facts, job description text, application questions, and uploaded CV file data to OpenAI to draft answers or import profile fields. The API key is stored locally in Chrome extension storage.

Tracked applications can include the questions and answers present on a submitted application form. Review exported CSV files before sharing them.

Upwork page capture reads the visible job and proposal form when you track or submit a proposal and opens a local review draft. It does not submit proposals, search, refresh, or navigate Upwork for you. Upwork may restrict unauthorized browser automation; use page capture only if it complies with your account and API permissions.

## Permissions

The extension includes built-in content-script matches for supported job sites:

- Greenhouse
- Lever
- Ashby
- LinkedIn Jobs
- Indeed
- Comeet
- Upwork

It also requests broad `http://*/*` and `https://*/*` host permissions plus the `scripting` permission so the side panel can run user-initiated autofill on the active tab, including custom ATS domains such as company-hosted job portals. The injected script checks that the page looks like a job application surface before doing work.

It requests access to `https://api.openai.com/*` for optional AI features.

## Install in Chrome

### Install from a release

1. Open [GitHub Releases](https://github.com/NesDevr/job-autofill-tracker/releases). Under **Assets**, download `job-autofill-tracker-<version>-chrome.zip`. If a release ZIP is unavailable, follow the build instructions below.
2. Extract the ZIP to a folder you plan to keep. Find the folder containing `manifest.json`.
3. Open `chrome://extensions`, enable **Developer mode**, then click **Load unpacked** and select that folder.

### Build from source

1. From the project directory, run `npm ci` and then `npm run build`.
2. In `chrome://extensions`, enable **Developer mode**, click **Load unpacked**, and select `.output/chrome-mv3`. If Chrome already uses that folder for JobTracker, click **Reload** on the existing card.

## Optional Codex MCP setup

If **Agent connection** already shows **Connected**, setup is complete. Otherwise, give your agent the extension ID from `chrome://extensions` and use this prompt:

> Set up JobTracker MCP for this Chrome profile and extension ID. Read `bridge/config.mjs`, create a private local launcher for `bridge/native-host.mjs`, and register `com.jobtracker.agent` for this extension only. On Linux, lock the configuration directory before clearing stale sockets. Configure Codex to run `bridge/mcp-server.mjs` with Node. Keep tokens out of the repository and logs, preserve existing pairings, and verify with a read-only request.
