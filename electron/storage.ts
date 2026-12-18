import { isDeepStrictEqual } from 'node:util';
import Sqlite from 'better-sqlite3';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  reconcileTargets,
  safeConfigJson,
  validDatabase,
  type Database,
  type Recovery,
  type Task,
} from '../src/model';
import { recordTask, pruneHistory } from '../src/records';
import { historyKey, serverIdentity } from '../src/config-transfer';
import { mavenPathKey, normalizeMavenConfiguration } from '../src/maven';
import { pendingSchedule, scheduleWindow, type ReleaseSchedule, type ScheduleCleanupPreview } from '../src/schedules';
import type { ReleaseComposition, ReleaseHistorySummary, ReleaseRun, ReleaseTemplate, ReleaseWorkspace } from '../src/serial-release';
import type { Pin } from './contracts';
import type { TaskSummary } from '../src/platform';
import { summarizeTask, importedSummaries, unreadableTaskService, unreadableTaskNote, backupCleanupService } from '../src/history-model';
import { emptyDatabase } from '../src/defaults';
import { ArtifactStore, artifactPolicy } from './artifact-store';
import type { ArtifactRetentionApplied, HistoryRetentionApplied, HistoryRetentionPolicy, HistoryRetentionPreview, LogContext, RetentionApplications } from '../src/features';
import { plainPath } from './managed-path';
import { parseTaskRecord } from './task-record';
import { backupConnection, RemoteBackupCatalog } from './backup-catalog';
import type { Receipt } from './workbench';
import type { MaintenanceRecord } from '../src/features';
import type { OperationRecord } from '../src/operations';
import { dockerJobLimit, type DockerJob } from '../src/docker-management';

export type Cryptography = {
  encrypt(value: string): Promise<Buffer>;
  decrypt(value: Buffer): Promise<string>;
};
export const databaseVersion = 7;
const storageColumns = {
  config: 'id, json',
  tasks: 'id, json, updated, active',
  secrets: 'id, encrypted',
  pins: 'endpoint, key, fingerprint',
  recoveries: 'id, raw',
  artifact_objects: 'path, hash, size, used, legacy, approved',
  artifact_refs: 'task_id, path',
  app_meta: 'key, value',
  remote_backups: 'id, json, seq, removed',
  maintenance_events: 'id, target_id, task_id, at, json',
  workbench_receipts: 'scope, owner, json',
  release_schedules: 'id, json',
  service_operations: 'id, scope, started, json',
  docker_jobs: 'seq, id, json',
};

/** 旧版升级可以补建缺少的辅助表，已有表必须能被当前代码读取。 */
export function validateStorageSchema(sql: Sqlite.Database, version: number) {
  const lookup = sql.prepare('SELECT type FROM sqlite_schema WHERE name=?');
  for (const [table, columns] of Object.entries(storageColumns)) {
    const entry = lookup.get(table) as { type: string } | undefined;
    if (!entry && (table === 'docker_jobs' || version < databaseVersion &&
        !['config', 'tasks', 'secrets'].includes(table))) continue;
    if (entry?.type !== 'table') throw new Error('数据目录缺少有效的数据表：' + table);
    try {
      sql.prepare(`SELECT ${columns} FROM ${table} LIMIT 0`);
    } catch {
      throw new Error('数据表缺少必要字段：' + table);
    }
  }
}
export const productionSeed = emptyDatabase;
export class Storage {
  private sql!: Sqlite.Database;
  private state: Database;
  recovery?: Recovery;
  readonly dataDir: string;
  readonly artifacts: ArtifactStore;
  readonly remoteBackups: RemoteBackupCatalog;
  private maintenance: Promise<void> = Promise.resolve();
  private credentialRevisions = new Map<string, number>();
  onSshContextChange?: (change: { serverId: string } | { endpoint: string; pin: Pin }) => void;
  private retentionPreview?: {
    token: string;
    policy: HistoryRetentionPolicy;
    signature: string;
    expiresAt: number;
  };
  maintenanceWarnings: string[] = [];
  taskIssues: { id: string; message: string }[] = [];
  private summaryCache?: { revision: string; rows: TaskSummary[] };
  private readTasks(query: string, limit = Infinity) {
    const tasks: Task[] = [];
    for (const row of this.sql.prepare(query).iterate() as Iterable<{ id: string; json: string }>) {
      try {
        tasks.push(parseTaskRecord(row.json, row.id));
        if (tasks.length >= limit) break;
      } catch {
        // 原记录留在库内，完整一致性检查会列出不可读项。
      }
    }
    return tasks;
  }
  allTasks() {
    const tasks: Task[] = [];
    this.taskIssues = [];
    for (const row of this.sql.prepare('SELECT id,json FROM tasks ORDER BY updated DESC').iterate() as Iterable<{ id: string; json: string }>)
      try {
        tasks.push(parseTaskRecord(row.json, row.id));
      } catch {
        this.taskIssues.push({
          id: row.id,
          message: unreadableTaskNote,
        });
      }
    return tasks;
  }
  hasUnreadableTasks() {
    this.allTasks();
    return this.taskIssues.length > 0;
  }
  constructor(
    dir: string,
    private crypto: Cryptography,
    clock: () => number = Date.now,
  ) {
    this.dataDir = path.resolve(dir);
    fs.mkdirSync(this.dataDir, { recursive: true, mode: 0o700 });
    const file = path.join(this.dataDir, 'deploy-center.sqlite');
    try {
      this.sql = new Sqlite(file);
      const version = Number(
        (this.sql.prepare('PRAGMA user_version').get() as { user_version: number }).user_version,
      );
      if (version > databaseVersion) throw new Error('数据库由更新版本创建，请升级应用');
      this.sql.pragma('journal_mode = WAL');
      this.sql.pragma('synchronous = FULL');
      this.sql.pragma('busy_timeout = 5000');
      if (version < databaseVersion) {
        // 迁移在事务内执行；原数据库先 checkpoint 并备份，失败不替换原文件。
        if (fs.statSync(file).size > 0) this.backup();
        this.sql.transaction(() => {
          this.sql.exec(
            'CREATE TABLE IF NOT EXISTS config (id INTEGER PRIMARY KEY CHECK(id=1), json TEXT NOT NULL); CREATE TABLE IF NOT EXISTS tasks (id TEXT PRIMARY KEY, json TEXT NOT NULL, updated INTEGER NOT NULL, active INTEGER NOT NULL); CREATE TABLE IF NOT EXISTS secrets (id TEXT PRIMARY KEY, encrypted BLOB NOT NULL); CREATE TABLE IF NOT EXISTS pins (endpoint TEXT PRIMARY KEY, key TEXT NOT NULL, fingerprint TEXT NOT NULL); CREATE TABLE IF NOT EXISTS recoveries (id TEXT PRIMARY KEY, raw TEXT NOT NULL);',
          );
          ArtifactStore.initialize(this.sql);
          RemoteBackupCatalog.initialize(this.sql);
          this.sql.exec(
            'CREATE TABLE IF NOT EXISTS workbench_receipts (scope TEXT NOT NULL, owner TEXT NOT NULL, json TEXT NOT NULL, PRIMARY KEY (scope,owner));',
          );
          this.sql.exec('CREATE TABLE IF NOT EXISTS release_schedules (id TEXT PRIMARY KEY, json TEXT NOT NULL);');
          this.sql.exec('CREATE TABLE IF NOT EXISTS service_operations (id TEXT PRIMARY KEY, scope TEXT NOT NULL, started INTEGER NOT NULL, json TEXT NOT NULL); CREATE INDEX IF NOT EXISTS service_operations_scope ON service_operations(scope, started DESC);');
          validateStorageSchema(this.sql, databaseVersion);
          this.sql.pragma('user_version = ' + databaseVersion);
        })();
      }
      this.sql.exec('CREATE TABLE IF NOT EXISTS release_history (id TEXT PRIMARY KEY, finished INTEGER NOT NULL, json TEXT NOT NULL); CREATE INDEX IF NOT EXISTS release_history_finished ON release_history(finished DESC);');
      // 附加历史表独立于现有记录结构，旧版程序仍可读取原有配置与历史。
      this.sql.exec('CREATE INDEX IF NOT EXISTS tasks_updated ON tasks(updated DESC);');
      this.sql.exec(`CREATE INDEX IF NOT EXISTS schedules_dispatch ON release_schedules(
        json_extract(json,'$.state'), json_extract(json,'$.scheduledAt')) WHERE json_valid(json)`);
      this.sql.exec('CREATE TABLE IF NOT EXISTS docker_jobs (seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, json TEXT NOT NULL CHECK(json_valid(json)));');
    } catch (e) {
      try {
        this.sql?.close();
      } catch {}
      throw new Error('无法打开本地数据库，原文件已保留：' + String(e));
    }
    const raw = (
      this.sql.prepare('SELECT json FROM config WHERE id=1').get() as { json: string } | undefined
    )?.json;
    if (!raw) {
      this.state = productionSeed();
      this.writeState();
    } else {
      try {
        const value = JSON.parse(raw);
        if (!validDatabase(value)) throw new Error('配置字段或版本无效');
        this.state = normalizeMavenConfiguration(value);
        this.state.settings.demoMode = false;
      } catch {
        const key = 'config-backup-' + Date.now();
        this.sql.prepare('INSERT INTO recoveries VALUES (?,?)').run(key, raw);
        this.recovery = { raw, backupKey: key };
        this.state = productionSeed();
      }
    }
    this.artifacts = new ArtifactStore(
      this.dataDir,
      () => this.sql,
      () => this.state.settings.artifactPolicy,
      clock,
    );
    this.artifacts.scan();
    if (this.state.settings.historyLimit || this.state.settings.historyDays) this.hasUnreadableTasks();
    this.remoteBackups = new RemoteBackupCatalog(() => this.sql, clock);
    for (const task of this.readTasks(`SELECT id,json FROM tasks WHERE CASE WHEN json_valid(json)
      THEN EXISTS (SELECT 1 FROM json_each(tasks.json,'$.targets') WHERE json_valid(value) AND
        CASE WHEN json_valid(value) THEN json_extract(value,'$.backupCreated') ELSE 0 END)
      ELSE 0 END ORDER BY updated`)) this.remoteBackups.register(task, true);
  }
  async maintainStartup() {
    try {
      this.maintainHistory();
    } catch (error) {
      this.maintenanceWarnings.push('启动时无法清理部署历史：' + String(error));
    }
    this.maintenanceWarnings.push(...(await this.artifacts.cleanTemporary(true)));
    await this.artifacts.automatic();
  }
  async settle() {
    await this.maintenance;
  }
  private scheduleMaintenance(taskId?: string) {
    this.maintenance = this.maintenance
      .then(async () => {
        if (taskId)
          this.maintenanceWarnings.push(...(await this.artifacts.cleanTemporary(false, taskId)));
        await this.artifacts.automatic();
      })
      .catch((error) => {
        this.maintenanceWarnings.push('清理稍后重试：' + String(error));
      });
  }
  applyArtifactPolicy(value: import('../src/model').ArtifactPolicy, result?: ArtifactRetentionApplied) {
    const original = this.state.settings.artifactPolicy;
    try {
      this.sql.transaction(() => {
        this.state.settings.artifactPolicy = artifactPolicy(value);
        this.writeState();
        if (result) this.saveRetentionApplication('artifact', result);
      })();
    } catch (error) {
      this.state.settings.artifactPolicy = original;
      throw error;
    }
  }
  retentionApplications(): RetentionApplications {
    const read = this.sql.prepare('SELECT value FROM app_meta WHERE key=?');
    const applications: RetentionApplications = {};
    for (const key of ['history', 'artifact'] as const) {
      const row = read.get('retention-' + key) as { value: string } | undefined;
      if (!row) continue;
      try { Object.assign(applications, { [key]: JSON.parse(row.value) }); }
      catch { /* 旧应用结果损坏时仍显示当前策略。 */ }
    }
    return applications;
  }
  private saveRetentionApplication(kind: keyof RetentionApplications, value: HistoryRetentionApplied | ArtifactRetentionApplied) {
    this.sql.prepare('INSERT INTO app_meta VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
      .run('retention-' + kind, JSON.stringify(value));
  }
  database() {
    return structuredClone(this.state);
  }
  saveOperation(record: OperationRecord) {
    this.sql.prepare('INSERT INTO service_operations VALUES (?,?,?,?) ON CONFLICT(id) DO UPDATE SET json=excluded.json')
      .run(record.id, record.scope, record.started, JSON.stringify(record));
  }
  operations(scope: string) {
    return (this.sql.prepare('SELECT json FROM service_operations WHERE scope=? ORDER BY started DESC LIMIT 30')
      .all(scope) as { json: string }[]).map(({ json }) => JSON.parse(json) as OperationRecord);
  }
  saveDockerJob(record: DockerJob) {
    this.sql.transaction(() => {
      this.sql.prepare('INSERT INTO docker_jobs (id,json) VALUES (?,?) ON CONFLICT(id) DO UPDATE SET json=excluded.json')
        .run(record.id, JSON.stringify(record));
      this.sql.prepare('DELETE FROM docker_jobs WHERE seq IN (SELECT seq FROM docker_jobs ORDER BY seq DESC LIMIT -1 OFFSET ?)')
        .run(dockerJobLimit);
    })();
  }
  listDockerJobs() {
    return (this.sql.prepare('SELECT json FROM docker_jobs ORDER BY seq DESC LIMIT ?')
      .all(dockerJobLimit) as { json: string }[]).map(({ json }) => JSON.parse(json) as DockerJob);
  }
  private writeState(state = this.state, restoring = false) {
    if (!this.recovery || restoring)
      this.sql
        .prepare('INSERT INTO config VALUES (1,?) ON CONFLICT(id) DO UPDATE SET json=excluded.json')
        .run(safeConfigJson(state));
  }
  confirmRecovery() {
    this.recovery = undefined;
    this.writeState();
  }
  saveConfig(incoming: Database) {
    if (this.recovery) throw new Error('请先下载原始配置并确认恢复');
    if (!validDatabase(incoming)) throw new Error('配置格式无效');
    const next = normalizeMavenConfiguration(structuredClone(incoming));
    // 执行结果只由主进程写入，避免界面的延迟自动保存覆盖刚完成的版本和历史。
    next.history = this.state.history;
    next.taskHistory = this.state.taskHistory;
    next.settings.demoMode = false;
    // 清理策略只能通过带预览和确认的专用入口改变，延迟自动保存也不能覆盖已确认的值。
    next.settings.artifactPolicy = this.state.settings.artifactPolicy;
    next.settings.historyLimit = this.state.settings.historyLimit;
    next.settings.historyDays = this.state.settings.historyDays;
    next.targets = reconcileTargets(this.state, next);
    // 预检和部署前仍等待保存，只有与已落库状态相同的请求跳过写入。
    if (!isDeepStrictEqual(next, this.state)) {
      this.commitConfig(next);
      this.scheduleMaintenance();
    }
    for (const id of this.credentialIds())
      if (!next.servers.some((s) => s.id === id && s.credentialMode === 'windows'))
        this.deleteCredential(id);
  }
  importDatabase(value: Database, includeHistory: boolean) {
    if (!validDatabase(value)) throw new Error('导入配置无效');
    this.backup();
    const state = JSON.parse(safeConfigJson(value)) as Database;
    state.settings.demoMode = false;
    const merge = <T extends { id: string }>(old: T[], incoming: T[]) => [
      ...old.filter((x) => !incoming.some((y) => y.id === x.id)),
      ...incoming,
    ];
    state.services = merge(this.state.services, state.services);
    state.servers = merge(this.state.servers, state.servers);
    state.targets = merge(this.state.targets, state.targets);
    state.jdks = [
      ...this.state.jdks.filter((x) => !state.jdks.some((y) => y.name === x.name)),
      ...state.jdks,
    ];
    const mavens = new Map([...(this.state.mavens ?? []), ...(state.mavens ?? [])]
      .map((maven) => [mavenPathKey(maven.path), maven]));
    state.mavens = [...mavens.values()];
    // 摘要只能补充缺失记录，不能覆盖本机日志或触发保留规则清理。
    const existing = new Set(this.state.history.map(historyKey));
    const ids = new Set(this.state.history.map((h) => h.id));
    const extra = includeHistory ? state.history.filter((h) => {
      const key = historyKey(h);
      if (existing.has(key) || ids.has(h.id)) return false;
      existing.add(key);
      ids.add(h.id);
      return true;
    }) : [];
    state.history = [...this.state.history, ...extra];
    state.taskHistory = { ...Object.fromEntries(extra.map((h) => [h.taskId, state.taskHistory[h.taskId]])),
      ...this.state.taskHistory };
    state.settings = this.state.settings;
    state.presets = this.state.presets;
    state.lastTargets = this.state.lastTargets;
    state.lastService = this.state.lastService || state.services[0]?.id || '';
    state.targets = reconcileTargets(this.state, state);
    if (!validDatabase(state)) throw new Error('合并后的配置无效，已保留原配置');
    this.commitConfig(state, true);
    this.recovery = undefined;
  }
  backup() {
    this.sql.exec('PRAGMA wal_checkpoint(FULL)');
    const dir = path.join(this.dataDir, 'backups');
    fs.mkdirSync(dir, { recursive: true });
    if (fs.lstatSync(dir).isSymbolicLink())
      throw new Error('数据库备份目录不能是链接，原数据库已保留');
    const destination = path.join(
      dir,
      'database-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7) + '.sqlite',
    );
    fs.copyFileSync(
      path.join(this.dataDir, 'deploy-center.sqlite'),
      destination,
      fs.constants.COPYFILE_EXCL,
    );
    return destination;
  }
  private scheduleCache: ReleaseSchedule[] = [];
  isOpen() {
    return this.sql.open;
  }
  releaseRun(): ReleaseRun | undefined {
    const row = this.sql.prepare("SELECT value FROM app_meta WHERE key='serial-release'").get() as { value: string } | undefined;
    return row ? JSON.parse(row.value) as ReleaseRun : undefined;
  }
  saveReleaseRun(run: ReleaseRun) {
    this.sql.transaction(() => {
      this.sql.prepare(
        "INSERT INTO app_meta VALUES ('serial-release',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
      ).run(JSON.stringify(run));
      if (run.state !== 'done' || !run.id) return;
      const summary: ReleaseHistorySummary = {
        id: run.id, startedAt: run.startedAt, finishedAt: run.finishedAt ?? Date.now(),
        failurePolicy: run.failurePolicy, message: run.message, pauses: run.pauses,
        rows: run.rows.map(({ name, targets, state, taskId, elapsed, detail, unverifiedTargets, failureTarget }) =>
          ({ name, targets, state, taskId, elapsed, detail, unverifiedTargets, failureTarget })),
      };
      this.sql.prepare('INSERT INTO release_history VALUES (?,?,?) ON CONFLICT(id) DO NOTHING')
        .run(summary.id, summary.finishedAt, JSON.stringify(summary));
    })();
  }
  releaseHistory(offset = 0): ReleaseHistorySummary[] {
    return (this.sql.prepare('SELECT json FROM release_history ORDER BY finished DESC,id LIMIT 50 OFFSET ?')
      .all(offset) as { json: string }[]).map((row) => JSON.parse(row.json));
  }
  releaseWorkspace(): ReleaseWorkspace {
    const read = (key: string) => {
      const record = this.sql.prepare('SELECT value FROM app_meta WHERE key=?').pluck().get(key);
      return typeof record === 'string' ? JSON.parse(record) : undefined;
    };
    return { templates: read('release-templates') ?? [], draft: read('release-draft') };
  }
  saveReleaseDraft(draft?: ReleaseComposition) {
    if (!draft?.rows.length) {
      this.sql.prepare("DELETE FROM app_meta WHERE key='release-draft'").run();
      return;
    }
    this.sql.prepare("INSERT INTO app_meta VALUES ('release-draft',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE value<>excluded.value")
      .run(JSON.stringify(draft));
  }
  saveReleaseTemplates(templates: ReleaseTemplate[]) {
    this.sql.prepare("INSERT INTO app_meta VALUES ('release-templates',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
      .run(JSON.stringify(templates));
  }
  schedules(): ReleaseSchedule[] {
    if (!this.sql.open) return structuredClone(this.scheduleCache);
    this.scheduleCache = this.readSchedules('SELECT json FROM release_schedules ORDER BY id');
    return structuredClone(this.scheduleCache);
  }
  private readSchedules(query: string) {
    return (this.sql.prepare(query).all() as { json: string }[]).map((row) => JSON.parse(row.json) as ReleaseSchedule);
  }
  schedule(id: string): ReleaseSchedule | undefined {
    const row = this.sql.prepare('SELECT json FROM release_schedules WHERE id=?').get(id) as { json: string } | undefined;
    return row ? JSON.parse(row.json) as ReleaseSchedule : undefined;
  }
  activeSchedules(dispatchOnly = false) {
    const states = dispatchOnly ? "'preparing','ready','waiting'" :
      "'preparing','ready','waiting','confirmation','paused','executing'";
    return this.readSchedules(`SELECT json FROM release_schedules WHERE json_valid(json) AND json_extract(json,'$.state') IN (${states})
      ORDER BY json_extract(json,'$.scheduledAt'), json_extract(json,'$.createdAt'), id`);
  }
  saveSchedule(schedule: ReleaseSchedule) {
    this.sql
      .prepare(
        'INSERT INTO release_schedules VALUES (?,?) ON CONFLICT(id) DO UPDATE SET json=excluded.json',
      )
      .run(schedule.id, JSON.stringify(schedule));
  }
  /** 认领和任务保存必须同时提交，崩溃后禁止创建第二个发布任务。 */
  claimSchedule(schedule: ReleaseSchedule, task: Task, previous?: ReleaseSchedule) {
    this.sql.transaction(() => {
      if (previous && pendingSchedule(previous)) {
        const current = this.schedule(previous.id);
        if (!current || JSON.stringify(current) !== JSON.stringify(previous) || current.replacementId)
          throw new Error('原计划已变化，请重新查看');
        this.saveSchedule({ ...previous, state: 'paused', replacementId: schedule.id, reason: '正在准备替换计划' });
      }
      this.saveSchedule(schedule);
      this.saveTask(task);
    })();
  }
  finishSchedule(schedule: ReleaseSchedule) {
    this.sql.transaction(() => {
      const source = schedule.replacesId ? this.schedule(schedule.replacesId) : undefined;
      if (source?.state === 'paused' && source.replacementId === schedule.id) {
        if (schedule.state === 'ready') {
          this.saveSchedule({ ...source, state: 'superseded', reason: '已由新计划替代', finishedAt: Date.now() });
        } else if (schedule.state !== 'preparing') {
          this.saveSchedule({ ...source, replacementId: undefined,
            reason: '替换准备未完成。请核对时间和产物后手动恢复。' });
        }
      }
      this.saveSchedule(schedule);
    })();
  }
  scheduleRetentionDays() {
    return Number(this.sql.prepare("SELECT value FROM app_meta WHERE key='schedule-retention-days'").pluck().get() || 0);
  }
  scheduleCleanupPreview(days: number, now = Date.now()): ScheduleCleanupPreview {
    const rows = this.schedules();
    const retained = new Set(rows.filter((plan) => pendingSchedule(plan) || plan.state === 'executing' || plan.state === 'interrupted')
      .flatMap((plan) => [plan.id, plan.replacesId, plan.replacementId]));
    const safeTasks = new Map<string, boolean>();
    const taskSettled = (id: string) => {
      const cached = safeTasks.get(id);
      if (cached !== undefined) return cached;
      const task = this.task(id);
      const settled = !!task && !['interrupted', 'running', 'cancelling'].includes(task.status) &&
        !task.targets.some((target) => target.status === 'unknown');
      safeTasks.set(id, settled);
      return settled;
    };
    const selected = days ? rows.filter((plan) => !retained.has(plan.id) &&
      (plan.finishedAt ?? plan.scheduledAt + scheduleWindow) < now - days * 86400000 &&
      [plan.preparationId, plan.taskId].every((id) => !id || taskSettled(id))) : [];
    return { days, planIds: selected.map((plan) => plan.id),
      taskCount: new Set(selected.flatMap((plan) => plan.taskId ? [plan.preparationId, plan.taskId] : [plan.preparationId])).size };
  }
  applyScheduleCleanup(preview: ScheduleCleanupPreview) {
    this.sql.transaction(() => {
      if (JSON.stringify(this.scheduleCleanupPreview(preview.days).planIds) !== JSON.stringify(preview.planIds))
        throw new Error('计划清理范围已变化，请重新预览');
      const remove = this.sql.prepare('DELETE FROM release_schedules WHERE id=?');
      for (const id of preview.planIds) remove.run(id);
      this.sql.prepare("INSERT INTO app_meta VALUES ('schedule-retention-days',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
        .run(String(preview.days));
    })();
    if (preview.planIds.length) this.scheduleMaintenance();
  }
  saveTask(task: Task) {
    this.artifacts.register(task);
    this.remoteBackups.register(task);
    const summary = structuredClone(task);
    summary.buildLogs = [];
    for (const r of summary.targets) r.logs = [];
    this.sql
      .prepare(
        'INSERT INTO tasks VALUES (?,?,?,?) ON CONFLICT(id) DO UPDATE SET json=excluded.json,updated=excluded.updated,active=excluded.active',
      )
      .run(
        task.id,
        JSON.stringify(summary),
        Date.now(),
        ['running', 'cancelling'].includes(task.status) ? 1 : 0,
      );
  }
  workbenchReceipts(scopes: Set<string>): Receipt[] {
    const rows = this.sql.prepare('SELECT scope,json FROM workbench_receipts').all() as {
      scope: string;
      json: string;
    }[];
    return rows.filter((row) => scopes.has(row.scope)).map((row) => JSON.parse(row.json) as Receipt);
  }
  persistWorkbench(task: Task, targetId: string, receipt: Receipt, imported = false) {
    // 日志先落盘，再在 SQLite 提交远端交接确认。清理许可只在两步成功后返回。
    const fd = fs.openSync(this.logPath(task.id, targetId), 'r+');
    try {
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    const previous = this.state;
    try {
      this.sql.transaction(() => {
        this.saveTask(task);
        if (imported) {
          this.state = recordTask(this.state, task, false, this.canMaintainHistory());
          this.writeState();
        }
        this.sql
          .prepare('INSERT OR REPLACE INTO workbench_receipts VALUES (?,?,?)')
          .run(receipt.scope, receipt.owner, JSON.stringify({ ...receipt, taskId: task.id, targetId }));
      })();
    } catch (error) {
      this.state = previous;
      throw error;
    }
  }
  discardUncommittedLog(taskId: string, targetId: string) {
    if (!this.task(taskId)) fs.rmSync(this.logPath(taskId, targetId), { force: true });
  }
  private setCleanupWarning(taskId: string, targetId: string, warning?: string) {
    const task = this.task(taskId);
    const run = task?.targets.find((entry) => entry.target.id === targetId);
    if (task && run && run.cleanupWarning !== warning) {
      run.cleanupWarning = warning;
      this.sql.prepare('UPDATE tasks SET json=? WHERE id=?').run(JSON.stringify(task), taskId);
    }
    const history = this.state.history.map((entry) =>
      entry.taskId === taskId && entry.target.id === targetId
        ? { ...entry, cleanupWarning: warning }
        : entry,
    );
    this.state = { ...this.state, history };
    this.writeState();
  }
  workbenchCleanupPending(taskId: string, targetId: string, warning: string) {
    this.setCleanupWarning(taskId, targetId, warning);
  }
  workbenchCleaned(receipt: Receipt) {
    const previous = this.state;
    try {
      this.sql.transaction(() => {
        const row = this.sql
          .prepare('SELECT json FROM workbench_receipts WHERE scope=? AND owner=?')
          .get(receipt.scope, receipt.owner) as { json: string } | undefined;
        if (!row) return;
        const { taskId, targetId } = JSON.parse(row.json) as { taskId?: string; targetId?: string };
        if (taskId && targetId) this.setCleanupWarning(taskId, targetId);
        this.sql
          .prepare('DELETE FROM workbench_receipts WHERE scope=? AND owner=?')
          .run(receipt.scope, receipt.owner);
      })();
    } catch (error) {
      this.state = previous;
      throw error;
    }
  }
  complete(task: Task, updateTargets = true) {
    // 任务结果、目标版本与历史在同一事务提交，崩溃不能留下“成功但版本未更新”。
    this.sql.transaction(() => {
      this.saveTask(task);
      if (!task.dryRun && !task.preparation)
        this.state = recordTask(this.state, task, updateTargets, this.canMaintainHistory());
      // 仅当前任务有独立日志时去重，其他快照可能只有内嵌日志。
      const persisted = (lines: string[], target?: string) => {
        if (!lines.length) return false;
        try {
          const bytes = fs.statSync(this.logPath(task.id, target)).size;
          return bytes > 0 && bytes >= lines.reduce((sum, line) => sum + Buffer.byteLength(line), 0);
        } catch { return false; }
      };
      for (const h of this.state.history)
        if (h.taskId === task.id && persisted(h.logs, h.target.id)) h.logs = [];
      const record = this.state.taskHistory[task.id];
      if (record && persisted(record.buildLogs)) record.buildLogs = [];
      this.writeState();
    })();
    this.maintainHistory();
    this.scheduleMaintenance(task.id);
  }
  recordMaintenance(record: MaintenanceRecord, removedIds: string[] = []) {
    // 核实缺失的备份同样不能再用于回滚，但不算作已确认删除。
    const paths = new Set(record.requested.filter((file) => removedIds.includes(file.id))
      .map((file) => path.posix.normalize(file.path)));
    this.sql.transaction(() => {
      this.remoteBackups.saveAudit(record);
      this.remoteBackups.removed(removedIds);
      if (paths.size) {
        const source = this.remoteBackups.records().filter((r) => removedIds.includes(r.id));
        for (const h of this.state.history)
          if (
            h.backupPath &&
            paths.has(path.posix.normalize(h.backupPath)) &&
            source.some(
              (r) => r.targetId === h.target.id && r.connection === backupConnection(h.server),
            )
          )
            h.backupRemoved = true;
        for (const task of this.allTasks()) {
          let changed = false;
          for (const run of task.targets)
            if (
              run.backupPath &&
              paths.has(path.posix.normalize(run.backupPath)) &&
              source.some(
                (r) =>
                  r.targetId === run.target.id && r.connection === backupConnection(run.server),
              )
            ) {
              run.backupRemoved = true;
              changed = true;
            }
          if (changed)
            this.sql
              .prepare('UPDATE tasks SET json=? WHERE id=?')
              .run(JSON.stringify(task), task.id);
        }
        this.writeState();
      }
    })();
  }
  private commitConfig(state: Database, restoring = false) {
    const changed = this.state.servers.filter((old) => {
      const next = state.servers.find((s) => s.id === old.id);
      return !next || serverIdentity(old) !== serverIdentity(next) || old.credentialMode !== next.credentialMode;
    }).map((s) => s.id);
    const invalid = new Set([...changed, ...this.credentialIds().filter((id) =>
      !this.state.servers.some((s) => s.id === id) || !state.servers.some((s) => s.id === id && s.credentialMode === 'windows'))]);
    this.sql.transaction(() => {
      const remove = this.sql.prepare('DELETE FROM secrets WHERE id=?');
      for (const id of invalid) remove.run(id);
      this.writeState(state, restoring);
    })();
    this.state = state;
    this.invalidateCredentials([...invalid]);
  }
  private currentHistoryRetention(): HistoryRetentionPolicy {
    return { historyLimit: this.state.settings.historyLimit, historyDays: this.state.settings.historyDays ?? 0 };
  }
  private canMaintainHistory() {
    // 配置待恢复、任务记录不可读或规则无效时，保留历史供核实。
    const { historyDays } = this.currentHistoryRetention();
    return !this.recovery && !this.taskIssues.length &&
      Number.isInteger(historyDays) && historyDays >= 0 && historyDays <= 3650;
  }
  private maintainHistory() {
    if (!this.canMaintainHistory()) return;
    const policy = this.currentHistoryRetention();
    if (!policy.historyLimit && !policy.historyDays) return;
    const selection = this.retentionSelection(policy);
    if (selection.records.length || selection.tasks.length || selection.releaseIds.length) this.applyRetention(selection);
  }
  private retentionSelection(policy: HistoryRetentionPolicy) {
    const cutoff = policy.historyDays
      ? Date.now() - policy.historyDays * 86400000
      : -Infinity;
    const next = pruneHistory({
      ...this.state,
      settings: { ...this.state.settings, ...policy },
      history: this.state.history.filter((h) => Date.parse(h.time) >= cutoff),
    });
    const retained = new Set(next.history.map((h) => h.id));
    const records = this.state.history.filter((h) => !retained.has(h.id)).map((h) => h.id);
    const referenced = new Set(next.history.map((h) => h.taskId));
    const release = this.releaseRun();
    if (release && release.state !== 'done') {
      // 核实期间仍需读取当初的任务结果，包括已经被历史保留规则移出列表的记录。
      for (const row of release.rows) if (row.taskId) referenced.add(row.taskId);
    }
    for (const plan of this.schedules()) {
      // 计划详情和确认记录依赖准备日志；活动计划还需保护产物引用。
      referenced.add(plan.preparationId);
      if (plan.taskId) referenced.add(plan.taskId);
    }
    const rows = this.sql
      .prepare('SELECT id,json,updated,active FROM tasks ORDER BY updated DESC, id DESC')
      .all() as { id: string; json: string; updated: number; active: number }[];
    const tasks: Task[] = [];
    rows.forEach((row, index) => {
      if (
        row.active ||
        referenced.has(row.id) ||
        ((!policy.historyLimit || index < policy.historyLimit) && row.updated >= cutoff)
      )
        return;
      try {
        const task = parseTaskRecord(row.json, row.id);
        if (task.status !== 'interrupted') tasks.push(task);
      } catch {
        // 无法核对来源的任务不参与清理。
      }
    });
    const releaseIds = (policy.historyLimit || policy.historyDays)
      ? (this.sql.prepare('SELECT id,finished FROM release_history ORDER BY finished DESC,id')
        .all() as { id: string; finished: number }[])
        .filter((row, index) => row.finished < cutoff || policy.historyLimit > 0 && index >= policy.historyLimit)
        .map((row) => row.id)
      : [];
    return { next, records, tasks, releaseIds };
  }
  private retentionLogs(task: Task) {
    const files: { file: string; bytes: number }[] = [];
    // 只清理能从任务记录推导的本机日志和索引，陌生文件留在原目录。
    for (const targetId of new Set([undefined, ...task.targets.map((run) => run.target.id)])) {
      try {
        const log = this.logPath(task.id, targetId);
        for (const file of [log, log + '.context.jsonl']) {
          const stat = fs.lstatSync(file, { throwIfNoEntry: false });
          if (stat?.isFile()) files.push({ file, bytes: stat.size });
        }
      } catch {
        /* 链接或无法访问的日志保留，由用户核实。 */
      }
    }
    return files;
  }
  private retentionPlan(policy: HistoryRetentionPolicy) {
    const selection = this.retentionSelection(policy);
    const files = selection.tasks.flatMap((task) => this.retentionLogs(task));
    const logBytes = files.reduce((total, log) => total + log.bytes, 0);
    return {
      selection,
      files,
      signature: JSON.stringify([selection.records, selection.tasks.map((task) => task.id), selection.releaseIds, files]),
      logBytes,
    };
  }
  previewHistoryRetention(policy: HistoryRetentionPolicy): HistoryRetentionPreview {
    if (this.recovery) throw new Error('请先处理配置恢复');
    const { selection, signature, logBytes } = this.retentionPlan(policy);
    const token = randomUUID();
    this.retentionPreview = { token, policy: { ...policy }, signature, expiresAt: Date.now() + 5 * 60_000 };
    return { token, records: selection.records.length, tasks: selection.tasks.length, logBytes,
      ...(selection.releaseIds.length ? { releases: selection.releaseIds.length } : {}) };
  }
  estimateHistoryRetention(policy: HistoryRetentionPolicy): Omit<HistoryRetentionPreview, 'token'> {
    if (this.recovery) throw new Error('请先处理配置恢复');
    const { selection, logBytes } = this.retentionPlan(policy);
    return { records: selection.records.length, tasks: selection.tasks.length, logBytes,
      ...(selection.releaseIds.length ? { releases: selection.releaseIds.length } : {}) };
  }
  applyHistoryRetention(token: string, confirmed: boolean) {
    const plan = this.retentionPreview;
    if (this.recovery || !confirmed || plan?.token !== token || plan.expiresAt <= Date.now())
      throw new Error('清理预览无效，请重新预览并确认');
    this.retentionPreview = undefined;
    const { selection, files, signature } = this.retentionPlan(plan.policy);
    if (signature !== plan.signature)
      throw new Error('历史清理范围已变化，请重新预览');
    const outcome = { failed: 0 };
    const result = { appliedAt: Date.now(), policy: plan.policy, records: selection.records.length,
      tasks: selection.tasks.length, ...(selection.releaseIds.length ? { releases: selection.releaseIds.length } : {}),
      logBytes: this.applyRetention(selection, files, outcome), failed: outcome.failed };
    this.saveRetentionApplication('history', result);
    this.scheduleMaintenance();
    return result;
  }
  private applyRetention(
    selection: ReturnType<Storage['retentionSelection']>,
    files = selection.tasks.flatMap((task) => this.retentionLogs(task)),
    outcome = { failed: 0 },
  ) {
    const previous = this.state;
    try {
      this.sql.transaction(() => {
        this.state = selection.next;
        const removeRelease = this.sql.prepare('DELETE FROM release_history WHERE id=?');
        for (const id of selection.releaseIds) removeRelease.run(id);
        for (const task of selection.tasks) {
          this.artifacts.forget(task.id);
          this.sql.prepare('DELETE FROM tasks WHERE id=?').run(task.id);
        }
        this.writeState();
      })();
    } catch (error) {
      this.state = previous;
      throw error;
    }
    let removedBytes = 0;
    for (const { file, bytes } of files) {
      try {
        fs.unlinkSync(plainPath(file));
        removedBytes += bytes;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') outcome.failed++;
        /* 文件被占用时保留，不能让历史清理打断已完成任务。 */
      }
    }
    for (const directory of new Set(files.map(({ file }) => path.dirname(file)))) {
      try {
        fs.rmdirSync(plainPath(directory));
      } catch {
        /* 保留仍包含未识别文件的目录。 */
      }
    }
    return removedBytes;
  }
  databaseHealth() {
    const databaseBytes = Number(this.sql.pragma('page_count', { simple: true })) *
      Number(this.sql.pragma('page_size', { simple: true }));
    const reclaimableBytes = Number(this.sql.pragma('freelist_count', { simple: true })) *
      Number(this.sql.pragma('page_size', { simple: true }));
    const integrity = this.sql.pragma('quick_check(1)', { simple: true }) === 'ok';
    const unreadable = this.hasUnreadableTasks();
    const issues = [
      ...(!integrity ? ['SQLite 完整性检查未通过'] : []),
      ...(this.recovery ? ['配置需要恢复'] : []),
      ...(unreadable ? [this.taskIssues.length + ' 个任务记录无法读取'] : []),
    ];
    return { databaseBytes, reclaimableBytes, valid: issues.length === 0, issues };
  }
  compactDatabase() {
    const before = this.databaseHealth();
    if (!before.valid) throw new Error('数据库或记录有异常，请先备份并核实');
    this.sql.exec('PRAGMA wal_checkpoint(TRUNCATE); VACUUM; PRAGMA wal_checkpoint(TRUNCATE)');
    const after = this.databaseHealth();
    return { ...after, reclaimed: Math.max(0, before.databaseBytes - after.databaseBytes) };
  }
  task(id: string): Task | undefined {
    const row = this.sql.prepare('SELECT json FROM tasks WHERE id=?').get(id) as
      | { json: string }
      | undefined;
    if (!row) return undefined;
    try {
      return parseTaskRecord(row.json, id);
    } catch {
      return undefined;
    }
  }
  tasks(): Task[] {
    return this.readTasks('SELECT id,json FROM tasks ORDER BY updated DESC', 500);
  }
  latestTask(): Task | undefined {
    return this.readTasks('SELECT id,json FROM tasks ORDER BY updated DESC', 1)[0];
  }
  unfinished(): Task[] {
    return this.readTasks(`SELECT id,json FROM tasks WHERE CASE WHEN json_valid(json)
      THEN json_extract(json,'$.status')='interrupted' AND NOT coalesce(json_extract(json,'$.preparation'),0)
      ELSE 0 END ORDER BY updated DESC`);
  }
  summaries(): TaskSummary[] {
    const revision = this.sql.pragma('data_version', { simple: true }) + ':' +
      this.sql.prepare('SELECT total_changes()').pluck().get();
    if (this.summaryCache?.revision === revision) return this.summaryCache.rows;
    const all = this.allTasks();
    const actual = all.filter((t) => !t.preparation).map(summarizeTask);
    const maintenance = this.remoteBackups
      .audits()
      .map(
        (m): TaskSummary => ({
          id: m.id,
          service: backupCleanupService,
          operation: 'deploy',
          status: m.status === 'pending' || m.status === 'unknown' ? 'interrupted' : m.status === 'verified' ? 'success' : m.status,
          started: m.time,
          elapsed: 0,
          note: m.message.split('\n')[0],
          maintenance: m,
          targets: [
            {
              id: m.targetId,
              name: m.targetName,
              serverId: m.serverId,
              server: m.serverName,
              status:
                m.status === 'success' || m.status === 'verified'
                  ? 'success'
                  : m.status === 'pending' || m.status === 'unknown'
                    ? 'unknown'
                    : 'failed',
              elapsed: 0,
            },
          ],
        }),
      );
    const rows: TaskSummary[] = [
      ...maintenance,
      ...actual,
      ...this.taskIssues.map(
        (issue): TaskSummary => ({
          id: issue.id,
          service: unreadableTaskService,
          operation: 'deploy',
          status: 'interrupted',
          started: '',
          elapsed: 0,
          note: issue.message,
          uncertain: true,
        }),
      ),
      ...importedSummaries(this.state, new Set(actual.map((t) => t.id))),
    ].sort((a, b) => Date.parse(b.started) - Date.parse(a.started));
    this.summaryCache = { revision, rows };
    return rows;
  }
  markInterrupted() {
    for (const row of this.sql.prepare('SELECT id,json FROM tasks WHERE active=1').all() as {
      id: string;
      json: string;
    }[]) {
      let task: Task;
      try {
        task = parseTaskRecord(row.json, row.id);
      } catch {
        continue;
      }
      task.status = 'interrupted';
      if (task.preparation) task.endedAt = Date.now();
      for (const r of task.targets)
        if (
          ['running', 'rollingback'].includes(r.status) ||
          (r.remote && r.remote.phase !== 'complete')
        ) {
          r.status = 'unknown';
          r.error = '上次应用退出时任务未结束，请核实远端任务；不会自动重试替换。';
        }
      this.saveTask(task);
    }
  }
  pins(): Record<string, Pin> {
    return Object.fromEntries(
      (
        this.sql.prepare('SELECT * FROM pins').all() as {
          endpoint: string;
          key: string;
          fingerprint: string;
        }[]
      ).map((p) => [p.endpoint, { key: p.key, fingerprint: p.fingerprint }]),
    );
  }
  trust(endpoint: string, pin: Pin) {
    this.sql
      .prepare(
        'INSERT INTO pins VALUES (?,?,?) ON CONFLICT(endpoint) DO UPDATE SET key=excluded.key,fingerprint=excluded.fingerprint',
      )
      .run(endpoint, pin.key, pin.fingerprint);
    this.onSshContextChange?.({ endpoint, pin });
  }
  credentialIds(): string[] {
    return (this.sql.prepare('SELECT id FROM secrets').all() as { id: string }[]).map((x) => x.id);
  }
  /** 清除前已经发出的连接或加密请求不能把旧口令写回。 */
  credentialSaveGuard(id: string) {
    const revision = this.credentialRevisions.get(id);
    return () => revision === this.credentialRevisions.get(id);
  }
  async saveCredential(id: string, value: string, isCurrent?: () => boolean) {
    const remainsCurrent = this.credentialSaveGuard(id);
    const encrypted = await this.crypto.encrypt(value);
    if (!remainsCurrent() || (isCurrent && !isCurrent())) throw new Error('服务器配置或已保存凭据已变化，请重新连接');
    this.sql
      .prepare(
        'INSERT INTO secrets VALUES (?,?) ON CONFLICT(id) DO UPDATE SET encrypted=excluded.encrypted',
      )
      .run(id, encrypted);
    this.onSshContextChange?.({ serverId: id });
  }
  async credential(id: string) {
    const row = this.sql.prepare('SELECT encrypted FROM secrets WHERE id=?').get(id) as
      | { encrypted: Uint8Array }
      | undefined;
    return row ? this.crypto.decrypt(Buffer.from(row.encrypted)) : undefined;
  }
  credentialVersion(id: string) {
    const row = this.sql.prepare('SELECT encrypted FROM secrets WHERE id=?').get(id) as { encrypted: Uint8Array } | undefined;
    return row ? createHash('sha256').update(row.encrypted).digest('hex') : '';
  }
  deleteCredential(id: string) {
    this.removeCredentials([id]);
  }
  clearCredentials(ids: string[]) {
    return { removed: this.removeCredentials(ids), remaining: this.credentialIds() };
  }
  private removeCredentials(ids: string[]) {
    const remove = this.sql.prepare('DELETE FROM secrets WHERE id=?');
    const removed = this.sql.transaction(() => ids.reduce((total, id) => total + remove.run(id).changes, 0))();
    this.invalidateCredentials(ids);
    return removed;
  }
  private invalidateCredentials(ids: string[]) {
    for (const id of ids) {
      this.credentialRevisions.set(id, (this.credentialRevisions.get(id) ?? 0) + 1);
      this.onSshContextChange?.({ serverId: id });
    }
  }
  logPath(taskId: string, targetId?: string) {
    if (!/^DC-[a-zA-Z0-9-]+$/.test(taskId) || (targetId && !/^[a-zA-Z0-9_-]+$/.test(targetId)))
      throw new Error('日志标识无效');
    const dir = path.join(this.dataDir, 'logs', taskId);
    return plainPath(path.join(dir, targetId ? targetId + '.log' : 'build.log'));
  }
  appendLog(taskId: string, text: string, targetId?: string, context?: LogContext) {
    const file = this.logPath(taskId, targetId);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const start = fs.existsSync(file) ? fs.statSync(file).size : 0;
    fs.appendFileSync(file, text, { encoding: 'utf8', mode: 0o600 });
    const end = fs.statSync(file).size;
    if (context)
      try {
        plainPath(file + '.context.jsonl');
        fs.appendFileSync(
          file + '.context.jsonl',
          JSON.stringify({ ...context, offset: start, end }) + '\n',
          { encoding: 'utf8', mode: 0o600 },
        );
      } catch {
        this.maintenanceWarnings.push('日志定位信息暂不可写，原始日志已保留。');
      }
    return end;
  }
  readLogs(taskId: string, targetId: string, before?: { build: number; target: number }) {
    const tail = (file: string, requested?: number) => {
      if (!fs.existsSync(file))
        return { text: '', truncated: false, offset: 0, start: 0, contexts: [] as LogContext[] };
      const stat = fs.statSync(file);
      const fd = fs.openSync(file, 'r');
      const end = Math.min(stat.size, requested ?? stat.size);
      const buffer = Buffer.alloc(Math.min(end, 2 * 1024 * 1024));
      try {
        fs.readSync(fd, buffer, 0, buffer.length, Math.max(0, end - buffer.length));
      } finally {
        fs.closeSync(fd);
      }
      let start = Math.max(0, end - buffer.length),
        body = buffer;
      if (start > 0) {
        const first = buffer.indexOf(10);
        if (first >= 0) {
          start += first + 1;
          body = buffer.subarray(first + 1);
        }
      }
      const contextFile = file + '.context.jsonl';
      const contexts: LogContext[] = [];
      if (fs.existsSync(contextFile)) {
        plainPath(contextFile);
        // 定位信息与原始日志分开；旧记录缺失时保持空值，不推测远端时间或步骤。
        const cstat = fs.statSync(contextFile),
          size = Math.min(cstat.size, 16 * 1024 ** 2),
          chunk = Buffer.alloc(size),
          handle = fs.openSync(contextFile, 'r');
        try {
          fs.readSync(handle, chunk, 0, size, cstat.size - size);
        } finally {
          fs.closeSync(handle);
        }
        for (const line of chunk.toString('utf8').split('\n'))
          try {
            const context = JSON.parse(line) as LogContext;
            if (
              Number.isFinite(context.offset) &&
              Number.isFinite(context.end) &&
              context.offset! >= 0 &&
              context.end! > context.offset! &&
              context.end! > start &&
              context.offset! < end
            )
              contexts.push({
                offset: context.offset,
                end: context.end,
                time:
                  Number.isFinite(context.time) &&
                  context.time! >= 0 &&
                  context.time! <= 8640000000000000
                    ? context.time
                    : undefined,
                step: typeof context.step === 'string' ? context.step.slice(0, 500) : undefined,
                stepKey: typeof context.stepKey === 'string' ? context.stepKey.slice(0, 80) : undefined,
                command:
                  typeof context.command === 'string' ? context.command.slice(0, 5000) : undefined,
                source: context.source === 'local' || context.source === 'remote' || context.source === 'container'
                  ? context.source : undefined,
                kind: context.kind === 'step' || context.kind === 'command' || context.kind === 'output' || context.kind === 'upload'
                  ? context.kind : undefined,
                level: context.level === 'info' || context.level === 'warning' || context.level === 'error'
                  ? context.level : undefined,
              });
          } catch {
            /* 最早一条可能被截断，保留其他完整定位信息。 */
          }
      }
      return { text: body.toString('utf8'), truncated: start > 0, offset: end, start, contexts };
    };
    const build = tail(this.logPath(taskId), before?.build),
      target = tail(this.logPath(taskId, targetId), before?.target);
    return {
      build: build.text.split('\n'),
      target: target.text.split('\n'),
      truncated: build.truncated || target.truncated,
      buildOffset: build.offset,
      targetOffset: target.offset,
      buildStart: build.start,
      targetStart: target.start,
      buildContexts: build.contexts,
      targetContexts: target.contexts,
    };
  }
  pause() {
    this.schedules();
    if (this.artifacts.isBusy()) throw new Error('产物清理尚未结束');
    this.artifacts.setPaused(true);
    this.sql.pragma('wal_checkpoint(TRUNCATE)');
    this.sql.close();
  }
  resume() {
    this.sql = new Sqlite(path.join(this.dataDir, 'deploy-center.sqlite'));
    this.sql.pragma('journal_mode = WAL');
    this.sql.pragma('synchronous = FULL');
    this.sql.pragma('busy_timeout = 5000');
    this.artifacts.setPaused(false);
  }
  close() {
    this.artifacts?.setPaused(true);
    if (this.sql.open) this.sql.close();
  }
}
