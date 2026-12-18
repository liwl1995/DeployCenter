import fs, { createReadStream, openAsBlob } from 'node:fs';
import { copyFile, mkdir, open, stat } from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { snapshotPath, managedPath } from './managed-path';
import { BlobReader, ZipReader, TextWriter } from '@zip.js/zip.js';
import { shellQuote, type Artifact, type Database, type Service } from '../src/model';
import { copyableBatchCommand, isWindowsBatch, powerShellLiteral, runBatch, runProcess, splitArguments, type ProcessOptions } from './process';
import type { ServiceInfo } from '../src/platform';
import type { ServicePathField, ServicePathIssue, ServicePaths, ServicePathIssues } from '../src/service-paths';

export const resolveLocal = (root: string, value: string) =>
  path.isAbsolute(value) ? path.normalize(value) : path.resolve(root, value);
export const jarPath = (s: Service) => path.join(resolveLocal(s.root, s.jarDir), s.jarName);

export async function checkServicePaths(draft: ServicePaths): Promise<ServicePathIssues> {
  const issues: ServicePathIssues = {};
  const inspect = async (absolute: string, field: ServicePathField): Promise<ServicePathIssue | undefined> => {
    const jar = field === 'jarName';
    let item;
    try { item = await stat(absolute); }
    catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      const missing = code === 'ENOENT' || code === 'ENOTDIR';
      if (missing && (jar || field === 'jarDir')) return {
        path: absolute, status: 'warning',
        message: jar ? '未找到 JAR 或尚未构建' : '未找到目录或尚未构建',
      };
      return {
        path: absolute, status: 'error',
        message: missing ? '未找到目录' : jar ? '无法访问 JAR，请检查路径和权限' : '无法访问目录，请检查路径和权限',
      };
    }
    if (jar ? !item.isFile() : !item.isDirectory()) return {
      path: absolute, status: 'error', message: jar ? '该路径不是文件' : '该路径不是目录',
    };
  };
  const root = draft.root.trim() ? path.resolve(draft.root) : '';
  issues.root = root ? await inspect(root, 'root') : { status: 'error', path: '', message: '请填写项目根目录' };
  if (!draft.workDir.trim()) issues.workDir = { status: 'error', path: '', message: '请填写构建工作目录' };
  // 相对路径依赖项目根目录，根目录错误时只反馈根因。独立的绝对路径仍可检查。
  await Promise.all((['workDir', 'jarDir'] as const).map(async (key) => {
    const value = draft[key];
    if (!value.trim() || (!path.isAbsolute(value) && (!root || issues.root))) return;
    const absolute = resolveLocal(root, value);
    issues[key] = await inspect(absolute, key);
    if (key === 'jarDir' && !issues[key] && /^[^/\\\x00-\x1f\x7f]+\.jar$/i.test(draft.jarName))
      issues.jarName = await inspect(path.join(absolute, draft.jarName), 'jarName');
  }));
  return issues;
}
export async function fileHash(file: string, signal?: AbortSignal): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file, { signal })) hash.update(chunk as Buffer);
  return hash.digest('hex');
}
export async function inspectJar(
  file: string,
  signal?: AbortSignal,
  full = true,
): Promise<Artifact> {
  const absolute = path.resolve(file);
  const item = await stat(absolute).catch(() => {
    throw new Error('JAR 文件不存在：' + absolute);
  });
  if (!item.isFile() || item.size === 0 || !/\.jar$/i.test(absolute))
    throw new Error('请选择非空的 .jar 文件：' + absolute);
  const reader = new ZipReader(new BlobReader(await openAsBlob(absolute)), {
    useWebWorkers: false,
    checkCrc32: true,
    checkOverlappingEntry: true,
  });
  let hasManifest = false,
    total = 0;
  try {
    const entries = await reader.getEntries();
    for (const entry of entries) {
      if (signal?.aborted) throw new Error('操作已取消');
      if (entry.directory) continue;
      total += entry.uncompressedSize;
      if (total > Math.max(item.size * 200, 4 * 1024 ** 3))
        throw new Error('JAR 解压体积异常，拒绝校验');
      if (entry.encrypted) throw new Error('JAR 含加密条目，不能作为 Java 运行产物');
      if (entry.filename === 'META-INF/MANIFEST.MF') {
        const text = await entry.getData!(new TextWriter(), { checkCrc32: true, signal });
        if (!/^Manifest-Version\s*:/m.test(text)) throw new Error('Manifest 缺少 Manifest-Version');
        hasManifest = true;
      } else if (full)
        await entry.getData!(new WritableStream<Uint8Array>({ write() {} }), {
          checkCrc32: true,
          signal,
        });
    }
    if (!hasManifest) throw new Error('JAR 缺少 META-INF/MANIFEST.MF');
  } catch (e) {
    throw new Error(`JAR 完整性检查失败：${e instanceof Error ? e.message : e}`);
  } finally {
    await reader.close();
  }
  const sha256 = full ? await fileHash(absolute, signal) : undefined;
  const after = await stat(absolute);
  if (after.size !== item.size || after.mtimeMs !== item.mtimeMs)
    throw new Error('校验期间 JAR 已变化，请重新选择或重新构建');
  return {
    path: absolute,
    originalPath: absolute,
    name: path.basename(absolute),
    size: item.size,
    modified: item.mtime.toISOString(),
    exists: true,
    source: 'file',
    sha256,
  };
}
/** 主页面只读元数据；完整 ZIP/CRC/哈希仍在选择与正式部署准备时校验。 */
export async function serviceInfo(service: Service, file = jarPath(service)): Promise<ServiceInfo> {
  const absolute = path.resolve(file);
  const artifact: Artifact = {
    name: path.basename(absolute),
    path: absolute,
    size: 0,
    modified: new Date(0).toISOString(),
    exists: false,
    source: 'file',
  };
  let artifactError: string | undefined;
  try {
    const item = await stat(absolute);
    if (!item.isFile()) throw new Error('配置的 JAR 路径不是普通文件');
    artifact.exists = true;
    artifact.size = item.size;
    artifact.modified = item.mtime.toISOString();
  } catch (error) {
    artifactError =
      (error as NodeJS.ErrnoException).code === 'ENOENT'
        ? 'JAR 文件不存在，请先构建或选择其他文件。'
        : '无法读取 JAR：' + String(error);
  }
  return {
    artifact,
    artifactError,
    git: await gitInfo(service.root),
    checkedAt: new Date().toISOString(),
  };
}

export type SnapshotSource = { path: string; hash: string; size: number };
export async function snapshotJar(
  file: string,
  taskId: string,
  dataDir: string,
  signal?: AbortSignal,
  sources: SnapshotSource[] = [],
): Promise<Artifact> {
  if (!/^DC-[a-zA-Z0-9-]+$/.test(taskId)) throw new Error('任务标识无效');
  // 即使复用已有快照，也先完整检查这次选定的 JAR；不降低 ZIP、CRC 和哈希要求。
  const original = await inspectJar(file, signal);
  const hash = original.sha256!;
  const dest = path.join(dataDir, 'artifacts', 'sha256', hash + '.jar');
  for (const candidate of [
    dest,
    ...sources.filter((s) => s.hash === hash && s.size === original.size).map((s) => s.path),
  ]) {
    snapshotPath(dataDir, candidate);
    if (!fs.existsSync(candidate)) continue;
    const stored = await inspectJar(candidate, signal);
    if (stored.sha256 !== hash || stored.size !== original.size)
      throw new Error('本机固定产物已损坏，请先清理后重新构建或选择 JAR');
    return { ...original, path: candidate, snapshotId: hash, snapshotRemoved: false };
  }
  snapshotPath(dataDir, dest);
  await mkdir(path.dirname(dest), { recursive: true });
  const staging = path.join(dataDir, 'tmp', taskId, 'snapshot-' + randomUUID() + '.uploading');
  managedPath(dataDir, 'tmp', staging);
  await mkdir(path.dirname(staging), { recursive: true });
  try {
    await copyFile(file, staging, fs.constants.COPYFILE_EXCL);
    const copiedHash = await fileHash(staging, signal);
    const after = await stat(file);
    if (
      copiedHash !== hash ||
      after.size !== original.size ||
      after.mtime.toISOString() !== original.modified
    )
      throw new Error('生成产物快照时源 JAR 发生变化，请重试');
    if (signal?.aborted) throw new Error('操作已取消');
    // 同卷 link 原子发布且不覆盖已存在内容；未完成的副本始终只在本任务临时目录里。
    snapshotPath(dataDir, dest);
    try {
      await fs.promises.link(staging, dest);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'EEXIST') {
        snapshotPath(dataDir, dest);
        if ((await fileHash(dest, signal)) !== hash) throw error;
      } else if (['ENOTSUP', 'EOPNOTSUPP', 'EPERM'].includes(code || '')) {
        // 一次只有一个真实部署任务；临时目录与产物目录同卷，rename 不暴露半成品。
        snapshotPath(dataDir, dest);
        await fs.promises.rename(staging, dest);
      } else throw error;
    }
    return { ...original, path: dest, snapshotId: hash, snapshotRemoved: false };
  } finally {
    try {
      managedPath(dataDir, 'tmp', staging);
      await fs.promises.unlink(staging);
    } catch {
      /* 下次清理重试。 */
    }
  }
}
const usesWindowsBash = (root: string, tool: string) =>
  process.platform === 'win32' && tool === path.join(root, 'mvnw');

/** 供日志复制，使用目标 Shell 的字面量保留实际传入的参数边界。 */
export function formatMavenCommand(root: string, tool: string, args: string[], cwd: string) {
  const argv = [...(usesWindowsBash(path.resolve(root), tool) ? ['bash.exe'] : []), tool, ...args];
  const text = process.platform === 'win32' ? '& ' + argv.map(powerShellLiteral).join(' ') : argv.map(shellQuote).join(' ');
  return { text, command: isWindowsBatch(tool) ? copyableBatchCommand(tool, args, cwd) : undefined };
}

export async function resolveBuild(
  s: Service,
  jdks: Database['jdks'],
  tempRoot: string,
  options: ProcessOptions = {},
  // 单独记录已通过的环节，避免 Wrapper 缺失时误报 JDK 或工作目录失败。
  probe?: { full: boolean; onJava: (version: string) => void; onDirectory: (cwd: string) => void },
  javaChecks?: Map<string, Promise<string>>,
) {
  const root = path.resolve(s.root),
    cwd = resolveLocal(root, s.workDir);
  const jdk = jdks.find((j) => j.name === s.jdk);
  if (!jdk) throw new Error('未配置构建 JDK：' + s.jdk);
  const java = path.join(jdk.path, 'bin', process.platform === 'win32' ? 'java.exe' : 'java');
  const env = {
    ...process.env, JAVA_HOME: path.resolve(jdk.path),
    PATH: path.join(jdk.path, 'bin') + path.delimiter + (process.env.PATH || process.env.Path || ''),
  };
  // 缓存由一轮清单预览独占。构建目录、工具路径和实际派发仍逐项检查。
  const javaKey = path.resolve(jdk.path);
  let check = javaChecks?.get(javaKey);
  if (!check) {
    check = checkJdk(jdk.path, { ...options, env }, !!probe?.full);
    javaChecks?.set(javaKey, check);
  }
  const version = await check;
  probe?.onJava(version);
  if (!(await stat(cwd).catch(() => undefined))?.isDirectory()) throw new Error('构建工作目录不存在：' + cwd);
  probe?.onDirectory(cwd);
  const cmdWrapper = path.join(root, 'mvnw.cmd'),
    shellWrapper = path.join(root, 'mvnw');
  const wrapper = fs.existsSync(cmdWrapper)
    ? cmdWrapper
    : fs.existsSync(shellWrapper)
      ? shellWrapper
      : undefined;
  if (s.tool === 'wrapper' && !wrapper)
    throw new Error('项目缺少 Maven Wrapper，禁止回退本地 Maven');
  const tool =
    s.tool === 'wrapper' || (s.tool === 'auto' && wrapper)
      ? wrapper!
      : s.mavenPath
        ? path.resolve(s.mavenPath)
        : process.platform === 'win32'
          ? 'mvn.cmd'
          : 'mvn';
  const args = splitArguments(s.args);
  if (s.profiles.trim()) args.push('-P' + s.profiles.trim());
  return {
    tool,
    args,
    cwd,
    env,
    java,
    jdkPath: jdk.path,
    run: (opts: ProcessOptions) =>
      usesWindowsBash(root, tool)
        ? runProcess('bash.exe', [tool, ...args], { ...opts, cwd, env })
        : runBatch(tool, args, tempRoot, { ...opts, cwd, env }),
  };
}
/** 只散列 Git 标出的改动，避免把源码、路径清单存入任务记录。 */
async function workspaceHash(root: string) {
  const limit = 8 * 1024 * 1024;
  const [base, changes] = await Promise.all([
    runProcess('git', ['-C', root, 'rev-parse', '--show-toplevel'], { timeout: 10000, encoding: 'utf8' }),
    runProcess('git', ['-C', root, 'status', '--porcelain=v1', '-z', '--no-renames', '-uall', '--', '.'],
      { timeout: 15000, encoding: 'utf8', maxOutput: limit }),
  ]);
  if (base.code || changes.code || changes.stdout.length >= limit)
    throw new Error('无法完整核对 Git 工作区，请检查项目后重新确认');
  const hash = createHash('sha256').update(changes.stdout);
  for (const entry of changes.stdout.split('\0')) {
    if (!entry) continue;
    const file = path.resolve(base.stdout.trimEnd(), entry.slice(3));
    const info = await fs.promises.lstat(file).catch((error) => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (!info) hash.update('missing');
    else if (info.isSymbolicLink()) hash.update(await fs.promises.readlink(file));
    else if (info.isFile()) hash.update(await fileHash(file));
    else throw new Error('无法核对包含变更子模块的工作区，请先提交或还原变更');
  }
  return hash.digest('hex');
}

export function checkBuildSource(expected: Service['git'], actual: Service['git']) {
  if (expected.branch !== actual.branch || expected.commit !== actual.commit ||
      !!expected.dirty !== !!actual.dirty || expected.workspaceHash !== actual.workspaceHash)
    throw new Error('确认后 Git 分支、提交或工作区已变化，请重新确认部署');
}

export async function gitInfo(root: string, fingerprint = false): Promise<Service['git'] & { dirty: boolean }> {
  let tracked = false;
  const query = (args: string[]) => runProcess('git', ['-C', root, ...args], { timeout: 10000 });
  try {
    const [branch, commit, time, dirty, message] = await Promise.all([
      query(['branch', '--show-current']),
      query(['rev-parse', 'HEAD']),
      query(['show', '-s', '--format=%cI', 'HEAD']),
      query(['status', '--porcelain', '--', '.']),
      query(['show', '-s', '--format=%s', 'HEAD']),
    ]);
    // 尚无首次提交的仓库也要核对未跟踪文件。
    if (commit.code && (!fingerprint || branch.code || dirty.code)) throw new Error();
    tracked = true;
    if (fingerprint && (branch.code || dirty.code)) throw new Error();
    const signature = fingerprint && dirty.stdout ? await workspaceHash(root) : undefined;
    return {
      branch: branch.stdout.trim() || '(detached)',
      commit: commit.code ? '待计算 JAR 哈希' : commit.stdout.trim(),
      time: time.stdout.trim(),
      dirty: !!dirty.stdout.trim(),
      ...(signature && { workspaceHash: signature }),
      message: message.code === 0 ? message.stdout.trim() : undefined,
    };
  } catch (error) {
    if (tracked && fingerprint)
      throw new Error('无法完整核对 Git 工作区，请检查项目后重新确认', { cause: error });
    return {
      branch: '非 Git 项目',
      commit: '待计算 JAR 哈希',
      time: new Date(0).toISOString(),
      dirty: false,
    };
  }
}
export async function detectJdks(): Promise<Database['jdks']> {
  const candidates = new Set<string>();
  if (process.env.JAVA_HOME) candidates.add(process.env.JAVA_HOME);
  const roots = [
    ...(process.env.ProgramFiles ? [path.join(process.env.ProgramFiles, 'Java'), path.join(process.env.ProgramFiles, 'Eclipse Adoptium')] : []),
    ...(process.env.USERPROFILE ? [path.join(process.env.USERPROFILE, '.jdks')] : []),
  ];
  for (const root of roots) {
    try {
      for (const item of await import('node:fs/promises').then((f) =>
        f.readdir(root, { withFileTypes: true }),
      ))
        if (item.isDirectory()) candidates.add(path.join(root, item.name));
    } catch {}
  }
  for (const bin of (process.env.PATH || process.env.Path || '').split(path.delimiter)) {
    if (path.basename(bin).toLowerCase() === 'bin' && fs.existsSync(path.join(bin, 'javac.exe'))) candidates.add(path.dirname(bin));
  }
  const result: Database['jdks'] = [];
  for (const candidate of candidates) {
    const release = await import('node:fs/promises')
      .then((f) => f.readFile(path.join(candidate, 'release'), 'utf8'))
      .catch(() => '');
    const version = release.match(/JAVA_VERSION="([^"]+)"/)?.[1];
    if (version && fs.existsSync(path.join(candidate, 'bin', 'javac.exe')))
      result.push({
        name: ['JDK', version, release.match(/IMPLEMENTOR="([^"]+)"/)?.[1]].filter(Boolean).join(' '),
        path: candidate,
      });
  }
  return result.filter(
    (x, i, all) => all.findIndex((y) => y.path.toLowerCase() === x.path.toLowerCase()) === i,
  );
}
export async function checkJdk(dir: string, options: ProcessOptions = {}, full = true) {
  if (!path.isAbsolute(dir)) throw new Error('请选择 JDK 安装目录的绝对路径');
  const binary = (name: string) => path.join(dir, 'bin', name + (process.platform === 'win32' ? '.exe' : ''));
  for (const name of ['java', 'javac']) {
    if (!(await stat(binary(name)).catch(() => undefined))?.isFile())
      throw new Error('必须选择完整 JDK（缺少 ' + name + '）：' + dir);
  }
  const run = async (name: string) => {
    const result = await runProcess(binary(name), ['-version'], { ...options, timeout: 15000 });
    if (result.code !== 0) throw new Error('JDK 不可用，' + name + ' 版本检测失败：' + (result.stderr || result.stdout));
    return result.stderr || result.stdout;
  };
  const version = await run('java');
  if (full) {
    if (!/\bversion\s+"?\d/i.test(version)) throw new Error('未识别到 Java 版本');
    if (!/javac\s+\d/i.test(await run('javac'))) throw new Error('未识别到 javac 版本');
  }
  return version;
}
export async function touchAndSync(file: string, text: string) {
  const handle = await open(file, 'w', 0o600);
  try {
    await handle.writeFile(text, 'utf8');
    await handle.sync();
  } finally {
    await handle.close();
  }
}
