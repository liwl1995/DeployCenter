import { z } from 'zod';
import type { DockerRun } from './docker-management';

const dockerText = (message: string) => z.string().max(4096, message).refine((value) => !value.includes('\0'), message);
export const dockerName = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/, '请使用字母、数字、点、下划线或短横线，以字母或数字开头');
export const dockerReference = z.string().max(512, '镜像引用过长').regex(/^[a-zA-Z0-9][a-zA-Z0-9/_.:@-]*$/, '请选择镜像');
export const dockerResource = z.string().min(1, '请选择资源').max(4096, '资源名称过长')
  .refine((value) => !/[\0\r\n]/.test(value), '资源名称不能包含换行或空字符');
export const dockerAbsolutePath = dockerText('路径过长或包含空字符').refine((value) => value.startsWith('/') && !/[\r\n]/.test(value), '请输入以 / 开头的绝对路径');
const port = z.number().int('请输入整数端口').min(1, '请输入 1–65535 之间的端口').max(65535, '请输入 1–65535 之间的端口');
const ipv4 = z.ipv4();
const ipv6 = z.ipv6();
const envLimit = 100;
const envLimitMessage = '最多添加 100 个环境变量';
const envEntry = z.object({
  key: z.string().regex(/^[a-zA-Z_][a-zA-Z0-9_]{0,127}$/, '请以字母或下划线开头，只使用字母、数字和下划线'),
  value: dockerText('变量值过长或包含空字符').refine((value) => !/[\r\n]/.test(value), '环境变量值须为单行'),
});

export function importDockerEnvFile(bytes: ArrayBuffer, existing: DockerRun['env']): DockerRun['env'] {
  let content: string;
  try {
    content = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new Error('请选择 UTF-8 编码的环境变量文件。');
  }
  const imported: DockerRun['env'] = [];
  const names = new Set(existing.map(({ key }) => key));
  const lines = content.split(/\r?\n/);
  for (const [index, raw] of lines.entries()) {
    const line = raw.trimStart();
    if (!line || line.startsWith('#')) continue;
    const prefix = `第 ${index + 1} 行`;
    const equals = line.indexOf('=');
    if (equals < 0) throw new Error(prefix + '缺少等号，请使用 变量名=值 格式。');
    // 按 Docker 环境变量文件的规则保留等号右侧的空格和引号。
    const entry = envEntry.safeParse({ key: line.slice(0, equals), value: line.slice(equals + 1) });
    if (!entry.success) {
      const issue = entry.error.issues[0];
      throw new Error(prefix + (issue.path[0] === 'key' ? '的变量名无效。' : '：' + issue.message + '。'));
    }
    if (names.has(entry.data.key)) throw new Error(prefix + '的变量名重复。请移除文件内或表单中的同名变量后重试。');
    if (existing.length + imported.length >= envLimit) throw new Error(envLimitMessage + '，请减少变量后重试。');
    names.add(entry.data.key);
    imported.push(entry.data);
  }
  if (!imported.length) throw new Error('文件中没有可导入的环境变量。');
  return [...existing, ...imported];
}

function browserAddress(value: string) {
  if (ipv4.safeParse(value).success) return true;
  const [address, zone, extra] = value.split('%');
  return extra === undefined && (zone === undefined || /^[0-9a-zA-Z-.:]+$/.test(zone)) && ipv6.safeParse(address).success;
}

export function createDockerRunSchema(isAddress: (value: string) => boolean = browserAddress) {
  return z.object({
    name: dockerName, image: dockerReference, network: dockerResource,
    restart: z.enum(['no', 'unless-stopped', 'always', 'on-failure']),
    ports: z.array(z.object({
      address: z.string().max(50, '监听地址过长').refine((value) => value === '' || isAddress(value), '请输入有效的 IP 地址，或留空'),
      host: port, container: port, protocol: z.enum(['tcp', 'udp']),
    })).max(40, '最多添加 40 个端口映射'),
    env: z.array(envEntry).max(envLimit, envLimitMessage),
    mounts: z.array(z.object({
      type: z.enum(['bind', 'volume']), source: dockerResource, target: dockerAbsolutePath, readonly: z.boolean(),
    })).max(40, '最多添加 40 个挂载'),
    args: z.array(dockerText('单个参数过长或包含空字符')).max(40, '最多输入 40 个命令参数'),
    cpu: z.number().min(0.01, 'CPU 核数须在 0.01–1024 之间').max(1024, 'CPU 核数须在 0.01–1024 之间').optional(),
    memory: z.number().int('请输入整数内存上限').min(16, '内存上限须在 16–4194304 MiB 之间')
      .max(4194304, '内存上限须在 16–4194304 MiB 之间').optional(),
  }).superRefine((value, ctx) => {
    const unique = (group: string, field: string, values: string[], message: string) => {
      const seen = new Set<string>();
      values.forEach((key, index) => {
        if (seen.has(key)) ctx.addIssue({ code: 'custom', message, path: [group, index, field] });
        seen.add(key);
      });
    };
    unique('env', 'key', value.env.map((entry) => entry.key), '环境变量名称重复');
    unique('mounts', 'target', value.mounts.map((entry) => entry.target), '容器挂载路径重复');
    unique('ports', 'host', value.ports.map((entry) => [entry.address, entry.host, entry.protocol].join(':')), '服务器端口映射重复');
    value.mounts.forEach((item, index) => {
      if (item.type === 'bind' ? !dockerAbsolutePath.safeParse(item.source).success : !dockerName.safeParse(item.source).success) {
        ctx.addIssue({ code: 'custom', message: item.type === 'bind' ? '请输入服务器绝对路径' : '请选择有效的数据卷',
          path: ['mounts', index, 'source'] });
      }
    });
  });
}

export const dockerRunFormSchema = createDockerRunSchema();

const runFields: Record<string, string> = {
  name: '容器名称', image: '镜像', network: '网络', restart: '重启策略', ports: '端口映射', env: '环境变量', mounts: '挂载',
  address: '监听地址', host: '服务器端口', container: '容器端口', protocol: '协议', key: '变量名', value: '变量值',
  type: '来源类型', source: '挂载来源', target: '容器路径', readonly: '访问方式', args: '命令参数', cpu: 'CPU 核数', memory: '内存上限',
};

export function dockerRunFieldLabel(path: PropertyKey[]) {
  const [group, index, field] = path;
  if (typeof group !== 'string') return '容器配置';
  const label = runFields[typeof field === 'string' ? field : group] || '容器配置';
  return typeof index === 'number' ? label + '（第 ' + (index + 1) + ' 项）' : label;
}
