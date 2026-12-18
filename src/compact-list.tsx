import { Check, CircleHelp, LoaderCircle, RotateCcw, Square, TriangleAlert, X, type LucideIcon } from 'lucide-react';
import type { TaskSummary } from './platform';
import { fmtTime } from './model';
import { taskResult } from './presentation';

export type CompactTone = 'good' | 'warn' | 'bad' | 'progress' | 'neutral';
export function CompactStatus({ label, tone, detail, icon: Icon }: { label: string; tone: CompactTone; detail?: string; icon?: LucideIcon }) {
  return (
    <span className={'compact-status ' + tone} title={detail || label}>
      <>{Icon ? <Icon size={13} className={tone === 'progress' ? 'spin' : undefined} aria-hidden="true" /> : <i aria-hidden="true" />}</>
      <span>{label}</span>
    </span>
  );
}
/** 任务成功不等于健康已确认，紧凑摘要仍保留这个区别。 */
export function historyState(row: TaskSummary): { label: string; tone: CompactTone; icon: LucideIcon } {
  const label = row.buildFailed ? '构建失败' : taskResult(row);
  if (row.uncertain || row.status === 'interrupted') return { label, tone: 'warn', icon: CircleHelp };
  if (row.status === 'running' || row.status === 'cancelling') return { label, tone: 'progress', icon: LoaderCircle };
  if (row.status === 'cancelled') return { label, tone: 'neutral', icon: Square };
  if (row.status === 'failed' || row.buildFailed) {
    if (row.targets?.some((target) => target.status === 'rolledback'))
      return { label: '失败 · 已回滚', tone: 'bad', icon: RotateCcw };
    return { label, tone: 'bad', icon: X };
  }
  if (row.status === 'partial') return { label, tone: 'warn', icon: TriangleAlert };
  if (row.status === 'success' && !row.dryRun && row.targets?.some((target) => target.status === 'unverified'))
    return { label: '健康未验证', tone: 'warn', icon: TriangleAlert };
  return { label, tone: 'good', icon: row.operation === 'rollback' ? RotateCcw : Check };
}
export function historyDay(value: string, now = new Date()) {
  if (!Number.isFinite(Date.parse(value))) return { key: 'unknown', label: '时间未记录' };
  const key = fmtTime(value).slice(0, 10);
  const today = fmtTime(now.toISOString()).slice(0, 10);
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const previous = fmtTime(yesterday.toISOString()).slice(0, 10);
  return { key, label: (key === today ? '今天 · ' : key === previous ? '昨天 · ' : '') + key };
}
/** 只提取检测输出里的实际版本；无法识别时保留完整输出供展开查看。 */
export function compactVersion(output: string | undefined, kind: 'jdk' | 'maven') {
  const text = (output || '').replace(/\x1b\[[0-9;]*m/g, '');
  const match =
    kind === 'jdk'
      ? /(?:openjdk|java|javac)(?:\s+version)?\s+"?([0-9][\w.+-]*)/i.exec(text)
      : /Apache Maven\s+([0-9][\w.+-]*)/i.exec(text);
  return match ? (kind === 'jdk' ? 'Java ' : 'Maven ') + match[1] : '版本未识别';
}
export function shortReason(value?: string) {
  return (value || '请展开查看检测详情')
    .replace(/^Error:\s*/i, '')
    .replace(/^Error invoking remote method ['"][^'"]+['"]:\s*/i, '')
    .replace(/^Error:\s*/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}
