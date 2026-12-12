import type { Server } from './model';

export const dockerTabs = [
  { value: 'containers', label: '容器' },
  { value: 'images', label: '镜像' },
  { value: 'compose', label: 'Compose 项目' },
  { value: 'networks', label: '网络' },
  { value: 'volumes', label: '数据卷' },
] as const;

export type DockerTab = (typeof dockerTabs)[number]['value'];
export type DockerInventoryState =
  | { state: 'pending'; updated?: number }
  | { state: 'ready'; updated: number }
  | { state: 'error' | 'unverified'; reason: string; updated?: number };
export const imageIdValue = (value: string) => value.replace(/^sha256:/, '');
export const dockerImageIdPattern = /^sha256:[a-f0-9]{64}$/;
export const dockerDefaultPortBinding = '监听地址留空时使用 Docker 默认绑定，通常会将端口开放到服务器的所有网络接口。';
export const dockerContainerStateLabel = (state?: string) => ({
  running: '运行中', exited: '已停止', created: '未启动', paused: '已暂停', restarting: '重启中',
  dead: '异常退出', removing: '移除中',
} as Record<string, string>)[state || ''] || '未知';

export type DockerRow = {
  id: string;
  name: string;
  subtitle?: string;
  state: string;
  tone?: 'good' | 'warn' | 'bad';
  facts: [string, string][];
  ports?: string[];
  mounts?: { source: string; destination: string; type: string; readonly: boolean }[];
  lists?: { label: string; values: string[] }[];
  columns: [string, string];
  protected?: string;
  removable?: boolean;
  imageTagCount?: number;
  members?: string[];
  composeVolume?: { project: string; backupBlock?: string };
  containerCounts?: { running: number; total: number };
  project?: string;
  service?: string;
  running?: boolean;
  health?: string;
  startedAt?: string;
  exitCode?: number;
  createdAt?: string;
  configFiles?: string[];
};
export type DockerSnapshot = {
  engine: string;
  compose: string;
  production: boolean;
  registrationWarning?: string;
  registrationCanRestore?: boolean;
  registrationRebind?: { revision: string; projects: { name: string; files: string[] }[] };
  registrationRebindWarning?: string;
  inventory?: Partial<Record<DockerTab, DockerInventoryState>>;
  resources: Record<DockerTab, DockerRow[]>;
};

export type DockerRun = {
  name: string;
  image: string;
  network: string;
  restart: 'no' | 'unless-stopped' | 'always' | 'on-failure';
  ports: { address: string; host: number; container: number; protocol: 'tcp' | 'udp' }[];
  env: { key: string; value: string }[];
  mounts: { type: 'bind' | 'volume'; source: string; target: string; readonly: boolean }[];
  args: string[];
  cpu?: number;
  memory?: number;
};

export type DockerWrite =
  | { kind: 'run'; config: DockerRun }
  | { kind: 'container'; id: string; action: 'start' | 'stop' | 'restart' | 'pause' | 'unpause' | 'rm' | 'rename'; name?: string; project?: string }
  | { kind: 'image-pull'; name: string; platform: string }
  | { kind: 'image'; id: string; action: 'rm' | 'untag' | 'tag' | 'push' | 'save'; name?: string; imageId?: string }
  | { kind: 'compose-register'; name: string; directory: string; yaml?: string }
  | { kind: 'compose-rebind'; revision: string }
  | { kind: 'compose'; id: string; action: 'save' | 'pull' | 'up' | 'start' | 'stop' | 'restart' | 'rm'; yaml?: string; revision?: string }
  | { kind: 'network-create'; name: string; subnet?: string }
  | { kind: 'network'; id: string; action: 'rm' | 'connect' | 'disconnect'; container?: string }
  | { kind: 'volume-create'; name: string }
  | { kind: 'volume'; id: string; action: 'rm' | 'backup' | 'restore' | 'backup-compose' | 'restore-copy'; name?: string }
  | { kind: 'cleanup'; entries: { tab: 'containers' | 'images' | 'networks'; id: string }[] };

export const dockerLogWindows = ['15m', '1h', '24h'] as const;
export const dockerLogLineLimit = 300;
export type DockerLogWindow = (typeof dockerLogWindows)[number];
export type DockerLogRange = { from: string; to: string };
export type DockerLogRead = { kind: 'logs'; id: string; since?: DockerLogWindow; range?: DockerLogRange; viewId?: string };

export function dockerLogServerKey(server: Server) {
  return JSON.stringify([server.id, server.auth, server.host, server.port, server.user, server.alias,
    server.keyPath, server.sshConfigFile, server.credentialMode]);
}

export type DockerRead =
  | { kind: 'list'; requestId?: string; priority?: DockerTab; tabs?: DockerTab[] }
  | { kind: 'storage' }
  | { kind: 'monitor' }
  | DockerLogRead
  | { kind: 'stats' | 'top'; id: string }
  | { kind: 'compose-services'; id: string }
  | { kind: 'compose-file'; id: string; index: number; file: string }
  | { kind: 'compose-config' | 'compose-check'; id: string; yaml?: string };

export type DockerReadResult =
  | { kind: 'list'; snapshot: DockerSnapshot; credentialSaved?: boolean }
  | { kind: 'text'; text: string; limited?: boolean }
  | { kind: 'storage'; rows: DockerStorageRow[] }
  | ({ kind: 'monitor' } & DockerResourceSample)
  | { kind: 'services'; names: string[] }
  | { kind: 'config'; yaml: string; revision: string };

export type DockerStorageRow = { name: string; total: string; active: string; size: string; reclaimable: string };

export type DockerContainerSample = {
  id: string;
  name: string;
  image?: string;
  state?: string;
  cpu?: number;
  memory?: { used: number; total: number };
  network?: { received: number; sent: number };
};
export type DockerResourceSample = { sampledAt: number; rows: DockerContainerSample[]; listCurrent: boolean };

export type DockerVolumeTransfer = { kind: 'backup' | 'restore'; bytes: number; total?: number; awaitingConfirmation?: boolean };

export type DockerJob = {
  id: string;
  server: string;
  serverId?: string;
  refreshTabs?: DockerTab[];
  title: string;
  status: 'running' | 'done' | 'failed' | 'unknown' | 'cancelled';
  started: number;
  finished?: number;
  target?: string;
  lines: string[];
  /** 与日志逐行对应。旧任务缺少时间的行保留为空。 */
  lineTimes?: (number | null)[];
  canCancel: boolean;
  volumeTransfer?: DockerVolumeTransfer;
};
export const dockerJobLimit = 80;

/** 刷新受影响的资源及其引用关系。 */
export function dockerJobTabs(command: DockerWrite): DockerTab[] {
  switch (command.kind) {
    case 'image': return command.action === 'save' || command.action === 'push' ? [] : ['images'];
    case 'image-pull': return ['images'];
    case 'volume-create': return ['volumes'];
    case 'volume': return command.action === 'backup' || command.action === 'backup-compose' ? [] : ['volumes'];
    case 'network-create': return ['networks'];
    case 'network': return command.action === 'rm' ? ['networks'] : ['containers', 'networks'];
    case 'compose-rebind':
    case 'compose-register': return ['compose'];
    case 'compose':
      if (command.action === 'save') return ['compose'];
      if (command.action === 'pull') return ['images'];
      if (command.action === 'up' || command.action === 'rm') return dockerTabs.map(({ value }) => value);
      return ['containers', 'compose', 'volumes'];
    case 'container':
      if (command.action === 'rm' || command.action === 'rename') return dockerTabs.map(({ value }) => value);
      return ['containers', 'compose', 'volumes'];
    case 'run':
    case 'cleanup': return dockerTabs.map(({ value }) => value);
  }
}

/** 正式服务器及不可逆操作要求明确核对对象。 */
export function dockerConfirmation(command: DockerWrite, server: string, production: boolean) {
  if (command.kind === 'volume' && command.action === 'restore-copy') return command.name || command.id;
  if (command.kind === 'volume' && command.action === 'backup-compose') return command.id;
  if (command.kind === 'volume' && ['rm', 'restore'].includes(command.action)) return command.id;
  if (command.kind === 'compose' && command.action === 'rm') return command.id;
  if (production || command.kind === 'cleanup' || command.kind === 'compose-rebind') return server;
  return '';
}
