import { lazy, Suspense, useLayoutEffect, useRef, useState } from 'react';
import { Button } from './design/ui/button';
import type { DockerJob } from './docker-management';
import { canCancelImageUpload, imageSize, type ImageJob } from './images';
import { VirtualLogs } from './LogViewer';
import { EntitySelect } from './EntitySelect';
import type { Server } from './model';
import type { DesktopAPI } from './platform';
import { Badge, Modal } from './ui';
import { imageErrorMessage, type ImageJobHistory } from './use-image-jobs';

const ImageTask = lazy(() => import('./ImageWorkspace').then(({ ImageTask }) => ({ default: ImageTask })));
export type DockerTaskKey = `docker:${string}` | `image:${string}`;

const kinds = { docker: '容器操作', build: '镜像构建', import: '镜像导入' };
const statuses = {
  running: '执行中', done: '已完成', failed: '失败', unknown: '结果待核实', interrupted: '中断', cancelled: '已取消',
};
type TaskStatus = keyof typeof statuses;
type Task = {
  key: DockerTaskKey;
  title: string;
  target?: string;
  server?: string;
  status: TaskStatus;
  started: number;
  finished?: number;
} & ({ kind: 'docker'; job: DockerJob } | { kind: 'build' | 'import'; job: ImageJob });

const initialFilters = { query: '', kind: '', server: '', status: '' };

function VolumeTransferProgress({ transfer, running }: { transfer: NonNullable<DockerJob['volumeTransfer']>; running: boolean }) {
  const label = transfer.kind === 'backup' ? '接收备份' : '发送备份';
  const size = (bytes: number) => bytes < 1024 * 1024 ? bytes.toLocaleString() + ' 字节' : imageSize(bytes);
  return <div className="docker-volume-transfer">
    <div className="row spread wrap">
      <span>{running ? transfer.awaitingConfirmation ? '传输结束，等待服务器确认' : '正在' + label : '已传输'}</span>
      <span>{size(transfer.bytes)}{transfer.total !== undefined && ' / ' + size(transfer.total)}</span>
    </div>
    {running && <progress aria-label={label + '进度'} max={transfer.total}
      value={transfer.total === undefined ? undefined : Math.min(transfer.bytes, transfer.total)} />}
  </div>;
}

export function DockerTaskHistory({ api, open, selectedKey, dockerJobs, dockerError, imageHistory, followLogs, configuredServers, onSelect, onClose }: {
  api: DesktopAPI;
  open: boolean;
  selectedKey?: DockerTaskKey;
  dockerJobs: DockerJob[];
  dockerError?: string;
  imageHistory: ImageJobHistory;
  followLogs: boolean;
  configuredServers: Server[];
  onSelect: (key?: DockerTaskKey) => void;
  onClose: () => void;
}) {
  const [filters, setFilters] = useState(initialFilters);
  const [cancelError, setCancelError] = useState<{ key: DockerTaskKey; message: string }>();
  const [cancelling, setCancelling] = useState<DockerTaskKey>();
  const list = useRef<HTMLDivElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  const origin = useRef<{ key: DockerTaskKey; top: number; reveal?: boolean }>(undefined);
  useLayoutEffect(() => {
    if (!open) {
      origin.current = undefined;
      return;
    }
    if (selectedKey) {
      const scroll = back.current?.closest('.modal')?.querySelector('.modal-content');
      if (scroll) scroll.scrollTop = 0;
      back.current?.focus({ preventScroll: true });
      return;
    }
    const saved = origin.current;
    if (!saved || !list.current) return;
    origin.current = undefined;
    const scroll = list.current.closest('.modal-content');
    if (scroll) scroll.scrollTop = saved.top;
    const button = list.current.querySelector<HTMLButtonElement>(`[data-task-key="${CSS.escape(saved.key)}"]`);
    if (saved.reveal) button?.scrollIntoView({ block: 'nearest' });
    (button || list.current.querySelector('input'))?.focus({ preventScroll: true });
  }, [open, selectedKey]);
  if (!open) return null;

  const tasks: Task[] = [
    ...dockerJobs.map((job): Task => ({ ...job, key: `docker:${job.id}`, kind: 'docker', job })),
    ...(imageHistory.jobs || []).map((job): Task => ({
      key: `image:${job.id}`, kind: job.kind, title: job.name, target: job.archive?.reference, server: job.server,
      status: job.status === 'success' ? 'done' : job.status, started: job.started, finished: job.finished, job,
    })),
  ];
  tasks.sort((left, right) => right.started - left.started);
  const active = tasks.find((task) => task.key === selectedKey);
  const servers = [...new Set([...tasks.flatMap((task) => task.server ? [task.server] : []), filters.server].filter(Boolean))]
    .sort((left, right) => left.localeCompare(right));
  const term = filters.query.trim().toLocaleLowerCase();
  const filtered = !!(term || filters.kind || filters.server || filters.status);
  const visible = tasks.filter((task) => (!filters.kind || task.kind === filters.kind) &&
    (!filters.server || task.server === filters.server) && (!filters.status || task.status === filters.status) &&
    (!term || [task.title, task.target, task.server, task.kind !== 'docker' ? task.job.archive?.name : undefined]
      .some((value) => value?.toLocaleLowerCase().includes(term))));
  const loading = dockerError === undefined || (!imageHistory.jobs && !imageHistory.error);
  const cancel = active?.kind === 'docker' && active.job.canCancel ? { label: '取消任务', run: () => api.dockerCancel(active.job.id) }
    : active && active.kind !== 'docker' && canCancelImageUpload(active.job) ? { label: '取消上传', run: () => api.cancelImageUpload(active.job.id) }
    : active?.kind === 'build' && active.status === 'running' ? { label: '取消构建', run: () => api.cancelImageBuild(active.job.id) } : undefined;

  function backToList() {
    if (!origin.current && selectedKey) {
      origin.current = { key: selectedKey, top: 0, reveal: true };
      setFilters(initialFilters);
    }
    setCancelError(undefined);
    onSelect();
  }
  function dismiss() {
    setCancelError(undefined);
    onClose();
  }

  return <Modal title={active?.title || (selectedKey ? '任务详情' : '任务记录')} wide size="detail" onClose={dismiss} footer={<>
    {selectedKey && <Button ref={back} variant="neutral" onClick={backToList}>返回任务记录</Button>}
    {cancel && active && <Button variant="neutral" disabled={cancelling === active.key || (active.kind !== 'docker' && active.job.cancelling)}
      onClick={() => {
        setCancelError(undefined);
        setCancelling(active.key);
        void cancel.run().catch((reason) => setCancelError({ key: active.key, message: imageErrorMessage(reason) }))
          .finally(() => setCancelling((key) => key === active.key ? undefined : key));
      }}>{cancel.label}</Button>}
    <Button variant="neutral" onClick={dismiss}>{active?.status === 'running' ? '后台执行' : '关闭'}</Button>
  </>}>
    {selectedKey ? <div className={active && active.kind !== 'import' ? 'docker-task-log-detail' : 'docker-modal-stack'}>
      {active ? <>
        {active.kind !== 'build' && <p className="note" role="status">{kinds[active.kind]} · {active.server || '本机构建'} · {statuses[active.status]}
          {active.kind === 'docker' && active.status === 'running' && !active.job.canCancel && ' · 正在执行远端操作'}</p>}
        <p className="note">开始于 {new Date(active.started).toLocaleString()}{active.finished && ' · 结束于 ' + new Date(active.finished).toLocaleString()}</p>
        {active.target && <p className="note path">资源 · {active.target}</p>}
        {active.kind === 'docker' && active.job.volumeTransfer &&
          <VolumeTransferProgress transfer={active.job.volumeTransfer} running={active.status === 'running'} />}
        {active.kind === 'docker'
          ? <div className="docker-log-body"><VirtualLogs key={active.key} compact grouped={false} initialFollow={followLogs} missingTimeLabel="—"
            entries={active.job.lines.map((text, index) => ({ text, id: String(index), time: active.job.lineTimes?.[index] ?? undefined }))} /></div>
          : <Suspense fallback={<p className="note" role="status">正在加载镜像任务…</p>}>
            <ImageTask key={active.key} api={api} job={active.job} followLogs={followLogs} inHistory />
          </Suspense>}
      </> : <p className="note" role="status">{loading ? '正在读取任务…' : '任务已不在记录中，请返回列表。'}</p>}
      {cancelError && cancelError.key === selectedKey && <p className="warning" role="alert">{cancelError.message}</p>}
    </div> : <div ref={list} className="docker-modal-stack">
      <div className="row wrap docker-job-filters">
        <input type="search" aria-label="搜索任务" placeholder="搜索任务、资源或服务器" value={filters.query}
          onChange={(event) => setFilters({ ...filters, query: event.target.value })} />
        <label className="row">类型
          <select value={filters.kind} onChange={(event) => setFilters({ ...filters, kind: event.target.value })}>
            <option value="">全部类型</option>
            {Object.entries(kinds).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        <label className="row">服务器
          <EntitySelect kind="server" value={filters.server} empty={{ value: '', label: '全部服务器' }}
            onValueChange={(value) => setFilters({ ...filters, server: value })}
            options={servers.map((name) => {
              const matches = configuredServers.filter((server) => server.name === name);
              return { value: name, label: name, icon: matches.length === 1 ? matches[0].icon : undefined };
            })} />
        </label>
        <label className="row">执行结果
          <select value={filters.status} onChange={(event) => setFilters({ ...filters, status: event.target.value })}>
            <option value="">全部结果</option>
            {Object.entries(statuses).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        {filtered && <Button variant="quiet" size="compact" onClick={() => {
          setFilters(initialFilters);
          list.current?.querySelector('input')?.focus({ preventScroll: true });
        }}>清空筛选</Button>}
      </div>
      {!!dockerError && <p className="warning" role="alert">容器任务读取失败，正在重试。{dockerError}</p>}
      {!!imageHistory.error && <div className="row spread wrap warning" role="alert">
        <span>镜像任务读取失败。{imageHistory.error}</span>
        <Button variant="neutral" size="compact" onClick={imageHistory.reload}>重新读取镜像任务</Button>
      </div>}
      {loading && <p className="note" role="status">正在读取任务记录…</p>}
      {filtered && !!visible.length && <p className="note" role="status">匹配 {visible.length} 条任务</p>}
      {!visible.length && !loading && <p className="note" role="status">{filtered ? '没有符合筛选条件的任务。' : '暂无任务记录。'}</p>}
      {visible.map((task) => <div className="row spread wrap docker-task-row" key={task.key}>
        <div className="docker-task-summary">
          <div className="row wrap"><Badge>{kinds[task.kind]}</Badge><span>{task.title}</span></div>
          {task.target && task.target !== task.title && <p className="note path">{task.target}</p>}
          <p className="note">{task.server || '本机构建'} · {new Date(task.started).toLocaleString()}</p>
        </div>
        <div className="row">{statuses[task.status]}<Button variant="neutral" size="compact" data-task-key={task.key}
          onClick={(event) => {
            origin.current = { key: task.key, top: event.currentTarget.closest('.modal-content')?.scrollTop || 0 };
            setCancelError(undefined);
            onSelect(task.key);
          }}>查看详情</Button></div>
      </div>)}
    </div>}
  </Modal>;
}
