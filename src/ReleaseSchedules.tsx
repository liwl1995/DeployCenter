import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { CalendarClock, Check, CircleHelp, Clock, LoaderCircle, Pause, RotateCcw, Square, TriangleAlert, X } from 'lucide-react';
import { Button } from './design/ui/button';
import { Input } from './design/ui/input';
import { SegmentedControl, type SegmentedItem } from './design/ui/segmented-control';
import { pendingSchedule, scheduleLabels, scheduleWindow, type ReleaseSchedule, type ReleaseScheduleView,
  type ScheduleCleanupPreview, type ScheduleReadiness, type ScheduleState } from './schedules';
import { Field, FieldHelp, Modal } from './ui';
import { MoreMenu, type MenuAction } from './EntityActions';
import { fmtTime, seconds, type Service } from './model';
import { EntityIcon } from './entity-icons';
import { CompactStatus, shortReason, type CompactTone } from './compact-list';
import { HashValue } from './DeployDetails';
import { storageSize } from './DataSettings';
import { targetLabels } from './presentation';
import type { DesktopAPI } from './platform';

type ScheduleFilter = 'pending' | 'executing' | 'finished' | 'all';
export type ScheduleViewState = {
  filter: ScheduleFilter;
  expanded: Set<string>;
  openedPlan?: string;
  query?: string;
};

const scheduleFilters: SegmentedItem<ScheduleFilter>[] = [
  { value: 'pending', label: '未执行' }, { value: 'executing', label: '执行中' },
  { value: 'finished', label: '已结束' }, { value: 'all', label: '全部' },
];
const appearances = {
  preparing: ['progress', LoaderCircle], executing: ['progress', LoaderCircle],
  ready: ['neutral', CalendarClock], waiting: ['warn', Clock],
  completed: ['good', Check], failed: ['bad', X], partial: ['warn', TriangleAlert],
  unverified: ['warn', TriangleAlert], interrupted: ['warn', CircleHelp], confirmation: ['warn', CircleHelp],
  cancelled: ['neutral', Square], missed: ['warn', Clock], paused: ['neutral', Pause], superseded: ['neutral', RotateCcw],
} as const satisfies Record<ScheduleState, [CompactTone, typeof Clock]>;
const displayTime = (at: number) => fmtTime(new Date(at).toISOString());
const hours = 3600000;

function useScheduleClock(plans: ReleaseScheduleView[]) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const update = () => {
      clearTimeout(timer);
      if (document.hidden) return;
      const current = Date.now();
      setNow(current);
      const ticking = plans.filter((plan) => plan.state === 'ready' || plan.state === 'waiting');
      if (ticking.length) {
        const near = ticking.some((plan) => plan.scheduledAt <= current + 60000);
        timer = setTimeout(update, near ? 1000 : 15000);
      }
    };
    update();
    document.addEventListener('visibilitychange', update);
    return () => { clearTimeout(timer); document.removeEventListener('visibilitychange', update); };
  }, [plans]);
  return now;
}

function countdown(plan: ReleaseScheduleView, now: number) {
  if (plan.state === 'paused' && plan.scheduledAt <= now) return '原发布时间已过';
  if (plan.state === 'waiting') return '启动窗口剩余 ' + seconds(Math.ceil(Math.max(0, plan.scheduledAt + scheduleWindow - now) / 1000));
  if (plan.state !== 'ready' || plan.readiness) return '';
  const remaining = plan.scheduledAt - now;
  if (remaining <= 0) return '已到发布时间';
  if (remaining >= 24 * hours) return '还有 ' + Math.floor(remaining / (24 * hours)) + ' 天 ' + Math.floor(remaining % (24 * hours) / hours) + ' 小时';
  if (remaining >= hours) return '还有 ' + Math.floor(remaining / hours) + ' 小时 ' + Math.floor(remaining % hours / 60000) + ' 分钟';
  if (remaining >= 60000) return '还有 ' + Math.ceil(remaining / 60000) + ' 分钟';
  return '还有 ' + Math.ceil(remaining / 1000) + ' 秒';
}

function RetentionDialog({ api, onClose }: { api: DesktopAPI; onClose: () => void }) {
  const [days, setDays] = useState<number>();
  const [preview, setPreview] = useState<ScheduleCleanupPreview>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    let present = true;
    void api.scheduleRetention().then((value) => { if (present) setDays(value); })
      .catch((failure) => { if (present) setError(shortReason(String(failure))); });
    return () => { present = false; };
  }, [api]);
  const apply = async () => {
    if (days === undefined || busy) return;
    setBusy(true);
    setError('');
    try {
      if (!preview) setPreview(await api.previewScheduleCleanup(days));
      else {
        await api.applyScheduleCleanup(preview, true);
        onClose();
      }
    } catch (failure) {
      setPreview(undefined);
      setError(shortReason(String(failure)));
    } finally { setBusy(false); }
  };
  return <Modal title="已结束计划保留规则" onClose={onClose} closeDisabled={busy} footer={<>
    <Button variant="neutral" size="compact" disabled={busy} onClick={onClose}>取消</Button>
    <Button size="compact" busy={busy} disabled={days === undefined} onClick={() => void apply()}>
      {preview ? '确认应用' : '预览清理'}
    </Button>
  </>}>
    <div className="stack">
      <Field label="保留时间"><select value={days ?? ''} disabled={busy || days === undefined}
        onChange={(event) => { setDays(Number(event.target.value)); setPreview(undefined); }}>
        <option value="" disabled>读取中…</option>
        <option value={0}>不按时间清理</option>
        <option value={30}>保留 30 天</option><option value={90}>保留 90 天</option><option value={180}>保留 180 天</option>
      </select></Field>
      <p className="note">活动计划、待核实任务和替换关系受保护。关联的任务与日志按部署历史保留规则处理。</p>
      {preview && <p role="status">将移除 {preview.planIds.length} 个已结束计划，涉及 {preview.taskCount} 个关联任务。</p>}
      {error && <p className="warning" role="alert">{error}</p>}
    </div>
  </Modal>;
}

/** 列表展示本机就绪判断，远端条件由正式派发前的预检复查。 */
export function ReleaseSchedules({
  plans, services, busy, api, initialView, onViewChange, onOpen, onCancel, onChange, onPrepare, onPause, onCopy,
}: {
  plans: ReleaseScheduleView[];
  services: Service[];
  busy: boolean;
  api?: DesktopAPI;
  initialView?: ScheduleViewState;
  onViewChange?: (view: ScheduleViewState) => void;
  onOpen: (id: string, planId: string) => void;
  onCancel: (id: string) => void;
  onChange: (plan: ReleaseSchedule) => void;
  onPrepare: (plan: ReleaseSchedule) => void;
  onPause?: (id: string) => void;
  onCopy?: (value: string) => void;
}) {
  const initial = useRef(initialView);
  const [filter, setFilter] = useState<ScheduleFilter>(initial.current?.filter ?? 'pending');
  const [query, setQuery] = useState(initial.current?.query ?? '');
  const [expanded, setExpanded] = useState(() => initial.current?.expanded ?? new Set<string>());
  const [retention, setRetention] = useState(false);
  const [checking, setChecking] = useState<string>();
  const [checks, setChecks] = useState<Record<string, ScheduleReadiness>>({});
  const returnCard = useRef<HTMLElement>(null);
  const filterGroup = useRef<HTMLDivElement>(null);
  const jumped = useRef(false);
  const now = useScheduleClock(plans);
  const visible = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase();
    return plans.filter((plan) => {
      const pending = pendingSchedule(plan);
      if ((filter === 'pending' && !pending) || (filter === 'executing' && plan.state !== 'executing') ||
          (filter === 'finished' && (pending || plan.state === 'executing'))) return false;
      return !needle || [plan.id, plan.task.service.name, plan.task.note,
        ...plan.task.targets.flatMap(({ target, server }) => [target.name, server.name, server.host, server.alias])]
        .some((value) => value?.toLocaleLowerCase().includes(needle));
    }).sort((a, b) =>
      (filter === 'pending' ? a.scheduledAt - b.scheduledAt : b.scheduledAt - a.scheduledAt) || b.createdAt - a.createdAt);
  }, [plans, filter, query]);
  useLayoutEffect(() => { onViewChange?.({ filter, expanded, query }); }, [filter, expanded, query, onViewChange]);
  useLayoutEffect(() => {
    if (!initial.current?.openedPlan || jumped.current || !plans.length) return;
    const frame = requestAnimationFrame(() => {
      if (jumped.current) return;
      jumped.current = true;
      const trigger = returnCard.current?.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]');
      const focus = trigger ?? filterGroup.current?.querySelector<HTMLButtonElement>('[aria-pressed="true"]');
      focus?.focus({ preventScroll: true });
      focus?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      if (returnCard.current) {
        const card = returnCard.current;
        card.dataset.located = 'true';
        window.setTimeout(() => { delete card.dataset.located; }, 2300);
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [plans]);
  const check = async (plan: ReleaseScheduleView) => {
    if (!api || checking) return;
    setChecking(plan.id);
    try {
      const value = await api.checkScheduleReadiness(plan.id);
      setChecks((old) => ({ ...old, [plan.id]: value }));
    } catch (error) {
      setChecks((old) => ({ ...old, [plan.id]: { checkedAt: Date.now(), issues: [shortReason(String(error))] } }));
    } finally {
      setChecking(undefined);
    }
  };

  return <>
    <div className="schedule-filter row wrap" ref={filterGroup}>
      <SegmentedControl aria-label="发布计划状态筛选" size="sm" items={scheduleFilters} value={filter} onValueChange={setFilter} />
      <Input aria-label="搜索发布计划" placeholder="搜索发布计划" value={query} onChange={(event) => setQuery(event.target.value)} />
      {api && <Button variant="neutral" size="compact" disabled={busy} onClick={() => setRetention(true)}>保留规则</Button>}
      <FieldHelp label="发布计划" text="定时发布需保持开机、应用运行且网络畅通。任务占用或远端锁可等待最多 15 分钟。应用退出或电脑休眠错过时间后需要手动重新安排。" />
    </div>
    {!visible.length && <div className="empty service-empty">
      <CalendarClock size={25} strokeWidth={1.4} />
      <strong>{plans.length ? query.trim() ? '没有匹配的发布计划' : '当前状态下暂无发布计划' : '暂无发布计划'}</strong>
      {plans.length ? <Button variant="link" size="compact" onClick={() => { setFilter('all'); setQuery(''); }}>查看全部计划</Button>
        : <span>选择服务和目标，在部署栏打开“发布选项”并选择“定时发布”。</span>}
    </div>}
    <div className="schedule-list">
      {visible.map((plan) => {
        const service = services.find((entry) => entry.id === plan.task.service.id);
        const canPrepare = !['executing', 'preparing', 'interrupted'].includes(plan.state) &&
          !(plan.state === 'paused' && plan.replacementId);
        const inspected = checks[plan.id];
        const blocked = !!(plan.readiness || inspected?.issues.length) && ['ready', 'waiting'].includes(plan.state);
        const weakCheck = plan.state === 'ready' && plan.approval.allowWeak;
        const [tone, icon] = appearances[plan.state];
        const taskId = plan.taskId;
        const actions: MenuAction[] = [{ label: '准备日志', onClick: () => onOpen(plan.preparationId, plan.id) }];
        if (taskId) actions.push({ label: '部署任务', onClick: () => onOpen(taskId, plan.id) });
        if (api && canPrepare && pendingSchedule(plan))
          actions.push({ label: '检查发布就绪', disabled: !!checking || busy, onClick: () => void check(plan) });
        if (onPause && ['ready', 'waiting'].includes(plan.state))
          actions.push({ label: '暂停计划', onClick: () => onPause(plan.id) });
        if (canPrepare) actions.push({ label: '重新准备', disabled: busy, onClick: () => onPrepare(plan) });
        if (pendingSchedule(plan) && !plan.replacementId)
          actions.push({ label: '取消计划', destructive: true, onClick: () => onCancel(plan.id) });
        const remaining = blocked ? '' : countdown(plan, now);
        const reason = plan.readiness || (['ready', 'executing', 'completed'].includes(plan.state) ? '' : plan.reason);
        return <article className="schedule-record" data-state={plan.state} key={plan.id}
          ref={plan.id === initial.current?.openedPlan ? returnCard : undefined}>
          <span className="record-icon"><EntityIcon kind="service" icon={service ? service.icon : plan.task.service.icon} size={18} strokeWidth={1.5} /></span>
          <div className="schedule-identity">
            <h2>{plan.task.service.name}</h2>
            <p className="muted">{plan.task.targets.map(({ target }) => target.name + (target.production ? '（正式）' : '')).join('、')}</p>
          </div>
          <CompactStatus label={blocked ? '发布受阻' : weakCheck ? '就绪 · 弱校验' : scheduleLabels[plan.state]}
            tone={blocked || weakCheck ? 'warn' : tone} icon={blocked || weakCheck ? TriangleAlert : icon} />
          <div className="schedule-time">
            <time dateTime={new Date(plan.scheduledAt).toISOString()}>{displayTime(plan.scheduledAt)}</time>
            {remaining && <p className="note">{remaining}</p>}
            {plan.finishedAt && <p className="note">结束于 {displayTime(plan.finishedAt)}{plan.result && ' · ' + seconds(plan.result.elapsed)}</p>}
          </div>
          <div className="row schedule-actions">
            {canPrepare && plan.rescheduleBlock === null && <Button variant="neutral" size="compact" disabled={busy} onClick={() => onChange(plan)}>
              {plan.state === 'paused' ? '恢复' : '调整时间'}
            </Button>}
            <MoreMenu label={plan.task.service.name + '发布计划操作'} actions={actions} />
          </div>
          <div className="schedule-detail">
            {reason && <p className={tone === 'bad' || blocked ? 'warning' : 'note'}>{reason}</p>}
            {canPrepare && plan.rescheduleBlock && plan.rescheduleBlock !== reason && plan.state !== 'completed' &&
              <p className="note">{plan.rescheduleBlock}</p>}
            {plan.result && <p className="note">{plan.result.targets.map((target) => target.name + ' ' + targetLabels[target.status]).join(' · ')}</p>}
            {['failed', 'interrupted', 'confirmation'].includes(plan.state) && <Button variant="link" size="compact"
              onClick={() => onOpen(taskId || plan.preparationId, plan.id)}>{taskId ? '查看部署任务' : '查看准备日志'}</Button>}
            {checking === plan.id && <p className="note" role="status">正在检查本机执行条件…</p>}
            {inspected && <div className="schedule-readiness">
              <p role="status" className="note">检查于 {displayTime(inspected.checkedAt)} · {inspected.issues.length ? '需要处理' : '本机检查通过'}</p>
              {!!inspected.issues.length && <ul>{inspected.issues.map((issue) => <li key={issue}>{issue}</li>)}</ul>}
            </div>}
            <details open={expanded.has(plan.id)} onToggle={(event) => {
              const isOpen = event.currentTarget.open;
              setExpanded((prior) => {
                if (prior.has(plan.id) === isOpen) return prior;
                const next = new Set(prior);
                if (isOpen) next.add(plan.id); else next.delete(plan.id);
                return next;
              });
            }}>
              <summary>产物与计划详情</summary>
              <dl className="compact-facts">
                <dt>计划编号</dt><dd>{plan.id}</dd>
                <dt>最晚启动</dt><dd>{displayTime(plan.scheduledAt + scheduleWindow)}</dd>
                {plan.replacesId && <><dt>来源计划</dt><dd>{plan.replacesId}</dd></>}
                <dt>构建方式</dt><dd>{plan.task.build === 'rebuild' ? '重新构建' : '使用现有 JAR'}</dd>
                <dt>固定产物</dt><dd>{plan.task.artifact.name} · {storageSize(plan.task.artifact.size)} · {plan.artifactState || '待核实'}</dd>
                <dt>SHA-256</dt><dd>{onCopy
                  ? <HashValue label="产物哈希" value={plan.task.artifact.sha256} onCopy={onCopy} />
                  : plan.task.artifact.sha256 || '未生成'}</dd>
                <dt>失败策略</dt><dd>{plan.task.failurePolicy === 'stop' ? '停止后续目标' : '继续其他目标'}</dd>
                {!!plan.task.note && <><dt>备注</dt><dd>{plan.task.note}</dd></>}
              </dl>
            </details>
          </div>
        </article>;
      })}
    </div>
    {retention && api && <RetentionDialog api={api} onClose={() => setRetention(false)} />}
  </>;
}
