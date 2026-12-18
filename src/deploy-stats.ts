import { withinDateRange, type DateRange } from './date-range';
import { fmtTime, type History } from './model';
import type { TaskSummary } from './platform';
import { deploymentStage, deploymentStages } from './step-names';

export type HistoryScope = {
  service: string;
  server: string;
  environment: string;
  date: DateRange;
};

export function matchesHistoryTarget(serverId: string, name: string, scope: HistoryScope) {
  return (
    (scope.server === 'all' || serverId === scope.server) &&
    (scope.environment === 'all' || name === scope.environment)
  );
}

export function matchesHistoryScope(serviceId: string, started: string, scope: HistoryScope) {
  return (
    (scope.service === 'all' || serviceId === scope.service) &&
    withinDateRange(fmtTime(started).slice(0, 10), scope.date)
  );
}

type Counts = {
  success: number;
  unverified: number;
  failed: number;
  rollback: number;
  durationSum: number;
  durationCount: number;
  longest: number | null;
};
const emptyCounts = (): Counts => ({
  success: 0,
  unverified: 0,
  failed: 0,
  rollback: 0,
  durationSum: 0,
  durationCount: 0,
  longest: null,
});
function summarize(counts: Counts) {
  const total = counts.success + counts.unverified + counts.failed;
  return {
    total,
    success: counts.success,
    unverified: counts.unverified,
    failed: counts.failed,
    rate: total ? ((counts.success + counts.unverified) / total) * 100 : null,
    rollback: counts.rollback,
    average: counts.durationCount ? counts.durationSum / counts.durationCount : null,
    longest: counts.longest,
  };
}
type Measured = 'success' | 'unverified' | 'failed';
function add(counts: Counts, status: Measured, elapsed: number) {
  counts[status]++;
  if (Number.isFinite(elapsed) && elapsed >= 0) {
    counts.durationSum += elapsed;
    counts.durationCount++;
    counts.longest = Math.max(counts.longest ?? 0, elapsed);
  }
}

const failureGroups = [
  [/健康检查|HTTP GET 返回|HTTP\s+[45]\d\d/i, '健康检查未通过'],
  [/权限不足|权限不够|无写入权限|无法写入|permission denied|部署目录.*权限/i, '目录或权限错误'],
  [/SSH|连接.*失败|connection (?:timed out|refused)|ETIMEDOUT|ECONNREFUSED/i, '服务器连接失败'],
  [/启动失败|启动服务|服务未启动|未能启动|容器重启/, '服务启动失败'],
] as const;

function failureReason(record: History) {
  const failedStep = record.steps.find((step) => step.status === 'failed');
  const raw = record.error?.trim() || failedStep?.label || '';
  if (!raw) return '未记录原因';
  const group = failureGroups.find(([pattern]) => pattern.test(raw));
  if (group) return group[1];
  // 失败原因以错误首行为准，后续堆栈留在原记录中。
  return raw.split(/\r?\n/)[0];
}

const day = 86_400_000;
export const statsDayNumber = (date: string) => Date.parse(date + 'T00:00:00Z') / day;
export const statsDateKey = (number: number) => new Date(number * day).toISOString().slice(0, 10);
export const maxCalendarDays = 366;

const durationGroups = [
  { label: '连接与预检', color: 'var(--direct-fill)', keys: ['connect', 'preflight', 'mount'] },
  { label: '上传与校验', color: 'var(--chart-1)', keys: ['upload', 'verify', 'permissions'] },
  { label: '备份', color: 'var(--warning)', keys: ['backup'] },
  { label: '停止服务', color: 'var(--stack-fill)', keys: ['stop'] },
  { label: '替换文件', color: 'var(--action-bg)', keys: ['replace', 'chmod'] },
  { label: '启动服务', color: 'var(--route-fill)', keys: ['start'] },
  { label: '部署后检查', color: 'var(--success)', keys: ['containerHash', 'stability', 'health'] },
] as const satisfies readonly { label: string; color: string; keys: readonly string[] }[];
const durationIndex = new Map<string, number>(
  durationGroups.flatMap(({ keys }, index) => keys.map((key) => [key, index] as const)),
);

export function statisticsFailureStage(record: History) {
  const step = record.steps.find((item) => item.status === 'failed');
  return step && durationIndex.has(step.key) ? deploymentStages[deploymentStage(step.key)] : '未记录阶段';
}

export type StatisticsSelection = { date?: string; serviceId?: string; targetId?: string; failed?: boolean;
  stage?: string; reason?: string; rollback?: boolean };
export function matchesStatisticsRecord(record: History, scope: HistoryScope, selection: StatisticsSelection) {
  const date = fmtTime(record.time).slice(0, 10);
  const rollback = record.operation === 'rollback' || record.status === 'rolledback';
  if (selection.date ? selection.date !== date : !withinDateRange(date, scope.date)) return false;
  if (scope.service !== 'all' && record.service.id !== scope.service) return false;
  if (!matchesHistoryTarget(record.server.id, record.target.name, scope)) return false;
  if (selection.serviceId && selection.serviceId !== record.service.id) return false;
  if (selection.targetId && selection.targetId !== record.target.id) return false;
  if (selection.rollback) return rollback;
  if (rollback) return false;
  if (selection.failed || selection.stage || selection.reason)
    return record.status === 'failed' && (!selection.stage || statisticsFailureStage(record) === selection.stage) &&
      (!selection.reason || failureReason(record) === selection.reason);
  return ['success', 'unverified', 'failed'].includes(record.status);
}

function stepDurations(record: History) {
  const steps = record.steps;
  const sample = durationGroups.map(() => 0);
  let measured = false;
  for (const step of steps) {
    if (step.status === 'skipped') continue;
    const index = durationIndex.get(step.key);
    const elapsed = step.elapsed;
    // 老记录缺少步骤耗时时排除整个样本，保持各分段使用同一批目标。
    if (index === undefined || step.status !== 'success' || elapsed == null ||
        !Number.isFinite(elapsed) || elapsed < 0 || (elapsed === 0 && step.startedAt == null))
      return;
    sample[index] += elapsed;
    measured = true;
  }
  if (measured) return sample;
}

export function deployStats(
  history: readonly History[],
  tasks: readonly TaskSummary[],
  scope: HistoryScope,
  calendarDate = scope.date,
) {
  const totals = emptyCounts();
  const excluded = {
    rollback: 0,
    dryRun: 0,
    interrupted: 0,
    unknown: 0,
    cancelled: 0,
    skipped: 0,
    buildFailed: 0,
  };
  const groups = new Map<string, { name: string; time: string; counts: Counts }>();
  const byDay = new Map<number, Pick<Counts, 'success' | 'unverified' | 'failed' | 'rollback'>>();
  const reasons = new Map<string, number>();
  const stages = new Map<string, number>();
  const durationTotals = durationGroups.map(() => 0);
  let durationSamples = 0;
  const taskTargets = new Set<string>();
  for (const record of history) {
    if ((scope.service !== 'all' && record.service.id !== scope.service) ||
        !matchesHistoryTarget(record.server.id, record.target.name, scope)) continue;
    const date = fmtTime(record.time).slice(0, 10);
    const inStats = withinDateRange(date, scope.date);
    const inCalendar = withinDateRange(date, calendarDate);
    if (!inStats && !inCalendar) continue;
    const key = JSON.stringify([record.taskId, record.target.id]);
    if (taskTargets.has(key)) continue;
    taskTargets.add(key);
    const rollback = record.operation === 'rollback' || record.status === 'rolledback';
    const status = record.status;
    if (!rollback && (status === 'unknown' || status === 'cancelled' || status === 'skipped')) {
      if (inStats) excluded[status]++;
      continue;
    }
    const outcome = rollback ? 'rollback' : status;
    if (outcome !== 'rollback' && outcome !== 'success' && outcome !== 'unverified' && outcome !== 'failed') continue;
    const dayNumber = inCalendar ? statsDayNumber(date) : NaN;
    if (Number.isFinite(dayNumber)) {
      const daily = byDay.get(dayNumber) || { success: 0, unverified: 0, failed: 0, rollback: 0 };
      daily[outcome]++;
      byDay.set(dayNumber, daily);
    }
    if (!inStats) continue;
    const { id, name } = scope.service === 'all' ? record.service : record.target;
    let group = groups.get(id);
    if (!group) {
      group = { name, time: record.time, counts: emptyCounts() };
      groups.set(id, group);
    } else if (record.time > group.time) {
      group.name = name;
      group.time = record.time;
    }
    if (outcome === 'rollback') {
      excluded.rollback++;
      totals.rollback++;
      group.counts.rollback++;
      continue;
    }
    add(totals, outcome, record.elapsed);
    add(group.counts, outcome, record.elapsed);
    if (outcome === 'failed') {
      const reason = failureReason(record);
      reasons.set(reason, (reasons.get(reason) || 0) + 1);
      const stage = statisticsFailureStage(record);
      stages.set(stage, (stages.get(stage) || 0) + 1);
    } else {
      const sample = stepDurations(record);
      if (sample) {
        durationSamples++;
        sample.forEach((value, index) => durationTotals[index] += value);
      }
    }
  }
  let missingResults = 0;
  // 试运行与构建失败没有目标历史。取消、跳过和未核实的目标可能只存在于任务摘要。
  for (const task of tasks) {
    if (
      task.maintenance ||
      task.uncertain ||
      !matchesHistoryScope(task.serviceId || task.service, task.started, scope)
    )
      continue;
    const targets = (task.targets || []).filter((target) =>
      matchesHistoryTarget(target.serverId, target.name, scope),
    );
    if (!targets.length && (scope.server !== 'all' || scope.environment !== 'all')) continue;
    if (task.dryRun) {
      excluded.dryRun++;
      continue;
    }
    if (task.status === 'interrupted') excluded.interrupted++;
    if (task.buildFailed) {
      excluded.buildFailed++;
      continue;
    }
    for (const target of targets) {
      if (taskTargets.has(JSON.stringify([task.id, target.id]))) continue;
      if (['success', 'unverified', 'failed', 'rolledback'].includes(target.status)) missingResults++;
      if (task.operation !== 'deploy') continue;
      if (
        target.status === 'unknown' ||
        target.status === 'skipped' ||
        target.status === 'cancelled'
      ) {
        excluded[target.status]++;
      }
    }
  }
  return {
    ...summarize(totals),
    byDay,
    excluded,
    missingResults,
    groups: [...groups]
      .map(([id, { name, counts }]) => ({ id, name, ...summarize(counts) }))
      .sort((a, b) => b.total - a.total || a.name.localeCompare(b.name, 'zh-CN')),
    failures: [...reasons]
      .map(([reason, count]) => ({ reason, count }))
      .sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason, 'zh-CN')),
    stages: [...stages].map(([stage, count]) => ({ reason: stage, count }))
      .sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason, 'zh-CN')),
    durationSamples,
    duration: durationGroups.map(({ label, color }, index) => ({
      label, color, average: durationSamples ? durationTotals[index] / durationSamples : 0,
    })),
  };
}
