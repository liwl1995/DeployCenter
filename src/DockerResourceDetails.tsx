import { useId, useState, type ReactNode } from 'react';
import { Copy } from 'lucide-react';
import { copyText } from './clipboard';
import { Button } from './design/ui/button';
import { imageIdValue, type DockerRow } from './docker-management';

export const shortDockerId = (value: string) => value.length > 12 ? value.slice(0, 12) + '…' : value;

function DockerId({ label, value }: { label: string; value: string }) {
  const [expanded, setExpanded] = useState(false);
  const [feedback, setFeedback] = useState('');
  const id = useId();
  const short = shortDockerId(value);
  if (short === value) return <code>{value}</code>;
  return <span className="docker-detail-id">
    <code id={id}>{expanded ? value : short.slice(0, -1)}</code>
    <Button type="button" variant="quiet" size="compact" aria-expanded={expanded} aria-controls={id}
      title={(expanded ? '收起完整' : '查看完整') + label}
      aria-label={(expanded ? '收起完整' : '查看完整') + label} onClick={() => setExpanded(!expanded)}>...</Button>
    {expanded && <Button variant="ghost" size="icon-compact" title={'复制' + label} aria-label={'复制' + label}
      onClick={() => void copyText(value).then(() => setFeedback('已复制')).catch(() => setFeedback('复制失败，请手动复制'))}><Copy size={14} /></Button>}
    <span role="status">{feedback}</span>
  </span>;
}

export function DockerPortSummary({ ports }: { ports: string[] }) {
  if (!ports.length) return <span className="docker-cell-text">—</span>;
  return (
    <div className="docker-port-summary" title={ports.join('\n')}>
      <code className="docker-detail-tag">{ports[0]}</code>
      {ports.length > 1 && <span className="docker-port-count">+{ports.length - 1}</span>}
    </div>
  );
}

function DetailGroup({ label, count, children }: { label: string; count?: number; children: (limit: number) => ReactNode }) {
  const [all, setAll] = useState(false);
  const limit = all ? Infinity : 4;
  return <section className="docker-detail-group"><h3>{label}</h3>{children(limit)}
    {!!count && count > 4 && <Button variant="quiet" size="compact" aria-expanded={all} onClick={() => setAll(!all)}>
      {all ? '收起' : '查看全部 ' + count + ' 项'}
    </Button>}
  </section>;
}

export function DockerResourceDetails({ row, summary = [] }: { row: DockerRow; summary?: [string, string][] }) {
  const groups = row.lists || [];
  const groupedLabels = new Set(groups.map((group) => group.label));
  if (row.ports) groupedLabels.add('端口映射');
  if (row.mounts) groupedLabels.add('挂载');
  const facts = [...summary, ...row.facts.filter(([label]) => !groupedLabels.has(label))];
  return (
    <div>
      {!!facts.length && <dl className="docker-detail-facts">
        {facts.map(([label, value]) => <div key={label}><dt className={label === '镜像 ID' ? 'sr-only' : undefined}>{label}</dt><dd>
          {label.endsWith(' ID') || label === '完整卷名'
            ? <DockerId label={label} value={label === '镜像 ID' ? imageIdValue(value) : value} /> : value}
        </dd></div>)}
      </dl>}
      {row.ports && <DetailGroup label="端口映射" count={row.ports.length}>
        {(limit) => row.ports!.length ? <ul className="docker-detail-tags">{row.ports!.slice(0, limit).map((port, index) => <li key={index}><code className="docker-detail-tag">{port}</code></li>)}</ul>
          : <p className="note">无端口映射</p>}
      </DetailGroup>}
      {row.mounts && <DetailGroup label="挂载" count={row.mounts.length}>
        {(limit) => row.mounts!.length ? <ul className="docker-mount-list">
          {row.mounts!.slice(0, limit).map((mount, index) => <li key={index}>
            <div><span>来源</span><code>{mount.source || '—'}</code></div>
            <div><span>容器路径</span><code>{mount.destination}</code></div>
            <div className="docker-mount-mode">
              <span>{({ bind: '目录', volume: '数据卷', tmpfs: '临时文件系统' } as Record<string, string>)[mount.type] || mount.type}</span>
              <span>{mount.readonly ? '只读' : '读写'}</span>
            </div>
          </li>)}
        </ul> : <p className="note">无挂载</p>}
      </DetailGroup>}
      {groups.map(({ label, values }) => <DetailGroup key={label} label={label} count={values.length}>
        {(limit) => values.length ? <ul className="docker-detail-tags">{values.slice(0, limit).map((value, index) => <li key={index} className="docker-detail-tag">{value}</li>)}</ul>
          : <p className="note">—</p>}
      </DetailGroup>)}
      {row.protected && <p className="note docker-detail-footer">{row.protected}</p>}
    </div>
  );
}
