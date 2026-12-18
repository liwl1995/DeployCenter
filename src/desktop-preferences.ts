import type { WorkspacePage } from './workspace-model';

export const zoomOptions = [90, 100, 110, 125] as const;
export const startupPages = ['last', 'deploy', 'services', 'schedules', 'release-manifest'] as const;
export const rememberedWorkspacePages = ['deploy', 'services', 'targets', 'servers', 'tools', 'history',
  'schedules', 'release-manifest', 'images'] as const satisfies readonly WorkspacePage[];
export type StartupPage = (typeof startupPages)[number];
export type RememberedWorkspacePage = (typeof rememberedWorkspacePages)[number];
export type DesktopPreferences = {
  zoom: (typeof zoomOptions)[number];
  density?: 'compact' | 'comfortable';
  theme?: 'system' | 'light' | 'dark';
  notifications?: boolean;
  notificationSound?: boolean;
  scheduleReminderMinutes?: 0 | 1 | 5 | 10;
  lowSpaceAlert?: boolean;
  lowSpaceGB?: number;
  rememberWindow: boolean;
  followLogs: boolean;
  wrapLogs: boolean;
  launchAtLogin: boolean;
  closeToTray: boolean;
  startupPage?: StartupPage;
  lastWorkspacePage?: RememberedWorkspacePage;
  tutorialInstallId?: string;
  sortSidebarByDeployment: boolean;
  showSidebarDeploymentStatus: boolean;
  sidebarServiceOrder: string[];
  showReleaseSchedules: boolean;
  showReleaseManifest: boolean;
  showImageTools: boolean;
};

export const desktopPreferenceDefaults: DesktopPreferences = {
  zoom: 100,
  rememberWindow: true,
  followLogs: true,
  wrapLogs: true,
  launchAtLogin: false,
  closeToTray: false,
  startupPage: 'deploy',
  sortSidebarByDeployment: false,
  showSidebarDeploymentStatus: false,
  sidebarServiceOrder: [],
  showReleaseSchedules: true,
  showReleaseManifest: true,
  showImageTools: true,
};

export function workspacePageVisible(page: WorkspacePage, preferences: DesktopPreferences) {
  if (page === 'schedules') return preferences.showReleaseSchedules;
  if (page === 'release-manifest') return preferences.showReleaseManifest;
  if (page === 'images') return preferences.showImageTools;
  return true;
}

export function startupWorkspacePage(preferences = desktopPreferenceDefaults): RememberedWorkspacePage {
  const page = preferences.startupPage === 'last' ? preferences.lastWorkspacePage : preferences.startupPage;
  return page && workspacePageVisible(page, preferences) ? page : 'deploy';
}

export function rememberWorkspacePage(page: WorkspacePage, taskSource?: WorkspacePage): RememberedWorkspacePage {
  const current = page === 'task' ? taskSource : page;
  return current && current !== 'task' && current !== 'settings' ? current : 'deploy';
}
