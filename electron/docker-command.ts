import { isIP } from 'node:net';
import { z } from 'zod';
import { shellQuote as quote } from '../src/model';
import { dockerImageIdPattern, dockerLogWindows, dockerTabs, type DockerRun } from '../src/docker-management';
import { createDockerRunSchema, dockerAbsolutePath as absolute, dockerName as name, dockerReference as reference, dockerResource as resource } from '../src/docker-run-validation';
import type { Transport } from './ssh';
import { dockerFailureReason } from './docker-output';

const project = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,62}$/, 'Compose 项目名格式不正确');
const yaml = z.string().min(1).max(256 * 1024).refine((value) => !value.includes('\0'));
const platform = z.enum(['', 'linux/amd64', 'linux/arm64']);
const containerId = z.string().regex(/^[a-f0-9]{64}$/, '容器标识无效');
const run = createDockerRunSchema((value) => isIP(value) !== 0);
const logTime = z.iso.datetime({ precision: 3 });
const logRange = z.object({ from: logTime, to: logTime })
  .refine(({ from, to }) => Date.parse(from) < Date.parse(to), '开始时间须早于结束时间');
const inventoryTab = z.enum(dockerTabs.map(({ value }) => value));

export const dockerReadSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('list'), requestId: z.uuid().optional(), priority: inventoryTab.optional(),
    tabs: z.array(inventoryTab).min(1).max(dockerTabs.length).optional() }),
  z.object({ kind: z.literal('storage') }),
  z.object({ kind: z.literal('monitor') }),
  z.object({ kind: z.literal('logs'), id: containerId, since: z.enum(dockerLogWindows).optional(), range: logRange.optional(), viewId: z.uuid().optional() })
    .refine(({ since, range }) => !since || !range, '请选择一种日志时间范围'),
  ...(['stats', 'top'] as const).map((kind) => z.object({ kind: z.literal(kind), id: containerId })),
  z.object({ kind: z.literal('compose-config'), id: project }),
  z.object({ kind: z.literal('compose-file'), id: project, index: z.number().int().min(0), file: absolute }),
  z.object({ kind: z.literal('compose-check'), id: project, yaml: yaml.optional() }),
  z.object({ kind: z.literal('compose-services'), id: project }),
]);

export const dockerWriteSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('run'), config: run }),
  z.object({ kind: z.literal('container'), id: containerId,
    action: z.enum(['start', 'stop', 'restart', 'pause', 'unpause', 'rm', 'rename']), name: name.optional(), project: project.optional() }),
  z.object({ kind: z.literal('image-pull'), name: reference, platform }),
  z.object({ kind: z.literal('image'), id: reference, action: z.enum(['rm', 'untag', 'tag', 'push', 'save']),
    name: reference.optional(), imageId: z.string().regex(dockerImageIdPattern).optional() })
    .refine(({ action, imageId }) => (action !== 'rm' && action !== 'untag') || !!imageId, '请刷新镜像列表后重新核对镜像。'),
  z.object({ kind: z.literal('compose-register'), name: project, directory: absolute, yaml: yaml.optional() }),
  z.object({ kind: z.literal('compose-rebind'), revision: z.string().regex(/^[a-f0-9]{64}$/) }),
  z.object({ kind: z.literal('compose'), id: project, action: z.enum(['save', 'pull', 'up', 'start', 'stop', 'restart', 'rm']),
    yaml: yaml.optional(), revision: z.string().regex(/^[a-f0-9]{64}$/).optional() }),
  z.object({ kind: z.literal('network-create'), name, subnet: z.string().max(64).refine((value) => {
    const [ip, bits, extra] = value.split('/');
    const version = isIP(ip);
    return !!version && extra === undefined && /^\d+$/.test(bits || '') && Number(bits) <= (version === 4 ? 32 : 128);
  }, '子网须为 CIDR 格式').optional() }),
  z.object({ kind: z.literal('network'), id: resource, action: z.enum(['rm', 'connect', 'disconnect']), container: containerId.optional() }),
  z.object({ kind: z.literal('volume-create'), name }),
  z.object({ kind: z.literal('volume'), id: name, action: z.enum(['rm', 'backup', 'restore', 'backup-compose', 'restore-copy']),
    name: name.optional() }).refine(({ action, id, name }) => action !== 'restore-copy' || (!!name && name !== id), '请输入不同于原卷的新数据卷名称。'),
  z.object({ kind: z.literal('cleanup'), entries: z.array(z.object({ tab: z.enum(['containers', 'images', 'networks']), id: resource })).min(1).max(100) }),
]);

export const dockerCommand = (args: string[]) => 'docker ' + args.map(quote).join(' ');
export class DockerConnectionError extends Error {}

export async function dockerExec(
  transport: Pick<Transport, 'exec'>,
  args: string[],
  { input, timeout = 30000, message = 'Docker 操作失败，请核对资源状态和服务器权限', mergeStderr = false }:
    { input?: string; timeout?: number; message?: string; mergeStderr?: boolean } = {},
) {
  const { code, stdout, stderr } = await transport.exec(dockerCommand(args) + (mergeStderr ? ' 2>&1' : ''), {
    input, timeout, maxOutput: 8 * 1024 * 1024,
  });
  if (code < 0 || code === 255) throw new DockerConnectionError(message + '。远端连接中断或命令超时');
  if (code !== 0) {
    const reason = dockerFailureReason(stderr) || dockerFailureReason(stdout);
    throw new Error(reason ? message + '。' + reason : message);
  }
  return { stdout, stderr };
}

export function dockerRunArgs(config: DockerRun, imageId: string) {
  const args = ['container', 'run', '--detach', '--pull=never',
    '--name', config.name, '--network', config.network, '--restart', config.restart];
  for (const entry of config.ports) {
    const address = isIP(entry.address) === 6 ? '[' + entry.address + ']' : entry.address;
    args.push('--publish', (address ? address + ':' : '') + entry.host + ':' + entry.container + '/' + entry.protocol);
  }
  for (const entry of config.mounts) {
    // Docker 的 --mount 使用 CSV 字段，完整引用每个字段可保留路径中的逗号及引号。
    const values = ['type=' + entry.type, 'source=' + entry.source, 'target=' + entry.target];
    if (entry.readonly) values.push('readonly');
    args.push('--mount', values.map((value) => /[",]/.test(value) ? '"' + value.replace(/"/g, '""') + '"' : value).join(','));
  }
  if (config.cpu) args.push('--cpus', String(config.cpu));
  if (config.memory) args.push('--memory', config.memory + 'm');
  // 环境变量从 stdin 传入临时文件，避免值出现在 SSH 命令行。
  if (config.env.length) args.push('--env-file', '/dev/stdin');
  return [...args, '--', imageId, ...config.args];
}
