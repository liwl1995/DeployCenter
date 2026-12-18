// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { checkForUpdateOnStartup } from '../electron/background-updates';
import { DesktopPreferenceStore, fitWindow, preferencesSchema } from '../electron/desktop-preferences';
import { panelBounds } from '../electron/tray-panel';
import { desktopPreferenceDefaults } from '../src/desktop-preferences';

vi.mock('electron', () => ({ BrowserWindow: {}, ipcMain: {}, screen: {}, Tray: {} }));

afterEach(() => vi.useRealTimers());

it('日志自动折行默认开启', () => {
  expect(desktopPreferenceDefaults.wrapLogs).toBe(true);
});

it('本机偏好按数据目录保存，关闭记忆后不再恢复旧窗口', () => {
  const base = path.resolve('.test-data');
  mkdirSync(base, { recursive: true });
  const dir = mkdtempSync(path.join(base, 'desktop-preferences-'));
  try {
    writeFileSync(path.join(dir, 'desktop-preferences.json'), JSON.stringify({ preferences: {
      zoom: 999, notificationSound: false, density: 'comfortable', launchAtLogin: 'invalid',
    } }));
    expect(new DesktopPreferenceStore(dir).preferences).toMatchObject({
      zoom: 100, notificationSound: false, density: 'comfortable', launchAtLogin: false,
    });
    writeFileSync(path.join(dir, 'desktop-preferences.json'), '{broken');
    const first = new DesktopPreferenceStore(dir);
    expect(first.preferences).toEqual(desktopPreferenceDefaults);
    const window = { x: -987, y: 60, width: 1000, height: 620, maximized: true };
    const preferences = {
      ...first.preferences, zoom: 125 as const, closeToTray: true, followLogs: false,
      sortSidebarByDeployment: true, sidebarServiceOrder: ['second', 'first'], wrapLogs: true,
    };
    writeFileSync(path.join(dir, 'desktop-preferences.json'), JSON.stringify({
      preferences: {
        ...preferences,
        checkUpdatesOnStartup: false,
        updatePolicy: 'download',
        showReleaseSchedules: undefined,
        showReleaseManifest: undefined,
        showImageTools: undefined,
      },
      window,
    }));
    const reopened = new DesktopPreferenceStore(dir);
    expect(reopened.preferences).toEqual(preferences);
    expect(reopened.window).toEqual(window);
    reopened.save({ ...preferences, rememberWindow: false, showReleaseManifest: false });
    const saved = new DesktopPreferenceStore(dir);
    expect(saved.window).toBeUndefined();
    expect(saved.preferences.showReleaseManifest).toBe(false);
    expect(preferencesSchema.partial().safeParse({ zoom: 150 }).success).toBe(false);
  } finally {
    if (path.dirname(dir) === base) rmSync(dir, { recursive: true, force: true });
  }
});

it('恢复到可用显示器，托盘面板约束在负坐标显示器的工作区内', () => {
  const area = { x: -1280, y: 40, width: 1280, height: 800 };
  expect(fitWindow({ x: 5000, y: -600, width: 1500, height: 920 }, area)).toEqual(area);
  expect(panelBounds({ x: -80, y: 850, width: 30, height: 30 }, area))
    .toEqual({ x: -374, y: 466, width: 324, height: 374 });
  expect(panelBounds({ x: -1300, y: 0, width: 30, height: 40 }, area))
    .toEqual({ x: -1280, y: 40, width: 324, height: 374 });
});

it('打开窗口后恢复已校验的下载并仅检查一次', async () => {
  vi.useFakeTimers();
  const server = {
    isBusy: () => false,
    restore: vi.fn(),
    check: vi.fn().mockResolvedValue({ stage: 'available' }),
  };
  await checkForUpdateOnStartup(server);
  await vi.advanceTimersByTimeAsync(6 * 3600_000);
  expect(server.restore).toHaveBeenCalledTimes(1);
  expect(server.check).toHaveBeenCalledTimes(1);
  expect(server.restore.mock.invocationCallOrder[0]).toBeLessThan(server.check.mock.invocationCallOrder[0]);
  expect(vi.getTimerCount()).toBe(0);
});

it('已在处理更新时不会重复恢复或安排检查', async () => {
  vi.useFakeTimers();
  const server = {
    isBusy: () => true,
    restore: vi.fn(),
    check: vi.fn(),
  };
  await checkForUpdateOnStartup(server);
  await vi.advanceTimersByTimeAsync(6 * 3600_000);
  expect(server.restore).not.toHaveBeenCalled();
  expect(server.check).not.toHaveBeenCalled();
});

it('恢复下载期间更新器变忙时跳过启动检查', async () => {
  const server = {
    isBusy: vi.fn().mockReturnValueOnce(false).mockReturnValue(true),
    restore: vi.fn(),
    check: vi.fn(),
  };
  await checkForUpdateOnStartup(server);
  expect(server.restore).toHaveBeenCalledTimes(1);
  expect(server.check).not.toHaveBeenCalled();
});
