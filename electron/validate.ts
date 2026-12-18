import path from 'node:path';
import { z } from 'zod';
import { validDatabase, type Database, type Server } from '../src/model';
import { releaseNoteLimit, selectedOverrides } from '../src/serial-release';
import { isMavenExecutable, mavenPathKey } from '../src/maven';
import { emptyDatabase, staleLockMinutesRange } from '../src/defaults';
import type { Approval, PrepareRequest } from '../src/platform';
import { artifactPolicy } from './artifact-store';

const id = z.string().regex(/^[A-Za-z0-9_-]{1,100}$/);
const backup = z.object({
  enabled: z.boolean(),
  directory: z.string().max(2048),
  template: z.string().min(1).max(220),
  autoRollback: z.boolean(),
  keepLast: z.number().int().min(0).max(10000).optional(),
});
export const prepareSchema = z.object({
  serviceId: id,
  targetIds: z
    .array(id)
    .min(1)
    .max(100)
    .refine((a) => new Set(a).size === a.length, '部署目标重复'),
  build: z.enum(['rebuild', 'existing']),
  jarPath: z.string().max(32760).optional(),
  overrides: z.record(z.string(), backup),
  failurePolicy: z.enum(['stop', 'continue']),
  historyId: z.string().max(150).optional(),
  dryRun: z.boolean().optional(),
  retryOf: id.optional(),
  note: z.string().max(releaseNoteLimit, '备注最多 2000 个字符').optional(),
  observationOverrides: z
    .record(
      z.string(),
      z.object({ enabled: z.boolean(), duration: z.number().int().min(10).max(3600) }),
    )
    .optional(),
});
export const approvalSchema = z.object({
  productionWord: z.string().max(30),
  productionNames: z.record(z.string(), z.string().max(200)).optional(),
  allowWeak: z.boolean(),
  protectCurrent: z.boolean(),
});
export const credentialsSchema = z.record(z.string(), z.string().max(8192));
export function filterPreparedOverrides(value: unknown) {
  if (!value || typeof value !== 'object') return value;
  const request = value as PrepareRequest;
  if (!Array.isArray(request.targetIds) || !request.targetIds.every((id) => typeof id === 'string')) return value;
  return { ...request, overrides: selectedOverrides(request.targetIds, request.overrides),
    observationOverrides: request.observationOverrides && selectedOverrides(request.targetIds, request.observationOverrides) };
}
export const parsePrepare = (v: unknown): PrepareRequest => prepareSchema.parse(filterPreparedOverrides(v));
export const parseApproval = (v: unknown): Approval => approvalSchema.parse(v);
const clean = (s: string, label: string) => {
  if (/[\r\n\0]/.test(s)) throw new Error(label + '不能包含控制字符');
};
export function validateDatabase(v: unknown): Database {
  if (!validDatabase(v)) throw new Error('配置版本、字段或引用关系无效');
  if (v.settings.artifactPolicy) artifactPolicy(v.settings.artifactPolicy);
  const mavenPaths = new Set<string>();
  for (const maven of v.mavens ?? []) {
    const key = mavenPathKey(maven.path);
    if (!maven.name.trim() || !isMavenExecutable(maven.path) || mavenPaths.has(key))
      throw new Error('Maven 名称、可执行文件路径无效或路径重复');
    mavenPaths.add(key);
  }
  for (const s of v.services) {
    id.parse(s.id);
    if (!s.name.trim()) throw new Error('服务名称不能为空');
    for (const p of [s.root, s.workDir, s.jarDir, s.jarName, s.mavenPath]) clean(p, '本地路径');
    if (!path.isAbsolute(s.root)) throw new Error('项目根目录必须是本机绝对路径');
    if (!/^[^/\\\0\r\n]+\.jar$/i.test(s.jarName)) throw new Error('本地 JAR 文件名无效');
    if (
      s.buildTimeout !== undefined &&
      (!Number.isInteger(s.buildTimeout) || s.buildTimeout < 30 || s.buildTimeout > 86400)
    )
      throw new Error('构建超时应为 30–86400 秒');
    if (s.args.length > 32760) throw new Error('构建参数过长');
  }
  for (const s of v.servers) {
    id.parse(s.id);
    clean(s.alias, 'SSH 别名');
    clean(s.host, '主机');
    clean(s.user, '用户名');
    if (
      s.auth === 'alias'
        ? !s.alias || s.alias.startsWith('-') || /\s/.test(s.alias)
        : !s.host || !s.user || /\s/.test(s.host) || /\s/.test(s.user)
    )
      throw new Error('服务器地址、用户名或 SSH 别名无效');
  }
  for (const t of v.targets) {
    id.parse(t.id);
    if (!t.directory.startsWith('/') || t.directory === '/')
      throw new Error('远程目录必须是非根目录的绝对路径');
    clean(t.directory, '远程目录');
    clean(t.fileName, '远程文件名');
    clean(t.container, '容器名');
    clean(t.containerJar, '容器内路径');
    if (!/^[^/\\\0\r\n]+\.jar$/i.test(t.fileName)) throw new Error('远程 JAR 文件名无效');
    if (
      t.mode === 'docker'
        ? !t.container || t.container.startsWith('-') || !t.containerJar.startsWith('/')
        : !t.start.trim() && !t.restart.trim()
    )
      throw new Error('请配置容器和容器内路径，或 JAR 启动命令');
    if (t.health.type === 'http' && !/^https?:\/\//i.test(t.health.value))
      throw new Error('HTTP 检查地址必须以 http:// 或 https:// 开头');
    if (t.health.type === 'tcp' && !/^(?:\[[^\]]+\]|[^:]+):\d+$/.test(t.health.value))
      throw new Error('TCP 检查地址须为 host:port');
    if (
      t.commandTimeout !== undefined &&
      (!Number.isInteger(t.commandTimeout) || t.commandTimeout < 5 || t.commandTimeout > 3600)
    )
      throw new Error('远程命令超时应为 5–3600 秒');
    if (
      t.stabilitySeconds !== undefined &&
      (!Number.isInteger(t.stabilitySeconds) || t.stabilitySeconds < 1 || t.stabilitySeconds > 300)
    )
      throw new Error('容器稳定性观察应为 1–300 秒');
    if (t.health.location !== undefined) z.enum(['local', 'remote']).parse(t.health.location);
    for (const k of ['timeout', 'retries', 'interval'] as const)
      if (t.health[k] > (k === 'retries' ? 100 : 3600) || !Number.isInteger(t.health[k]))
        throw new Error('健康检查次数或时间超出范围');
    if (t.health.startDelay !== undefined)
      z.number().int().min(0).max(3600).parse(t.health.startDelay);
    if (t.health.maxWait !== undefined) z.number().int().min(1).max(3600).parse(t.health.maxWait);
    if (t.appLogPath) {
      clean(t.appLogPath, '应用日志路径');
      if (!t.appLogPath.startsWith('/')) throw new Error('应用日志路径必须是远端绝对路径');
    }
    if (t.observation?.enabled && t.mode === 'jar' && !t.appLogPath)
      throw new Error('启用日志观察前，请填写应用日志绝对路径');
    validateBackup(t.backup);
  }
  if (v.settings.historyDays !== undefined)
    z.number().int().min(0).max(3650).parse(v.settings.historyDays);
  if (v.settings.staleLockMinutes !== undefined)
    z.number().int().min(staleLockMinutesRange.min).max(staleLockMinutesRange.max)
      .parse(v.settings.staleLockMinutes);
  return v;
}
export function validateBackup(value: unknown) {
  const b = backup.parse(value);
  clean(b.directory, '备份目录');
  clean(b.template, '备份文件名');
  if (
    /[\/\\]/.test(b.template) ||
    /\{(?!name\}|jarName\}|yyyyMMdd-HHmmss\}|task\})[^}]*\}/.test(b.template)
  )
    throw new Error('备份模板含未知变量或路径分隔符');
  return b;
}

/** 未保存表单只能临时连接，按同一服务器校验规则检查并移除额外字段。 */
export function parseServer(value: unknown): Server {
  const server = z
    .object({
      id,
      name: z.string().min(1).max(200),
      host: z.string().max(2048),
      port: z.number().int().min(1).max(65535),
      user: z.string().max(200),
      auth: z.enum(['alias', 'password', 'key']),
      alias: z.string().max(200),
      keyPath: z.string().max(32760),
      note: z.string().max(2000),
      credentialMode: z.enum(['ask', 'windows']),
      sshConfigFile: z.string().max(32760).optional(),
    })
    .safeParse(value);
  if (!server.success)
    throw new Error('请填写完整服务器名称、认证方式和有效的连接字段（SSH 端口 1–65535）');
  const parsed = server.data;
  validateDatabase({ ...emptyDatabase(), servers: [parsed] });
  for (const value of [parsed.keyPath, parsed.sshConfigFile || '']) clean(value, 'SSH 文件路径');
  return parsed;
}
