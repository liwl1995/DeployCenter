import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  Menu,
  nativeTheme,
  Notification,
  powerMonitor,
  safeStorage,
  screen,
  shell,
  utilityProcess,
} from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { z } from 'zod';
import { LogSessions, observeTask } from './observation';
import { OnlineLogs, onlineSearchSchema } from './online-logs';
import { Storage } from './storage';
import type { AppUpdater } from './app-updater';
import { DesktopPreferenceStore, fitWindow, preferencesSchema } from './desktop-preferences';
import { createTrayPanel } from './tray-panel';
import { checkForUpdateOnStartup } from './background-updates';
import { cleanCompletedInstallerBackups, dataPaths, DirectoryLocator } from './data-paths';
import { TaskGuard, exitBlock } from './task-guard';
import { StorageCleanup, storageCleanupKinds } from './storage-cleanup';
import { StorageUsageCache } from './storage-usage-cache';
import { plainPath } from './managed-path';
import { prepareDataHome, recoverDataHome, testLocator } from './data-home';
import { singleInstance } from './single-instance';
import { windowsRoot } from './system-paths';
import { migrationDestination, DataDirectory } from './data-directory';
import { BackupManager } from './backup-manager';
import { WorkbenchRecovery } from './workbench-recovery';
import { workbenchHeader, workbenchPath, workbenchScope } from './workbench';
import { ReleaseScheduler } from './scheduler';
import { checkScheduleReadiness, reschedulePlan, scheduleViews } from './schedule-adjustment';
import { saveReleaseComposition, saveReleaseTemplate } from './release-composition';
import { SerialRelease } from './serial-release';
import { pendingSchedule } from '../src/schedules';
import { ServiceOperations } from './service-operations';
import { SshReadPool, type ReadConnector } from './ssh-read-pool';
import { dockerLogServerKey } from '../src/docker-management';
import { DockerManagement } from './docker-management';
import { parseApproval } from './validate';
import { Controller } from './controller';
import { checkServicePaths, detectJdks, inspectJar, checkJdk, serviceInfo } from './files';
import { runBatch, runProcess } from './process';
import { ImageJobs, imageBuildSchema, imageDistributions, imageEngineSchema, imageIdSchema, imageSourceSchema, probeImageEngine } from './images';
import { checkImageImport } from './image-import';
import type { ImageCheck, ImageSource } from '../src/images';
import { validateDatabase, parseServer } from './validate';
import {
  aliases,
  diagnose,
  localDifferences,
  localPrecheck,
  sameServer,
  toolInfo,
} from './workspace';
import { MemoryCredentials } from './native-capabilities';
import { taskNotice, taskProgress, taskWindowTitle } from '../src/presentation';
import { HistorySearch } from './history-services';
import { deploymentReport } from '../src/report';
import { createTransport, systemSsh, mustExec } from './ssh';
import { validCapacity } from '../src/settings-validation';
import { transferData, exportData } from '../src/config-transfer';
import { shellQuote, safeConfigJson, validDatabase, type Service } from '../src/model';
import { referencesTool, toolErrors, toolPath } from '../src/buildTools';
import { isMavenExecutable, mavenInstallationName, mavenInstallations, mavenPathKey } from '../src/maven';
import type { DesktopEvent } from '../src/platform';
import type { WorkerMessage } from './contracts';
import { id, text } from './desktop-ipc';
import { attachWindowState } from './desktop-window-state';
import { createDesktopUpdater, registerUpdateHandlers } from './desktop-update-ipc';
import { registerDockerHandlers } from './desktop-docker-ipc';

app.setName('YOTOO 部署中心');
const windowsAppId = 'local.deploycenter.desktop';
if (process.platform === 'win32') app.setAppUserModelId(windowsAppId);
const defaultDataDir = path.resolve(
  process.env.DEPLOY_CENTER_DATA_DIR ||
    path.join(app.getPath('appData'), app.isPackaged ? 'DeployCenter' : 'DeployCenter-Development'),
);
const legacySettingsDir = process.env.DEPLOY_CENTER_DATA_DIR
  ? path.resolve(
      process.env.DEPLOY_CENTER_SETTINGS_DIR ||
        path.join(path.dirname(defaultDataDir), 'settings-' + path.basename(defaultDataDir)),
    )
  : path.join(
      process.env.LOCALAPPDATA || app.getPath('appData'),
      app.isPackaged ? 'DeployCenter' : 'DeployCenter-Development',
      'Settings',
    );
const nativeHelper = path.join(
  app.isPackaged ? process.resourcesPath : path.join(app.getAppPath(), 'dist-electron'),
  app.isPackaged ? 'update-handoff.exe' : 'update-helper.exe',
);
const isolated = process.env.DEPLOY_CENTER_TESTING === '1' || process.platform !== 'win32';
const locator = isolated
  ? testLocator(legacySettingsDir)
  : new DirectoryLocator(nativeHelper, !app.isPackaged);
const home = (() => {
  while (true) {
    try {
      const value = prepareDataHome(
        defaultDataDir,
        legacySettingsDir,
        locator,
        isolated
          ? []
          : [
              {
                source: path.join(path.dirname(legacySettingsDir), 'InstallerLogs'),
                target: path.join('logs', 'installer', 'legacy'),
              },
              {
                source: path.join(path.dirname(legacySettingsDir), 'InstallerRollback'),
                target: path.join('installer-backups', 'legacy'),
              },
              ...(app.isPackaged
                ? [
                    {
                      source: path.join(
                        process.env.LOCALAPPDATA || app.getPath('appData'),
                        'deploy-center-updater',
                      ),
                      target: 'Updates',
                      installerCache: true,
                    },
                  ]
                : []),
            ],
      );
      if (
        value.configured &&
        !fs.existsSync(path.join(value.directory, 'deploy-center.sqlite')) &&
        !fs.existsSync(path.join(value.runtimeRoot, 'deploy-center.sqlite'))
      )
        throw new Error('指定目录不可访问或缺少已有数据库：' + value.directory);
      for (const dir of [
        dataPaths(value.runtimeRoot).runtime,
        dataPaths(value.runtimeRoot).temp,
        dataPaths(value.runtimeRoot).crashes,
      ])
        fs.mkdirSync(dir, { recursive: true });
      return value;
    } catch (error) {
      if (isolated) throw error;
      const selected = spawnSync(
        nativeHelper,
        ['--choose-data-directory', Buffer.from(String(error), 'utf8').toString('base64')],
        { windowsHide: true, encoding: 'utf8' },
      );
      if (selected.status !== 0) {
        app.exit(selected.status === 2 ? 0 : 1);
        throw error;
      }
      try {
        locator.write(
          recoverDataHome(Buffer.from(selected.stdout.trim(), 'base64').toString('utf8')),
        );
      } catch (recoveryError) {
        dialog.showErrorBox('所选目录无法恢复，原数据已保留', String(recoveryError));
      }
    }
  }
})();
let dataDir = home.directory;
const directories = new DataDirectory(
  home.paths.control,
  defaultDataDir,
  [
    ...(process.platform === 'win32' ? [windowsRoot()] : []),
    ...[process.env.ProgramFiles, process.env['ProgramFiles(x86)']].filter(
      (value): value is string => !!value,
    ),
    path.dirname(app.getPath('exe')),
  ],
  true,
  home.directory,
);
const runtimePaths = dataPaths(home.runtimeRoot);
const installerTemp = app.getPath('temp');
for (const directory of [runtimePaths.runtime, runtimePaths.temp, runtimePaths.crashes])
  fs.mkdirSync(directory, { recursive: true });
app.setPath('userData', runtimePaths.runtime);
app.setPath('sessionData', runtimePaths.runtime);
app.setPath('temp', runtimePaths.temp);
app.setPath('crashDumps', runtimePaths.crashes);
app.setAppLogsPath(runtimePaths.applicationLogs);
// 只修改当前进程环境，子进程临时文件跟随数据目录，不修改系统环境变量。
process.env.TEMP = runtimePaths.temp;
process.env.TMP = runtimePaths.temp;
let migrating = false,
  pendingRestart = false,
  dataNotice: string | undefined,
  directoryActivated = false,
  directorySwitchError: string | undefined;
const readOnlyDuringMigration = new Set([
  'docker-close-log',
  'docker-cancel-inventory',
  'load',
  'release-state',
  'operations-list',
  'startup-painted',
  'data-directory',
  'migration-state',
  'cancel-migration',
  'restart',
  'read-task',
  'list-schedules',
  'list-tasks',
  'read-logs',
  'open-data-dir',
  'help',
  'about',
  'update-state',
  'desktop-preferences',
  'can-reset-window-size',
  'open-update-cache',
  'copy-text',
  'cancel-update',
]);
let instance: Awaited<ReturnType<typeof singleInstance>> | undefined;
let activationPending = false;
let activateWindow: (() => void) | undefined;
const activate = () => {
  if (activateWindow) activateWindow();
  else activationPending = true;
};
const startup = async () => {
  if (process.platform === 'win32') {
    instance = await singleInstance(
      process.env.DEPLOY_CENTER_TESTING === '1'
        ? legacySettingsDir
        : app.isPackaged
          ? 'production'
          : 'development',
      activate,
    );
    if (!instance.primary) {
      app.quit();
      return;
    }
  } else if (!app.requestSingleInstanceLock()) {
    app.quit();
    return;
  }
  home.prepareProfile();
  await boot();
};
void startup().catch(async (error) => {
  await app.whenReady();
  await dialog.showMessageBox({
    type: 'error',
    message: '数据目录无法初始化，原数据已保留',
    detail: String(error),
  });
  app.quit();
});
let localPreferences: DesktopPreferenceStore | undefined;
let win: BrowserWindow | undefined, storage: Storage, controller: Controller;
let confirmedScheduleExit = false;
let scheduler: ReleaseScheduler | undefined;
let updater: AppUpdater | undefined;
let trayPanel: ReturnType<typeof createTrayPanel> | undefined;
let explicitExit = false;
let backups: BackupManager;
let workbench: WorkbenchRecovery;
const approvedJars = new Set<string>();
const historySearch = new HistorySearch();
const pendingLocks = new Map<
  string,
  { targetId: string; owner: string; created: number; credential?: string; until: number }
>();
let observeAfter:
  | ((task: import('../src/model').Task, credentials: Record<string, string>) => void)
  | undefined;
let onSchedulesChanged: (() => void) | undefined;
const mainWindowTitle = (title = 'YOTOO 部署中心') =>
  app.isPackaged ? title : '开发版 · ' + title;
const emit = (event: DesktopEvent) => {
  if (event.kind === 'schedules') {
    try { onSchedulesChanged?.(); } catch { /* 系统通知失败不能改变已保存的计划或部署结果。 */ }
    try {
      event = { ...event, schedules: scheduleViews(storage, event.schedules) };
    } catch {
      // 资格暂不可用时仍发布计划状态，界面等待下一次资格刷新。
    }
  }
  if (win && !win.isDestroyed()) {
    if (event.kind === 'task') {
      win.setTitle(mainWindowTitle(taskWindowTitle(event.task)));
      win.setProgressBar(taskProgress(event.task), {
        mode: event.task.status === 'cancelling' ? 'paused' : 'normal',
      });
    }
    win.webContents.send('deploy:event', event);
  }
  if (event.kind === 'task' || event.kind === 'schedules' || event.kind === 'database' || event.kind === 'desktop-preferences')
    trayPanel?.refresh();
};
const sessions = new LogSessions(emit);
const chooseLogExportFile = async (name: string) => {
  if (!win || win.isDestroyed()) throw new Error('请打开主窗口后下载日志。');
  const result = await dialog.showSaveDialog(win, {
    defaultPath: name,
    filters: [{ name: '日志文件', extensions: ['log', 'txt'] }],
  });
  return result.canceled ? undefined : result.filePath;
};
const onlineLogs = new OnlineLogs(sessions, emit, chooseLogExportFile);
const notified = new Set<string>();
const finishedTask = (task: import('../src/model').Task, credentials: Record<string, string>) => {
  if (
    !win ||
    win.isDestroyed() ||
    win.isFocused() ||
    process.platform !== 'win32' ||
    process.env.DEPLOY_CENTER_TESTING === '1'
  )
    return;
  const key = task.id + ':' + task.status + ':' + task.endedAt;
  if (notified.has(key)) return;
  notified.add(key);
  win.flashFrame(true);
  if ((localPreferences?.preferences.notifications ?? storage.database().settings.notifications) === false || !Notification.isSupported()) return;
  const redactor = new MemoryCredentials(credentials);
  const body = taskNotice(task, (text) => redactor.redact(text));
  redactor.clear();
  const notification = new Notification({
    title: 'YOTOO 部署中心',
    body,
    silent: (localPreferences?.preferences.notificationSound ?? storage.database().settings.notificationSound) === false,
    icon: path.join(__dirname, '..', 'assets', 'icon.ico'),
  });
  notification.on('click', () => {
    activate();
    emit({ kind: 'open-task', taskId: task.id });
  });
  notification.show();
};
async function boot() {
  await app.whenReady();
  try {
    while (true) {
      try {
        const location = await directories.locate();
        dataDir = location.directory;
        dataNotice = location.notice;
        directoryActivated = !!location.activated;
        if (directories.state().pendingSwitch) {
          try {
            if (await directories.activateSwitch(recoverDataHome, (target) => locator.write(target))) {
              app.relaunch();
              app.quit();
              return;
            }
          } catch (error) {
            directorySwitchError = (error instanceof Error ? error.message : String(error)) + ' 继续使用原数据目录。';
          }
        }
        break;
      } catch (error) {
        const choice = await dialog.showMessageBox({
          type: 'warning',
          title: '选择数据目录恢复方式',
          message: '原数据位置无法读取，不会自动创建空配置',
          detail: String(error),
          buttons: ['重新指定已有数据目录', '明确改用默认目录', '退出'],
          defaultId: 2,
          cancelId: 2,
        });
        if (choice.response === 2) {
          app.quit();
          return;
        }
        if (choice.response === 0) {
          const selected = await dialog.showOpenDialog({
            properties: ['openDirectory'],
            title: '选择包含现有数据库的数据目录',
          });
          if (selected.canceled) continue;
          try {
            directories.selectExisting(selected.filePaths[0]);
          } catch (e) {
            await dialog.showMessageBox({
              type: 'error',
              message: '该目录不可用',
              detail: String(e),
            });
          }
        } else {
          directories.selectExisting(directories.defaultDir, true);
          dataDir = directories.defaultDir;
          dataNotice = '已按明确选择使用默认目录；原自定义目录未删除。';
          break;
        }
      }
    }
    if (dataDir !== home.runtimeRoot) {
      // 恢复对话框选择了其他位置，须重新启动后再初始化浏览器会话，避免写回旧目录。
      directories.rehome(dataDir);
      locator.write(dataDir);
      app.relaunch(); app.quit(); return;
    }
    directories.rehome(dataDir);
    storage = new Storage(dataDir, {
      async encrypt(value) {
        if (!(await safeStorage.isAsyncEncryptionAvailable()))
          throw new Error('Windows 加密不可用，无法保存口令；请选择每次询问');
        return safeStorage.encryptStringAsync(value);
      },
      async decrypt(value) {
        try {
          return (await safeStorage.decryptStringAsync(value)).result;
        } catch {
          throw new Error('已存凭据无法解密，请重新输入并保存');
        }
      },
    });
    directories.markOwned(dataDir);
    dataNotice = [dataNotice, home.complete(dataDir)].filter(Boolean).join('；') || undefined;
    storage.markInterrupted();
    const startupBackupCleanup = app.isPackaged && process.platform === 'win32'
      ? cleanCompletedInstallerBackups(dataDir)
        .catch((error) => ['无法读取升级备份：' + String(error)])
        .then(async (warnings) => {
          if (!warnings.length) return;
          const logs = dataPaths(dataDir).installerLogs;
          await fsp.mkdir(logs, { recursive: true });
          const file = plainPath(path.join(logs, 'backup-cleanup.log'));
          const timestamp = new Date().toISOString();
          await fsp.appendFile(file, warnings.map((warning) => timestamp + ' ' + warning + '\n').join(''), 'utf8');
        }).catch((error) => console.warn('无法写入安装备份清理日志', error))
      : Promise.resolve();
    await storage.maintainStartup();
    await fsp.mkdir(path.join(dataDir, 'tmp'), { recursive: true });
    let storageUsage: StorageUsageCache<import('../src/features').DataUsage>;
    const imageJobs = new ImageJobs(dataDir, {
      job: (job) => {
        if (job.status !== 'running') storageUsage?.invalidate();
        emit({ kind: 'image-job', job });
      },
      log: (id, chunks) => emit({ kind: 'image-log', id, chunks }),
    });
    const storageCleanup = new StorageCleanup(dataDir, imageJobs, () =>
      migrating || pendingRestart || !!updater?.isInstalling() || imageJobs.busy() || storage.artifacts.isBusy(),
    );
    storageUsage = new StorageUsageCache<import('../src/features').DataUsage>(async () => ({
      ...await storage.artifacts.usage(),
      measuredAt: Date.now(),
    }));
    const legacyUsage = new StorageUsageCache(async () => (await storage.artifacts.usage('artifacts')).legacy);
    const approvedImagePaths = new Map<string, Set<string>>();
    let operations: ServiceOperations;
    let dockerManagement: DockerManagement;
    let release: SerialRelease | undefined;
    const releaseBusy = () => release?.active() === true;
    controller = new Controller(
      storage,
      (onMessage, onExit) => {
        const child = utilityProcess.fork(path.join(__dirname, 'worker.cjs'), [], {
          stdio: 'pipe',
          serviceName: 'YOTOO 部署中心 Engine',
        });
        child.on('message', (value) => onMessage(value as WorkerMessage));
        child.on('exit', onExit);
        child.stderr?.on('data', () => {});
        return { send: (value) => child.postMessage(value), close: () => child.kill() };
      },
      (event) => {
        if (event.kind === 'task' && event.committed) release?.observe(event.task);
        emit(event);
      },
      {
        releaseActive: releaseBusy,
        operationBlock: (task) =>
          storageCleanup.busy() || storage.artifacts.isBusy() ? '正在清理本机文件，请等待完成' :
          backups?.isBusy() || workbench?.isBusy() ? '正在处理远程备份或工作台，请等待完成' :
          dockerManagement?.busy() ? '容器管理任务正在执行，请等待结束' :
          operations?.isBusy() ? '服务运维正在执行，请等待结束' :
            task.dryRun ? undefined : task.targets.map((run) => operations?.reason(workbenchScope(run.target, run.server))).find(Boolean),
        onFinished: (task, credentials) => {
          try {
            storageUsage.invalidate();
            legacyUsage.invalidate();
            finishedTask(task, credentials);
          } finally {
            observeAfter?.(task, credentials);
          }
        },
      },
    );
    backups = new BackupManager(
      storage,
      (server, credential, signal) =>
        createTransport(server, {
          credential,
          signal,
          pins: storage.pins(),
          trust: (r, k) => controller.trust.request(r, k),
        }),
      (record) => {
        emit({ kind: 'maintenance', record });
        emit({ kind: 'database', database: storage.database() });
      },
    );
    workbench = new WorkbenchRecovery(
      storage,
      (server, credential) => createTransport(server, {
        credential,
        pins: storage.pins(),
        trust: (r, k) => controller.trust.request(r, k),
      }),
      () => !controller.active() && !releaseBusy() && !backups.isBusy() && !storage.artifacts.isBusy(),
    );
    const readPool = new SshReadPool();
    const endpointOf = (server: import('../src/model').Server) =>
      server.host.toLowerCase().replace(/^\[|\]$/g, '') + ':' + server.port;
    storage.onSshContextChange = (change) => {
      if ('serverId' in change) readPool.invalidate((server) => server.id === change.serverId);
      // 保留正在确认新指纹的握手，关闭同一地址上使用旧指纹或尚未检验指纹的连接。
      else readPool.invalidate((server, hostKey) => endpointOf(server) === change.endpoint && hostKey !== change.pin.key);
    };
    const connectRead: ReadConnector = async (server, supplied, signal) => {
      const version = storage.credentialVersion(server.id);
      const remainsCurrent = storage.credentialSaveGuard(server.id);
      const credential = server.auth === 'alias' ? '' :
        supplied || (server.credentialMode === 'windows' ? await storage.credential(server.id) : '') || '';
      if (server.auth === 'password' && !credential) throw new Error('请输入 SSH 登录密码');
      const key = server.auth === 'key' ? await fsp.stat(server.keyPath, { bigint: true }) : undefined;
      const current = storage.database().servers.find((item) => item.id === server.id);
      if (!current || dockerLogServerKey(current) !== dockerLogServerKey(server) ||
          !remainsCurrent() || storage.credentialVersion(server.id) !== version)
        throw new Error('服务器配置或凭据已变化，请重新连接');
      const pins = storage.pins();
      const pin = pins[endpointOf(server)]?.key;
      const factory = (handshake?: AbortSignal) => createTransport(server, {
        credential, signal: handshake, pins, currentPin: (endpoint) => storage.pins()[endpoint],
        trust: (request, key) => controller.trust.request(request, key, { signal: handshake, verifyCurrentPin: true }),
      });
      // 首次信任及系统 OpenSSH 别名继续使用现有的独立连接流程。
      const transport = server.auth === 'alias' || !pin ? factory(signal) :
        readPool.acquire(server, JSON.stringify([version, key && String(key.ctimeNs), key && String(key.mtimeNs)]),
          credential, factory, signal);
      return { transport, credential };
    };
    operations = new ServiceOperations(
      storage,
      async (server, supplied, signal) => {
        const secret = supplied || (server.credentialMode === 'windows' ? await storage.credential(server.id) : '') || '';
        if (server.auth === 'password' && !secret) throw new Error('请输入登录密码');
        return {
          secret,
          transport: createTransport(server, {
            credential: secret, signal, pins: storage.pins(),
            trust: (request, key) => controller.trust.request(request, key),
          }),
        };
      },
      () => controller.active() || releaseBusy() || scheduler?.isDispatching() ? '有部署、回滚或定时发布任务正在执行' :
        migrating || pendingRestart || backups.isBusy() || workbench.isBusy() || dockerManagement?.busy() ? '其他远程维护或数据迁移正在进行' :
        storage.recovery || storage.hasUnreadableTasks() || storage.unfinished().length ? '请先核实中断部署或恢复记录' :
        undefined,
      (record) => emit({ kind: 'operation', record: { ...record } }),
      connectRead,
    );
    const assertNoRelease = () => {
      if (releaseBusy()) throw new Error('串行发布清单正在执行，请等待或取消清单');
    };
    const prepareDeployment = (value: unknown, owned = false, javaChecks?: Map<string, Promise<string>>) => {
      const request = z.object({ jarPath: z.string().optional() }).passthrough().parse(value);
      if (
        request.jarPath &&
        !approvedJars.has(path.resolve(request.jarPath)) &&
        !storage.database().services.some(
          (s) => path.resolve(s.root, s.jarDir, s.jarName) === path.resolve(request.jarPath!),
        ) &&
        !storage.artifacts.sources().some((s) => s.path === request.jarPath)
      )
        throw new Error('请通过系统对话框选择 JAR，或使用服务配置的产物');
      return controller.prepare(value, owned, javaChecks);
    };
    release = new SerialRelease({
      prepare: prepareDeployment,
      start: (token, credentials, approval, releaseId, beforeLaunch) =>
        controller.start(token, credentials, approval, undefined, releaseId, beforeLaunch),
      cancel: (taskId) => controller.cancel(taskId),
      readTask: (taskId) => storage.task(taskId),
      active: () => controller.active(),
      unfinished: () => storage.unfinished().length > 0,
      blocked: () =>
        migrating || pendingRestart ? '请先完成数据迁移并重启' :
        updater?.isInstalling() ? '正在准备安装更新' :
        scheduler?.isDispatching() ? '定时发布正在启动，请稍后再操作' :
        imageJobs.busy() || backups.isBusy() || workbench.isBusy() || operations.isBusy() || dockerManagement?.busy() || storage.artifacts.isBusy()
          ? '请等待镜像任务、远程维护或本地清理结束' : undefined,
    }, (run) => storage.saveReleaseRun(run), (run) => emit({ kind: 'release-run', run }), storage.releaseRun());
    const scheduleNotices = new Map<string, string>();
    const canNotifySchedule = () => process.env.DEPLOY_CENTER_TESTING !== '1' &&
      (localPreferences?.preferences.notifications ?? storage.database().settings.notifications) !== false &&
      Notification.isSupported();
    const showScheduleNotice = (plan: import('../src/schedules').ReleaseSchedule, body: string) => {
      const notification = new Notification({
        title: 'YOTOO 部署中心 · ' + plan.task.service.name, body,
        silent: (localPreferences?.preferences.notificationSound ?? storage.database().settings.notificationSound) === false,
      });
      notification.on('click', () => {
        activate();
        emit({ kind: 'open-schedules', planId: plan.id });
      });
      notification.show();
    };
    const scheduleChanged = () => {
      const plans = storage.schedules();
      const activeIds = new Set(plans.map(({ id }) => id));
      for (const id of scheduleNotices.keys()) if (!activeIds.has(id)) scheduleNotices.delete(id);
      for (const plan of plans) {
        const previous = scheduleNotices.get(plan.id);
        scheduleNotices.set(plan.id, plan.state);
        if (
          previous && previous !== plan.state &&
          ['failed', 'missed', 'confirmation', 'ready'].includes(plan.state) && canNotifySchedule()
        ) {
          showScheduleNotice(plan, plan.state === 'ready' ? '定时发布产物已准备完成' : plan.reason);
        }
      }
    };
    onSchedulesChanged = scheduleChanged;
    const publishSchedules = () => emit({ kind: 'schedules', schedules: storage.schedules() });
    const confirmScheduleExit = async () => {
      if (confirmedScheduleExit || !storage.activeSchedules(true).length) return true;
      const choice = await dialog.showMessageBox(win!, {
        type: 'warning',
        message: '仍有待发布计划',
        detail: '退出或重启后暂停定时调度，错过时间不会自动补发。',
        buttons: ['继续运行', '退出或重启'],
        defaultId: 0,
        cancelId: 0,
      });
      confirmedScheduleExit = choice.response === 1;
      return confirmedScheduleExit;
    };
    const guard = new TaskGuard(() => ({
      migration: migrating,
      cleanup: storageCleanup.busy() || storage.artifacts.isBusy(),
      workbench: workbench.isBusy(),
      backup: backups.isBusy(),
      operations: operations.isBusy(),
      docker: dockerManagement?.busy(),
      image: imageJobs.busy(),
      dispatch: scheduler?.isDispatching(),
      download: onlineLogs.isExporting(),
      deploy: controller.active() || releaseBusy(),
    }));
    const reminded = new Map<string, number>();
    let lastScheduleMaintenance = 0;
    scheduler = new ReleaseScheduler(
      storage,
      controller,
      () =>
        migrating ||
        pendingRestart ||
        releaseBusy() ||
        !!updater?.isInstalling() ||
        guard.starting || storageCleanup.busy() ||
        imageJobs.usingMaven() ||
        backups.isBusy() ||
        workbench.isBusy() ||
        operations.isBusy() || dockerManagement?.busy() ||
        storage.artifacts.isBusy(),
      publishSchedules,
      Date.now,
      undefined,
      (plans, now) => {
        const minutes = localPreferences?.preferences.scheduleReminderMinutes ?? 0;
        if (minutes && canNotifySchedule()) {
          for (const plan of plans) {
            const remaining = plan.scheduledAt - now;
            if (plan.state !== 'ready' || remaining <= 0 || remaining > minutes * 60000 ||
                reminded.get(plan.id) === plan.scheduledAt || scheduleViews(storage, [plan])[0].readiness) continue;
            reminded.set(plan.id, plan.scheduledAt);
            const targets = plan.task.targets.map((run) => run.target.name + (run.target.production ? '（正式）' : ''));
            showScheduleNotice(plan, new Date(plan.scheduledAt).toLocaleString('zh-CN') + ' · ' + targets.join('、'));
          }
        }
        if (now - lastScheduleMaintenance >= 3600000 && !Object.values(guard.state()).some(Boolean)) {
          lastScheduleMaintenance = now;
          for (const [planId, time] of reminded) if (time <= now) reminded.delete(planId);
          const days = storage.scheduleRetentionDays();
          if (days) {
            const preview = storage.scheduleCleanupPreview(days, now);
            if (preview.planIds.length) {
              storage.applyScheduleCleanup(preview);
              publishSchedules();
            }
          }
        }
      },
    );
    scheduler.start();
    powerMonitor.on('suspend', () => scheduler?.suspend());
    powerMonitor.on('resume', () => scheduler?.resume());
    const page = path.join(__dirname, '..', 'dist', 'index.html');
    const url = pathToFileURL(page).href;
    const smoke = process.argv.includes('--smoke');
    const toolbarColor = () => nativeTheme.shouldUseDarkColors ? '#e4e4e7' : '#18181b';
    const windowsChrome = process.platform === 'win32';
    const icon = path.join(__dirname, '..', 'assets', 'icon.ico');
    const executable = app.getPath('exe');
    const installed = app.isPackaged && windowsChrome && process.arch === 'x64' &&
      fs.existsSync(path.join(path.dirname(executable), 'Uninstall ' + path.basename(executable)));
    const testing = process.env.DEPLOY_CENTER_TESTING === '1' || smoke;
    const login = { path: executable, args: ['--login-start'] };
    const preferences = new DesktopPreferenceStore(dataDir);
    localPreferences = preferences;
    let tutorialInstallId: string | undefined;
    if (!smoke && (installed || testing)) {
      try {
        const marker = plainPath(path.join(dataPaths(dataDir).control, 'install-tutorial.id'));
        tutorialInstallId = preferencesSchema.shape.tutorialInstallId.parse(fs.readFileSync(marker, 'utf8'));
      } catch { /* 没有新安装标记时，教学向导仍可从设置打开。 */ }
    }
    const pendingTutorial = () => tutorialInstallId !== preferences.preferences.tutorialInstallId
      ? tutorialInstallId : undefined;
    if (installed && !testing)
      preferences.preferences.launchAtLogin = app.getLoginItemSettings(login).openAtLogin;
    const savedWindow = preferences.preferences.rememberWindow ? preferences.window : undefined;
    const bounds = savedWindow && fitWindow(savedWindow, screen.getDisplayMatching(savedWindow).workArea);
    const defaultWindowSize = { width: 1000, height: 650 };
    const startInTray = !testing && process.argv.includes('--login-start') && preferences.preferences.closeToTray;
    nativeTheme.themeSource = preferences.preferences.theme ?? storage.database().settings.theme;
    win = new BrowserWindow({
      ...defaultWindowSize,
      ...bounds,
      minWidth: 900,
      autoHideMenuBar: true,
      minHeight: 600,
      show: false,
      backgroundColor: nativeTheme.shouldUseDarkColors ? '#1c1c1e' : '#ffffff',
      title: mainWindowTitle(),
      ...(windowsChrome ? {
        opacity: smoke ? 1 : 0,
        titleBarStyle: 'hidden',
        titleBarOverlay: { color: '#00000000', symbolColor: toolbarColor(), height: 52 },
      } : {}),
      icon: path.join(__dirname, '..', 'assets', 'icon.png'),
      webPreferences: {
        preload: path.join(__dirname, 'preload.cjs'),
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
        backgroundThrottling: false,
        zoomFactor: preferences.preferences.zoom / 100,
        devTools: !app.isPackaged,
      },
    });
    // 开发版窗口标题由主进程维护，避免页面加载时用静态标题覆盖标记。
    if (!app.isPackaged) win.on('page-title-updated', (event) => event.preventDefault());
    if (process.platform === 'win32' && app.isPackaged) {
      const executable = app.getPath('exe');
      const installedIcon = path.join(path.dirname(executable), 'deploy-center.ico');
      win.setAppDetails({
        appId: windowsAppId,
        appIconPath: fs.existsSync(installedIcon) ? installedIcon : executable,
        appIconIndex: 0,
        relaunchCommand: '"' + executable + '"',
        relaunchDisplayName: app.name,
      });
    }
    let restoreMaximized = Boolean(savedWindow?.maximized && !smoke);
    let startupPainted = false;
    let showOnStartup = !smoke && (!startInTray || activationPending);
    const foreground = () => {
      if (!win || win.isDestroyed()) return;
      if (!startupPainted && !smoke) {
        showOnStartup = true;
        return;
      }
      if (win.isMinimized()) win.restore();
      if (restoreMaximized) {
        restoreMaximized = false;
        win.maximize();
      }
      if (!win.isVisible() && !win.isMaximized()) {
        const current = win.getBounds();
        const visible = fitWindow(current, screen.getDisplayMatching(current).workArea);
        if (current.x !== visible.x || current.y !== visible.y ||
            current.width !== visible.width || current.height !== visible.height)
          win.setBounds(visible);
      }
      win.show();
      win.focus();
      const notice = startInTray ? pendingTutorial() : undefined;
      if (notice) emit({ kind: 'show-install-tutorial', id: notice });
    };
    activateWindow = foreground;
    const { captureBounds, canResetWindowSize, resetWindowSize, savePreferences, cancelBoundsSave } =
      attachWindowState(win, { preferences, smoke, interrupted: () => migrating || pendingRestart,
        defaultWindowSize, login, allowLoginSettings: installed && !testing, emit });
    if (windowsChrome && !smoke) {
      try {
        trayPanel = createTrayPanel(icon, () => {
          const db = storage.database();
          const task = storage.latestTask();
          const upcoming = storage.activeSchedules(true)
            .sort((a, b) => a.scheduledAt - b.scheduledAt)[0];
          const recent = new Set([db.lastService, ...db.history.map((item) => item.service.id)]);
          return {
            dark: nativeTheme.shouldUseDarkColors,
            closeToTray: preferences.preferences.closeToTray,
            task: task && controller.active()
              ? { id: task.id, name: task.service.name, progress: Math.max(0, Math.round(taskProgress(task) * 100)) }
              : undefined,
            schedule: upcoming ? { name: upcoming.task.service.name, at: upcoming.scheduledAt } : undefined,
            services: [...recent].map((id) => db.services.find((item) => item.id === id))
              .filter((item) => item !== undefined).slice(0, 5)
              .map(({ id, name, icon }) => ({ id, name, icon })),
          };
        }, (action, id) => {
          if (action === 'toggle') {
            try {
              if (migrating || pendingRestart) throw new Error('请等待数据迁移完成并重启');
              if (updater?.isInstalling()) throw new Error('正在准备安装更新，请稍候');
              const next = savePreferences({ closeToTray: !preferences.preferences.closeToTray });
              if (!next.closeToTray) foreground();
            } catch (error) {
              foreground();
              void dialog.showMessageBox(win!, { type: 'warning', message: String(error) });
            }
            return;
          }
          foreground();
          if (action === 'quit') app.quit();
          if (action === 'settings') emit({ kind: 'open-settings' });
          if (action === 'schedules') emit({ kind: 'open-schedules' });
          if (action === 'service' && id) emit({ kind: 'open-service', serviceId: id });
          if (action === 'task') {
            const latest = storage.latestTask();
            if (latest) emit({ kind: 'open-task', taskId: latest.id });
          }
        });
      } catch (error) { console.warn('无法创建托盘', error); }
    }
    if (!smoke && !trayPanel) showOnStartup = true;
    const syncToolbar = () => {
      if (windowsChrome && win && !win.isDestroyed()) win.setTitleBarOverlay({ symbolColor: toolbarColor() });
      trayPanel?.refresh();
      emit({ kind: 'native-theme', dark: nativeTheme.shouldUseDarkColors });
    };
    nativeTheme.on('updated', syncToolbar);
    win.once('closed', () => nativeTheme.removeListener('updated', syncToolbar));
    win.on('focus', () => win?.flashFrame(false));
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (event, dest) => {
      if (dest.split('#')[0] !== url) event.preventDefault();
    });
    win.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) =>
      callback(false),
    );
    const blockedDuringRelease = new Set([
      'prepare', 'start', 'recover', 'create-schedule', 'reschedule',
      'resolve-workbench', 'apply-backups', 'reconcile-backup', 'takeover-lock', 'download-backup', 'compact-database',
      'operations-run', 'operations-settle', 'image-start-build', 'image-start-import',
      'import-config', 'preview-cleanup', 'apply-cleanup', 'preview-history-retention', 'apply-history-retention',
      'clear-saved-credentials',
      'migrate-directory', 'switch-directory', 'restart', 'remove-old-data',
      'docker-restore-compose-registration',
    ]);
    const handle = (name: string, fn: (...args: unknown[]) => unknown) =>
      ipcMain.handle('deploy:' + name, (event, ...args) => {
        if (
          !win ||
          event.sender.id !== win.webContents.id ||
          event.senderFrame !== win.webContents.mainFrame ||
          event.senderFrame.url.split('#')[0] !== url
        )
          throw new Error('拒绝不受信任的界面请求');
        if (updater?.isInstalling() && name !== 'update-state' && name !== 'docker-close-log')
          throw new Error('正在准备安装更新，请勿执行其他操作');
        if ((migrating || pendingRestart) && !readOnlyDuringMigration.has(name))
          throw new Error(
            pendingRestart
              ? '数据目录已准备就绪，请先重启后再修改配置或部署。'
              : '正在处理数据目录，暂时不能执行其他操作。',
          );
        if (blockedDuringRelease.has(name)) assertNoRelease();
        if (imageJobs.usingMaven() && ['prepare', 'start', 'create-schedule', 'reschedule'].includes(name))
          throw new Error('镜像任务正在使用本地项目构建，请等待完成后再部署');
        const state = guard.state();
        if (['save', 'prepare', 'reschedule'].includes(name) && (state.workbench || state.backup || state.docker))
          throw new Error('远程维护正在进行，请等待结束后再修改配置或准备部署');
        if (state.operations && ['prepare', 'reschedule'].includes(name))
          throw new Error('服务运维正在执行，请等待结束');
        if (scheduler?.isDispatching() && !readOnlyDuringMigration.has(name) && !['trust', 'cancel', 'cancel-schedule', 'cancel-backup-download'].includes(name))
          throw new Error('定时发布正在启动，请稍后再操作');
        return guard.run(name, () => fn(...args));
      });
    handle('copy-text', (value) => {
      const content = text(value, 16 * 1024 * 1024);
      if (content.includes('\0')) throw new Error('复制内容含有无效字符');
      return clipboard.writeText(content);
    });
    handle('desktop-preferences', () => preferences.preferences);
    handle('can-reset-window-size', canResetWindowSize);
    handle('reset-window-size', resetWindowSize);
    handle('startup-painted', async () => {
      if (startupPainted) return;
      startupPainted = true;
      const window = win!;
      if (showOnStartup) {
        foreground();
        if (windowsChrome) {
          // 让 Chromium 先提交窗口画面，再解除透明，避免 Windows 先显示纯色底面。
          try { await window.webContents.capturePage({ x: 0, y: 0, width: 1, height: 1 }); }
          catch (error) { console.warn('启动画面提交失败', error); }
        }
      }
      if (window.isDestroyed()) return;
      if (windowsChrome && !smoke) window.setOpacity(1);
      if (showOnStartup) await new Promise<void>((resolve) => setTimeout(resolve, 1000));
    });
    handle('save-desktop-preferences', (value) => {
      const result = savePreferences(value);
      if (result.theme) nativeTheme.themeSource = result.theme;
      return result;
    });
    updater = createDesktopUpdater({
      dataDir, nativeHelper, runtimeDirectory: runtimePaths.runtime, executable, installerTemp, emit,
      confirmExit: confirmScheduleExit, resetScheduleExit: () => { confirmedScheduleExit = false; },
      installBlocked: () => {
        if (!installed)
          return '请在 Windows x64 安装版中安装更新';
        if (controller.active() || releaseBusy() || storage.unfinished().length)
          return '请先等待部署结束，并核实尚未结束的任务，再安装更新';
        if (migrating || pendingRestart) return '请先完成数据迁移并重启，再安装更新';
        return exitBlock(guard.state());
      },
    });
    await registerUpdateHandlers(handle, updater, dataDir);
    handle('load', async () => ({
      database: (() => {
        const db = storage.database();
        // 旧版界面读取数据库内的外观和通知字段，实际优先采用本机偏好。
        for (const key of ['theme', 'notifications', 'notificationSound'] as const)
          if (preferences.preferences[key] !== undefined) Object.assign(db.settings, { [key]: preferences.preferences[key] });
        return db;
      })(),
      version: app.getVersion(),
      development: !app.isPackaged,
      tutorialInstallId: showOnStartup || win?.isVisible() ? pendingTutorial() : undefined,
      recovery: storage.recovery,
      task: storage.latestTask(),
      unfinished: storage.unfinished(),
      deploymentActive: controller.active(),
      dataDir,
      canLaunchAtLogin: installed && !testing,
      savedCredentials: storage.credentialIds(),
      encryptionAvailable: await safeStorage.isAsyncEncryptionAvailable(),
      pendingTrust: controller.trust.current(),
      dataNotice,
      directoryActivated,
      directorySwitchError,
      legacyArtifacts: await legacyUsage.read(),
      taskIssues: storage.taskIssues,
      dataLocation: directories.state(),
      darkTheme: nativeTheme.shouldUseDarkColors,
      preferences: preferences.preferences,
      update: updater?.state(),
      releaseRun: release.get(),
    }));
    // 登记只接受本次主动检测过的路径。普通设置保存不能触发外部程序。
    const verifiedTools = new Map<string, number>();
    const toolKey = (kind: string, file: string) => kind + ':' + mavenPathKey(file);
    handle('save', (value) => {
      const config = validateDatabase(value);
      const previous = storage.database();
      for (const kind of ['jdk', 'maven'] as const) {
        // 只比较实际登记项，服务草稿中的 Maven 路径不能抵消一次删除。
        const old = kind === 'jdk' ? previous.jdks : previous.mavens ?? [];
        const entries = kind === 'jdk' ? config.jdks : config.mavens ?? [];
        for (const entry of entries) {
          if (old.some((item) => item.path === entry.path && item.name === entry.name)) continue;
          const errors = toolErrors(kind, entry, entries.filter((item) => item !== entry));
          if (errors.name || errors.path) throw new Error(errors.path || errors.name);
          if ((verifiedTools.get(toolKey(kind, entry.path)) ?? 0) < Date.now() - 600000)
            throw new Error('工具尚未通过版本检测，请重新登记');
        }
        for (const entry of old) {
          if (entries.some((item) => item.path === entry.path && item.name === entry.name)) continue;
          const uses = (service: Service) => referencesTool(service, kind, entry);
          const replacement = entries.find((item) => !old.some((before) => before.name === item.name && before.path === item.path));
          if (replacement && entries.length === old.length) {
            for (const service of previous.services.filter(uses)) {
              const updated = config.services.find((item) => item.id === service.id);
              if (!updated || !referencesTool(updated, kind, replacement)) throw new Error('请同步更新关联服务');
            }
            continue;
          }
          if (controller.active() || config.services.some(uses) || storage.unfinished().some((task) => uses(task.service))
            || storage.schedules().some((plan) => (pendingSchedule(plan) || plan.state === 'executing') && uses(plan.task.service)))
            throw new Error('服务、未完成任务或发布计划仍在使用此工具');
        }
      }
      const saved = storage.saveConfig(config);
      onlineLogs.reconcile(config);
      dockerManagement.reconcileLogConnection(config.servers);
      readPool.reconcile(config.servers);
      nativeTheme.themeSource = preferences.preferences.theme ?? config.settings.theme;
      return saved;
    });
    handle('confirm-recovery', () => storage.confirmRecovery());
    handle('prepare', (value) => prepareDeployment(value));
    handle('release-state', () => release.get());
    handle('release-history', (offset) => storage.releaseHistory(z.number().int().min(0).max(100000).parse(offset)));
    handle('release-workspace', () => storage.releaseWorkspace());
    handle('release-draft', (value) => saveReleaseComposition(storage, value));
    handle('release-template-save', (value, name, key) => saveReleaseTemplate(storage, value, name,
      key === undefined ? undefined : id(key)));
    handle('release-template-remove', (key) => {
      const templateId = id(key);
      const templates = storage.releaseWorkspace().templates.filter((item) => item.id !== templateId);
      storage.saveReleaseTemplates(templates);
      return templates;
    });
    handle('release-import-legacy', (value) => release.importLegacy(text(value, 5 * 1024 * 1024)));
    handle('release-preview', (requests, resume) => release.preview(requests, resume === true,
      (processed, total) => emit({ kind: 'release-preview-progress', processed, total })));
    handle('release-start', (token, credentials, approval, policy, resume) =>
      release.begin(text(token, 100), credentials, approval, policy, z.boolean().parse(resume)));
    handle('release-check', () => release.check());
    handle('release-cancel', () => release.cancel());
    handle('release-end', () => release.end());
    handle('start', (token, values, approval) =>
      controller.start(text(token, 100), values, approval),
    );
    handle('list-schedules', () => scheduleViews(storage, storage.schedules()));
    handle('create-schedule', async (token, values, approval, at, replaces) => {
      const task = await controller.start(text(token, 100), values, approval, {
        at: z.number().int().parse(at),
        replaces: replaces === undefined ? undefined : id(replaces),
      });
      return storage.schedule(task.scheduleId!)!;
    });
    handle('cancel-schedule', (value) => {
      const plan = storage.schedule(id(value));
      if (!plan) throw new Error('计划不存在');
      if (plan.state === 'cancelled') return;
      if (plan.state === 'executing') throw new Error('请在关联部署任务中请求安全取消');
      if (!pendingSchedule(plan)) throw new Error('计划已结束，无法取消');
      if (plan.replacementId) throw new Error('替换计划正在准备，请先处理新计划');
      const preparing = plan.state === 'preparing';
      storage.finishSchedule({ ...plan, state: 'cancelled', reason: '用户已取消计划', finishedAt: Date.now() });
      if (preparing) controller.cancel(plan.preparationId);
      publishSchedules();
    });
    handle('pause-schedule', (value) => {
      const plan = storage.schedule(id(value));
      if (!plan || !['ready', 'waiting'].includes(plan.state) || scheduler?.isDispatching())
        throw new Error('计划已变化，当前无法暂停');
      storage.saveSchedule({ ...plan, state: 'paused', reason: '已手动暂停，请核对时间后恢复' });
      publishSchedules();
    });
    handle('check-schedule-readiness', (value) => checkScheduleReadiness(storage, id(value)));
    const scheduleRetentionDays = z.union([z.literal(0), z.literal(30), z.literal(90), z.literal(180)]);
    handle('schedule-retention', () => storage.scheduleRetentionDays());
    handle('preview-schedule-cleanup', (days) => storage.scheduleCleanupPreview(scheduleRetentionDays.parse(days)));
    handle('apply-schedule-cleanup', (raw, confirmed) => {
      if (confirmed !== true || Object.values(guard.state()).some(Boolean)) throw new Error('请确认清理范围并等待当前任务完成');
      const preview = z.object({ days: scheduleRetentionDays, planIds: z.array(z.string()).max(100000), taskCount: z.number().int() }).parse(raw);
      storage.applyScheduleCleanup(preview);
      publishSchedules();
    });
    handle('reschedule', async (value, at, rawApproval) => {
      await reschedulePlan(
        storage,
        id(value),
        z.number().int().parse(at),
        parseApproval(rawApproval),
        () => scheduler?.isDispatching() === true,
      );
      publishSchedules();
    });
    handle('cancel', (value) => {
      const taskId = id(value);
      return release.ownsTask(taskId) ? release.cancel() : controller.cancel(taskId);
    });
    handle('recover', (value, creds) => controller.recover(id(value), creds));
    const backupCredential = async (targetId: string, supplied: unknown) => {
      const target = storage.database().targets.find((t) => t.id === targetId),
        server = storage.database().servers.find((s) => s.id === target?.serverId);
      if (!server) throw new Error('目标服务器不存在');
      const credential = supplied
        ? text(supplied, 8192)
        : server.credentialMode === 'windows'
          ? (await storage.credential(server.id)) || ''
          : '';
      if (server.auth === 'password' && !credential) throw new Error('请输入服务器密码');
      return credential;
    };
    handle('inspect-workbench', async (value, supplied) => {
      const targetId = id(value);
      return workbench.inspect(targetId, await backupCredential(targetId, supplied));
    });
    handle('resolve-workbench', async (token, confirmation) => {
      const message = await workbench.resolve(text(token, 100), text(confirmation));
      emit({ kind: 'database', database: storage.database() });
      return message;
    });
    handle('cancel-workbench-review', (token) => workbench.cancel(text(token, 100)));
    handle('download-backup', async (value, supplied) => {
      const historyId = text(value, 150);
      const record = storage.database().history.find((item) => item.id === historyId);
      if (!record) throw new Error('历史记录已不存在');
      return backups.download(historyId, await backupCredential(record.target.id, supplied), async (size, hash) => {
        const output = await dialog.showSaveDialog(win!, { defaultPath: '远程备份-' + path.posix.basename(record.backupPath!).replace(/\.jar$/i, '') + '.jar',
          filters: [{ name: 'JAR 备份', extensions: ['jar'] }] });
        if (output.canceled || !output.filePath) return;
        if (path.extname(output.filePath).toLowerCase() !== '.jar') throw new Error('请选择 .jar 文件保存备份');
        const choice = await dialog.showMessageBox(win!, { type: 'question', title: '下载远程备份',
          message: '确认下载远程备份？', buttons: ['取消', '下载'], defaultId: 0, cancelId: 0,
          detail: record.backupPath + '\n' + size.toLocaleString('zh-CN') + ' 字节\nSHA-256 ' + hash + '\n保存到 ' + output.filePath });
        return choice.response === 1 ? output.filePath : undefined;
      }, (bytes, total) => emit({ kind: 'backup-download', bytes, total }));
    });
    handle('cancel-backup-download', () => backups.cancelDownload());
    handle('preview-backups', async (value, supplied) => {
      const targetId = id(value);
      return backups.preview(targetId, await backupCredential(targetId, supplied));
    });
    handle('cancel-backup-plan', (token) => backups.cancel(text(token, 100)));
    handle('backup-audits', (value) =>
      storage.remoteBackups.audits(value === undefined ? undefined : id(value)),
    );
    handle('apply-backups', (token, ids, word) => {
      if (controller.active()) throw new Error('请等待部署任务结束后再清理远程备份');
      return backups.apply(
        text(token, 100),
        z
          .array(z.string().regex(/^[a-f0-9]{64}$/))
          .max(100)
          .parse(ids),
        text(word, 200),
      );
    });
    handle('reconcile-backup', async (value, supplied) => {
      const auditId = id(value),
        audit = storage.remoteBackups.audits().find((r) => r.id === auditId);
      if (!audit) throw new Error('清理记录不存在');
      return backups.reconcile(auditId, await backupCredential(audit.targetId, supplied));
    });
    handle('local-differences', () => {
      if (controller.active()) throw new Error('任务执行中暂不读取本地差异');
      return localDifferences(storage.database());
    });
    handle('search-history', (query, scope) =>
      historySearch.search(
        dataDir,
        z.string().trim().min(1).max(200).parse(query),
        z.object({
          taskIds: z.array(z.string()),
          serverId: z.string().optional(),
          environment: z.string().optional(),
        }).optional().parse(scope),
      ),
    );
    handle('cancel-search', () => historySearch.stop());
    handle('export-report', async (value) => {
      const task = storage.task(id(value));
      if (!task) throw new Error('任务记录不存在');
      const choice = await dialog.showSaveDialog(win!, {
        defaultPath: task.id + '-部署报告.md',
        filters: [{ name: 'Markdown 报告', extensions: ['md'] }],
      });
      if (choice.canceled || !choice.filePath) return false;
      if (!/\.md$/i.test(choice.filePath)) throw new Error('请选择 .md 文件保存 Markdown 报告');
      const targets: Record<string, string[]> = {},
        build = storage.readLogs(task.id, task.targets[0]?.target.id || 'none').build;
      for (const run of task.targets)
        targets[run.target.id] = storage.readLogs(task.id, run.target.id).target;
      const secrets: Record<string, string> = {};
      for (const key of storage.credentialIds())
        try {
          secrets[key] = (await storage.credential(key)) || '';
        } catch {
          /* 任务原始日志在写入前已脱敏，不把凭据本身加入报告。 */
        }
      const redactor = new MemoryCredentials(secrets);
      try {
        await fsp.writeFile(
          choice.filePath,
          deploymentReport(task, { build, targets }, (text) => redactor.redact(text)),
          { encoding: 'utf8', mode: 0o600 },
        );
      } finally {
        redactor.clear();
      }
      return true;
    });
    handle('list-tasks', () => storage.summaries());
    handle('read-task', (value) => {
      const task = storage.task(id(value));
      if (!task) throw new Error('任务记录不存在');
      return task;
    });
    handle('choose', async (value, initial) => {
      const kind = z.enum(['directory', 'jar', 'key', 'ssh-config', 'maven', 'dockerfile', 'image-archive']).parse(value);
      const initialPath = z.string().max(32760).optional().parse(initial);
      const defaultPath = initialPath && path.isAbsolute(initialPath) ? initialPath : undefined;
      const result = await dialog.showOpenDialog(
        win!,
        kind === 'directory'
          ? { properties: ['openDirectory'], defaultPath }
          : {
              properties: ['openFile'],
              defaultPath,
              filters:
                kind === 'jar'
                  ? [{ name: 'Java JAR', extensions: ['jar'] }]
                  : kind === 'maven'
                    ? [{ name: 'Maven', extensions: ['cmd', 'bat', 'exe'] }]
                    : kind === 'image-archive'
                      ? [{ name: 'Docker 镜像包', extensions: ['tar', 'gz'] }]
                      : [{ name: kind === 'dockerfile' ? 'Dockerfile' : kind === 'ssh-config' ? 'SSH 配置文件' : 'SSH 私钥', extensions: ['*'] }],
            },
      );
      if (result.canceled) return null;
      if (kind === 'jar') approvedJars.add(path.resolve(result.filePaths[0]));
      if (kind === 'dockerfile' || kind === 'directory' || kind === 'image-archive') {
        const approved = approvedImagePaths.get(kind) || new Set<string>();
        approved.add(path.resolve(result.filePaths[0]));
        approvedImagePaths.set(kind, approved);
      }
      return result.filePaths[0];
    });
    handle('inspect-jar', (value) => {
      const file = path.resolve(text(value));
      if (
        !approvedJars.has(file) &&
        !storage.database().services.some((s) => path.resolve(s.root, s.jarDir, s.jarName) === file)
      )
        throw new Error('请选择服务产物或通过系统对话框选择文件');
      return inspectJar(file);
    });
    handle('service-info', (value, selected) => {
      const service = storage.database().services.find((s) => s.id === id(value));
      if (!service) throw new Error('服务不存在');
      const file = selected === undefined ? undefined : path.resolve(text(selected));
      if (
        file &&
        !approvedJars.has(file) &&
        path.resolve(service.root, service.jarDir, service.jarName) !== file &&
        !storage.artifacts.sources().some((s) => path.resolve(s.path) === file)
      )
        throw new Error('请选择服务产物或通过系统对话框选择文件');
      return serviceInfo(service, file);
    });
    handle('approve-dropped-jar', async (value) => {
      const file = text(value);
      if (!path.isAbsolute(file))
        throw new Error('拖入的文件没有可读取的本机路径，请使用选择本地 JAR');
      const artifact = await inspectJar(file);
      approvedJars.add(path.resolve(file));
      return artifact;
    });
    handle('precheck', async (value) => {
      const request = z
        .object({
          serviceId: z.string(),
          targetIds: z.array(z.string()).max(100),
          build: z.enum(['existing', 'rebuild']),
          jarPath: z.string().optional(),
        })
        .parse(value);
      const db = storage.database(),
        service = db.services.find((s) => s.id === request.serviceId);
      if (!service) throw new Error('服务不存在');
      if (
        request.jarPath &&
        !approvedJars.has(path.resolve(request.jarPath)) &&
        path.resolve(service.root, service.jarDir, service.jarName) !==
          path.resolve(request.jarPath) &&
        !storage.artifacts.sources().some((s) => s.path === path.resolve(request.jarPath!))
      )
        throw new Error('请先选择或拖入本地 JAR');
      return localPrecheck(db, request, storage.credentialIds(), path.join(dataDir, 'tmp'));
    });
    handle('tool-info', (value, draft) => {
      if (controller.active()) throw new Error('请等待当前任务结束后再检测构建工具版本');
      const serviceId = id(value);
      const db = storage.database();
      const config = draft === undefined ? db : validateDatabase({
        ...db, services: [draft as Service], targets: [], presets: [],
      });
      return toolInfo(config, serviceId, path.join(dataDir, 'tmp'), true);
    });
    handle('service-paths', (value) => {
      const localPath = z.string().max(32767);
      return checkServicePaths(z.object({ root: localPath, workDir: localPath, jarDir: localPath, jarName: localPath }).parse(value));
    });
    handle('ssh-aliases', (file) => aliases(file === undefined ? undefined : text(file)));
    handle('detect-jdks', () => detectJdks());
    handle('detect-mavens', async () => {
      const executable = process.platform === 'win32' ? 'mvn.cmd' : 'mvn';
      const directories = (process.env.PATH || process.env.Path || '').split(path.delimiter)
        .map((entry) => entry.trim().replace(/^"(.*)"$/, '$1')).filter(path.isAbsolute);
      const candidates = [...new Set(directories)].map((directory) => path.join(directory, executable));
      const found = await Promise.all(candidates.map(async (file) => {
        if (!isMavenExecutable(file) || !(await fsp.stat(file).catch(() => undefined))?.isFile()) return;
        // 扫描只读安装元数据，选中并确认后才执行版本命令。
        const lib = path.resolve(path.dirname(file), '..', 'lib');
        const files = await fsp.readdir(lib).catch(() => [] as string[]);
        const version = files.find((name) => /^maven-core-\d.*\.jar$/i.test(name))?.slice(11, -4);
        return { name: version ? 'Maven ' + version : mavenInstallationName(file), path: file };
      }));
      return found.filter((item) => item !== undefined);
    });
    handle('open-project-directory', async (value) => {
      const service = storage.database().services.find((entry) => entry.id === id(value));
      if (!service) throw new Error('服务配置已不存在');
      const directory = service.root.trim();
      if (!path.isAbsolute(directory) || !(await fsp.stat(directory).catch(() => undefined))?.isDirectory())
        throw new Error('项目根目录未配置或不存在');
      if (await shell.openPath(directory)) throw new Error('资源管理器无法打开该目录');
    });
    handle('open-build-tool-directory', async (kind, value) => {
      const tool = z.enum(['jdk', 'maven']).parse(kind);
      const db = storage.database();
      const key = mavenPathKey(text(value));
      const entries = tool === 'jdk' ? db.jdks : mavenInstallations(db);
      const entry = entries.find((item) => mavenPathKey(item.path) === key);
      if (!entry || !path.isAbsolute(entry.path)) throw new Error('请先保存工具路径');
      const parent = path.dirname(entry.path);
      const directory = tool === 'jdk' ? entry.path
        : path.basename(parent).toLowerCase() === 'bin' ? path.dirname(parent) : parent;
      if (!(await fsp.stat(directory).catch(() => undefined))?.isDirectory())
        throw new Error('安装目录不存在，请核对路径');
      const error = await shell.openPath(directory);
      if (error) throw new Error('无法打开安装目录，请核对路径');
    });
    const checkTool = async (kind: unknown, value: unknown) => {
      const tool = z.enum(['jdk', 'maven']).parse(kind);
      const normalized = toolPath(tool, text(value));
      if (!normalized || !path.isAbsolute(normalized)) throw new Error('请选择完整的安装路径');
      if (tool === 'jdk') return checkJdk(normalized);
      if (controller.active()) throw new Error('请等待当前任务结束后再检测 Maven');
      const file = normalized;
      if (!isMavenExecutable(file) || !path.isAbsolute(file) ||
          !(await fsp.stat(file).catch(() => undefined))?.isFile())
        throw new Error('找不到 Maven 可执行文件，请选择 Maven 安装目录下的 bin/mvn.cmd');
      const temp = path.join(dataDir, 'tmp');
      await fsp.mkdir(temp, { recursive: true });
      const result = await runBatch(file, ['--version'], temp, {
        cwd: temp,
        timeout: 60000,
      });
      const output = result.stdout + result.stderr;
      if (result.code !== 0) throw new Error(/JAVA_HOME.*(?:incorrect|not defined|invalid|not set)|java.*(?:not found|not recognized|不是内部)|UnsupportedClassVersion/i.test(output)
        ? '系统 Java 环境不可用，请检查 JAVA_HOME 和 PATH' : 'Maven 版本检测失败，请检查安装和系统 Java 环境');
      if (!/Apache Maven\s+\d/i.test(output)) throw new Error('未识别到 Maven 版本');
      return output;
    };
    handle('check-tool', (kind, value) => {
      if (kind === 'jdk' && !storage.database().jdks.some((entry) => entry.path === value))
        throw new Error('请先登记 JDK 配置');
      return checkTool(kind, value);
    });
    handle('verify-installation', async (kind, value) => {
      const file = text(value);
      const tool = z.enum(['jdk', 'maven']).parse(kind);
      if (file !== toolPath(tool, file)) throw new Error('请检查安装路径');
      const key = toolKey(tool, file);
      verifiedTools.delete(key);
      const output = await checkTool(tool, file);
      verifiedTools.set(key, Date.now());
      for (const [id, time] of verifiedTools) if (time < Date.now() - 600000) verifiedTools.delete(id);
      return output;
    });
    const getServer = (value: unknown) => {
      const server = storage.database().servers.find((s) => s.id === id(value));
      if (!server) throw new Error('服务器不存在');
      return server;
    };
    const imageSource = (value: unknown) => {
      const source = imageSourceSchema.parse(value);
      if ('file' in source && !approvedImagePaths.get('image-archive')?.has(path.resolve(source.file)))
        throw new Error('请先通过文件选择器选择本机镜像包');
      return source;
    };
    const connectDockerServer = async (server: import('../src/model').Server, supplied: string, signal?: AbortSignal) => {
      const credential = supplied || (server.credentialMode === 'windows' ? await storage.credential(server.id) : undefined);
      if (server.auth === 'password' && !credential) throw new Error('请输入 SSH 登录密码');
      return {
        credential,
        transport: createTransport(server, {
          credential, signal,
          pins: storage.pins(),
          trust: (request, key) => controller.trust.request(request, key),
        }),
      };
    };
    dockerManagement = new DockerManagement(dataDir, connectDockerServer, async (kind, name) => {
      if (!win || win.isDestroyed()) throw new Error('请打开主窗口后选择文件');
      const filters = kind === 'save-image' ? [{ name: 'Docker 镜像包', extensions: ['tar'] }] : [{ name: '数据卷备份', extensions: ['tar.gz', 'tgz'] }];
      if (kind === 'restore-volume') {
        const result = await dialog.showOpenDialog(win, { filters, properties: ['openFile'] });
        return result.canceled ? undefined : result.filePaths[0];
      }
      const defaultPath = name.replace(/[^a-zA-Z0-9_.-]/g, '-') + (kind === 'save-image' ? '.tar' : '.tar.gz');
      const result = await dialog.showSaveDialog(win, { defaultPath, filters });
      return result.canceled ? undefined : result.filePath;
    }, () => {
      if (controller.active() || releaseBusy() || scheduler?.isDispatching() || operations.isBusy() || backups.isBusy() || workbench.isBusy() || imageJobs.busy())
        return '有部署、镜像或远程维护任务正在执行，请等待结束';
      if (storage.recovery || storage.hasUnreadableTasks() || storage.unfinished().length) return '请先核实中断部署或恢复记录';
    }, (server, supplied) => {
      const endpoint = server.host.toLowerCase().replace(/^\[|\]$/g, '') + ':' + server.port;
      return JSON.stringify([
        storage.pins()[endpoint]?.key || '',
        !supplied && server.credentialMode === 'windows' ? storage.credentialVersion(server.id) : '',
      ]);
    }, storage, (job) => emit({ kind: 'docker-job', job }), connectRead);
    const closeDockerReads = () => {
      dockerManagement.closeLogConnection();
      dockerManagement.cancelInventory();
      readPool.invalidate(() => true);
    };
    win.webContents.on('did-start-navigation', (details) => {
      if (details.isMainFrame && !details.isSameDocument) closeDockerReads();
    });
    win.webContents.on('render-process-gone', closeDockerReads);
    win.once('closed', closeDockerReads);
    registerDockerHandlers(handle, { dockerManagement, storage, getServer, emit,
      chooseLogExportFile, interrupted: () => migrating || pendingRestart });
    handle('image-distributions', () => imageDistributions());
    handle('image-probe-engine', (value) => probeImageEngine(imageEngineSchema.parse(value)));
    handle('image-list', async () => ({ directory: imageJobs.directory, jobs: await imageJobs.list() }));
    handle('image-logs', (value) => imageJobs.logs(imageIdSchema.parse(value)));
    handle('image-cancel-upload', (value) => imageJobs.cancelUpload(imageIdSchema.parse(value)));
    handle('image-cancel-build', (value) => imageJobs.cancelBuild(imageIdSchema.parse(value)));
    handle('image-inspect', (value) => imageJobs.archive(imageSource(value)));
    handle('image-open-directory', async (value) => shell.showItemInFolder(await imageJobs.archivePath(imageSource(value))));
    handle('image-start-build', (value) => {
      const parsed = imageBuildSchema.safeParse(value);
      if (!parsed.success) throw new Error(parsed.error.issues[0].message);
      const request = parsed.data;
      const db = storage.database();
      const service = db.services.find((entry) => entry.id === request.serviceId);
      if (!service) throw new Error('请选择已保存的服务');
      const fromPicker = (kind: string, file: string) =>
        approvedImagePaths.get(kind)?.has(path.resolve(file));
      if (!fromPicker('directory', request.context) || !fromPicker('dockerfile', request.dockerfile))
        throw new Error('请使用浏览按钮选择 Dockerfile 和构建目录');
      if (request.jarPath && (request.mode !== 'existing' || !approvedJars.has(path.resolve(request.jarPath))))
        throw new Error('请通过「选择本地 JAR」选择本次构建的现有产物');
      if (controller.active() && request.mode === 'build') throw new Error('请等待部署完成后再构建 JAR');
      return imageJobs.build(request, service, db);
    });
    type ImageApproval = { check: ImageCheck; source: ImageSource; server: ReturnType<typeof getServer>; expires: number };
    let imageApproval: (ImageApproval & { token: string }) | undefined;
    handle('image-check-import', async (value, serverId, supplied) => {
      imageApproval = undefined;
      const source = imageSource(value);
      const server = getServer(serverId);
      const archive = await imageJobs.archive(source);
      const { transport, credential } = await connectDockerServer(server, text(supplied, 8192));
      const secret = new MemoryCredentials({ image: credential || '' });
      try {
        await transport.connect();
        const check = await checkImageImport(transport, server.name, archive);
        const token = randomUUID();
        check.uploadFile = check.remoteDirectory + '/' + token + (/\.gz$/i.test(archive.name) ? '/image.tar.gz' : '/image.tar');
        imageApproval = { token, source, server, check, expires: Date.now() + 15 * 60_000 };
        return { ...check, token };
      } catch (error) {
        throw new Error(secret.redact(error instanceof Error ? error.message : String(error)));
      } finally {
        transport.close();
        secret.clear();
      }
    });
    handle('image-start-import', (value, supplied) => {
      const token = imageIdSchema.parse(value);
      const approved = imageApproval;
      if (!approved || approved.token !== token || approved.expires < Date.now())
        throw new Error('检查已过期，请重新执行导入前检查');
      const server = getServer(approved.server.id);
      if (!sameServer(approved.server, server)) throw new Error('服务器配置已变化，请重新检查');
      const credential = text(supplied, 8192);
      const job = imageJobs.import(token, approved.source, server.name, () => connectDockerServer(server, credential), approved.check);
      imageApproval = undefined;
      return job;
    });
    const readOnly = async (
      server: import('../src/model').Server,
      kind: import('../src/features').DiagnosticKind,
      supplied: unknown,
      target?: import('../src/model').Target,
    ) => {
      if (controller.active()) throw new Error('部署进行中，请先等待任务结束');
      const stored = storage.database().servers.find((s) => s.id === server.id);
      const credential = supplied
        ? text(supplied, 8192)
        : stored && sameServer(stored, server) && server.credentialMode === 'windows'
          ? await storage.credential(server.id)
          : undefined;
      if (server.auth === 'password' && !credential) throw new Error('请输入登录密码');
      const transport = createTransport(server, {
        credential,
        pins: storage.pins(),
        trust: (r, k) => controller.trust.request(r, k),
      });
      const redactor = new MemoryCredentials({ active: credential || '' });
      try {
        await transport.connect();
        return await diagnose(transport, kind, target, credential);
      } catch (e) {
        throw new Error(redactor.redact(String(e)));
      } finally {
        transport.close();
        redactor.clear();
      }
    };
    handle('test-draft', (value, supplied) => readOnly(parseServer(value), 'server', supplied));
    handle('server-health', (value, supplied) => readOnly(getServer(value), 'server', supplied));
    handle('diagnose', (value, rawKind, supplied) => {
      const kind = z
        .enum(['directory', 'disk', 'container', 'logs', 'process', 'lock'])
        .parse(rawKind);
      const target = storage.database().targets.find((t) => t.id === id(value));
      if (!target) throw new Error('目标不存在');
      return readOnly(getServer(target.serverId), kind, supplied, target);
    });
    handle('save-credential', async (value, secret) => {
      const server = getServer(value);
      const string = text(secret, 8192);
      if (string) await storage.saveCredential(server.id, string);
      else storage.deleteCredential(server.id);
      publishSchedules();
    });
    handle('delete-credential', (value) => {
      storage.deleteCredential(id(value));
      publishSchedules();
    });
    handle('saved-credential-ids', () => storage.credentialIds());
    handle('clear-saved-credentials', (value) => {
      if (controller.active()) throw new Error('请等待当前部署任务结束后再清除凭据。');
      const ids = [...new Set(z.array(z.unknown()).min(1).max(10000).parse(value).map(id))];
      const result = storage.clearCredentials(ids);
      publishSchedules();
      return result;
    });
    handle('trust', (value, accepted, confirmation) =>
      controller.trust.answer(
        text(value, 100),
        z.boolean().parse(accepted),
        confirmation === undefined ? '' : text(confirmation, 20),
      ),
    );
    const resolveAlias = async (serverId: unknown) => {
      const server = getServer(serverId);
      if (server.auth !== 'alias') throw new Error('该服务器未使用别名');
      const result = await runProcess(
        systemSsh(),
        [...(server.sshConfigFile ? ['-F', server.sshConfigFile] : []), '-G', '--', server.alias],
        { timeout: 15000 },
      );
      if (result.code) throw new Error(result.stderr);
      const fields = Object.fromEntries(
        result.stdout.split(/\r?\n/).map((l) => {
          const i = l.indexOf(' ');
          return [l.slice(0, i), l.slice(i + 1)];
        }),
      );
      return { host: fields.hostname, user: fields.user, port: Number(fields.port) };
    };
    handle('resolve-alias', resolveAlias);
    handle('inspect-lock', async (targetId, supplied) => {
      if (controller.active()) throw new Error('任务执行期间不可接管锁');
      const target = storage.database().targets.find((t) => t.id === id(targetId));
      if (!target) throw new Error('部署目标不存在');
      const server = getServer(target.serverId),
        credential = supplied
          ? text(supplied, 8192)
          : server.credentialMode === 'windows'
            ? await storage.credential(server.id)
            : undefined;
      const transport = createTransport(server, {
        credential,
        pins: storage.pins(),
        trust: (r, k) => controller.trust.request(r, k),
      });
      try {
        await transport.connect();
        const lock = target.directory.replace(/\/$/, '') + '/.deploy-center.lock';
        const result = await mustExec(
          transport,
          'if [ -d ' +
            shellQuote(lock) +
            ' ]; then cat ' +
            shellQuote(lock + '/owner') +
            '; printf "\\n"; cat ' +
            shellQuote(lock + '/created') +
            '; printf "\\n"; date +%s; else printf NONE; fi',
        );
        if (result.trim() === 'NONE') throw new Error('该目标没有任务锁');
        const [owner, created, now] = result.trim().split(/\r?\n/);
        const age = Number(now) - Number(created);
        if (!Number.isFinite(age)) throw new Error('锁时间无效，需要人工核实远端文件');
        const stale = age >= (storage.database().settings.staleLockMinutes || 120) * 60,
          token = randomUUID();
        pendingLocks.set(token, {
          targetId: target.id,
          owner,
          created: Number(created),
          credential,
          until: Date.now() + 300000,
        });
        setTimeout(() => pendingLocks.delete(token), 300000).unref();
        return {
          token,
          owner,
          created: Number(created),
          stale,
          message: stale
            ? '超过配置阈值。请确认原任务已停止；接管会归档旧锁，不会删除备份。'
            : '锁未超过陈旧阈值，禁止接管',
        };
      } finally {
        transport.close();
      }
    });
    handle('takeover-lock', async (rawToken, word) => {
      if (controller.active() || text(word, 30) !== 'TAKEOVER')
        throw new Error('必须先确认原任务已停止并输入 TAKEOVER');
      const token = text(rawToken, 100),
        entry = pendingLocks.get(token);
      if (!entry || entry.until < Date.now()) throw new Error('锁检查已过期，请重新检查');
      pendingLocks.delete(token);
      const target = storage.database().targets.find((t) => t.id === entry.targetId);
      if (!target) throw new Error('目标已删除');
      const server = getServer(target.serverId),
        transport = createTransport(server, {
          credential: entry.credential,
          pins: storage.pins(),
          trust: (r, k) => controller.trust.request(r, k),
        });
      try {
        await transport.connect();
        assertNoRelease();
        if (!/^[A-Za-z0-9_-]+$/.test(entry.owner)) throw new Error('锁持有者无效，请人工核实');
        await mustExec(
          transport,
          'bash -s',
          workbenchHeader(target, entry.owner) + [
            'dc_lock; dc_path "$JOB"; exec 9<"$LOCK"; flock -n 9',
            'dc_lock; [ "$(stat -Lc "%d:%i" -- "$LOCK")" = "$(stat -Lc "%d:%i" /proc/$$/fd/9)" ]',
            '[ "$(dc_value "$LOCK/created")" = ' + shellQuote(String(entry.created)) + ' ]',
            '[ $(( $(date +%s) - ' + entry.created + ' )) -ge ' +
              (storage.database().settings.staleLockMinutes || 120) * 60 + ' ]',
            'if dc_workspace || dc_file "$LOCK/pid"; then',
            '  if dc_file "$LOCK/pid"; then JOB="$LOCK"; fi',
            '  alive=0; dc_alive || alive=$?',
            '  [ "$alive" = 1 ] || { [ ! -e "$JOB/pid" ] && [ ! -L "$JOB/pid" ]; }',
            'else',
            '  legacy="$JOB/$OWNER"; dc_path "$legacy"',
            '  pid="$(dc_value "$legacy/pid" || true)"',
            '  case "$pid" in ""|*[!0-9]*) :;; *) [ ! -e "/proc/$pid/stat" ] || exit 1;; esac',
            'fi',
            'mkdir "$LOCK/takeover"',
            'mv -- "$LOCK" ' + shellQuote(workbenchPath(target) + '/.deploy-center.lock.stale.' + token),
          ].join('\n'),
        );
      } finally {
        entry.credential = undefined;
        transport.close();
      }
    });
    handle('test-connection', async (value, supplied) => {
      if (controller.active()) throw new Error('部署期间请等待当前连接步骤结束后再测试其他服务器');
      const server = getServer(value),
        secret = supplied === undefined ? undefined : text(supplied, 8192);
      const credentialUnchanged = storage.credentialSaveGuard(server.id);
      const credential =
        secret ||
        (server.credentialMode === 'windows' ? await storage.credential(server.id) : undefined);
      if (server.auth === 'password' && !credential) throw new Error('请输入登录密码');
      const transport = createTransport(server, {
        credential,
        pins: storage.pins(),
        trust: (request, key) => controller.trust.request(request, key),
      });
      const redactor = new MemoryCredentials({ active: credential || '' });
      try {
        await transport.connect();
        const resolved = server.auth === 'alias' ? await resolveAlias(server.id) : undefined;
        const output =
          (resolved ? `最终地址：${resolved.user}@${resolved.host}:${resolved.port}\n` : '') +
          (await mustExec(
            transport,
            'command -v bash >/dev/null || { printf "命令不可用：bash\\n" >&2; exit 127; }; printf "SSH 连接成功\\n"; uname -a; id',
          ));
        if (server.credentialMode === 'windows' && secret)
          await storage.saveCredential(server.id, secret, credentialUnchanged);
        return output;
      } catch (error) {
        throw new Error(redactor.redact(String(error)));
      } finally {
        transport.close();
        redactor.clear();
      }
    });
    const transferOptions = z.object({ services: z.array(z.string()), environment: z.boolean(),
      standalone: z.boolean(), history: z.boolean() });
    let preview: { token: string; source: import('../src/model').Database; baseline: string } | undefined;
    handle('export-config', async (options) => {
      const database = exportData(storage.database(), transferOptions.optional().parse(options));
      const result = await dialog.showSaveDialog(win!, {
        defaultPath: 'deploy-center-config.json',
        filters: [{ name: '配置 JSON', extensions: ['json'] }],
      });
      if (result.canceled || !result.filePath) return false;
      const value = JSON.stringify(
        {
          application: 'deploy-center',
          format: 1,
          dataStorageNote:
            '配置导出不包含数据目录位置指针、完整产物、日志和凭据。更换数据目录请使用设置中的完整迁移；本文件不能替代数据目录备份。',
          created: new Date().toISOString(),
          database,
        },
        null,
        2,
      );
      await fsp.writeFile(result.filePath, value, { encoding: 'utf8', mode: 0o600 });
      return true;
    });
    handle('preview-import', async () => {
      preview = undefined;
      if (controller.active()) throw new Error('任务执行期间不能导入配置');
      const result = await dialog.showOpenDialog(win!, {
        filters: [{ name: '配置 JSON', extensions: ['json'] }],
        properties: ['openFile'],
      });
      if (result.canceled) return null;
      const item = await fsp.stat(result.filePaths[0]);
      if (item.size > 32 * 1024 * 1024) throw new Error('配置文件超过 32 MB');
      const content = await fsp.readFile(result.filePaths[0], 'utf8');
      let raw;
      try { raw = JSON.parse(content.replace(/^\uFEFF/, '')); }
      catch { throw new Error('无法解析配置文件，请选择有效的 JSON 文件'); }
      const real = raw?.application === 'deploy-center' && raw.format === 1;
      const value = real ? raw.database : raw;
      if (!validDatabase(value)) throw new Error('配置字段或版本无效，请保留原文件');
      validateDatabase(value);
      const source = transferData(value, { services: value.services.map((s) => s.id), history: true,
        environment: true, standalone: true });
      preview = { source, token: randomUUID(), baseline: safeConfigJson(storage.database()) };
      return { source, token: preview.token, file: path.basename(result.filePaths[0]) };
    });
    handle('import-config', (token, options) => {
      assertNoRelease();
      if (!preview || preview.token !== token || preview.baseline !== safeConfigJson(storage.database()))
        throw new Error('本机配置或任务已变化，请重新预览');
      const selection = transferOptions.parse(options);
      const incoming = validateDatabase(transferData(preview.source, selection));
      storage.importDatabase(incoming, selection.history);
      preview = undefined;
      storageUsage.invalidate();
      onlineLogs.reconcile(storage.database());
      dockerManagement.closeLogConnection();
      readPool.invalidate(() => true);
      return storage.database();
    });
    handle('read-logs', (task, target, before) =>
      storage.readLogs(
        id(task),
        id(target),
        before === undefined
          ? undefined
          : z
              .object({
                build: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
                target: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
              })
              .parse(before),
      ),
    );
    handle('export-logs', async (taskId, targetId) => {
      const task = id(taskId),
        target = targetId === undefined ? undefined : id(targetId);
      const result = await dialog.showSaveDialog(win!, { defaultPath: task + '.log' });
      if (result.canceled || !result.filePath) return false;
      const files = [
        storage.logPath(task),
        ...(target
          ? [storage.logPath(task, target)]
          : storage.task(task)?.targets.map((r) => storage.logPath(task, r.target.id)) || []),
      ];
      const destination = await fsp.open(result.filePath, 'w', 0o600);
      try {
        const database = target && !storage.task(task) ? storage.database() : undefined;
        const saved = database && [
          database.taskHistory[task]?.buildLogs,
          database.history.find((record) => record.taskId === task && record.target.id === target)?.logs,
        ];
        for (const [index, file] of files.entries()) {
          await destination.write('\n=== ' + path.basename(file) + ' ===\n');
          if (fs.existsSync(file))
            for await (const chunk of fs.createReadStream(file))
              await destination.writeFile(chunk as Buffer);
          else if (saved?.[index]?.length)
            await destination.write(saved[index]!.join('\n') + '\n');
        }
      } finally {
        await destination.close();
      }
      return true;
    });
    const logTarget = (value: unknown) => {
      const target = storage.database().targets.find((t) => t.id === id(value));
      if (!target) throw new Error('目标不存在');
      const server = getServer(target.serverId);
      return { target, server };
    };
    const followLogs = async (value: unknown, supplied?: unknown, duration?: number) => {
      const { target, server } = logTarget(value);
      const credential = supplied
        ? text(supplied, 8192)
        : controller.credentialFor(server.id) ||
          (server.credentialMode === 'windows' ? await storage.credential(server.id) : undefined);
      if (server.auth === 'password' && !credential) throw new Error('请先输入登录密码或保存凭据');
      const transport = createTransport(server, {
        credential,
        pins: storage.pins(),
        trust: (request, key) => controller.trust.request(request, key),
      });
      const session = await onlineLogs.start(target, server, transport, credential, duration);
      onlineLogs.reconcile(storage.database());
      return session;
    };
    handle('follow-logs', (value, supplied) => followLogs(value, supplied));
    handle('stop-logs', (value) => sessions.stop(text(value, 100)));
    handle('read-log-session', (value) => sessions.read(text(value, 100)));
    handle('online-log-source', (value) => {
      const { target, server } = logTarget(value);
      return {
        ...onlineLogs.source(target, server),
        credentialAvailable: !!controller.credentialFor(server.id) ||
          (server.credentialMode === 'windows' && storage.credentialIds().includes(server.id)),
      };
    });
    handle('online-log-search', (session, request) => onlineLogs.search(text(session, 100), onlineSearchSchema.parse(request)));
    handle('online-log-sessions', () => onlineLogs.list());
    handle('operations-list', (target) => operations.list(id(target)));
    const inspectService = async <T>(inspect: () => Promise<T>) => {
      const release = sessions.reserve();
      try { return await inspect(); }
      finally { release(); }
    };
    handle('operations-status', (target, supplied) =>
      inspectService(() => operations.status(id(target), text(supplied, 8192))));
    handle('operations-inspect', (target, kind, supplied) =>
      inspectService(() => operations.inspect(id(target), z.enum(['server', 'java']).parse(kind), text(supplied, 8192))));
    handle('operations-prepare', (target, action) =>
      operations.prepare(id(target), z.enum(['start', 'stop', 'restart']).parse(action)));
    handle('operations-run', (token, confirmation, stopped, supplied) =>
      operations.run(text(token, 100), text(confirmation, 1000), z.boolean().parse(stopped), text(supplied, 8192)));
    handle('operations-settle', (target, record, confirmation, supplied) =>
      inspectService(() => operations.settle(id(target), id(record), text(confirmation, 1000), text(supplied, 8192))));
    handle('online-log-download-prepare', (session) => onlineLogs.prepare(text(session, 100)));
    handle('online-log-download-save', (token) => onlineLogs.download(text(token, 100)));
    handle('online-log-download-cancel', (token) => onlineLogs.cancel(text(token, 100)));
    handle('online-log-save-loaded', (session) => onlineLogs.saveLoaded(text(session, 100)));
    observeAfter = (task, credentials) => {
      void observeTask(
        task,
        credentials,
        async (run, secret, duration) => {
          const db = storage.database(),
            target = db.targets.find((t) => t.id === run.target.id),
            server = target && db.servers.find((s) => s.id === target.serverId);
          if (
            !target ||
            !server ||
            !sameServer(server, run.server) ||
            target.directory !== run.target.directory ||
            target.fileName !== run.target.fileName ||
            (target.mode === 'jar' && target.appLogPath !== run.target.appLogPath) ||
            target.mode !== run.target.mode ||
            target.container !== run.target.container
          )
            throw new Error('目标配置已变化，请核对后手动查看日志');
          return followLogs(target.id, secret, duration);
        },
        emit,
      );
    };
    handle('open-data-dir', () => shell.openPath(dataDir));
    Menu.setApplicationMenu(null);
    win.setMenuBarVisibility(false);
    handle('help', () =>
      shell.openPath(
        app.isPackaged
          ? path.join(process.resourcesPath, 'README.md')
          : path.join(__dirname, '..', 'README.md'),
      ),
    );
    handle('about', () =>
      dialog.showMessageBox(win!, {
        title: '关于',
        message: 'YOTOO 部署中心 ' + app.getVersion(),
        detail: '本地 Java 服务部署工具\n数据目录：' + dataDir,
        buttons: ['确定'],
      }),
    );
    handle('disk-free', async () => {
      const disk = await fsp.statfs(dataDir);
      return disk.bavail * disk.bsize;
    });
    handle('data-usage', async (input) => {
      const options = z.object({ refresh: z.boolean().optional(), includeCleanup: z.boolean().optional() }).optional().parse(input);
      const usage = await storageUsage.latest(options?.refresh);
      if (!options?.includeCleanup) return usage;
      const estimates = await storageCleanup.estimates();
      return {
        ...usage,
        cleanupEstimates: {
          ...estimates,
          artifacts: storage.artifacts.cleanupEstimate('artifacts'),
          temporary: storage.artifacts.cleanupEstimate('temporary'),
        },
      };
    });
    handle('snapshot-availability', (value) => storage.artifacts.availability(id(value)));
    handle('preview-cleanup', async (kind, policy) => {
      if (controller.active()) throw new Error('请等待当前任务结束后再预览清理');
      const storageKind = z.enum(storageCleanupKinds).safeParse(kind);
      if (storageKind.success) {
        if (storageKind.data === 'installer-backups') await startupBackupCleanup;
        return storageCleanup.preview(storageKind.data);
      }
      // 旧库可包含更细的容量精度。只约束新提交，不改变旧规则的自动清理范围。
      if (kind === 'policy' && !z.object({ maxGB: z.number().refine(validCapacity) }).safeParse(policy).success)
        throw new Error('容量范围为 0.01–1024 GB，最多两位小数');
      return storage.artifacts.preview(z.enum(['policy', 'artifacts', 'temporary', 'legacy-success']).parse(kind),
        policy as import('../src/model').ArtifactPolicy | undefined);
    });
    handle('apply-cleanup', async (token, confirmed) => {
      if (controller.active()) throw new Error('任务执行中不能清理');
      if (storageCleanup.busy()) throw new Error('正在清理本机文件，请稍后重试');
      const key = text(token, 100), approved = z.boolean().parse(confirmed);
      const storageResult = await storageCleanup.apply(key, approved);
      if (storageResult) {
        storageUsage.invalidate();
        return storageResult;
      }
      const result = await storage.artifacts.apply(key, approved);
      storageUsage.invalidate();
      legacyUsage.invalidate();
      if (result.policy) {
        result.appliedAt = Date.now();
        try {
          storage.applyArtifactPolicy(result.policy, { policy: result.policy, appliedAt: result.appliedAt,
            files: result.files, bytes: result.bytes });
        } catch {
          throw new Error('规则未保存，仍使用原规则。本次已删除 ' + result.files + ' 个文件，释放 ' + result.bytes + ' 字节，请检查数据库权限并重新预览。');
        }
      }
      emit({ kind: 'database', database: storage.database() });
      return result;
    });
    const historyRetentionSchema = z.object({
      historyLimit: z.number().int().min(0).max(10000),
      historyDays: z.number().int().min(0).max(3650),
    });
    handle('retention-applications', () => storage.retentionApplications());
    handle('estimate-history-retention', (value) => storage.estimateHistoryRetention(historyRetentionSchema.parse(value)));
    handle('estimate-artifact-retention', (value) => {
      const policy = z.object({ mode: z.enum(['success', 'count', 'size']),
        maxCount: z.number().int().min(1).max(10000), maxGB: z.number().refine(validCapacity),
        failedDays: z.number().int().min(1).max(3650) }).parse(value);
      const { files, bytes, protected: protectedFiles, totalFiles, totalBytes } = storage.artifacts.preview('policy', policy, false);
      return { files, bytes, protected: protectedFiles, totalFiles, totalBytes };
    });
    handle('preview-history-retention', (value) => {
      if (controller.active()) throw new Error('请等待当前任务结束后再预览清理');
      return storage.previewHistoryRetention(historyRetentionSchema.parse(value));
    });
    handle('apply-history-retention', (value, confirmed) => {
      if (controller.active()) throw new Error('任务执行中不能清理');
      const result = storage.applyHistoryRetention(text(value, 100), z.boolean().parse(confirmed));
      storageUsage.invalidate();
      emit({ kind: 'database', database: storage.database() });
      return result;
    });
    handle('inspect-data-directory', async () => {
      const health = storage.databaseHealth();
      return { ...health, issues: [...health.issues, ...await directories.checkContents(storage.database().history)] };
    });
    handle('compact-database', async () => {
      const choice = await dialog.showMessageBox(win!, { type: 'question', title: '整理数据库',
        message: '确认整理本机数据库？', detail: '整理 SQLite 空闲页并重新检查完整性，保留现有配置、任务和日志。',
        buttons: ['取消', '整理'], defaultId: 0, cancelId: 0 });
      if (choice.response !== 1) return storage.databaseHealth();
      if (Object.values(guard.state()).some(Boolean) || migrating || pendingRestart)
        throw new Error('请等待所有任务结束后再整理数据库');
      const health = storage.databaseHealth();
      const disk = await fsp.statfs(dataDir, { bigint: true });
      if (disk.bsize * disk.bavail < BigInt(health.databaseBytes) * 2n)
        throw new Error('磁盘剩余空间不足，无法整理数据库');
      if (Object.values(guard.state()).some(Boolean) || migrating || pendingRestart)
        throw new Error('有任务刚刚开始，请稍后再整理数据库');
      return storage.compactDatabase();
    });
    handle('data-directory', (includeUsage) => directories.info(z.boolean().optional().parse(includeUsage)));
    handle('inspect-directory', (value) => directories.inspect(migrationDestination(text(value))));
    handle('inspect-existing-directory', (value) => directories.inspectExisting(text(value)));
    const directoryGuard = () =>
      storage.hasUnreadableTasks() ? '有任务元数据无法读取，请先检查数据库备份'
        : controller.active() ? '任务执行或取消中，不能更换数据目录'
        : storage.unfinished().length ? '存在未处理的中断任务，不能更换数据目录'
        : storage.recovery ? '请先处理损坏配置恢复'
        : storage.artifacts.isBusy() ? '正在清理文件，请稍后更换数据目录'
        : imageJobs.busy() || dockerManagement.busy() ? '镜像或容器任务正在执行，请等待完成'
        : onlineLogs.isExporting() ? '线上日志正在下载，请完成或取消后再更换数据目录'
        : updater?.isBusy() ? '正在检查或下载更新，请完成或取消后再更换数据目录'
        : undefined;
    handle('switch-directory', async (value, proof) => {
      const blocked = directoryGuard();
      if (blocked) throw new Error(blocked);
      migrating = true;
      try {
        await startupBackupCleanup;
        await historySearch.stop();
        await storage.settle();
        const changed = directoryGuard();
        if (changed) throw new Error(changed);
        await directories.stageSwitch(text(value), z.string().regex(/^[a-f0-9]{64}$/).parse(proof), dataDir);
        pendingRestart = true;
      } finally {
        migrating = false;
      }
    });
    handle('migration-state', () => directories.progress);
    let migrationCancelled = false;
    handle('cancel-migration', () => {
      migrationCancelled = true;
      directories.cancel();
    });
    handle('migrate-directory', async (value) => {
      await startupBackupCleanup;
      if (migrating || pendingRestart) throw new Error('已有迁移或待重启切换');
      const blocked = directoryGuard();
      if (blocked) throw new Error(blocked);
      migrating = true;
      migrationCancelled = false;
      try {
        const destination = migrationDestination(text(value));
        directories.progress = {
          state: 'preparing',
          copied: 0,
          total: 0,
          files: 0,
          totalFiles: 0,
          message: '正在准备迁移，原目录保留。',
          target: destination,
        };
        emit({ kind: 'migration', progress: directories.progress });
        await historySearch.stop();
        await storage.settle();
        if (migrationCancelled) {
          directories.progress = {
            state: 'cancelled',
            copied: 0,
            total: 0,
            files: 0,
            totalFiles: 0,
            message: '迁移已取消，继续使用原目录。',
          };
          emit({ kind: 'migration', progress: directories.progress });
          throw new Error('迁移已取消，继续使用原目录。');
        }
        if (storage.artifacts.isBusy()) throw new Error('正在清理文件，请稍后迁移');
        return await directories.migrate(
          destination,
          directoryGuard,
          () => storage.pause(),
          () => storage.resume(),
          (progress) => emit({ kind: 'migration', progress }),
        );
      } catch (error) {
        if (!['failed', 'cancelled'].includes(directories.progress.state)) {
          directories.progress = {
            ...directories.progress,
            state: migrationCancelled ? 'cancelled' : 'failed',
            message: String(error) + '；继续使用原目录。',
          };
          emit({ kind: 'migration', progress: directories.progress });
        }
        throw error;
      } finally {
        migrating = false;
        pendingRestart = directories.progress.state === 'pending';
      }
    });
    handle('restart', async () => {
      if (migrating || controller.active() || operations.isBusy() || imageJobs.busy() || dockerManagement.busy() || onlineLogs.isExporting()) throw new Error('请等待任务、下载或迁移结束');
      if (!(await confirmScheduleExit())) return;
      const blocked = exitBlock(guard.state());
      if (blocked) throw new Error(blocked);
      app.relaunch();
      app.quit();
    });
    handle('keep-old-data', () => directories.keepPrevious());
    handle('dismiss-directory-notice', (notice) => directories.dismissNotice(z.enum(['migration', 'switch']).parse(notice)));
    handle('remove-old-data', async (value) => {
      if (controller.active() || storage.unfinished().length)
        throw new Error('任务未处理完，不能清理旧目录');
      try { return await directories.removePrevious(text(value)); }
      finally { storageUsage.invalidate(); }
    });
    if (app.isPackaged)
      win.webContents.on('before-input-event', (event, input) => {
        if (
          input.key === 'F12' ||
          (input.control && input.shift && input.key.toLowerCase() === 'i')
        )
          event.preventDefault();
      });
    win.on('close', (event) => {
      const exiting = explicitExit;
      explicitExit = false;
      captureBounds();
      if (!exiting && trayPanel && preferences.preferences.closeToTray && !updater?.isInstalling()) {
        event.preventDefault();
        win?.hide();
        return;
      }
      const blocked = exitBlock(guard.state(), !controller.active() && !releaseBusy());
      if (blocked) {
        event.preventDefault();
        void dialog.showMessageBox(win!, { message: blocked, buttons: ['返回'] });
        return;
      }
      if (!controller.active() && !releaseBusy() && !confirmedScheduleExit && storage.activeSchedules(true).length) {
        event.preventDefault();
        void confirmScheduleExit().then((confirmed) => { if (confirmed) app.quit(); });
        return;
      }
      if (controller.active() || releaseBusy()) {
        event.preventDefault();
        void dialog
          .showMessageBox(win!, {
            type: 'warning',
            buttons: ['继续运行', '请求取消任务'],
            defaultId: 0,
            message: releaseBusy() ? '串行发布清单仍在执行' : '部署仍在执行',
            detail: '切换期间不会强制结束远端任务。可请求安全取消，完成后再关闭软件。',
          })
          .then((result) => {
            if (result.response === 1) {
              if (releaseBusy()) { void release.cancel(); return; }
              const task = storage.latestTask();
              if (task) controller.cancel(task.id);
            }
          });
      }
    });
    app.on('second-instance', () => {
      foreground();
    });
    win.once('closed', () => {
      cancelBoundsSave();
      trayPanel?.close();
      trayPanel = undefined;
    });
    if (installed && !testing) {
      // 登录时留在托盘的实例等到首次打开主窗口，之后再次显示窗口无需重新检查。
      win.once('show', () => {
        void checkForUpdateOnStartup({
          isBusy: () => !win || win.isDestroyed() || updater!.isBusy() || migrating || pendingRestart,
          restore: () => updater!.restore(),
          check: () => updater!.check(),
        }).catch((error) => console.warn('启动时检查更新失败', error));
      });
    }
    // Windows 上页面的媒体查询可能晚于原生主题更新，用首帧参数直接设置骨架。
    await win.loadFile(page, { hash: nativeTheme.shouldUseDarkColors ? 'startup-dark' : '' });
    const updateError = path.join(dataPaths(dataDir).updateLogs, 'last-update-error.txt');
    try {
      const details = await fsp.readFile(updateError, 'utf8');
      await fsp.unlink(updateError);
      foreground();
      void dialog.showMessageBox(win!, { type: 'error', message: '上次更新未完成', detail: details.slice(0, 2000) });
    } catch { /* 没有上次更新失败的记录。 */ }
    if (smoke) {
      const plaintext = 'smoke-' + randomUUID();
      await storage.saveCredential('smoke', plaintext);
      const restored = await storage.credential('smoke');
      if (restored !== plaintext) throw new Error('DPAPI 往返检查失败');
      storage.deleteCredential('smoke');
      await fsp.writeFile(
        path.join(dataDir, 'smoke-result.json'),
        JSON.stringify({
          ok: true,
          appVersion: app.getVersion(),
          dataDir,
          electron: process.versions.electron,
          node: process.versions.node,
          sqlite: fs.existsSync(path.join(dataDir, 'deploy-center.sqlite')),
          encrypted: true,
          rendererLoaded: true,
        }),
      );
      app.quit();
    }
  } catch (e) {
    if (process.argv.includes('--smoke')) {
      await fsp.writeFile(
        path.join(dataDir, 'smoke-result.json'),
        JSON.stringify({ ok: false, error: String(e) }),
      );
      app.quit();
      return;
    }
    await dialog.showMessageBox({
      type: 'error',
      message: 'YOTOO 部署中心 启动失败',
      detail: e instanceof Error ? e.message : String(e),
    });
    app.quit();
  }
}
app.on('window-all-closed', () => app.quit());
app.on('before-quit', () => { explicitExit = true; });
app.on('will-quit', () => {
  scheduler?.close();
  instance?.close();
  updater?.dispose();
  void historySearch.stop();
  backups?.close();
  sessions.closeAll();
  storage?.close();
});
