import { settingsError } from '../src/settings-validation';
import type { Stats } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { CleanupEstimate, CleanupPlan, CleanupResult, StorageCleanupKind } from '../src/features';
import type { ImageJobs } from './images';
import { plainPath } from './managed-path';
import { fileHash } from './files';
import { windowsRoot } from './system-paths';
import { diskFs } from './disk-fs';

const fs = diskFs.promises;

export const storageCleanupKinds = ['installer-backups', 'installer-temp', 'image-packages', 'old-builds'] as const;
const installerDirectory = /^ns[a-z0-9]{4,8}\.tmp$/i;
const completedBackup = /^completed--?\d{1,10}$/;
const oldBuildVersion = /^\d+\.\d+\.\d+$/;
const staleAge = 7 * 86400000;

type Entry = { file: string; size: number; stamp: string; identity: string; directory: boolean; links: number; hash?: string };
const identityOf = (stat: Stats) => stat.dev + ':' + stat.ino;
const entryFor = (file: string, stat: Stats): Entry => ({
  file, size: stat.isDirectory() ? 0 : stat.size, directory: stat.isDirectory(),
  links: stat.nlink,
  identity: identityOf(stat),
  stamp: [stat.dev, stat.ino, stat.size, stat.mtimeMs].join(':'),
});
function releasableBytes(entries: Entry[]) {
  const counts = new Map<string, number>();
  let bytes = 0;
  for (const entry of entries) {
    if (entry.directory) continue;
    const count = (counts.get(entry.identity) ?? 0) + 1;
    if (count === entry.links) bytes += entry.size;
    if (entry.links > 1) counts.set(entry.identity, count);
  }
  return bytes;
}
const estimateFor = (entries: Entry[]): CleanupEstimate => ({
  bytes: releasableBytes(entries),
  files: entries.filter((entry) => !entry.directory).length,
  directories: entries.filter((entry) => entry.directory).length,
});
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';
const programFiles = ['YOTOO 部署中心.exe', 'YOTOO Installer UI.exe', 'Deploy Center.exe'];
const entriesIn = (directory: string) => fs.readdir(plainPath(directory), { withFileTypes: true }).catch((error) => {
  if (missing(error)) return [];
  throw error;
});

async function activeInstallerFolders(root: string) {
  const powershell = path.join(windowsRoot(), 'System32/WindowsPowerShell/v1.0/powershell.exe');
  const { stdout } = await promisify(execFile)(powershell, [
    '-NoProfile', '-NonInteractive', '-Command',
    '[Console]::OutputEncoding = [Text.Encoding]::UTF8; Get-Process | ForEach-Object { $_.Path }',
  ], { timeout: 10000, windowsHide: true });
  const folders = stdout.split(/\r?\n/).filter(Boolean).map((program) =>
    path.relative(root, program).split(path.sep)[0].toLowerCase(),
  );
  return new Set(folders.filter((folder) => installerDirectory.test(folder)));
}

/** 预览保存普通文件及目录的身份，清理时重新确认归属，只移除预览中的文件和空目录。 */
export class StorageCleanup {
  private plans = new Map<string, { kind: StorageCleanupKind; entries: Entry[]; until: number }>();
  private applying = false;

  constructor(
    private root: string,
    private images: ImageJobs,
    private blocked: () => boolean,
    private now = Date.now,
  ) {}

  busy() {
    return this.applying;
  }

  private async collect(kind: StorageCleanupKind) {
    const entries: Entry[] = [];
    const warnings: string[] = [];
    let protectedCount = 0;
    const add = async (file: string, read: () => Promise<Entry[]>) => {
      try {
        entries.push(...await read());
      } catch (error) {
        if (!missing(error)) warnings.push(path.relative(this.root, file) + '：' + String(error));
      }
    };
    const tree = async (file: string, olderThan?: number): Promise<Entry[]> => {
      const stat = await fs.lstat(plainPath(file));
      if ((!stat.isDirectory() && !stat.isFile()) || stat.isSymbolicLink())
        throw new Error('包含链接或特殊文件，整项已保留');
      if (olderThan !== undefined && Math.max(stat.mtimeMs, stat.ctimeMs) >= olderThan)
        throw new Error('最近仍有变动，已保留');
      const children: Entry[] = [];
      if (stat.isDirectory())
        for (const name of await fs.readdir(file))
          children.push(...await tree(path.join(file, name), olderThan));
      return [...children, entryFor(file, stat)];
    };

    if (kind === 'image-packages') {
      if (this.images.busy()) return { entries, warnings: ['镜像任务正在使用文件，已保留'], protectedCount: 1 };
      const jobs = await this.images.list();
      const protectedHashes = new Set(jobs.filter((job) => job.kind === 'import' &&
        (job.status === 'interrupted' || (!!job.remoteFile && !job.remoteImageId)),
      ).map((job) => job.archive?.hash).filter(Boolean));
      for (const job of jobs) {
        if (job.kind !== 'build' || job.status !== 'success' || !job.archive || job.archiveRemoved) continue;
        if (protectedHashes.has(job.archive.hash)) {
          protectedCount++;
          continue;
        }
        const file = job.archive.path;
        const archive = job.archive;
        await add(file, async () => {
          const stat = await fs.lstat(plainPath(file));
          if (!stat.isFile() || stat.size !== archive.size) throw new Error('镜像包与任务记录不一致，已保留');
          return [{ ...entryFor(file, stat), hash: archive.hash }];
        });
      }
      if (this.images.busy()) return { entries: [], warnings: ['镜像任务正在使用文件，已保留'], protectedCount: 1 };
    } else if (kind === 'old-builds') {
      const root = path.join(this.root, 'release');
      for (const version of await entriesIn(root)) {
        if (!version.isDirectory() || !oldBuildVersion.test(version.name)) {
          protectedCount++;
          continue;
        }
        const folder = path.join(root, version.name);
        const names = new Set([
          `YOTOO部署中心-${version.name}-x64-安装包.exe`,
          `YOTOO-DeployCenter-${version.name}-Windows-x64-Setup.exe`,
          `YOTOO-DeployCenter-${version.name}-source.zip`,
          `deploy-center-${version.name}-x64.nsis.7z`,
          'builder-effective-config.yaml', 'builder-debug.yml', 'latest.yml', 'SHA256SUMS',
        ]);
        for (const item of await entriesIn(folder)) {
          const file = path.join(folder, item.name);
          if (item.isDirectory() && item.name === 'win-unpacked') {
            await add(file, async () => {
              const files = await entriesIn(file);
              const resources = await entriesIn(path.join(file, 'resources'));
              if (!files.some((entry) => entry.isFile() && programFiles.includes(entry.name)) ||
                  !resources.some((entry) => entry.isFile() && entry.name === 'app.asar')) {
                protectedCount++;
                return [];
              }
              return tree(file);
            });
            continue;
          }
          if (!item.isFile() || !names.has(item.name)) {
            protectedCount++;
            continue;
          }
          await add(file, async () => {
            const stat = await fs.lstat(plainPath(file));
            if (!stat.isFile()) throw new Error('文件类型已变化，已保留');
            return [entryFor(file, stat)];
          });
        }
      }
    } else {
      const backups = kind === 'installer-backups';
      const root = path.join(this.root, backups ? 'installer-backups' : 'tmp/system');
      for (const item of await entriesIn(root)) {
        const folder = path.join(root, item.name);
        if (!item.isDirectory() || !(backups ? completedBackup : installerDirectory).test(item.name)) {
          protectedCount++;
          if (backups && completedBackup.test(item.name)) warnings.push(item.name + '：目录类型异常，已保留');
          continue;
        }
        await add(folder, async () => {
          if (!backups) {
            const unpacked = path.join(folder, '7z-out');
            const names = await entriesIn(unpacked);
            if (!names.some((name) => name.isFile() && programFiles.includes(name.name))) {
              protectedCount++;
              return [];
            }
          }
          return tree(folder, backups ? undefined : this.now() - staleAge);
        });
      }
    }
    if (kind === 'installer-temp' && process.platform === 'win32' && entries.length) {
      try {
        // 旧向导可能仍在运行。预估、预览和执行均按实际进程路径排除其目录。
        const root = path.join(this.root, 'tmp/system');
        const active = await activeInstallerFolders(root);
        const omitted = new Set<string>();
        const safe = entries.filter(({ file }) => {
          const folder = path.relative(root, file).split(path.sep)[0].toLowerCase();
          if (!active.has(folder)) return true;
          omitted.add(folder);
          return false;
        });
        return { entries: safe, warnings, protectedCount: protectedCount + omitted.size };
      } catch (error) {
        return { entries: [], warnings: [...warnings, '无法确认旧向导已退出，安装器残留已保留：' + String(error)], protectedCount };
      }
    }
    return { entries, warnings, protectedCount };
  }

  async preview(kind: StorageCleanupKind): Promise<CleanupPlan> {
    const { entries, warnings, protectedCount } = await this.collect(kind);
    const token = randomUUID();
    for (const [key, plan] of this.plans) if (plan.until < this.now()) this.plans.delete(key);
    this.plans.set(token, { kind, entries, until: this.now() + 300000 });
    return {
      token, kind, warnings, protected: protectedCount, tasks: [],
      ...estimateFor(entries),
    };
  }

  async estimates() {
    const pairs = await Promise.all(storageCleanupKinds.map(async (kind) => {
      try {
        const { entries } = await this.collect(kind);
        return [kind, estimateFor(entries)] as const;
      } catch {
        return [kind, undefined] as const;
      }
    }));
    return Object.fromEntries(pairs);
  }

  async apply(token: string, confirmed: boolean): Promise<CleanupResult | undefined> {
    const plan = this.plans.get(token);
    if (!plan) return;
    if (plan.until < this.now()) throw new Error('清理预览已过期，请重新预览');
    if (!confirmed) throw new Error('请先确认清理内容及影响');
    if (this.applying || this.blocked()) throw new Error('有任务或清理正在执行，请稍后重试');
    this.plans.delete(token);
    this.applying = true;
    try {
      const current = await this.collect(plan.kind);
      const allowed = new Map(current.entries.map((entry) => [entry.file, entry.stamp]));
      const result = { files: 0, directories: 0, bytes: 0, warnings: current.warnings,
        protected: current.protectedCount, skipped: 0, failed: 0 };
      for (const entry of plan.entries) {
        if (this.blocked()) {
          result.warnings.push('应用状态变化，剩余内容已保留');
          break;
        }
        try {
          if (allowed.get(entry.file) !== entry.stamp) throw new Error('预览后内容变化，已保留');
          const file = plainPath(entry.file);
          if (entry.hash && await fileHash(file) !== entry.hash)
            throw new Error('内容与镜像构建记录不一致，已保留');
          const stat = await fs.lstat(file);
          if (this.blocked()) throw new Error('应用状态变化，已保留');
          if (entry.directory && stat.isDirectory() && identityOf(stat) === entry.identity) {
            // 本次删除子项会改变目录时间。仅在目录仍为空时移除。
            await fs.rmdir(plainPath(file));
            result.directories++;
          } else if (stat.isFile() && entryFor(file, stat).stamp === entry.stamp) {
            await fs.unlink(plainPath(file));
            result.files++;
            if (stat.nlink === 1) result.bytes += entry.size;
          } else throw new Error('预览后内容变化，已保留');
        } catch (error) {
          if (!missing(error)) {
            if ((error as NodeJS.ErrnoException).code) result.failed++;
            result.warnings.push(path.relative(this.root, entry.file) + '：' + settingsError(error));
          }
        }
      }
      result.skipped = plan.entries.length - result.files - result.directories - result.failed;
      return result;
    } finally {
      this.applying = false;
    }
  }
}
