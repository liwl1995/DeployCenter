import type { AppUpdater } from './app-updater';

/** 启动时仅检查一次，先恢复已校验的安装包，方便离线时继续使用。 */
export async function checkForUpdateOnStartup(
  updater: Pick<AppUpdater, 'isBusy' | 'restore' | 'check'>,
  enabled: boolean,
) {
  if (!enabled || updater.isBusy()) return;
  await updater.restore();
  if (!updater.isBusy()) await updater.check();
}
