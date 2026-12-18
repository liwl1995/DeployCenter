import { settingsError } from '../src/settings-validation';
import type { Stats } from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import Sqlite from 'better-sqlite3';
import { z } from 'zod';
import { plainPath } from './managed-path';
import { transferTree } from './data-paths';
import { MigrationReporter } from './migration-progress';
import { databaseVersion, validateStorageSchema } from './storage';
import { diskFs as fs } from './disk-fs';
import { validDatabase } from '../src/model';
const fsp = fs.promises;

/** 新迁移入口接受上级目录；既有位置指针和恢复日志继续使用原绝对路径。 */
export function migrationDestination(parent: string) {
  if (/[\r\n\0]/.test(parent)) throw new Error('请选择有效的绝对目录');
  return path.join(plainPath(parent), 'DeployCenter');
}

const ownerFile = '.yotoo-data-owner.ini';
const markerFile = '.yotoo-migration-owner';
const ownerText = '[application]\nid=local.deploycenter.desktop\n';
const pointerSchema = z.object({
  schema: z.literal(1),
  active: z.string(),
  pending: z.string().optional(),
  previous: z.string().optional(),
  migrationId: z.string().optional(),
  previousKept: z.boolean().optional(),
  pendingSwitch: z.object({
    path: z.string(),
    proof: z.string().regex(/^[a-f0-9]{64}$/),
    source: z.string().optional(),
  }).optional(),
  switchedFrom: z.string().optional(),
  switchedTo: z.string().optional(),
  switchNotice: z.boolean().optional(),
  migrationNoticeDismissed: z.boolean().optional(),
  switchNoticeDismissed: z.boolean().optional(),
});
const journalSchema = z.object({
  id: z.string().uuid(),
  source: z.string(),
  target: z.string(),
  stage: z.enum(['copying', 'verifying', 'pending', 'active', 'cancelled', 'failed']),
  files: z.array(z.string()),
  createdTarget: z.boolean(),
  directories: z.array(z.string()).optional(),
  error: z.string().optional(),
  manifest: z
    .array(z.object({ relative: z.string(), size: z.number(), hash: z.string().optional() }))
    .optional(),
  verified: z
    .array(z.object({ relative: z.string(), size: z.number(), hash: z.string().optional() }))
    .optional(),
});
type Pointer = z.infer<typeof pointerSchema>;
type Journal = z.infer<typeof journalSchema>;
type Entry = { relative: string; size: number; hash?: string };
export type { MigrationProgress, DirectoryInfo, DirectoryCheck } from '../src/features';
import type { MigrationProgress, DirectoryInfo, DirectoryNotice, DirectoryCheck, ExistingDirectoryCheck } from '../src/features';

function atomic(file: string, value: unknown) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = file + '.' + randomUUID() + '.tmp';
  const fd = fs.openSync(temp, 'wx', 0o600);
  try {
    fs.writeFileSync(fd, JSON.stringify(value, null, 2), 'utf8');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(temp, file);
}
const inside = (value: string, root: string) => {
  const r = path.relative(root, value);
  return r === '' || (!r.startsWith('..' + path.sep) && r !== '..' && !path.isAbsolute(r));
};
async function digest(file: string, signal?: AbortSignal, onChunk?: (bytes: number) => void) {
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) {
    if (signal?.aborted) throw new Error('迁移已取消');
    hash.update(chunk as Buffer);
    onChunk?.((chunk as Buffer).length);
  }
  return hash.digest('hex');
}
async function inventory(root: string, managed = false, transient = false): Promise<Entry[]> {
  plainPath(root);
  const list: Entry[] = [];
  async function walk(directory: string) {
    let items;
    try {
      items = await fsp.readdir(directory, { withFileTypes: true });
    } catch (error) {
      if (transient && (error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw error;
    }
    for (const item of items) {
      if (
        item.name === ownerFile ||
        item.name === markerFile ||
        (managed && directory === root && ['Control', 'Runtime'].includes(item.name))
      )
        continue;
      const file = path.join(directory, item.name),
        info = await fsp.lstat(file);
      if (info.isSymbolicLink())
        throw new Error('数据目录包含链接，拒绝越界复制：' + path.relative(root, file));
      if (info.isDirectory()) await walk(file);
      else if (info.isFile()) list.push({ relative: path.relative(root, file), size: info.size });
      else throw new Error('数据目录包含不支持的文件类型');
    }
  }
  if (fs.existsSync(root)) await walk(root);
  return list;
}
async function directoryList(root: string, managed = false): Promise<string[]> {
  const dirs: string[] = [];
  const walk = async (dir: string) => {
    for (const item of await fsp.readdir(dir, { withFileTypes: true })) {
      if (managed && dir === root && ['Control', 'Runtime'].includes(item.name)) continue;
      const file = path.join(dir, item.name),
        info = await fsp.lstat(file);
      if (info.isSymbolicLink()) throw new Error('数据目录包含链接，拒绝迁移或清理');
      if (info.isDirectory()) {
        dirs.push(path.relative(root, file));
        await walk(file);
      }
    }
  };
  await walk(root);
  return dirs.sort();
}
function checkDatabase(file: string) {
  const sql = new Sqlite(file, { readonly: true, fileMustExist: true });
  try {
    if (sql.pragma('quick_check', { simple: true }) !== 'ok')
      throw new Error('数据库完整性检查未通过');
    const version = Number(sql.pragma('user_version', { simple: true }));
    if (version > databaseVersion) throw new Error('数据库由更新版本创建');
    sql.prepare('SELECT json FROM config WHERE id=1').get();
    return {
      tasks: (sql.prepare('SELECT count(*) AS n FROM tasks').get() as { n: number }).n,
      secrets: sql.prepare('SELECT id,hex(encrypted) AS value FROM secrets ORDER BY id').all(),
    };
  } finally {
    sql.close();
  }
}

/** 恢复位置前只读核验数据库，不能因为位置记录损坏而创建空配置。 */
export function validateExistingDirectory(raw: string) {
  const directory = plainPath(raw);
  checkDatabase(path.join(directory, 'deploy-center.sqlite'));
  return directory;
}

/** 控制记录独立于业务文件清单；当前应用保存在 Control，复制完成前绝不切换活动目录。 */
export class DataDirectory {
  pointerFile: string;
  journalFile: string;
  private pointer: Pointer;
  private controller?: AbortController;
  private cleaningPrevious = false;
  progress: MigrationProgress = {
    state: 'idle',
    copied: 0,
    total: 0,
    files: 0,
    totalFiles: 0,
    message: '',
  };
  constructor(
    public settingsDir: string,
    readonly defaultDir: string,
    private restrictedRoots: string[] = [],
    private managedLayout = false,
    initialDirectory = defaultDir,
  ) {
    this.pointerFile = path.join(settingsDir, 'data-location.json');
    this.journalFile = path.join(settingsDir, 'migration.json');
    this.pointer = { schema: 1, active: path.resolve(initialDirectory) };
  }
  /** 活动目录切换后将控制记录落到新目录，注册表只需记录新位置。 */
  rehome(directory: string) {
    if (!this.managedLayout) return;
    const control = plainPath(path.join(directory, 'Control'));
    if (control === this.settingsDir) return;
    const journal = this.journal();
    transferTree(this.settingsDir, control, [
      'data-location.json',
      'data-location.ini',
      'migration.json',
    ]);
    atomic(path.join(control, 'data-location.json'), this.pointer);
    if (journal) atomic(path.join(control, 'migration.json'), journal);
    this.settingsDir = control;
    this.pointerFile = path.join(control, 'data-location.json');
    this.journalFile = path.join(control, 'migration.json');
    this.writeIni();
  }
  private journal(): Journal | undefined {
    if (!fs.existsSync(this.journalFile)) return;
    return journalSchema.parse(JSON.parse(fs.readFileSync(this.journalFile, 'utf8')));
  }
  private savePointer(pointer: Pointer) {
    atomic(this.pointerFile, pointer);
    this.pointer = pointer;
    this.writeIni();
  }
  private writeIni() {
    fs.mkdirSync(this.settingsDir, { recursive: true });
    const ini =
      '[location]\r\nactive=' +
      this.pointer.active +
      '\r\npending=' +
      (this.pointer.pending || '') +
      '\r\nprevious=' +
      (this.pointer.previous || '') +
      '\r\n';
    // Windows 原生 INI API 按 UTF-16 BOM 识别中文路径，不能依赖系统 ANSI 代码页。
    fs.writeFileSync(
      path.join(this.settingsDir, 'data-location.ini'),
      Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(ini, 'utf16le')]),
      { mode: 0o600 },
    );
  }
  async locate(): Promise<{ directory: string; notice?: string; activated?: boolean }> {
    let notice = '';
    let activated = false;
    if (fs.existsSync(this.pointerFile)) {
      try {
        this.pointer = pointerSchema.parse(JSON.parse(fs.readFileSync(this.pointerFile, 'utf8')));
      } catch {
        throw new Error(
          '数据目录位置配置损坏。请选择已有数据目录，或明确改用默认目录；不会自动新建空配置。',
        );
      }
    } else if (fs.existsSync(this.journalFile)) {
      const journal = this.journal();
      if (journal) {
        this.pointer = {
          schema: 1,
          active: journal.stage === 'active' ? journal.target : journal.source,
        };
        notice = '上次位置切换未完成，已找到原记录。';
      }
    }
    const journal = this.journal();
    if (journal && ['copying', 'verifying'].includes(journal.stage)) {
      try {
        await this.cleanCopied(journal);
      } catch (error) {
        notice += '目标目录的残留已保留，请人工核对：' + journal.target + '；' + settingsError(error);
      }
      atomic(this.journalFile, { ...journal, stage: 'cancelled' });
      notice += '上次迁移被中断，继续使用原目录；未启用半迁移数据。';
    }
    if (this.pointer.pending) {
      try {
        if (
          !journal ||
          journal.target !== this.pointer.pending ||
          journal.id !== this.pointer.migrationId
        )
          throw new Error('迁移记录不一致');
        checkDatabase(path.join(this.pointer.pending, 'deploy-center.sqlite'));
        if (!journal.verified) throw new Error('缺少迁移完整性清单');
        if (
          journal.directories &&
          JSON.stringify(await directoryList(this.pointer.pending, this.managedLayout)) !==
            JSON.stringify(journal.directories)
        )
          throw new Error('迁移后目录结构变化');
        const currentFiles = await inventory(this.pointer.pending, this.managedLayout);
        if (currentFiles.length !== journal.verified.length) throw new Error('迁移后文件数量变化');
        for (const entry of journal.verified) {
          const file = path.resolve(this.pointer.pending, entry.relative);
          if (
            !inside(file, this.pointer.pending) ||
            (await fsp.stat(file)).size !== entry.size ||
            (await digest(file)) !== entry.hash
          )
            throw new Error('迁移后文件发生变化：' + entry.relative);
        }

        const previous = this.pointer.active;
        this.savePointer({
          schema: 1,
          active: this.pointer.pending,
          previous,
          migrationId: journal.id,
        });
        atomic(this.journalFile, { ...journal, stage: 'active' });
        activated = true;
        notice += '已切换到校验通过的新目录，旧目录保留在 ' + previous + '。';
      } catch (error) {
        throw new Error(
          '待切换的数据目录无法读取：' +
            settingsError(error) +
            '。原目录仍保留在 ' +
            this.pointer.active +
            '，请选择处理方式。',
        );
      }
    }
    const directory = path.resolve(this.pointer.active);
    if (fs.existsSync(this.pointerFile) || journal) {
      if (!fs.existsSync(path.join(directory, 'deploy-center.sqlite')))
        throw new Error(
          '指定数据目录不存在或缺少数据库：' + directory + '。请选择已有目录或明确改用默认目录。',
        );
      checkDatabase(path.join(directory, 'deploy-center.sqlite'));
    }
    if (this.pointer.switchNotice) {
      activated ||= !!this.switchSource();
      this.savePointer({ ...this.pointer, switchNotice: undefined });
    }
    return { directory, notice: notice || undefined, activated };
  }
  /** 启动恢复必须由原生对话框明确选择；默认目录为空时也不会隐式覆盖其他目录。 */
  selectExisting(directory: string, allowNewDefault = false) {
    const target = path.resolve(directory);
    if (!allowNewDefault || target !== path.resolve(this.defaultDir))
      checkDatabase(path.join(target, 'deploy-center.sqlite'));
    this.savePointer({ schema: 1, active: target });
  }
  markOwned(directory: string) {
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(directory, ownerFile), ownerText, { encoding: 'utf8', mode: 0o600 });
    this.writeIni();
  }
  private switchSource() {
    const { active, switchedFrom, switchedTo } = this.pointer;
    // 旧记录只有来源路径，复制或重复启用目录后可能是其他切换留下的值。
    if (switchedFrom && switchedTo && path.isAbsolute(switchedFrom) && path.isAbsolute(switchedTo) &&
        !path.relative(active, switchedTo) && path.relative(active, switchedFrom)) return switchedFrom;
  }
  private switchedBackFromMigrationSource() {
    const { previous, switchedFrom } = this.pointer;
    return !!previous && !!switchedFrom && !path.relative(previous, switchedFrom);
  }
  async info(includeUsage = true): Promise<DirectoryInfo> {
    // 设置页从占用统计取得容量，目录信息只读取当前路径和迁移状态。
    const entries = includeUsage ? await inventory(this.pointer.active, false, this.managedLayout) : [];
    const previous = this.switchedBackFromMigrationSource() ? undefined : this.pointer.previous;
    return {
      path: this.pointer.active,
      bytes: entries.reduce((n, e) => n + e.size, 0),
      files: entries.length,
      previous,
      previousBytes: previous
        ? this.journal()?.manifest?.reduce((n, e) => n + e.size, 0)
        : undefined,
      pending: this.pointer.pending,
      pendingSwitch: this.pointer.pendingSwitch?.path,
      switchedFrom: this.switchSource(),
      migrationNoticeDismissed: this.pointer.migrationNoticeDismissed,
      switchNoticeDismissed: this.pointer.switchNoticeDismissed,
      previousKept: this.pointer.previousKept,
    };
  }
  async checkContents(history: import('../src/model').History[]) {
    const issues: string[] = [];
    const root = plainPath(this.pointer.active);
    try {
      await fsp.access(root, fs.constants.R_OK | fs.constants.W_OK);
    } catch {
      issues.push('当前目录未通过读写权限检查');
    }
    const known = new Set(['Control', 'Runtime', 'logs', 'artifacts', 'tmp', 'backups', 'Updates', 'images',
      'installer-backups', 'installer-temp', 'Cache', 'Code Cache', 'GPUCache', 'DawnGraphiteCache',
      'DawnWebGPUCache', 'blob_storage', 'deploy-center.sqlite', 'deploy-center.sqlite-wal', 'deploy-center.sqlite-shm', ownerFile]);
    const children = await fsp.readdir(root, { withFileTypes: true });
    const unknown = children.filter((item) => !known.has(item.name) || item.isSymbolicLink());
    if (unknown.length) issues.push('未识别的顶层文件或目录（保留） · ' + unknown.slice(0, 15).map((item) => item.name).join('、') +
      (unknown.length > 15 ? ' 等 ' + unknown.length + ' 项' : ''));
    if (this.pointer.pending || this.pointer.pendingSwitch || children.some((item) => item.name === markerFile))
      issues.push('发现迁移或切换标记，请在数据位置核对');
    let logDirs: string[] = [];
    try {
      logDirs = await fsp.readdir(plainPath(path.join(root, 'logs')));
    } catch { /* 无法访问或路径包含链接，以引用缺失报告。 */ }
    const completeLogs = async (taskId: string, targetId: string) => {
      if (!/^DC-[a-zA-Z0-9-]+$/.test(taskId) || !/^[a-zA-Z0-9_-]+$/.test(targetId)) return false;
      for (const name of [targetId + '.log', 'build.log']) {
        try {
          const file = plainPath(path.join(root, 'logs', taskId, name));
          if ((await fsp.lstat(file)).isFile()) return true;
        } catch { /* 无法访问的引用只报告。 */ }
      }
      return false;
    };
    const taskDirs = new Set(logDirs);
    let missingLogs = 0;
    for (const entry of history)
      if (!entry.logs?.length && (!taskDirs.has(entry.taskId) || !(await completeLogs(entry.taskId, entry.target.id)))) missingLogs++;
    if (missingLogs) issues.push(missingLogs + ' 条历史记录没有本机日志目录或内嵌日志');
    let missingSnapshots = 0;
    const snapshots = new Set(history.filter((entry) => !!entry.artifact.snapshotId && !entry.artifact.snapshotRemoved).map((entry) => entry.artifact.path));
    for (const file of snapshots) {
      try {
        const target = plainPath(file);
        if (!inside(target, path.join(root, 'artifacts')) || !(await fsp.lstat(target)).isFile()) missingSnapshots++;
      } catch { missingSnapshots++; }
    }
    if (missingSnapshots) issues.push(missingSnapshots + ' 份历史产物快照已清理或无法读取');
    return issues;
  }
  private async safeTarget(raw: string) {
    if (!path.isAbsolute(raw) || /[\r\n\0]/.test(raw)) throw new Error('请选择有效的绝对目录');
    const target = plainPath(raw),
      root = path.parse(target).root;
    if (target === root) throw new Error('不能使用磁盘根目录');
    let ancestor = target;
    while (!fs.existsSync(ancestor)) {
      const parent = path.dirname(ancestor);
      if (parent === ancestor) throw new Error('找不到可访问的父目录');
      ancestor = parent;
    }
    const canonical = path.join(await fsp.realpath(ancestor), path.relative(ancestor, target));
    const current = fs.existsSync(this.pointer.active)
      ? await fsp.realpath(this.pointer.active)
      : path.resolve(this.pointer.active);
    if (inside(canonical, current) || inside(current, canonical))
      throw new Error('新目录不能是当前目录、子目录或父目录');
    for (const restricted of this.restrictedRoots.filter(Boolean))
      if (inside(canonical, path.resolve(restricted)))
        throw new Error('不能选择系统目录或程序安装目录');
    return canonical;
  }
  async inspect(raw: string): Promise<DirectoryCheck> {
    const errors: string[] = [];
    let target = path.resolve(raw || '.'),
      available = 0,
      empty = false,
      writable = false,
      hasExistingDatabase = false;
    const info = await this.info();
    const required = Math.ceil(info.bytes * 1.1) + 16 * 1024 * 1024;
    try {
      target = await this.safeTarget(raw);
      let parent = target;
      if (fs.existsSync(target)) {
        if (!(await fsp.stat(target)).isDirectory()) throw new Error('所选路径不是目录');
        empty = (await fsp.readdir(target)).length === 0;
        if (!empty) errors.push('目标目录非空，禁止覆盖或合并。');
        hasExistingDatabase = !empty && fs.existsSync(path.join(target, 'deploy-center.sqlite'));
      } else {
        empty = true;
        while (!fs.existsSync(parent)) parent = path.dirname(parent);
      }
      const probe = path.join(parent, '.yotoo-write-' + randomUUID());
      const handle = await fsp.open(probe, 'wx', 0o600);
      await handle.close();
      await fsp.unlink(probe);
      writable = true;
      const disk = await fsp.statfs(parent);
      available = Number(disk.bavail) * Number(disk.bsize);
      if (available < required)
        errors.push('剩余空间不足，需要 ' + required + ' 字节，可用 ' + available + ' 字节。');
    } catch (error) {
      errors.push(settingsError(error));
    }
    return {
      path: target,
      valid: errors.length === 0,
      errors,
      available,
      required,
      empty,
      writable,
      hasExistingDatabase,
    };
  }
  private existingPointer(target: string) {
    const control = plainPath(path.join(target, 'Control'));
    const pointer = plainPath(path.join(control, 'data-location.json'));
    const journal = plainPath(path.join(control, 'migration.json'));
    const location = fs.existsSync(pointer)
      ? pointerSchema.parse(JSON.parse(fs.readFileSync(pointer, 'utf8'))) : undefined;
    const record = fs.existsSync(journal)
      ? journalSchema.parse(JSON.parse(fs.readFileSync(journal, 'utf8'))) : undefined;
    if (location?.pending || location?.pendingSwitch || record && ['copying', 'verifying', 'pending'].includes(record.stage))
      throw new Error('目标目录有未完成的数据迁移或切换，请先处理。');
    const needsRehome = location ? path.relative(target, location.active) !== '' : !!record;
    return { location, needsRehome };
  }
  async inspectExisting(raw: string, requireWriteLock = false): Promise<ExistingDirectoryCheck> {
    const target = await this.safeTarget(raw);
    const { needsRehome } = this.existingPointer(target);
    const file = plainPath(path.join(target, 'deploy-center.sqlite'));
    if (!fs.existsSync(file) || !fs.lstatSync(file).isFile()) throw new Error('未找到 deploy-center.sqlite。');
    const wal = plainPath(file + '-wal');
    plainPath(file + '-shm');
    const fingerprint = async () => {
      const databaseHash = await digest(file);
      const walHash = fs.existsSync(wal) && fs.statSync(wal).size > 0 ? await digest(wal) : '';
      return createHash('sha256').update(databaseHash + walHash).digest('hex');
    };
    const sql = new Sqlite(file, { readonly: !requireWriteLock, fileMustExist: true, timeout: 1000 });
    try {
      if (requireWriteLock) sql.exec('BEGIN IMMEDIATE');
      const proof = await fingerprint();
      if (sql.pragma('quick_check', { simple: true }) !== 'ok') throw new Error('数据库完整性检查未通过。');
      const version = Number(sql.pragma('user_version', { simple: true }));
      if (version > databaseVersion) throw new Error('目标数据库由较新版本创建，请先升级应用。');
      validateStorageSchema(sql, version);
      const row = sql.prepare('SELECT json FROM config WHERE id=1').get() as {json: string} | undefined;
      if (!row) throw new Error('目标数据库缺少部署中心配置。');
      const config = JSON.parse(row.json);
      if (!validDatabase(config)) throw new Error('目标数据库的部署中心配置无效。');
      if (proof !== await fingerprint()) throw new Error('目标数据库正在变化，请关闭占用它的程序后重试。');
      const count = (value: unknown) => Array.isArray(value) ? value.length : 0;
      return {
        path: target, proof, databaseVersion: version,
        services: count(config.services), targets: count(config.targets), servers: count(config.servers),
        history: count(config.history),
        warnings: [
          ...(version < databaseVersion ? ['首次启用会先备份并升级目标数据库。'] : []),
          ...(needsRehome ? ['该目录的位置记录来自其他路径。历史 JAR 文件可能需要重新选择。'] : []),
        ],
      };
    } finally {
      if (sql.inTransaction) sql.exec('ROLLBACK');
      sql.close();
    }
  }
  async stageSwitch(raw: string, proof: string, currentDirectory: string) {
    if (this.controller || this.cleaningPrevious || this.pointer.pending || this.pointer.pendingSwitch)
      throw new Error('已有迁移、切换或旧副本清理。');
    const target = await this.inspectExisting(raw, true);
    if (target.proof !== proof) throw new Error('目标数据已变化，请重新检查目录。');
    const source = path.resolve(currentDirectory);
    if (path.relative(this.pointer.active, source)) throw new Error('当前数据目录已变化，请重新检查目录。');
    this.savePointer({ ...this.pointer, pendingSwitch: { path: target.path, proof, source } });
  }
  async activateSwitch(recover: (target: string) => void, commit: (target: string) => void) {
    const pending = this.pointer.pendingSwitch;
    if (!pending) return;
    const source = pending.source ?? this.pointer.active;
    // 失败或启动中断时保留原定位，避免下次启动反复套用同一请求。
    this.savePointer({ ...this.pointer, pendingSwitch: undefined });
    if (!path.isAbsolute(source) || path.relative(source, this.pointer.active))
      throw new Error('重启时的当前目录与确认切换时不同，请重新选择目标目录。');
    const checked = await this.inspectExisting(pending.path, true);
    if (checked.proof !== pending.proof) throw new Error('目标数据已变化，未启用该目录。');
    const { location, needsRehome } = this.existingPointer(checked.path);
    if (needsRehome) recover(checked.path);
    const target = new DataDirectory(path.join(checked.path, 'Control'), this.defaultDir, [], true, checked.path);
    const targetPointer = !needsRehome && location ? location : target.pointer;
    target.savePointer({ ...targetPointer, switchedFrom: source, switchedTo: checked.path,
      switchNotice: true, switchNoticeDismissed: undefined });
    try {
      commit(checked.path);
    } catch (error) {
      target.savePointer(targetPointer);
      throw error;
    }
    return checked.path;
  }
  state() {
    return { ...this.pointer };
  }
  keepPrevious() {
    if (this.cleaningPrevious) throw new Error('正在清理旧数据副本');
    this.savePointer({ ...this.pointer, previousKept: true });
  }
  /** 只记录提示的关闭状态，保留原目录和迁移清单。 */
  dismissNotice(notice: DirectoryNotice) {
    if (notice === 'migration' && this.pointer.previous)
      this.savePointer({ ...this.pointer, migrationNoticeDismissed: true });
    if (notice === 'switch' && this.switchSource())
      this.savePointer({ ...this.pointer, switchNoticeDismissed: true });
  }
  cancel() {
    this.controller?.abort();
  }
  async migrate(
    raw: string,
    guard: () => string | undefined,
    pause: () => void,
    resume: () => void,
    emit: (value: MigrationProgress) => void,
  ) {
    if (this.controller || this.pointer.pending || this.pointer.pendingSwitch || this.cleaningPrevious)
      throw new Error('已有迁移、待重启切换或旧副本清理');
    const blocked = guard();
    if (blocked) throw new Error(blocked);
    this.controller = new AbortController();
    const signal = this.controller.signal;
    const reporter = new MigrationReporter(this.pointer.active, raw, (value) => {
      this.progress = value;
      emit(value);
    });
    this.progress = reporter.update({}, true);
    let check: DirectoryCheck;
    try {
      check = await this.inspect(raw);
      if (signal.aborted) throw new Error('迁移已取消');
      if (!check.valid) throw new Error(check.errors.join('\n'));
    } catch (error) {
      this.progress = reporter.update(
        {
          state: signal.aborted ? 'cancelled' : 'failed',
          message: settingsError(error) + '；继续使用原目录。',
        },
        true,
      );
      this.controller = undefined;
      throw error;
    }
    const source = this.pointer.active,
      target = check.path;
    const journal: Journal = {
      id: randomUUID(),
      source,
      target,
      stage: 'copying',
      files: [],
      createdTarget: !fs.existsSync(target),
    };
    let paused = false,
      owned = false;
    const update = (patch: Partial<MigrationProgress>) => {
      this.progress = reporter.update({ ...patch, source, target });
    };
    try {
      const blockedAgain = guard();
      if (blockedAgain) throw new Error(blockedAgain);
      pause();
      paused = true;
      const manifest = await inventory(source, this.managedLayout),
        before = checkDatabase(path.join(source, 'deploy-center.sqlite'));
      // 检查后再次确认空目录，避免对话框停留期间目标发生变化。
      if (fs.existsSync(target) && (await fsp.readdir(target)).length)
        throw new Error('目标目录已变为非空，停止迁移');
      await fsp.mkdir(target, { recursive: true });
      journal.directories = await directoryList(source, this.managedLayout);
      await fsp.writeFile(path.join(target, markerFile), journal.id, { flag: 'wx', mode: 0o600 });
      owned = true;
      atomic(this.journalFile, journal);
      update({
        state: 'copying',
        copied: 0,
        total: manifest.reduce((n, e) => n + e.size, 0),
        files: 0,
        totalFiles: manifest.length,
        message: '正在复制，原目录保留且暂停写入',
      });
      for (const relative of journal.directories) {
        const dest = path.resolve(target, relative);
        if (!inside(dest, target) || dest === target) throw new Error('目录路径越界');
        await fsp.mkdir(dest, { recursive: true });
      }
      for (const entry of manifest) {
        if (signal.aborted) throw new Error('迁移已取消');
        update({ currentFile: entry.relative });
        const original = path.join(source, entry.relative),
          dest = path.join(target, entry.relative);
        if (!inside(dest, target)) throw new Error('文件路径越界');
        await fsp.mkdir(path.dirname(dest), { recursive: true });
        plainPath(dest);
        journal.files.push(entry.relative);
        atomic(this.journalFile, journal);
        const output = await fsp.open(dest, 'wx', 0o600);
        const hash = createHash('sha256');
        try {
          for await (const chunk of fs.createReadStream(original)) {
            if (signal.aborted) throw new Error('迁移已取消');
            await output.writeFile(chunk as Buffer);
            hash.update(chunk as Buffer);
            update({ copied: this.progress.copied + (chunk as Buffer).length });
          }
          await output.sync();
        } finally {
          await output.close();
        }
        entry.hash = hash.digest('hex');
        update({ files: this.progress.files + 1 });
      }
      journal.stage = 'verifying';
      atomic(this.journalFile, journal);
      update({
        state: 'verifying',
        verified: 0,
        verifiedFiles: 0,
        message: '核对文件数量、大小、哈希及数据库',
      });
      if (
        JSON.stringify(await directoryList(target, this.managedLayout)) !==
        JSON.stringify(journal.directories)
      )
        throw new Error('复制后的目录结构不一致');
      const copied = await inventory(target, this.managedLayout);
      if (copied.length !== manifest.length) throw new Error('复制后的文件数量不一致');
      for (const entry of manifest) {
        if (signal.aborted) throw new Error('迁移已取消');
        const file = path.join(target, entry.relative);
        update({ currentFile: entry.relative });
        if (
          (await fsp.stat(file)).size !== entry.size ||
          (await digest(file, signal, (bytes) =>
            update({ verified: (this.progress.verified || 0) + bytes }),
          )) !== entry.hash
        )
          throw new Error('文件校验失败：' + entry.relative);
        update({ verifiedFiles: (this.progress.verifiedFiles || 0) + 1 });
      }
      rebaseDatabase(path.join(target, 'deploy-center.sqlite'), source, target);
      const after = checkDatabase(path.join(target, 'deploy-center.sqlite'));
      if (
        before.tasks !== after.tasks ||
        JSON.stringify(before.secrets) !== JSON.stringify(after.secrets)
      )
        throw new Error('数据库任务或加密凭据校验不一致');
      journal.manifest = manifest;
      journal.verified = await inventory(target, this.managedLayout);
      for (const entry of journal.verified) {
        update({ currentFile: entry.relative });
        entry.hash = await digest(path.join(target, entry.relative), signal);
      }
      this.markOwned(target);
      if (signal.aborted) throw new Error('迁移已取消');
      journal.stage = 'pending';
      atomic(this.journalFile, journal);
      this.savePointer({ schema: 1, active: source, pending: target, migrationId: journal.id });
      update({
        state: 'pending',
        currentFile: undefined,
        message:
          '复制与校验完成，重启后使用新目录。为避免分叉，重启前暂停配置和部署写入；旧目录默认保留。',
      });
    } catch (error) {
      let cleanup = '';
      if (owned)
        try {
          await this.cleanCopied(journal);
        } catch (e) {
          cleanup = '；复制残留已保留，请检查 ' + target + '：' + settingsError(e);
        }
      journal.stage = signal.aborted ? 'cancelled' : 'failed';
      journal.error = settingsError(error) + cleanup;
      atomic(this.journalFile, journal);
      update({
        state: signal.aborted ? 'cancelled' : 'failed',
        message: settingsError(error) + cleanup + '；继续使用原目录。',
      });
      throw new Error(this.progress.message);
    } finally {
      if (paused) resume();
      this.controller = undefined;
    }
    return this.progress;
  }
  private async cleanCopied(journal: Journal) {
    const target = path.resolve(journal.target),
      marker = path.join(target, markerFile);
    if (!fs.existsSync(marker)) return;
    if ((await fsp.readFile(marker, 'utf8')) !== journal.id)
      throw new Error('残留目录所有权标记不一致，未删除任何文件');
    const real = await fsp.realpath(target);
    if (
      target === path.parse(target).root ||
      real !== target ||
      inside(path.resolve(journal.source), target)
    )
      throw new Error('残留目录路径发生变化');
    for (const relative of [...journal.files].reverse()) {
      const file = path.resolve(target, relative);
      if (!inside(file, target) || file === target) throw new Error('清理范围越界');
      plainPath(file);
      if (fs.existsSync(file)) {
        if ((await fsp.lstat(file)).isSymbolicLink())
          throw new Error('复制文件被替换为链接，保留残留');
        await fsp.unlink(file);
      }
      let parent = path.dirname(file);
      while (parent !== target && inside(parent, target)) {
        try {
          await fsp.rmdir(parent);
        } catch {
          break;
        }
        parent = path.dirname(parent);
      }
    }
    for (const relative of [...(journal.directories || [])].sort((a, b) => b.length - a.length)) {
      const dir = path.resolve(target, relative);
      if (!inside(dir, target) || dir === target) throw new Error('目录清理越界');
      if (fs.existsSync(dir)) {
        if ((await fsp.lstat(dir)).isSymbolicLink() || (await fsp.realpath(dir)) !== dir)
          throw new Error('残留目录包含链接，已保留');
        await fsp.rmdir(dir);
      }
    }
    const remaining = (await fsp.readdir(target)).filter(
      (file) => ![ownerFile, markerFile].includes(file),
    );
    if (remaining.length) throw new Error('目标仍有未识别的残留，已保留目录与标记');
    const ignoreMissing = (error: unknown) => {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    };
    for (const file of [ownerFile, markerFile])
      await fsp.unlink(path.join(target, file)).catch(ignoreMissing);
    if (journal.createdTarget) await fsp.rmdir(target).catch(ignoreMissing);
  }
  /** 只有新目录已激活且旧副本未被改动时才允许清理；调用方必须再次核对完整路径。 */
  async removePrevious(confirmedPath: string) {
    if (this.controller || this.cleaningPrevious) throw new Error('正在迁移或清理旧数据副本');
    this.cleaningPrevious = true;
    try {
      return await this.cleanPrevious(confirmedPath);
    } finally {
      this.cleaningPrevious = false;
    }
  }
  private async cleanPrevious(confirmedPath: string) {
    const previous = this.pointer.previous,
      journal = this.journal();
    if (
      !previous ||
      this.switchedBackFromMigrationSource() ||
      confirmedPath !== previous ||
      !journal ||
      journal.stage !== 'active' ||
      journal.source !== previous ||
      journal.target !== this.pointer.active
    )
      throw new Error('旧目录确认或迁移记录不匹配');
    const old = path.resolve(previous),
      current = path.resolve(this.pointer.active);
    if (inside(old, current) || inside(current, old) || path.parse(old).root === old ||
        inside(path.resolve(this.journalFile), old))
      throw new Error('旧目录清理范围无效');
    checkDatabase(path.join(current, 'deploy-center.sqlite'));
    plainPath(old);
    if (!fs.existsSync(old)) {
      this.savePointer({ ...this.pointer, previous: undefined });
      return true;
    }
    if ((await fsp.realpath(old)) !== old) throw new Error('旧目录已变成链接');
    const directories = await directoryList(old, this.managedLayout);
    if (journal.directories) {
      const known = new Set(journal.directories);
      if (directories.some((dir) => !known.has(dir)))
        throw new Error('旧目录结构已改变，保留并人工检查');
    }
    if (!journal.manifest) throw new Error('缺少旧目录文件清单，请保留并人工核对');
    const entries = await inventory(old, this.managedLayout);
    const allowed = new Set(journal.manifest.map((entry) => entry.relative));
    if (entries.some((e) => !allowed.has(e.relative)))
      throw new Error('旧目录出现新增文件，请保留并人工检查');
    const present = new Set(entries.map((entry) => entry.relative));
    const files: { path: string; stat: Stats }[] = [];
    for (const entry of journal.manifest) {
      if (!present.has(entry.relative)) continue;
      const file = path.resolve(old, entry.relative);
      if (!inside(file, old) || file === old) throw new Error('旧目录清理范围无效');
      const stat = await fsp.lstat(plainPath(file));
      if (!stat.isFile() || stat.size !== entry.size || (await digest(file)) !== entry.hash)
        throw new Error('旧目录文件已改变，未清理：' + entry.relative);
      files.push({ path: file, stat });
    }
    // 只删除经过迁移清单核对的文件。中途失败后可继续核对剩余项，未迁移的目录不递归删除。
    for (const file of files) {
      const current = await fsp.lstat(plainPath(file.path));
      if (!current.isFile() || current.dev !== file.stat.dev || current.ino !== file.stat.ino ||
          current.size !== file.stat.size || current.mtimeMs !== file.stat.mtimeMs || current.ctimeMs !== file.stat.ctimeMs)
        throw new Error('旧目录文件在清理期间发生变化，已保留：' + path.relative(old, file.path));
      await fsp.unlink(file.path);
    }
    const removeEmpty = async (directory: string) => {
      try {
        await fsp.rmdir(plainPath(directory));
        return true;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === 'ENOENT') return true;
        if (code === 'ENOTEMPTY' || code === 'EEXIST') return false;
        throw error;
      }
    };
    const presentDirectories = new Set(directories);
    for (const relative of [...(journal.directories ?? [])].sort((a, b) => b.length - a.length)) {
      if (!presentDirectories.has(relative)) continue;
      const directory = path.resolve(old, relative);
      if (directory === old || !inside(directory, old)) throw new Error('旧目录清理范围无效');
      await removeEmpty(directory);
    }
    const remaining = await fsp.readdir(old);
    if (remaining.every((name) => name === markerFile || name === ownerFile))
      for (const name of remaining) {
        const file = path.join(old, name);
        const stat = await fsp.lstat(file);
        if (!stat.isFile() || stat.size > 256) continue;
        const contents = await fsp.readFile(plainPath(file), 'utf8');
        if (name === ownerFile ? contents === ownerText : z.uuid().safeParse(contents).success)
          await fsp.unlink(file);
      }
    const removed = await removeEmpty(old);
    this.savePointer({ ...this.pointer, previous: undefined });
    return removed;
  }
}

function rebaseDatabase(file: string, source: string, target: string) {
  const sql = new Sqlite(file);
  const move = (value: string) =>
    path.isAbsolute(value) && inside(path.resolve(value), source)
      ? path.join(target, path.relative(source, path.resolve(value)))
      : value;
  const artifact = (item: any) => {
    if (item?.artifact) {
      for (const key of ['path', 'originalPath'])
        if (typeof item.artifact[key] === 'string') item.artifact[key] = move(item.artifact[key]);
    }
  };
  try {
    sql.transaction(() => {
      const config = sql.prepare('SELECT json FROM config WHERE id=1').get() as
        | { json: string }
        | undefined;
      if (config) {
        const db = JSON.parse(config.json);
        for (const s of db.services || [])
          for (const key of ['root', 'workDir', 'jarDir', 'mavenPath'])
            if (typeof s[key] === 'string') s[key] = move(s[key]);
        for (const j of db.jdks || []) j.path = move(j.path);
        for (const m of db.mavens || []) m.path = move(m.path);
        if (typeof db.defaultMaven === 'string') db.defaultMaven = move(db.defaultMaven);
        for (const s of db.servers || [])
          for (const key of ['keyPath', 'sshConfigFile'])
            if (typeof s[key] === 'string') s[key] = move(s[key]);
        for (const h of db.history || []) artifact(h);
        sql.prepare('UPDATE config SET json=? WHERE id=1').run(JSON.stringify(db));
      }
      if (
        sql
          .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='artifact_objects'")
          .get()
      ) {
        for (const row of sql.prepare('SELECT path FROM artifact_objects').all() as {
          path: string;
        }[]) {
          const moved = move(row.path);
          sql.prepare('UPDATE artifact_objects SET path=? WHERE path=?').run(moved, row.path);
          sql.prepare('UPDATE artifact_refs SET path=? WHERE path=?').run(moved, row.path);
        }
      }
      for (const row of sql.prepare('SELECT id,json FROM tasks').all() as {
        id: string;
        json: string;
      }[]) {
        const task = JSON.parse(row.json);
        artifact(task);
        sql.prepare('UPDATE tasks SET json=? WHERE id=?').run(JSON.stringify(task), row.id);
      }
      if (
        sql
          .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='release_schedules'")
          .get()
      ) {
        for (const row of sql.prepare('SELECT id,json FROM release_schedules').all() as {
          id: string;
          json: string;
        }[]) {
          const plan = JSON.parse(row.json);
          artifact(plan.task);
          sql
            .prepare('UPDATE release_schedules SET json=? WHERE id=?')
            .run(JSON.stringify(plan), row.id);
        }
      }
    })();
    sql.pragma('wal_checkpoint(TRUNCATE)');
  } finally {
    sql.close();
  }
}
