import type { Health } from './model';

export type OperationHealth = {
  state: 'passed' | 'failed' | 'skipped';
  message: string;
};

export function operationHealthSkipReason(health: Health) {
  if (health.type === 'none') return '未启用健康检查';
  if (health.type !== 'http') return '未启用 HTTP 检查';
  if (!health.value.trim()) return '未配置 HTTP 地址';
}

export const operationLabels = { start: '启动', stop: '停止', restart: '重启' } as const;
export const operationError = (error: unknown) =>
  (error instanceof Error ? error.message : String(error))
    .replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/, '');
export type ServiceOperation = keyof typeof operationLabels;
export type OperationStatus = {
  state: 'running' | 'stopped' | 'matched' | 'not-found' | 'unknown';
  locked: boolean;
  checkedAt: string;
  uptime?: string;
  pid?: string;
  restarts?: number;
  health?: OperationHealth;
  message?: string;
};
export type OperationResource = 'server' | 'java';
export type ResourceUsage = { used: number; total: number };
export type ServerResources = {
  kind: 'server';
  sampledAt: number;
  cpu?: number;
  memory?: ResourceUsage;
  disk?: ResourceUsage & { mount: string };
  diskIssue?: string;
  load?: [number, number, number];
  uptime?: number;
};
export type JavaResources = {
  kind: 'java';
  sampledAt: number;
  source: 'host' | 'container';
  state: 'matched' | 'ambiguous' | 'not-found' | 'stopped';
  candidates: number[];
  pid?: number;
  uptime?: number;
  version?: string;
  cpu?: number;
  rss?: number;
  maxHeap?: number;
  ports?: string[];
  mappings?: string[];
};
export type OperationResources = ServerResources | JavaResources;
export const operationStateLabels: Record<OperationStatus['state'], string> = {
  running: '运行中', stopped: '已停止', matched: '发现匹配进程',
  'not-found': '未发现匹配进程', unknown: '状态未知',
};
export type OperationPlan = {
  token: string;
  targetId: string;
  target: string;
  service: string;
  server: string;
  address: string;
  production: boolean;
  action: ServiceOperation;
  commands: string[];
  nextRelease?: number;
};
export type OperationRecord = {
  id: string;
  targetId: string;
  target: string;
  server: string;
  scope: string;
  action: ServiceOperation;
  actor: string;
  started: number;
  elapsed?: number;
  result: 'running' | 'success' | 'unverified' | 'failed' | 'blocked' | 'unknown';
  message: string;
  logs: string;
  settled?: boolean;
};
export const operationResultLabels: Record<OperationRecord['result'], string> = {
  running: '执行中', success: '操作完成', unverified: '健康未验证',
  failed: '执行失败', blocked: '未执行', unknown: '待核实',
};
