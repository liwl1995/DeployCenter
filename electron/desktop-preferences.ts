import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Rectangle } from 'electron';
import { z } from 'zod';
import { desktopPreferenceDefaults, rememberedWorkspacePages, startupPages, type DesktopPreferences } from '../src/desktop-preferences';
import { plainPath } from './managed-path';

export const preferencesSchema = z.object({
  zoom: z.union([z.literal(90), z.literal(100), z.literal(110), z.literal(125)]),
  density: z.enum(['compact', 'comfortable']).optional(),
  theme: z.enum(['system', 'light', 'dark']).optional(),
  notifications: z.boolean().optional(),
  notificationSound: z.boolean().optional(),
  scheduleReminderMinutes: z.union([z.literal(0), z.literal(1), z.literal(5), z.literal(10)]).optional(),
  lowSpaceAlert: z.boolean().optional(),
  lowSpaceGB: z.number().int().min(1).max(1024).optional(),
  rememberWindow: z.boolean(),
  followLogs: z.boolean(),
  wrapLogs: z.boolean(),
  launchAtLogin: z.boolean(),
  closeToTray: z.boolean(),
  startupPage: z.enum(startupPages),
  lastWorkspacePage: z.enum(rememberedWorkspacePages).optional(),
  tutorialInstallId: z.string().regex(/^\d{12,20}-\d{1,10}$/).optional(),
  sortSidebarByDeployment: z.boolean(),
  showSidebarDeploymentStatus: z.boolean(),
  sidebarServiceOrder: z.array(z.string()),
  showReleaseSchedules: z.boolean(),
  showReleaseManifest: z.boolean(),
  showImageTools: z.boolean(),
});
const windowSchema = z.object({
  x: z.number().int(),
  y: z.number().int(),
  width: z.number().int().min(900).max(32768),
  height: z.number().int().min(600).max(32768),
  maximized: z.boolean(),
});
type SavedWindow = z.infer<typeof windowSchema>;

export class DesktopPreferenceStore {
  preferences: DesktopPreferences = { ...desktopPreferenceDefaults };
  window?: SavedWindow;
  private unreadable = false;
  private readonly file: string;

  constructor(directory: string) {
    this.file = path.join(directory, 'desktop-preferences.json');
    try {
      const saved = JSON.parse(readFileSync(plainPath(this.file), 'utf8'));
      for (const [key, schema] of Object.entries(preferencesSchema.shape)) {
        const value = schema.safeParse(saved?.preferences?.[key]);
        if (value.success && value.data !== undefined) Object.assign(this.preferences, { [key]: value.data });
      }
      this.window = windowSchema.safeParse(saved.window).data;
    } catch (error) {
      this.unreadable = (error as NodeJS.ErrnoException).code !== 'ENOENT';
    }
  }

  save(preferences: DesktopPreferences, window = this.window) {
    const destination = plainPath(this.file);
    const temporary = plainPath(destination + '.next');
    mkdirSync(path.dirname(destination), { recursive: true });
    writeFileSync(temporary, JSON.stringify({
      preferences,
      window: preferences.rememberWindow ? window : undefined,
    }), { mode: 0o600 });
    if (this.unreadable) {
      // 首次写回前保留损坏的原文件，避免窗口位置自动保存覆盖恢复线索。
      renameSync(destination, plainPath(destination + '.invalid-' + Date.now()));
      this.unreadable = false;
    }
    renameSync(temporary, destination);
    this.preferences = preferences;
    this.window = preferences.rememberWindow ? window : undefined;
  }
}

export function fitWindow(saved: Rectangle, area: Rectangle): Rectangle {
  const width = Math.max(900, Math.min(saved.width, area.width));
  const height = Math.max(600, Math.min(saved.height, area.height));
  return {
    width,
    height,
    x: Math.max(area.x, Math.min(saved.x, area.x + area.width - width)),
    y: Math.max(area.y, Math.min(saved.y, area.y + area.height - height)),
  };
}
