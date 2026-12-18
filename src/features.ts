export type MigrationProgress = {
  state: 'idle' | 'preparing' | 'copying' | 'verifying' | 'pending' | 'cancelled' | 'failed';
  copied: number;
  total: number;
  files: number;
  totalFiles: number;
  currentFile?: string;
  bytesPerSecond?: number;
  remainingSeconds?: number;
  verified?: number;
  verifiedFiles?: number;
  message: string;
  source?: string;
  target?: string;
};
export type DirectoryNotice = 'migration' | 'switch';
export type DirectoryInfo = {
  path: string;
  bytes: number;
  files: number;
  previous?: string;
  previousBytes?: number;
  pending?: string;
  pendingSwitch?: string;
  switchedFrom?: string;
  migrationNoticeDismissed?: boolean;
  switchNoticeDismissed?: boolean;
  notice?: string;
  previousKept?: boolean;
};
export type DataInspection = {
  databaseBytes: number;
  reclaimableBytes: number;
  valid: boolean;
  issues: string[];
  reclaimed?: number;
};
export type DirectoryCheck = {
  path: string;
  valid: boolean;
  errors: string[];
  available: number;
  required: number;
  empty: boolean;
  writable: boolean;
  hasExistingDatabase?: boolean;
};
export type ExistingDirectoryCheck = {
  path: string;
  proof: string;
  databaseVersion: number;
  services: number;
  targets: number;
  servers: number;
  history: number;
  warnings: string[];
};
export type LogContext = {
  time?: number;
  step?: string;
  stepKey?: string;
  command?: string;
  source?: 'local' | 'remote' | 'container';
  kind?: 'step' | 'command' | 'output' | 'upload';
  level?: 'info' | 'warning' | 'error';
  offset?: number;
  end?: number;
};
export type PrecheckItem = {
  key: string;
  label: string;
  state: 'pass' | 'fail' | 'unchecked' | 'pending';
  reason: string;
  blocking: boolean;
};
export type LocalPrecheck = {
  items: PrecheckItem[];
  tool?: string;
  version?: string;
  javaVersion?: string;
  hash?: string;
  checkedAt: string;
};
export type DiagnosticResult = {
  kind: string;
  command: string;
  output: string;
  ok: boolean;
  time: string;
};
export type BackupEntry = {
  id: string;
  path: string;
  size: number;
  time: string;
  hash?: string;
  protectedReason?: string;
  selected: boolean;
};
export type BackupPlan = {
  expiresAt?: number;
  token: string;
  targetId: string;
  environment: string;
  production: boolean;
  entries: BackupEntry[];
  count: number;
  bytes: number;
  effects: string[];
};
export type SearchHit = {
  taskId: string;
  targetId?: string;
  section: string;
  line?: number;
  offset?: number;
  end?: number;
  text: string;
};

export type StorageCleanupKind = 'installer-backups' | 'installer-temp' | 'image-packages' | 'old-builds';
export type CleanupKind = 'policy' | 'artifacts' | 'temporary' | 'legacy-success' | StorageCleanupKind;
export type HistoryRetentionPolicy = { historyLimit: number; historyDays: number };
export type HistoryRetentionPreview = {
  token: string;
  records: number;
  tasks: number;
  releases?: number;
  logBytes: number;
};
export type HistoryRetentionApplied = Omit<HistoryRetentionPreview, 'token'> & {
  failed?: number;
  appliedAt: number;
  policy: HistoryRetentionPolicy;
};
export type ArtifactRetentionApplied = Pick<CleanupResult, 'files' | 'bytes'> & {
  appliedAt: number;
  policy: import('./model').ArtifactPolicy;
};
export type ArtifactRetentionEstimate = Pick<CleanupPlan, 'files' | 'bytes' | 'protected'> & {
  totalFiles: number;
  totalBytes: number;
};
export type RetentionApplications = {
  history?: HistoryRetentionApplied;
  artifact?: ArtifactRetentionApplied;
};
export type CleanupPlan = {
  token: string;
  kind: CleanupKind;
  bytes: number;
  files: number;
  directories?: number;
  tasks: string[];
  protected: number;
  warnings: string[];
  policy?: import('./model').ArtifactPolicy;
};
export type CleanupEstimate = Pick<CleanupPlan, 'bytes' | 'files' | 'directories'>;
export type DataUsage = {
  database: number;
  logs: number;
  artifacts: number;
  temporary: number;
  backups: number;
  other: number;
  updates?: number;
  runtime?: number;
  installerBackups?: number;
  runtimeTemporary?: number;
  imageFiles?: number;
  oldBuilds?: number;
  cleanupEstimates?: Partial<Record<CleanupKind, CleanupEstimate>>;
  measuredAt?: number;
  total: number;
  fileCount?: number;
  legacy: { pending: boolean; bytes: number; successBytes: number; warnings: string[] };
};
export type CleanupResult = {
  skipped?: number;
  failed?: number;
  protected?: number;
  bytes: number;
  files: number;
  directories?: number;
  warnings: string[];
  policy?: import('./model').ArtifactPolicy;
  appliedAt?: number;
};
export type SnapshotAvailability = { path?: string; available: boolean; reason: string };

export type LocalPrecheckRequest = {
  serviceId: string;
  targetIds: string[];
  build: import('./model').Task['build'];
  jarPath?: string;
};
export type ToolResult = {
  serviceId: string;
  tool: string;
  version: string;
  javaVersion: string;
  workDir: string;
  available: boolean;
  reason: string;
};
export type DiagnosticKind =
  | 'directory'
  | 'disk'
  | 'container'
  | 'logs'
  | 'process'
  | 'lock'
  | 'server';

/** 任务范围来自已筛选的历史列表，任务内可再限定目标日志。 */
export type HistorySearchScope = { taskIds: string[]; serverId?: string; environment?: string };
export type HistorySearchResult = {
  /** 包含没有展示命中片段的任务。 */
  taskIds: string[];
  hits: SearchHit[];
  total: number;
  warnings: string[];
};

export type LogSessionSnapshot = {
  id: string;
  targetId: string;
  active: boolean;
  endsAt?: number;
  notice?: string;
  chunks: { text: string; offset: number; context: LogContext }[];
  offset: number;
};

export type RemoteBackupRecord = {
  id: string;
  connection: string;
  targetId: string;
  targetName: string;
  serverId: string;
  serverName: string;
  path: string;
  hash?: string;
  size: number;
  createdAt: number;
  taskId: string;
  seq: number;
  removed: boolean;
};
export type MaintenanceRecord = {
  connection: string;
  directory: string;
  id: string;
  targetId: string;
  targetName: string;
  serverId: string;
  serverName: string;
  taskId?: string;
  time: string;
  status: 'pending' | 'success' | 'partial' | 'failed' | 'unknown' | 'verified';
  requested: { id: string; path: string; size: number; hash?: string }[];
  outcomes?: Record<string, '已删除' | '已不存在' | '文件变化' | '未执行' | '待核实' | '删除失败' | '仍存在'>;
  deleted: string[];
  message: string;
};

export type WorkbenchAction = 'import' | 'cleanup' | 'discard' | 'archive';
export type WorkbenchReview = {
  token: string;
  target: string;
  directory: string;
  owner: string;
  state: string;
  evidence: string[];
  unknown: string[];
  legacy: string[];
  message: string;
  action?: WorkbenchAction;
};
