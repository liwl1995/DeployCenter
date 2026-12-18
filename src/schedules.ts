import type { Task } from './model';
import type { Approval } from './platform';

export type ScheduleState =
  | 'preparing'
  | 'ready'
  | 'waiting'
  | 'paused'
  | 'superseded'
  | 'partial'
  | 'unverified'
  | 'interrupted'
  | 'confirmation'
  | 'executing'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'missed';
/** 计划只保存确认快照及凭据引用，不保存口令。 */
export type ReleaseSchedule = {
  id: string;
  createdAt: number;
  scheduledAt: number;
  state: ScheduleState;
  reason: string;
  preparationId: string;
  replacesId?: string;
  replacementId?: string;
  finishedAt?: number;
  result?: { elapsed: number; targets: { name: string; status: Task['targets'][number]['status'] }[] };
  taskId?: string;
  nextAttemptAt?: number;
  task: Task;
  approval: Approval;
  configuration: string;
  pins: string;
};

/** 主进程提供的改期资格。null 表示可改期，未提供时列表等待资格结果。 */
export type ReleaseScheduleView = ReleaseSchedule & {
  rescheduleBlock?: string | null;
  readiness?: string | null;
  artifactState?: '可用' | '已清理或不可读' | '准备中' | '准备失败' | '未生成';
};
export type ScheduleReadiness = { checkedAt: number; issues: string[] };
export type ScheduleCleanupPreview = { days: number; planIds: string[]; taskCount: number };

export const scheduleLabels: Record<ScheduleState, string> = {
  preparing: '准备中',
  ready: '就绪',
  waiting: '等待执行',
  paused: '已暂停',
  superseded: '已替代',
  partial: '部分成功',
  unverified: '健康未验证',
  interrupted: '待核实',
  confirmation: '待重新确认',
  executing: '执行中',
  completed: '已完成',
  failed: '失败',
  cancelled: '已取消',
  missed: '已错过',
};
export const pendingSchedule = (s: ReleaseSchedule) =>
  ['preparing', 'ready', 'waiting', 'confirmation', 'paused'].includes(s.state);
export const scheduleWindow = 15 * 60 * 1000;
export const scheduleHorizon = 366 * 86400000;
export const scheduleTimeError = (value: number, now = Date.now()) =>
  !Number.isSafeInteger(value) ? '请选择发布时间' : value <= now ? '发布时间必须晚于当前时间'
    : value > now + scheduleHorizon ? '请选择未来一年内的发布时间' : '';

/** 重启核实和正常收尾使用相同的结果口径。 */
export function scheduleResult(task?: Task): Pick<ReleaseSchedule, 'state' | 'reason' | 'finishedAt' | 'result'> {
  if (!task || task.status === 'interrupted' || task.status === 'running' || task.status === 'cancelling' ||
      task.targets.some((run) => run.status === 'unknown')) {
    return { state: 'interrupted', reason: '执行结果待核实，请打开关联任务。', finishedAt: task?.endedAt };
  }
  const state = task.status === 'success'
    ? task.targets.some((run) => run.status === 'unverified') ? 'unverified' : 'completed'
    : task.status;
  return { state, reason: task.targets.find((run) => run.error)?.error?.split(/\r?\n/)[0] || scheduleLabels[state],
    finishedAt: task.endedAt ?? Date.now(),
    result: { elapsed: task.elapsed, targets: task.targets.map((run) => ({ name: run.target.name, status: run.status })) } };
}
