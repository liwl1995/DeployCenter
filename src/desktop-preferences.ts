export const zoomOptions = [90, 100, 110, 125] as const;
export type DesktopPreferences = {
  zoom: (typeof zoomOptions)[number];
  rememberWindow: boolean;
  followLogs: boolean;
  wrapLogs: boolean;
  launchAtLogin: boolean;
  closeToTray: boolean;
  checkUpdatesOnStartup: boolean;
  tutorialInstallId?: string;
  sortSidebarByDeployment: boolean;
  sidebarServiceOrder: string[];
  showReleaseSchedules: boolean;
  showReleaseManifest: boolean;
  showImageTools: boolean;
};

export const desktopPreferenceDefaults: DesktopPreferences = {
  zoom: 100,
  rememberWindow: true,
  followLogs: true,
  wrapLogs: false,
  launchAtLogin: false,
  closeToTray: false,
  checkUpdatesOnStartup: true,
  sortSidebarByDeployment: false,
  sidebarServiceOrder: [],
  showReleaseSchedules: true,
  showReleaseManifest: true,
  showImageTools: true,
};
