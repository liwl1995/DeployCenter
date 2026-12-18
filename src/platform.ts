import { reconcileTargets } from './model';
import type {
  DirectoryInfo,
  DirectoryCheck,
  MigrationProgress,
  CleanupKind,
  CleanupPlan,
  CleanupResult,
  DataUsage,
  SnapshotAvailability,
  LocalPrecheckRequest,
  LocalPrecheck,
  ToolResult,
  DiagnosticKind,
  DiagnosticResult,
} from './features';
import type { Artifact, Backup, Database, History, Recovery, Task } from './model';
import type { ImageBuild, ImageCheck, ImageEngine, ImageJob, ImageLogChunk, ImagePackage, ImageSource } from './images';
import type { ReleaseRequest, ReleaseReview, ReleaseRun } from './serial-release';
import type { DockerJob, DockerRead, DockerReadResult, DockerSnapshot, DockerWrite } from './docker-management';
import type { ServicePaths, ServicePathIssues } from './service-paths';

export type PathKind = 'directory' | 'jar' | 'key' | 'ssh-config' | 'maven' | 'dockerfile' | 'image-archive';

export type ServiceInfo = {
  artifact: Artifact;
  artifactError?: string;
  git: Database['services'][number]['git'];
  checkedAt: string;
};
export type Approval = {
  productionWord: string;
  productionNames?: Record<string, string>;
  allowWeak: boolean;
  protectCurrent: boolean;
};
export type PrepareRequest = {
  serviceId: string;
  targetIds: string[];
  build: Task['build'];
  jarPath?: string;
  overrides: Record<string, Backup>;
  failurePolicy: Database['settings']['failurePolicy'];
  historyId?: string;
  dryRun?: boolean;
  retryOf?: string;
  note?: string;
  observationOverrides?: Record<string, { enabled: boolean; duration: number }>;
};
export type TrustRequest = {
  id: string;
  server: string;
  endpoint: string;
  fingerprint: string;
  previousFingerprint?: string;
  changed: boolean;
};
export type TaskSummary = {
  id: string;
  releaseId?: string;
  service: string;
  operation: Task['operation'];
  status: Task['status'];
  started: string;
  elapsed: number;
  serviceId?: string;
  dryRun?: boolean;
  note?: string;
  jarHash?: string;
  commit?: string;
  buildFailed?: boolean;
  imported?: boolean;
  maintenance?: import('./features').MaintenanceRecord;
  uncertain?: boolean;
  targets?: {
    id: string;
    name: string;
    serverId: string;
    server: string;
    status: import('./model').TargetStatus;
    elapsed: number;
  }[];
};
export type Startup = {
  version?: string;
  development?: boolean;
  tutorialInstallId?: string;
  darkTheme?: boolean;
  preferences?: import('./desktop-preferences').DesktopPreferences;
  update?: import('./app-update').AppUpdate;
  database: Database;
  recovery?: Recovery;
  task?: Task;
  deploymentActive?: boolean;
  releaseRun?: ReleaseRun | null;
  unfinished: Task[];
  dataDir: string;
  canLaunchAtLogin?: boolean;
  savedCredentials: string[];
  encryptionAvailable: boolean;
  pendingTrust?: TrustRequest;
  dataNotice?: string;
  directoryActivated?: boolean;
  directorySwitchError?: string;
  legacyArtifacts?: DataUsage['legacy'];
  taskIssues?: { id: string; message: string }[];
  dataLocation?: { previous?: string; pending?: string; previousKept?: boolean };
};
export type DesktopEvent =
  | { kind: 'show-install-tutorial'; id: string }
  | { kind: 'operation'; record: import('./operations').OperationRecord }
  | { kind: 'native-theme'; dark: boolean }
  | { kind: 'image-job'; job: ImageJob }
  | { kind: 'docker-job'; job: DockerJob }
  | { kind: 'docker-inventory'; requestId: string; snapshot: DockerSnapshot }
  | { kind: 'online-log-download'; token: string; bytes: number }
  | { kind: 'image-log'; id: string; chunks: ImageLogChunk[] }
  | { kind: 'desktop-preferences'; preferences: import('./desktop-preferences').DesktopPreferences }
  | { kind: 'window-size'; canReset: boolean }
  | { kind: 'open-settings' }
  | { kind: 'open-service'; serviceId: string }
  | { kind: 'open-schedules'; planId?: string }
  | { kind: 'schedules'; schedules: import('./schedules').ReleaseScheduleView[] }
  | { kind: 'release-preview-progress'; processed: number; total: number }
  | { kind: 'release-run'; run: ReleaseRun }
  | {
      kind: 'log';
      taskId: string;
      targetId?: string;
      text: string;
      offset?: number;
      context?: import('./features').LogContext;
    }
  | { kind: 'task'; task: Task; committed?: boolean }
  | { kind: 'database'; database: Database }
  | { kind: 'trust'; request: TrustRequest }
  | { kind: 'trust-closed'; id: string }
  | {
      kind: 'container-log';
      id: string;
      text: string;
      offset?: number;
      active?: boolean;
      notice?: string;
      context?: import('./features').LogContext;
    }
  | {
      kind: 'observation';
      taskId: string;
      targetId: string;
      label: string;
      sessionId: string;
      duration: number;
    }
  | { kind: 'observation-error'; targetId: string; message: string }
  | { kind: 'migration'; progress: MigrationProgress }
  | { kind: 'backup-download'; bytes: number; total: number }
  | { kind: 'maintenance'; record: import('./features').MaintenanceRecord }
  | { kind: 'open-task'; taskId: string }
  | { kind: 'update'; update: import('./app-update').AppUpdate };
export interface DesktopAPI {
  releaseState(): Promise<ReleaseRun | null>;
  importLegacyRelease(raw: string): Promise<void>;
  releaseHistory(offset: number): Promise<import('./serial-release').ReleaseHistorySummary[]>;
  releaseWorkspace(): Promise<import('./serial-release').ReleaseWorkspace>;
  saveReleaseDraft(draft?: import('./serial-release').ReleaseComposition): Promise<void>;
  saveReleaseTemplate(draft: import('./serial-release').ReleaseComposition, name: string, id?: string): Promise<import('./serial-release').ReleaseTemplate[]>;
  removeReleaseTemplate(id: string): Promise<import('./serial-release').ReleaseTemplate[]>;
  previewRelease(requests: ReleaseRequest[], resume?: boolean): Promise<ReleaseReview>;
  startRelease(token: string, credentials: Record<string, string>, approval: Approval,
    policy: PrepareRequest['failurePolicy'], resume: boolean): Promise<void>;
  checkRelease(): Promise<void>;
  cancelRelease(): Promise<void>;
  endRelease(): Promise<void>;
  operationsList(target: string): Promise<import('./operations').OperationRecord[]>;
  operationsStatus(target: string, credential: string): Promise<import('./operations').OperationStatus>;
  operationsInspect(target: string, kind: import('./operations').OperationResource, credential: string): Promise<import('./operations').OperationResources>;
  operationsPrepare(target: string, action: import('./operations').ServiceOperation): Promise<import('./operations').OperationPlan>;
  operationsRun(token: string, confirmation: string, stopped: boolean, credential: string): Promise<import('./operations').OperationRecord>;
  operationsSettle(target: string, record: string, confirmation: string, credential: string): Promise<import('./operations').OperationRecord>;
  startupPainted(): Promise<void>;
  imageDistributions(): Promise<string[]>;
  probeImageEngine(engine: ImageEngine): Promise<string>;
  listImageJobs(): Promise<{ directory: string; jobs: ImageJob[] }>;
  readImageLogs(id: string): Promise<ImageLogChunk[]>;
  startImageBuild(build: ImageBuild): Promise<ImageJob>;
  inspectImagePackage(source: ImageSource): Promise<ImagePackage>;
  openImagePackageDirectory(source: ImageSource): Promise<void>;
  checkImageImport(source: ImageSource, serverId: string, credential: string): Promise<ImageCheck & { token: string }>;
  startImageImport(token: string, credential: string): Promise<ImageJob>;
  cancelImageUpload(id: string): Promise<void>;
  cancelImageBuild(id: string): Promise<void>;
  dockerRead(serverId: string, credential: string, request: DockerRead): Promise<DockerReadResult>;
  dockerCancelInventory(requestId: string): Promise<void>;
  dockerCloseLog(viewId: string): Promise<void>;
  dockerExportLoadedLogs(name: string, content: string): Promise<boolean>;
  dockerRestoreComposeRegistration(): Promise<string>;
  dockerStart(serverId: string, credential: string, request: DockerWrite, confirmation: string): Promise<DockerJob>;
  dockerJobs(): Promise<DockerJob[]>;
  dockerCancel(id: string): Promise<void>;
  desktopPreferences(): Promise<import('./desktop-preferences').DesktopPreferences>;
  saveDesktopPreferences(value: Partial<import('./desktop-preferences').DesktopPreferences>): Promise<import('./desktop-preferences').DesktopPreferences>;
  canResetWindowSize(): Promise<boolean>;
  resetWindowSize(): Promise<void>;
  listSchedules(): Promise<import('./schedules').ReleaseScheduleView[]>;
  createSchedule(token: string, credentials: Record<string, string>, approval: Approval, scheduledAt: number, replaces?: string): Promise<import('./schedules').ReleaseSchedule>;
  pauseSchedule(id: string): Promise<void>;
  checkScheduleReadiness(id: string): Promise<import('./schedules').ScheduleReadiness>;
  scheduleRetention(): Promise<number>;
  previewScheduleCleanup(days: number): Promise<import('./schedules').ScheduleCleanupPreview>;
  applyScheduleCleanup(preview: import('./schedules').ScheduleCleanupPreview, confirmed: boolean): Promise<void>;
  cancelSchedule(id: string): Promise<void>;
  reschedule(id: string, scheduledAt: number, approval: Approval): Promise<void>;
  copyText(value: string): Promise<void>;
  openUpdateCache(): Promise<void>;
  updateState(): Promise<import('./app-update').AppUpdate>;
  checkUpdate(): Promise<import('./app-update').AppUpdate>;
  downloadUpdate(): Promise<import('./app-update').AppUpdate>;
  cancelUpdate(): Promise<void>;
  installUpdate(): Promise<import('./app-update').AppUpdate>;
  load(): Promise<Startup>;
  save(database: Database): Promise<void>;
  confirmRecovery(): Promise<void>;
  prepare(request: PrepareRequest): Promise<{ task: Task; token: string }>;
  start(token: string, credentials: Record<string, string>, approval: Approval): Promise<Task>;
  cancel(taskId: string): Promise<void>;
  recover(taskId: string, credentials: Record<string, string>): Promise<Task>;
  choose(kind: PathKind, defaultPath?: string): Promise<string | null>;
  inspectJar(path: string): Promise<Artifact>;
  localDifferences(): Promise<Record<string, string>>;
  serviceInfo(serviceId: string, jarPath?: string): Promise<ServiceInfo>;
  precheck(request: LocalPrecheckRequest): Promise<LocalPrecheck>;
  toolInfo(serviceId: string, draft?: Database['services'][number]): Promise<ToolResult>;
  checkServicePaths(paths: ServicePaths): Promise<ServicePathIssues>;
  sshAliases(configFile?: string): Promise<{ hosts: string[]; warnings: string[] }>;
  testDraft(server: import('./model').Server, credential?: string): Promise<DiagnosticResult>;
  diagnose(
    targetId: string,
    kind: Exclude<DiagnosticKind, 'server'>,
    credential?: string,
  ): Promise<DiagnosticResult>;
  serverHealth(serverId: string, credential?: string): Promise<DiagnosticResult>;
  acceptDrop(file: File): Promise<Artifact>;
  detectJdks(): Promise<{ name: string; path: string }[]>;
  verifyInstallation(kind: 'jdk' | 'maven', path: string): Promise<string>;
  checkTool(kind: 'jdk' | 'maven', value: string): Promise<string>;
  detectMavens(): Promise<NonNullable<Database['mavens']>>;
  openBuildToolDirectory(kind: 'jdk' | 'maven', path: string): Promise<void>;
  openProjectDirectory(serviceId: string): Promise<void>;
  resolveAlias(serverId: string): Promise<{ host: string; user: string; port: number }>;
  inspectWorkbench(targetId: string, credential?: string): Promise<import('./features').WorkbenchReview>;
  resolveWorkbench(token: string, confirmation: string): Promise<string>;
  cancelWorkbenchReview(token: string): Promise<void>;
  inspectLock(
    targetId: string,
    credential?: string,
  ): Promise<{ token: string; owner: string; created: number; stale: boolean; message: string }>;
  takeoverLock(token: string, word: string): Promise<void>;
  testConnection(serverId: string, credential?: string): Promise<string>;
  trust(id: string, accepted: boolean, confirmation?: string): Promise<void>;
  saveCredential(serverId: string, value: string): Promise<void>;
  deleteCredential(serverId: string): Promise<void>;
  savedCredentialIds(): Promise<string[]>;
  clearSavedCredentials(serverIds: string[]): Promise<{ removed: number; remaining: string[] }>;
  exportConfig(options?: import('./config-transfer').TransferOptions): Promise<boolean>;
  previewImport(): Promise<import('./config-transfer').ImportPreview | null>;
  importConfig(token: string, options: import('./config-transfer').TransferOptions): Promise<Database>;
  readLogs(
    taskId: string,
    targetId: string,
    before?: { build: number; target: number },
  ): Promise<{
    build: string[];
    target: string[];
    truncated: boolean;
    buildOffset?: number;
    targetOffset?: number;
    buildStart?: number;
    targetStart?: number;
    buildContexts?: import('./features').LogContext[];
    targetContexts?: import('./features').LogContext[];
  }>;
  exportLogs(taskId: string, targetId?: string): Promise<boolean>;
  followLogs(targetId: string, credential?: string): Promise<string>;
  onlineLogSource(targetId: string): Promise<import('./online-logs').OnlineLogSource>;
  listOnlineLogSessions(): Promise<import('./online-logs').OnlineSession[]>;
  searchOnlineLogs(session: string, request: import('./online-logs').OnlineSearch): Promise<import('./online-logs').OnlineSearchResult>;
  prepareOnlineLogDownload(session: string): Promise<import('./online-logs').OnlineDownload>;
  saveOnlineLogs(token: string): Promise<boolean>;
  cancelOnlineLogDownload(token: string): Promise<void>;
  saveLoadedLogs(session: string): Promise<boolean>;
  stopLogs(id: string): Promise<void>;
  readLogSession(id: string): Promise<import('./features').LogSessionSnapshot>;
  searchHistory(query: string, scope?: import('./features').HistorySearchScope): Promise<import('./features').HistorySearchResult>;
  cancelSearch(): Promise<void>;
  exportReport(taskId: string): Promise<boolean>;
  previewBackups(targetId: string, credential?: string): Promise<import('./features').BackupPlan>;
  applyBackups(
    token: string,
    ids: string[],
    confirmation: string,
  ): Promise<import('./features').MaintenanceRecord>;
  cancelBackupPlan(token: string): Promise<void>;
  backupAudits(targetId?: string): Promise<import('./features').MaintenanceRecord[]>;
  reconcileBackup(id: string, credential?: string): Promise<import('./features').MaintenanceRecord>;
  listTasks(): Promise<TaskSummary[]>;
  readTask(id: string): Promise<Task>;
  downloadBackup(historyId: string, credential: string): Promise<boolean>;
  cancelBackupDownload(): Promise<void>;
  checkDataDirectory(): Promise<import('./features').DataInspection>;
  compactDatabase(): Promise<import('./features').DataInspection>;
  openDataDir(): Promise<void>;
  diskFree(): Promise<number>;
  dataUsage(options?: { refresh?: boolean; includeCleanup?: boolean }): Promise<DataUsage>;
  previewCleanup(
    kind: CleanupKind,
    policy?: import('./model').ArtifactPolicy,
  ): Promise<CleanupPlan>;
  applyCleanup(token: string, confirmed: boolean): Promise<CleanupResult>;
  previewHistoryRetention(policy: import('./features').HistoryRetentionPolicy): Promise<import('./features').HistoryRetentionPreview>;
  estimateHistoryRetention(policy: import('./features').HistoryRetentionPolicy): Promise<Omit<import('./features').HistoryRetentionPreview, 'token'>>;
  estimateArtifactRetention(policy: import('./model').ArtifactPolicy): Promise<import('./features').ArtifactRetentionEstimate>;
  retentionApplications(): Promise<import('./features').RetentionApplications>;
  applyHistoryRetention(token: string, confirmed: boolean): Promise<import('./features').HistoryRetentionApplied>;
  snapshotAvailability(taskId: string): Promise<SnapshotAvailability>;
  directoryInfo(includeUsage?: boolean): Promise<DirectoryInfo>;
  inspectDirectory(path: string): Promise<DirectoryCheck>;
  inspectExistingDirectory(path: string): Promise<import('./features').ExistingDirectoryCheck>;
  switchDirectory(path: string, proof: string): Promise<void>;
  migrateDirectory(path: string): Promise<MigrationProgress>;
  cancelMigration(): Promise<void>;
  migrationState(): Promise<MigrationProgress>;
  restart(): Promise<void>;
  keepOldData(): Promise<void>;
  dismissDirectoryNotice(notice: import('./features').DirectoryNotice): Promise<void>;
  removeOldData(path: string): Promise<boolean>;
  help(): Promise<void>;
  about(): Promise<void>;
  onEvent(callback: (event: DesktopEvent) => void): () => void;
}
declare global {
  interface Window {
    deployStartup?: Promise<void>;
    deployCenter?: DesktopAPI;
  }
}
export const desktop = typeof window !== 'undefined' ? window.deployCenter : undefined;
export function initialArtifact(service: Database['services'][number]): Artifact {
  return {
    name: service.jarName,
    path: '',
    size: 0,
    modified: new Date(0).toISOString(),
    exists: false,
    source: 'unknown',
  };
}
export function mergedDatabase(current: Database, incoming: Database): Database {
  return {
    ...current,
    history: incoming.history,
    taskHistory: incoming.taskHistory,
    settings: {
      ...current.settings,
      historyLimit: incoming.settings.historyLimit,
      historyDays: incoming.settings.historyDays,
    },
    targets: reconcileTargets(incoming, current),
  };
}
export const rollbackVersion = (h: History) => h.backupVersion || h.target.version;
