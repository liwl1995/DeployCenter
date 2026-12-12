import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, RefreshCw, Search } from 'lucide-react';
import { Button } from './design/ui/button';
import { dockerError } from './DockerDialogs';
import { dockerContainerStateLabel, type DockerContainerSample, type DockerRead, type DockerReadResult, type DockerResourceSample, type DockerRow } from './docker-management';
import { resourceBytes, resourceTime } from './resource-values';

function rate(current: DockerContainerSample['network'], previous: DockerContainerSample['network'], interval: number) {
  if (!current || !previous || interval <= 0 || current.received < previous.received || current.sent < previous.sent) return;
  return resourceBytes((current.received - previous.received) / interval) + '/s / ' +
    resourceBytes((current.sent - previous.sent) / interval) + '/s';
}

export function DockerResourceMonitor({
  rows, read, onBack, onDetail,
}: {
  rows: DockerRow[];
  read: (request: DockerRead) => Promise<DockerReadResult>;
  onBack: () => void;
  onDetail: (id: string, name: string) => void;
}) {
  const [samples, setSamples] = useState<{ current: DockerResourceSample; previous?: DockerResourceSample }>();
  const [auto, setAuto] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [sort, setSort] = useState<'cpu' | 'memory'>('cpu');
  const [query, setQuery] = useState('');
  const generation = useRef(0);
  const pending = useRef<number | undefined>(undefined);
  const sample = useCallback(async () => {
    const version = generation.current;
    if (pending.current === version) return;
    pending.current = version;
    setBusy(true);
    try {
      const result = await read({ kind: 'monitor' });
      if (result.kind !== 'monitor') throw new Error('服务器未返回容器资源采样。');
      if (generation.current === version) {
        setSamples((old) => ({ current: result, previous: old?.current }));
        setError('');
      }
    } catch (reason) {
      if (generation.current === version) setError(dockerError(reason));
    } finally {
      if (generation.current === version) {
        pending.current = undefined;
        setBusy(false);
      }
    }
  }, [read]);
  useEffect(() => {
    void sample();
    return () => { generation.current++; };
  }, [sample]);
  useEffect(() => {
    if (!auto || busy) return;
    const timer = window.setTimeout(() => void sample(), 5000);
    return () => window.clearTimeout(timer);
  }, [auto, busy, sample]);

  const data = new Map(samples?.current.rows.map((row) => [row.id, row]));
  const previous = new Map(samples?.previous?.rows.map((row) => [row.id, row]));
  const inventory = new Map(rows.map((row) => [row.id, row]));
  const ids = [...new Set([...(samples?.current.listCurrent ? [] : inventory.keys()), ...data.keys()])];
  const interval = samples?.previous ? (samples.current.sampledAt - samples.previous.sampledAt) / 1000 : 0;
  const value = (row?: DockerContainerSample) => (sort === 'cpu' ? row?.cpu : row?.memory?.used) ?? -1;
  const term = query.trim().toLowerCase();
  const visible = ids.map((id) => ({ id, row: inventory.get(id), stats: data.get(id) }))
    .filter(({ row, stats }) => [row?.name, row?.subtitle, stats?.name, stats?.image].some((text) => text?.toLowerCase().includes(term)))
    .sort((a, b) => value(b.stats) - value(a.stats));

  return <section className="docker-monitor" aria-label="容器资源监控">
    <div className="row spread wrap docker-toolbar">
      <div className="row wrap">
        <Button variant="neutral" size="compact" onClick={onBack}><ArrowLeft size={14} />返回容器列表</Button>
        <label className="search-box"><Search size={15} /><input type="search" aria-label="搜索监控容器"
          placeholder="搜索容器或镜像" value={query} onChange={(event) => setQuery(event.target.value)} /></label>
      </div>
      <div className="row wrap">
        <small className="note" aria-live="polite">{busy ? '正在采样…' : samples &&
          (error ? '上次成功采样 ' : '采样于 ') + resourceTime(samples.current.sampledAt)}</small>
        <label className="check-row"><input type="checkbox" checked={auto} onChange={(event) => setAuto(event.target.checked)} />自动刷新</label>
        <Button variant="ghost" size="icon-compact" aria-label="刷新容器资源" busy={busy} disabled={busy}
          onClick={() => void sample()}><RefreshCw size={15} /></Button>
      </div>
    </div>
    {error && <p className="warning" role="alert">{error}{samples && ' 正在显示上次成功采样。'}</p>}
    {samples && !error && !samples.current.listCurrent && <p className="note">最新容器状态不可用，未采到用量的容器沿用上次清单状态。</p>}
    <div className="docker-table-wrap">
      <table className="compact-table docker-monitor-table" aria-label="容器资源用量">
        <colgroup><col /><col className="docker-monitor-state" /><col className="docker-monitor-cpu" />
          <col className="docker-monitor-memory" /><col className="docker-monitor-network" /><col className="docker-monitor-actions" /></colgroup>
        <thead><tr>
          <th scope="col">容器 / 镜像</th><th scope="col">状态</th>
          {([['cpu', 'CPU'], ['memory', '内存']] as const).map(([key, label]) =>
            <th scope="col" key={key} aria-sort={sort === key ? 'descending' : 'none'}>
              <Button variant="quiet" size="compact" onClick={() => setSort(key)}>{label}{sort === key && ' ↓'}</Button>
            </th>)}
          <th scope="col">网络累计接收 / 发送</th><th scope="col">操作</th>
        </tr></thead>
        <tbody>{visible.map(({ id, row, stats }) => {
          const name = stats?.name || row?.name || id.slice(0, 12);
          const image = stats?.image || row?.subtitle;
          const state = stats?.state ? dockerContainerStateLabel(stats.state) : stats ? '运行中' : row?.state;
          const running = state === '运行中';
          const network = rate(stats?.network, previous.get(id)?.network, interval);
          return <tr key={id}>
            <td><strong className="compact-ellipsis" title={name}>{name}</strong>
              {image && <small className="compact-ellipsis muted" title={image}>{image}</small>}</td>
            <td>{running && stats?.cpu === undefined && !stats?.memory && !stats?.network ? '等待采样' : state || '—'}</td>
            <td>{stats?.cpu === undefined ? '—' : stats.cpu.toFixed(1) + '%'}</td>
            <td>{stats?.memory ? <>{resourceBytes(stats.memory.used)}<small>上限 {resourceBytes(stats.memory.total)}</small></> : '—'}</td>
            <td>{stats?.network ? <>
              {resourceBytes(stats.network.received)} / {resourceBytes(stats.network.sent)}
              <small>{network ? '估算 ' + network : '等待下一次采样'}</small>
            </> : '—'}</td>
            <td><Button variant="quiet" size="compact" disabled={!running}
              aria-label={'查看资源使用 ' + name} onClick={() => onDetail(id, name)}>详情</Button></td>
          </tr>;
        })}</tbody>
      </table>
      {!visible.length && <p className="empty">{term ? '没有匹配的容器。' : busy ? '正在采样…' : error ? '采样失败，请刷新重试。' : '当前没有可监控的容器。'}</p>}
    </div>
  </section>;
}
