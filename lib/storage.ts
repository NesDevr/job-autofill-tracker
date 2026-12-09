import { normalizeBoardStatuses, DEFAULT_SETTINGS, EMPTY_PROFILE, type DashboardLaunch, type Profile, type Settings } from "./schema";
import { DEMO_PROFILE } from "./demo";
import { requireVersion, versionOf, withProfileLock } from "./profileVersion";

const PROFILE_KEY = "profile";
const SETTINGS_KEY = "settings";
const DASHBOARD_LAUNCH_KEY = "dashboardLaunch";
const APPLICATIONS_REV_KEY = "applicationsRev";
const DUE_COUNT_KEY = "dueCount";

export async function getProfile(): Promise<Profile> {
  const result = await chrome.storage.local.get([PROFILE_KEY, SETTINGS_KEY]);
  const storedSettings = result[SETTINGS_KEY] as Partial<Settings> | undefined;
  if (storedSettings?.demoMode) return structuredClone(DEMO_PROFILE);
  return hydrateProfile(result[PROFILE_KEY] as Partial<Profile> | undefined);
}

// Backups always use the real saved profile, including while demo mode is on.
export async function getStoredProfile(): Promise<Profile> {
  const result = await chrome.storage.local.get(PROFILE_KEY);
  return hydrateProfile(result[PROFILE_KEY] as Partial<Profile> | undefined);
}

function hydrateProfile(stored: Partial<Profile> | undefined): Profile {
  return {
    ...EMPTY_PROFILE,
    ...stored,
    identity: {
      ...EMPTY_PROFILE.identity,
      ...stored?.identity,
      address: {
        ...EMPTY_PROFILE.identity.address,
        ...stored?.identity?.address
      },
      location: {
        ...EMPTY_PROFILE.identity.location,
        ...stored?.identity?.location
      },
      links: {
        ...EMPTY_PROFILE.identity.links,
        ...stored?.identity?.links
      }
    },
    workAuthorization: {
      ...EMPTY_PROFILE.workAuthorization,
      ...stored?.workAuthorization
    },
    demographics: {
      ...EMPTY_PROFILE.demographics,
      ...stored?.demographics
    },
    applicationDefaults: {
      ...EMPTY_PROFILE.applicationDefaults,
      ...stored?.applicationDefaults
    }
  };
}

export async function saveProfile(profile: Profile, expectedProfile: Profile): Promise<void> {
  const response = await chrome.runtime.sendMessage({ kind: "SAVE_PROFILE", profile, expectedVersion: await versionOf(expectedProfile) });
  if (!response?.ok) throw new Error(response?.error ?? "Profile save failed.");
}

export async function mutateStoredProfile(expectedVersion: unknown, update: (current: Profile) => Profile): Promise<Profile> {
  requireVersion(expectedVersion);
  return withProfileLock(async () => {
    if ((await getSettings()).demoMode) throw new Error("Profile changes cannot be saved while demo mode is active.");
    const current = await getStoredProfile();
    if (await versionOf(current) !== expectedVersion) throw new Error("Profile conflict: reload the profile before saving again.");
    const next = update(current);
    await chrome.storage.local.set({ [PROFILE_KEY]: next });
    return next;
  });
}

export async function getSettings(): Promise<Settings> {
  const result = await chrome.storage.local.get(SETTINGS_KEY);
  const stored = result[SETTINGS_KEY] as Partial<Settings> | undefined;
  return {
    ...DEFAULT_SETTINGS,
    ...stored,
    visibleBoardStatuses: normalizeBoardStatuses(stored?.visibleBoardStatuses ?? DEFAULT_SETTINGS.visibleBoardStatuses),
    resumeVersions: stored?.resumeVersions?.length ? stored.resumeVersions : DEFAULT_SETTINGS.resumeVersions,
    enabledSites: {
      ...DEFAULT_SETTINGS.enabledSites,
      ...stored?.enabledSites
    }
  };
}

export async function saveSettings(settings: Settings): Promise<void> {
  await chrome.storage.local.set({ [SETTINGS_KEY]: settings });
}

// Cross-context change signal for the applications table: Dexie has no events
// that reach content scripts, so every mutation bumps this counter and drawers
// listen for it via chrome.storage.onChanged.
export async function bumpApplicationsRev(): Promise<void> {
  const result = await chrome.storage.local.get(APPLICATIONS_REV_KEY);
  const current = (result[APPLICATIONS_REV_KEY] as number | undefined) ?? 0;
  await chrome.storage.local.set({ [APPLICATIONS_REV_KEY]: current + 1 });
}

export async function setDueCount(count: number): Promise<void> {
  await chrome.storage.local.set({ [DUE_COUNT_KEY]: count });
}

export async function getDueCount(): Promise<number> {
  const result = await chrome.storage.local.get(DUE_COUNT_KEY);
  return (result[DUE_COUNT_KEY] as number | undefined) ?? 0;
}

export async function setDashboardLaunch(launch: DashboardLaunch): Promise<void> {
  await chrome.storage.local.set({ [DASHBOARD_LAUNCH_KEY]: launch });
}

export async function getDashboardLaunch(): Promise<DashboardLaunch | undefined> {
  const result = await chrome.storage.local.get(DASHBOARD_LAUNCH_KEY);
  return result[DASHBOARD_LAUNCH_KEY] as DashboardLaunch | undefined;
}

export async function clearDashboardLaunch(): Promise<void> {
  await chrome.storage.local.remove(DASHBOARD_LAUNCH_KEY);
}
