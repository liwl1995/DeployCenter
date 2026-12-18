import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ChartNoAxesCombined, ChevronLeft, ChevronRight } from 'lucide-react';
import { Button } from './design/ui/button';
import { HoverTip } from './design/ui/hover-tip';
import { SegmentedControl } from './design/ui/segmented-control';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from './design/ui/tooltip';
import { Card, FieldHelp } from './ui';
import { type History } from './model';
import type { TaskSummary } from './platform';
import { deployStats, maxCalendarDays, statsDateKey, statsDayNumber, type HistoryScope } from './deploy-stats';

type Stats = ReturnType<typeof deployStats>;
type HeatMetric = 'total' | 'failed';
type OpenRecords = (selection: import('./deploy-stats').StatisticsSelection) => void;
type FailureMetric = 'stage' | 'reason';
const weekdays = ['一', '二', '三', '四', '五', '六', '日'];
const dayNavigation: Record<string, number | undefined> = {
  ArrowLeft: -7, ArrowRight: 7, ArrowUp: -1, ArrowDown: 1,
};
const emptyDay = { success: 0, unverified: 0, failed: 0, rollback: 0 };
const elapsedText = (value: number | null) => {
  if (value === null) return '—';
  if (value < 60) return value.toFixed(1) + ' 秒';
  const rounded = Math.round(value);
  return Math.floor(rounded / 60) + ' 分 ' + (rounded % 60) + ' 秒';
};

function DeploymentCalendar({ stats, range, onRecords }: { stats: Stats; range: HistoryScope['date']; onRecords: OpenRecords }) {
  const [metric, setMetric] = useState<HeatMetric>('total');
  const [requestedPage, setPage] = useState(0);
  const [weeks, setWeeks] = useState(14);
  const [focusDay, setFocusDay] = useState<number>();
  const scroll = useRef<HTMLDivElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const area = scroll.current, days = grid.current;
    if (!area || !days) return;
    const measure = () => {
      const areaStyle = getComputedStyle(area), gridStyle = getComputedStyle(days);
      const width = area.clientWidth - parseFloat(areaStyle.paddingLeft) - parseFloat(areaStyle.paddingRight);
      const size = parseFloat(gridStyle.getPropertyValue('--day-size'));
      const gap = parseFloat(gridStyle.columnGap);
      setWeeks(Math.max(1, Math.floor((width + gap) / (size + gap))));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(area);
    return () => observer.disconnect();
  }, []);
  const last = statsDayNumber(range.to);
  const first = statsDayNumber(range.from);
  // 首尾两周可能不完整，预留六格可让任意起始星期都装进当前宽度。
  const daysPerPage = Math.min(maxCalendarDays, weeks * 7 - 6);
  const maxPage = Math.max(0, Math.ceil((last - first + 1) / daysPerPage) - 1);
  const page = Math.min(requestedPage, maxPage);
  const end = last - page * daysPerPage;
  const start = page ? Math.max(first, end - daysPerPage + 1) : end - daysPerPage + 1;
  const offset = ((start + 3) % 7 + 7) % 7;
  const dates = Array.from({ length: end - start + 1 }, (_, index) => start + index);
  const columns = Math.ceil((dates.length + offset) / 7);
  const tabDay = focusDay != null && focusDay >= start && focusDay <= end ? focusDay : start;
  const months = new Map<number, string>();
  for (const [index, day] of dates.entries()) {
    const date = statsDateKey(day);
    const column = Math.floor((index + offset) / 7) + 1;
    if (index === 0 || (column > 1 && date.endsWith('-01'))) months.set(column, Number(date.slice(5, 7)) + '月');
  }
  const rangeLabel = statsDateKey(start) + ' 至 ' + statsDateKey(end);

  return (
    <Card className="deploy-stats-heat" title={<>
      部署节奏 <FieldHelp label="部署节奏" text="每格一天，按任务开始日期计数。以所选结束日期为准，按窗口宽度向前展示最多约一年。概览和明细按所选日期范围计算。" />
      <span className="note deploy-stats-range-label">{rangeLabel}</span>
    </>} action={<SegmentedControl<HeatMetric> size="sm" aria-label="部署节奏指标" value={metric} onValueChange={setMetric}
      items={[{ value: 'total', label: '部署次数' }, { value: 'failed', label: '失败次数' }]} />}>
      {maxPage > 0 && <div className="row deploy-stats-heat-pager">
          <HoverTip content="上一段日期"><Button variant="ghost" size="icon-compact" aria-label="上一段日期" disabled={page >= maxPage}
            onClick={() => setPage(page + 1)}><ChevronLeft size={15} /></Button></HoverTip>
          <HoverTip content="下一段日期"><Button variant="ghost" size="icon-compact" aria-label="下一段日期" disabled={!page}
            onClick={() => setPage(page - 1)}><ChevronRight size={15} /></Button></HoverTip>
      </div>}
      <div className="deploy-stats-calendar" data-metric={metric}>
        <div className="deploy-stats-week" aria-hidden="true">
          {weekdays.map((day) => <span key={day}>周{day}</span>)}
        </div>
        <div className="deploy-stats-days-scroll" ref={scroll}>
          <div className="deploy-stats-days" ref={grid} role="group" aria-label={'每日部署，' + rangeLabel}
            style={{ gridTemplateColumns: 'repeat(' + columns + ', minmax(var(--day-size), 1fr))' }}
            onKeyDown={(event) => {
              const element = event.target;
              if (!(element instanceof HTMLButtonElement) || !element.dataset.day) return;
              const delta = dayNavigation[event.key];
              if (delta === undefined) return;
              event.preventDefault();
              const day = Number(element.dataset.day) + delta;
              event.currentTarget.querySelector<HTMLButtonElement>('[data-day="' + day + '"]')?.focus();
            }}>
            {[...months].map(([column, month]) => <span key={column} className="deploy-stats-month"
              aria-hidden="true" style={{ gridColumn: column }}>{month}</span>)}
            <TooltipProvider delayDuration={100} skipDelayDuration={100}>
              {dates.map((day, index) => {
                const date = statsDateKey(day);
                const counts = stats.byDay.get(day) ?? emptyDay;
                const total = counts.success + counts.unverified + counts.failed;
                const count = metric === 'failed' ? counts.failed : total;
                const position = index + offset;
                return <Tooltip key={day} disableHoverableContent>
                  <TooltipTrigger asChild>
                    <button type="button" className="deploy-stats-day rounded-[3px]" data-day={day}
                      data-level={Math.min(count, 4)} tabIndex={day === tabDay ? 0 : -1}
                      style={{ gridColumn: Math.floor(position / 7) + 1, gridRow: position % 7 + 2 }}
                      onFocus={() => setFocusDay(day)}
                      onClick={() => onRecords({ date, failed: metric === 'failed' })}
                      aria-label={date + ' · 部署 ' + total + ' 次 · 失败 ' + counts.failed + ' 次'} />
                  </TooltipTrigger>
                  <TooltipContent side="top" className="deploy-stats-day-tooltip">
                    <strong>{date} · 周{weekdays[position % 7]}</strong>
                    <span>部署 {total} 次</span>
                    <span>成功 {counts.success}</span>
                    <span>健康未验证 {counts.unverified}</span>
                    <span>失败 {counts.failed}</span>
                    <span>回滚 {counts.rollback}</span>
                  </TooltipContent>
                </Tooltip>;
              })}
            </TooltipProvider>
          </div>
        </div>
      </div>
    </Card>
  );
}

function DurationCard({ stats }: { stats: Stats }) {
  const total = stats.duration.reduce((sum, item) => sum + item.average, 0);
  return <Card title={<>
    耗时构成 <FieldHelp label="耗时构成" text="使用有完整步骤耗时的成功或健康未验证目标。各分段采用同一批样本，跳过的步骤计零，缺失耗时的记录不参与拆分。共享的本机构建耗时不计入。" />
  </>} action={<span className="note">步骤平均耗时</span>}>
    {!stats.durationSamples ? <p className="note">暂无可拆分耗时的已部署目标。</p> : <>
      <div className="deploy-stats-duration-total">
        <strong>{elapsedText(total)}</strong><span className="note">{stats.durationSamples} 个已部署目标</span>
      </div>
      <div className="deploy-stats-duration-bar" aria-hidden="true">
        {stats.duration.map(({ label, color, average }) => average > 0 && <span key={label}
          title={label + ' · ' + elapsedText(average)}
          style={{ flexGrow: average, background: color }} />)}
      </div>
      <dl className="deploy-stats-duration-legend">
        {stats.duration.map(({ label, color, average }) => <div key={label}>
          <dt><i style={{ background: color }} aria-hidden="true" />{label}</dt>
          <dd>{elapsedText(average)}</dd>
        </div>)}
      </dl>
    </>}
  </Card>;
}

function FailureCard({ stats, onRecords }: { stats: Stats; onRecords: OpenRecords }) {
  const [metric, setMetric] = useState<FailureMetric>('stage');
  const items = metric === 'stage' ? stats.stages : stats.failures;
  return <Card title="失败分布" action={<SegmentedControl<FailureMetric> size="sm" aria-label="失败分布口径"
    value={metric} onValueChange={setMetric} items={[{ value: 'stage', label: '按阶段' }, { value: 'reason', label: '按原因' }]} />}>
    {stats.failed ? <>
      <p className="note">共 {stats.failed} 个失败目标</p>
      <ul className="deploy-stats-failures">
        {items.map(({ reason, count }) => <li key={reason}>
          <Button variant="link" size="compact" title={reason} onClick={() => onRecords(metric === 'stage' ? { stage: reason } : { reason })}>
            <span className="compact-ellipsis">{reason}</span>
          </Button>
          <span className="deploy-stats-failure-track" aria-hidden="true"><i style={{ width: (100 * count / stats.failed) + '%' }} /></span>
          <span>{count}</span>
        </li>)}
      </ul>
    </> : <p className="note">所选范围内没有失败目标。</p>}
  </Card>;
}

const sortColumns = [
  ['name', '服务'], ['total', '目标部署数'], ['failed', '失败'], ['average', '平均耗时'], ['longest', '最长耗时'], ['rollback', '回滚'],
] as const;
type SortColumn = (typeof sortColumns)[number][0];

function StatisticsTable({ stats, byTarget, onService, onRecords }: {
  stats: Stats;
  byTarget: boolean;
  onRecords: OpenRecords;
  onService: (id: string) => void;
}) {
  const [sort, setSort] = useState<{ column: SortColumn; descending: boolean }>({ column: 'total', descending: true });
  const rows = [...stats.groups].sort((a, b) => {
    if (sort.column === 'name') return a.name.localeCompare(b.name, 'zh-CN') * (sort.descending ? -1 : 1);
    const first = a[sort.column], second = b[sort.column];
    if (first == null) return second == null ? 0 : 1;
    if (second == null) return -1;
    return (first - second) * (sort.descending ? -1 : 1);
  });
  const title = byTarget ? '按部署目标统计' : '按服务统计';
  return <Card title={title} action={!byTarget && <span className="note">点击服务查看目标统计</span>}>
    <div className="deploy-stats-table-scroll">
      <table className="compact-table deploy-stats-services" aria-label={title}>
        <thead><tr>
          {sortColumns.map(([column, label]) => <th key={column} scope="col"
            aria-sort={sort.column === column ? sort.descending ? 'descending' : 'ascending' : undefined}>
            <button type="button" onClick={() => setSort({ column, descending: sort.column === column ? !sort.descending : column !== 'name' })}>
              {column === 'name' && byTarget ? '部署目标' : label}
              {sort.column === column && <span aria-hidden="true"> {sort.descending ? '↓' : '↑'}</span>}
            </button>
          </th>)}
        </tr></thead>
        <tbody>{rows.map((row) => <tr key={row.id}>
          <th scope="row" title={row.name}>{byTarget ? row.name :
            <Button variant="link" size="compact" onClick={() => onService(row.id)}>
              <span className="compact-ellipsis">{row.name}</span>
            </Button>}</th>
          <td><Button variant="link" size="compact" onClick={() => onRecords(byTarget ? { targetId: row.id } : { serviceId: row.id })}>{row.total}</Button></td>
          <td>{row.failed}</td><td>{elapsedText(row.average)}</td><td>{elapsedText(row.longest)}</td>
          <td><Button variant="link" size="compact" onClick={() => onRecords({ ...(byTarget ? { targetId: row.id } : { serviceId: row.id }), rollback: true })}>{row.rollback}</Button></td>
        </tr>)}</tbody>
      </table>
    </div>
  </Card>;
}

export function DeployStatsView({ history, tasks, scope, onReset, onService, onRecords }: {
  history: readonly History[];
  tasks: readonly TaskSummary[];
  scope: HistoryScope;
  onReset: () => void;
  onRecords?: OpenRecords;
  onService: (id: string) => void;
}) {
  const openRecords = onRecords ?? (() => {});
  const stats = useMemo(() => {
    const earliest = statsDayNumber(scope.date.to) - maxCalendarDays + 1;
    return deployStats(history, tasks, scope, {
      from: statsDateKey(Math.min(earliest, statsDayNumber(scope.date.from))),
      to: scope.date.to,
    });
  }, [history, tasks, scope]);
  const exclusions = [
    ['试运行任务', stats.excluded.dryRun], ['中断任务', stats.excluded.interrupted], ['待核实目标', stats.excluded.unknown],
    ['已取消目标', stats.excluded.cancelled], ['已跳过目标', stats.excluded.skipped], ['构建失败任务', stats.excluded.buildFailed],
  ].filter(([, count]) => Number(count) > 0).map(([label, count]) => label + ' ' + count);
  return <div className="deploy-stats">
    <div className="deploy-stats-metrics">
      <Card title={<>目标部署数 <FieldHelp label="目标部署数" text={'按已有成功、健康未验证或失败结果的部署目标计数。回滚单独统计。' +
        (exclusions.length ? ' 其他排除项：' + exclusions.join('、') + '。' : '')} /></>}>
        <strong className="deploy-stats-value">{stats.total}</strong>
        <div className="deploy-stats-breakdown">
          <span className="deploy-stats-passed">成功 {stats.success}</span>
          <span className="deploy-stats-unverified">健康未验证 {stats.unverified}</span>
          <span className="deploy-stats-failed">失败 {stats.failed}</span>
        </div>
      </Card>
      <Card title={<>部署成功率 <FieldHelp label="部署成功率" text="成功和健康未验证目标数之和除以目标部署数。健康未验证表示已部署，尚未验证应用健康。" /></>}>
        <strong className="deploy-stats-value">{stats.rate === null ? '—' : stats.rate.toFixed(1) + '%'}</strong>
        <p className="note">含健康未验证</p>
      </Card>
      <Card title={<>平均目标耗时 <FieldHelp label="目标耗时" text="按有记录的目标耗时计算，包含失败，回滚单独计数。" /></>}>
        <strong className="deploy-stats-value">{elapsedText(stats.average)}</strong>
        <p className="note">最长 {elapsedText(stats.longest)}</p>
      </Card>
      <Card title="回滚次数">
        <Button className="deploy-stats-value" variant="link" onClick={() => openRecords({ rollback: true })}>{stats.rollback}</Button>
        <p className="note">按目标计数</p>
      </Card>
    </div>
    <p className="note">统计按仍保留的目标记录计数。
      {stats.missingResults > 0 && `有 ${stats.missingResults} 个任务目标没有对应记录（可能已清理），未计入统计。`}
    </p>
    {stats.byDay.size > 0 && <DeploymentCalendar key={scope.date.to} stats={stats} range={scope.date} onRecords={openRecords} />}
    {stats.total || stats.rollback ? <>
      <div className="deploy-stats-comparison"><DurationCard stats={stats} /><FailureCard stats={stats} onRecords={openRecords} /></div>
      <StatisticsTable stats={stats} byTarget={scope.service !== 'all'} onService={onService} onRecords={openRecords} />
    </> : <Card className="deploy-stats-empty">
      <ChartNoAxesCombined size={24} aria-hidden="true" />
      <h2>暂无可统计的部署记录</h2>
      <p className="note">可调整日期范围或服务。</p>
      <Button variant="neutral" size="compact" onClick={onReset}>重置筛选</Button>
    </Card>}
  </div>;
}
