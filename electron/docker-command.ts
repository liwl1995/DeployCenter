import { isIP } from 'node:net';
import { z } from 'zod';
import { shellQuote as quote } from '../src/model';
import type { DockerRun } from '../src/docker-management';
import type { Transport } from './ssh';
import { dockerFailureReason } from './docker-output';

const string = z.string().max(4096).refine((value) => !value.includes('\0'));
const name = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/, '名称格式不正确');
const project = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,62}$/, 'Compose 项目名格式不正确');
const reference = z.string().max(512).regex(/^[a-zA-Z0-9][a-zA-Z0-9/_.:@-]*$/, '镜像引用格式不正确');
const resource = z.string().min(1).max(4096).refine((value) => !/[\0\r\n]/.test(value));
const absolute = string.refine((value) => value.startsWith('/') && !/[\r\n]/.test(value), '请输入服务器绝对路径');
const yaml = z.string().min(1).max(256 * 1024).refine((value) => !value.includes('\0'));
const port = z.number().int().min(1).max(65535);
const platform = z.enum(['', 'linux/amd64', 'linux/arm64']);
const containerId = z.string().regex(/^[a-f0-9]{64}$/, '容器标识无效');
const run = z.object({
  name, image: reference, network: resource,
  restart: z.enum(['no', 'unless-stopped', 'always', 'on-failure']),
  ports: z.array(z.object({
    address: z.string().max(50).refine((value) => value === '' || !!isIP(value), '监听地址必须是 IP 地址'),
    host: port, container: port, protocol: z.enum(['tcp', 'udp']),
  })).max(40),
  env: z.array(z.object({
    key: z.string().regex(/^[a-zA-Z_][a-zA-Z0-9_]{0,127}$/),
    value: string.refine((value) => !/[\r\n]/.test(value), '环境变量值须为单行'),
  })).max(100),
  mounts: z.array(z.object({
    type: z.enum(['bind', 'volume']), source: resource, target: absolute, readonly: z.boolean(),
  })).max(40),
  args: z.array(string).max(40),
  cpu: z.number().min(0.01).max(1024).optional(),
  memory: z.number().int().min(16).max(4194304).optional(),
}).superRefine((value, ctx) => {
  const unique = (values: string[], message: string) => {
    if (new Set(values).size !== values.length) ctx.addIssue({ code: 'custom', message });
  };
  unique(value.env.map((entry) => entry.key), '环境变量名称重复');
  unique(value.mounts.map((entry) => entry.target), '容器挂载路径重复');
  unique(value.ports.map((entry) => [entry.address, entry.host, entry.protocol].join(':')), '服务器端口映射重复');
  for (const item of value.mounts) {
    if (item.type === 'bind' ? !absolute.safeParse(item.source).success : !name.safeParse(item.source).success) {
      ctx.addIssue({ code: 'custom', message: '挂载须指定服务器绝对路径或有效的数据卷名' });
    }
  }
});

export const dockerReadSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('list') }),
  z.object({ kind: z.literal('storage') }),
  ...(['logs', 'stats', 'top'] as const).map((kind) => z.object({ kind: z.literal(kind), id: containerId })),
  z.object({ kind: z.literal('compose-config'), id: project }),
  z.object({ kind: z.literal('compose-check'), id: project, yaml: yaml.optional() }),
  z.object({ kind: z.literal('compose-services'), id: project }),
]);

export const dockerWriteSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('run'), config: run }),
  z.object({ kind: z.literal('container'), id: containerId,
    action: z.enum(['start', 'stop', 'restart', 'pause', 'unpause', 'rm', 'rename']), name: name.optional(), project: project.optional() }),
  z.object({ kind: z.literal('image-pull'), name: reference, platform }),
  z.object({ kind: z.literal('image'), id: reference, action: z.enum(['rm', 'tag', 'push', 'save']), name: reference.optional() }),
  z.object({ kind: z.literal('compose-register'), name: project, directory: absolute, yaml: yaml.optional() }),
  z.object({ kind: z.literal('compose'), id: project, action: z.enum(['save', 'pull', 'up', 'start', 'stop', 'restart', 'rm']),
    yaml: yaml.optional(), revision: z.string().regex(/^[a-f0-9]{64}$/).optional() }),
  z.object({ kind: z.literal('network-create'), name, subnet: z.string().max(64).refine((value) => {
    const [ip, bits, extra] = value.split('/');
    const version = isIP(ip);
    return !!version && extra === undefined && /^\d+$/.test(bits || '') && Number(bits) <= (version === 4 ? 32 : 128);
  }, '子网须为 CIDR 格式').optional() }),
  z.object({ kind: z.literal('network'), id: resource, action: z.enum(['rm', 'connect', 'disconnect']), container: containerId.optional() }),
  z.object({ kind: z.literal('volume-create'), name }),
  z.object({ kind: z.literal('volume'), id: name, action: z.enum(['rm', 'backup', 'restore']) }),
  z.object({ kind: z.literal('cleanup'), entries: z.array(z.object({ tab: z.enum(['containers', 'images', 'networks']), id: resource })).min(1).max(100) }),
]);

export const dockerCommand = (args: string[]) => 'docker ' + args.map(quote).join(' ');

export async function dockerExec(
  transport: Transport,
  args: string[],
  { input, timeout = 30000, message = 'Docker 操作失败，请核对资源状态和服务器权限' }:
    { input?: string; timeout?: number; message?: string } = {},
) {
  const { code, stdout, stderr } = await transport.exec(dockerCommand(args), {
    input, timeout, maxOutput: 8 * 1024 * 1024,
  });
  if (code < 0 || code === 255) throw new Error(message + '。远端连接中断或命令超时');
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
