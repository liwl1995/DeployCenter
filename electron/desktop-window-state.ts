import { app, screen, type BrowserWindow } from 'electron';
import type { DesktopPreferences } from '../src/desktop-preferences';
import type { DesktopEvent } from '../src/platform';
import { fitWindow, preferencesSchema, type DesktopPreferenceStore } from './desktop-preferences';

export function attachWindowState(mainWindow: BrowserWindow, {
  preferences, smoke, interrupted, defaultWindowSize, login, allowLoginSettings, emit,
}: {
  preferences: DesktopPreferenceStore;
  smoke: boolean;
  interrupted: () => boolean;
  defaultWindowSize: { width: number; height: number };
  login: { path: string; args: string[] };
  allowLoginSettings: boolean;
  emit: (event: DesktopEvent) => void;
}) {
  const applyZoom = () => mainWindow.webContents.setZoomFactor(preferences.preferences.zoom / 100);
  mainWindow.webContents.on('did-finish-load', applyZoom);
  let saveBoundsTimer: ReturnType<typeof setTimeout> | undefined;
  const captureBounds = () => {
    if (!preferences.preferences.rememberWindow || interrupted() || smoke || mainWindow.isDestroyed() || mainWindow.isMinimized()) return;
    try { preferences.save(preferences.preferences, { ...mainWindow.getNormalBounds(), maximized: mainWindow.isMaximized() }); }
    catch (error) { console.warn('写入窗口位置失败', error); }
  };
  const defaultBounds = (workArea: Electron.Rectangle) =>
    fitWindow({ ...mainWindow.getNormalBounds(), ...defaultWindowSize }, workArea);
  const canResetWindowSize = () => {
    const current = mainWindow.getBounds();
    const { workArea, scaleFactor } = screen.getDisplayMatching(current);
    const target = defaultBounds(workArea);
    // 非整数 DPI 下，逻辑坐标换算为 Win32 窗口边界再读回时最多会多出两个像素。
    const tolerance = Number.isInteger(scaleFactor) ? 0 : 2;
    return mainWindow.isMaximized()
      || Math.abs(current.width - target.width) > tolerance
      || Math.abs(current.height - target.height) > tolerance;
  };
  let lastCanResetWindowSize = canResetWindowSize();
  const publishWindowSize = () => {
    const canReset = canResetWindowSize();
    if (canReset === lastCanResetWindowSize) return;
    lastCanResetWindowSize = canReset;
    emit({ kind: 'window-size', canReset });
  };
  const onWindowBoundsChange = () => {
    publishWindowSize();
    clearTimeout(saveBoundsTimer);
    saveBoundsTimer = setTimeout(captureBounds, 300);
  };
  mainWindow.on('move', onWindowBoundsChange);
  mainWindow.on('resize', onWindowBoundsChange);
  mainWindow.on('maximize', onWindowBoundsChange);
  mainWindow.on('unmaximize', onWindowBoundsChange);
  const savePreferences = (value: unknown) => {
    const previous = preferences.preferences;
    const changes = preferencesSchema.partial().parse(value);
    const next: DesktopPreferences = { ...previous, ...changes };
    if (Object.keys(changes).length === 1 && changes.lastWorkspacePage) {
      if (next.lastWorkspacePage !== previous.lastWorkspacePage) preferences.save(next);
      return next;
    }
    if (next.launchAtLogin !== previous.launchAtLogin) {
      if (!allowLoginSettings) throw new Error('开机启动仅在正式 Windows 安装版中可设置');
      app.setLoginItemSettings({ ...login, openAtLogin: next.launchAtLogin });
      if (app.getLoginItemSettings(login).openAtLogin !== next.launchAtLogin)
        throw new Error('Windows 未保存开机启动设置');
    }
    try { preferences.save(next); }
    catch (error) {
      if (next.launchAtLogin !== previous.launchAtLogin)
        app.setLoginItemSettings({ ...login, openAtLogin: previous.launchAtLogin });
      throw error;
    }
    if (next.rememberWindow && !previous.rememberWindow) captureBounds();
    if (next.zoom !== previous.zoom) applyZoom();
    emit({ kind: 'desktop-preferences', preferences: next });
    return next;
  };
  const resetWindowSize = () => {
    if (!canResetWindowSize()) return;
    const target = defaultBounds(screen.getDisplayMatching(mainWindow.getBounds()).workArea);
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    mainWindow.setBounds(target);
    publishWindowSize();
  };
  const cancelBoundsSave = () => clearTimeout(saveBoundsTimer);
  return { captureBounds, canResetWindowSize, resetWindowSize, savePreferences, cancelBoundsSave };
}
