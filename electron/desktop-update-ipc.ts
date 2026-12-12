import { app, net, safeStorage, shell } from 'electron';
import path from 'node:path';
import { mkdir } from 'node:fs/promises';
import type { DesktopEvent } from '../src/platform';
import type { RegisterDesktopHandler } from './desktop-ipc';
import { AppUpdater } from './app-updater';
import { createUpdateFetch } from './update-network';
import { launchInstallerAfterExit } from './update-installer';
import { dataPaths } from './data-paths';

export function createDesktopUpdater({
  dataDir, nativeHelper, runtimeDirectory, executable, installerTemp, emit, installBlocked, confirmExit, resetScheduleExit,
}: {
  dataDir: string;
  nativeHelper: string;
  runtimeDirectory: string;
  executable: string;
  installerTemp: string;
  emit: (event: DesktopEvent) => void;
  installBlocked: () => string | undefined;
  confirmExit: () => Promise<boolean>;
  resetScheduleExit: () => void;
}) {
  return new AppUpdater({
    currentVersion: app.getVersion(),
    directory: dataPaths(dataDir).updates,
    fetch: createUpdateFetch((options) => net.request(options)),
    cacheProtection: {
      protect: async (value) => {
        if (!(await safeStorage.isAsyncEncryptionAvailable()))
          throw new Error('无法保存下载校验记录');
        return safeStorage.encryptStringAsync(value);
      },
      unprotect: async (value) => (await safeStorage.decryptStringAsync(value)).result,
    },
    emit: (update) => emit({ kind: 'update', update }),
    installBlocked,
    launch: async (file, hash, version) => {
      if (!(await confirmExit())) throw new Error('已取消安装更新，继续等待发布计划');
      try {
        await launchInstallerAfterExit(
          file,
          hash,
          path.dirname(app.getPath('exe')),
          dataPaths(dataDir).updateLogs,
          nativeHelper,
          runtimeDirectory,
          { version, executable },
          installerTemp,
        );
      } catch (error) {
        resetScheduleExit();
        throw error;
      }
      // 助手已持有本进程句柄，只会在正常退出后启动安装器。
      setImmediate(() => app.quit());
    },
  });
}

export async function registerUpdateHandlers(handle: RegisterDesktopHandler, updater: AppUpdater, dataDir: string) {
  await mkdir(dataPaths(dataDir).updates, { recursive: true });
  handle('update-state', () => updater.restore());
  handle('open-update-cache', async () => {
    const location = await updater.location();
    if (location.file) shell.showItemInFolder(location.file);
    else {
      const error = await shell.openPath(location.directory);
      if (error) throw new Error(error);
    }
  });
  handle('check-update', () => updater.check());
  handle('download-update', () => updater.download());
  handle('cancel-update', () => updater.cancel());
  handle('install-update', () => updater.install());
}
