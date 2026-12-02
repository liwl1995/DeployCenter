import { useId, useState, type ReactNode } from 'react';
import { Button } from './design/ui/button';
import type { DockerRow } from './docker-management';

export const shortDockerId = (value: string) => {
  const prefix = value.startsWith('sha256:') ? 'sha256:' : '';
  const length = prefix.length + 12;
  return value.length > length ? value.slice(0, length) + '…' : value;
};

function DockerId({ label, value }: { label: string; value: string }) {
  const [expanded, setExpanded] = useState(false);
  const id = useId();
  const short = shortDockerId(value);
  if (short === value) return <code>{value}</code>;
  return <span className="docker-detail-id">
    <code id={id}>{expanded ? value : short.slice(0, -1)}</code>
    <Button type="button" variant="quiet" size="compact" aria-expanded={expanded} aria-controls={id}
      aria-label={(expanded ? '收起完整' : '查看完整') + label} onClick={() => setExpanded(!expanded)}>...</Button>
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

function DetailGroup({ label, children }: { label: string; children: ReactNode }) {
  return <section className="docker-detail-group"><h3>{label}</h3>{children}</section>;
}

export function DockerResourceDetails({ row, actions }: { row: DockerRow; actions?: ReactNode }) {
  const groups = row.lists || [];
  const groupedLabels = new Set(groups.map((group) => group.label));
  if (row.ports) groupedLabels.add('端口映射');
  if (row.mounts) groupedLabels.add('挂载');
  const facts = row.facts.filter(([label]) => !groupedLabels.has(label));
  return (
    <div>
      <div className="docker-detail-name"><strong>{row.name}</strong>{row.subtitle && <small className="path">{row.subtitle}</small>}</div>
      {!!facts.length && <dl className="docker-detail-facts">
        {facts.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>
          {label.endsWith(' ID') ? <DockerId label={label} value={value} /> : value}
        </dd></div>)}
      </dl>}
      {row.ports && <DetailGroup label="端口映射">
        {row.ports.length ? <ul className="docker-detail-tags">{row.ports.map((port, index) => <li key={index}><code className="docker-detail-tag">{port}</code></li>)}</ul>
          : <p className="note">无端口映射</p>}
      </DetailGroup>}
      {row.mounts && <DetailGroup label="挂载">
        {row.mounts.length ? <ul className="docker-mount-list">
          {row.mounts.map((mount, index) => <li key={index}>
            <div><span>来源</span><code>{mount.source || '—'}</code></div>
            <div><span>容器路径</span><code>{mount.destination}</code></div>
            <div className="docker-mount-mode">
              <span>{({ bind: '目录', volume: '数据卷', tmpfs: '临时文件系统' } as Record<string, string>)[mount.type] || mount.type}</span>
              <span>{mount.readonly ? '只读' : '读写'}</span>
            </div>
          </li>)}
        </ul> : <p className="note">无挂载</p>}
      </DetailGroup>}
      {groups.map(({ label, values }) => <DetailGroup key={label} label={label}>
        {values.length ? <ul className="docker-detail-tags">{values.map((value, index) => <li key={index} className="docker-detail-tag">{value}</li>)}</ul>
          : <p className="note">—</p>}
      </DetailGroup>)}
      {(row.protected || actions) && <div className="row spread wrap docker-detail-footer">
        {row.protected && <p className="note">{row.protected}</p>}{actions}
      </div>}
    </div>
  );
}
