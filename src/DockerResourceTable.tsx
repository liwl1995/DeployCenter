import { Container, Database as DatabaseIcon, Layers, Network } from 'lucide-react';
import type { RefObject } from 'react';
import { Button } from './design/ui/button';
import { MoreMenu, type MenuAction } from './EntityActions';
import { DockerPortSummary, shortDockerId } from './DockerResourceDetails';
import { dockerTabs, imageIdValue, type DockerRow, type DockerTab } from './docker-management';
import { containerOwner, healthLabels, imageTag, resourceDisplayName, runtimeLabel, shortPath } from './docker-resource-presentation';
import { Badge } from './ui';

const icons = { containers: Container, images: Layers, compose: Layers, networks: Network, volumes: DatabaseIcon };
const columns: Record<DockerTab, [string, string, string, string]> = {
  containers: ['名称 / 镜像', '状态', '归属', '端口'],
  images: ['镜像', '使用情况', '大小', '镜像 ID'],
  compose: ['项目 / 目录', '状态', '服务', '容器'],
  networks: ['名称', '驱动', '子网', '连接容器'],
  volumes: ['名称', '驱动', '使用情况', '范围'],
};

export type DockerResourceView = { query: string; filter: string; expanded?: string; grouped?: boolean; folded?: string[] };

export function DockerResourceTable({
  page, filtered, activeView, setActiveView, resources, selectedTrigger, drawerClose, id, getMenu, tabPending, error, emptyText, onScroll,
}: {
  page: DockerTab;
  filtered: DockerRow[];
  activeView: DockerResourceView;
  setActiveView: (patch: Partial<DockerResourceView>) => void;
  resources: RefObject<HTMLDivElement | null>;
  selectedTrigger: RefObject<HTMLButtonElement | null>;
  drawerClose: RefObject<HTMLButtonElement | null>;
  id: string;
  getMenu: (tab: DockerTab, row: DockerRow) => MenuAction[];
  tabPending: boolean;
  error: string;
  emptyText: string;
  onScroll: (top: number) => void;
}) {
  const groups = new Map<string, DockerRow[]>();
  for (const row of filtered) {
    const key = page === 'containers' && activeView.grouped ? row.project || '' : '';
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  return (
    <div className="docker-table-wrap" ref={resources} aria-busy={tabPending && !error}
      onScroll={(event) => onScroll(event.currentTarget.scrollTop)}>
      <table className="docker-table" data-resource={page} aria-label={dockerTabs.find((item) => item.value === page)?.label + '列表'}>
        <colgroup>
          <col />
          <col className="docker-status-column" />
          {page !== 'compose' && <><col className="docker-meta-column" /><col className="docker-value-column" /></>}
          <col className="docker-action-column" />
        </colgroup>
        <thead><tr>{[...(page === 'compose' ? columns.compose.slice(0, 2) : columns[page]), '操作'].map((column) => <th scope="col" key={column}>{column}</th>)}</tr></thead>
        {[...groups].map(([group, rows]) => {
          const grouped = page === 'containers' && !!activeView.grouped;
          const folded = grouped && !!activeView.folded?.includes(group);
          return <tbody key={group}>
            {grouped && <tr className="docker-group-heading"><th colSpan={5}><Button variant="quiet" size="compact" aria-expanded={!folded}
              onClick={() => { const collapsed = activeView.folded || []; setActiveView({ folded: folded ? collapsed.filter((entry) => entry !== group) : [...collapsed, group] }); }}>
              {group ? 'Compose · ' + group : '其他容器'} · {rows.length}
            </Button></th></tr>}
            {!folded && rows.map((row) => {
              const Icon = icons[page];
              const expanded = row.id === activeView.expanded;
              const expand = () => setActiveView({ expanded: expanded ? undefined : row.id });
              const actions = getMenu(page, row);
              const imageId = page === 'images' ? row.facts.find(([label]) => label === '镜像 ID')?.[1] : undefined;
              const tagAt = page === 'images' ? imageTag(row.name) : -1;
              const displayName = resourceDisplayName(row, page);
              const name = tagAt >= 0 ? row.name.slice(0, tagAt) : displayName;
              const subtitle = tagAt >= 0 ? row.name.slice(tagAt + 1)
                : page === 'containers' && row.subtitle ? imageIdValue(row.subtitle) : row.subtitle;
              const health = row.health ? healthLabels[row.health] : undefined;
              const runtime = page === 'containers' ? runtimeLabel(row) : '';
              const managed = (page === 'volumes' || page === 'networks') && row.protected;
              return <tr key={row.id} className="docker-record" data-expanded={expanded} onClick={(event) => {
                  if (!(event.target as HTMLElement).closest('button, a, input, [role="menu"]')) expand();
                }}>
                  <td><button type="button" className="docker-identity" ref={expanded ? selectedTrigger : undefined}
                    onClick={(event) => { expand(); if (!expanded && event.detail === 0) requestAnimationFrame(() => drawerClose.current?.focus()); }}
                    aria-label={(expanded ? '收起 ' : '展开 ') + displayName + ' 详情'} aria-expanded={expanded} aria-controls={expanded ? id + '-drawer' : undefined}>
                    <span className="record-icon"><Icon size={16} /></span><span className="docker-identity-text">
                      <span className="docker-identity-line"><strong title={displayName}>{name}</strong>
                        {managed && <small className="docker-ownership" title={row.protected}>{row.protected === '系统默认网络' ? '系统默认' : 'Compose 管理'}</small>}
                      </span>
                      {subtitle && <small className="path" title={subtitle}>{page === 'compose' ? shortPath(subtitle) : subtitle}</small>}
                    </span>
                  </button></td>
                  <td><span className={'docker-state' + (row.tone ? ' docker-state-' + row.tone : '')}>
                    {(page === 'containers' || page === 'compose' || page === 'images') && <i />}
                    <span className="docker-cell-text" title={row.state + (health ? ' · ' + health : '')}>{row.state}{health && ' · ' + health}</span>
                    {!!row.containerCounts?.total && <span className="docker-state-count">{row.containerCounts.running}/{row.containerCounts.total}</span>}
                  </span>{runtime && <small className="docker-runtime">{runtime}</small>}</td>
                  {page !== 'compose' && <><td><span className="docker-cell-text" title={page === 'containers' ? containerOwner(row) : row.columns[0]}>{page === 'containers' ? (row.columns[0] === '部署目标' ? <Badge kind="warn">部署目标</Badge> : containerOwner(row)) : row.columns[0]}</span></td>
                  <td className={page === 'images' ? 'path' : undefined}>{page === 'containers' && row.ports
                    ? <DockerPortSummary ports={row.ports} />
                    : <span className="docker-cell-text" title={imageId ? undefined : row.columns[1]}>{imageId ? shortDockerId(imageIdValue(imageId)) : row.columns[1]}</span>}</td></>}
                  <td><div className="row docker-actions">
                    <MoreMenu label={displayName + ' 的更多操作'} actions={actions} iconOnly trigger="···" />
                  </div></td>
                </tr>;
            })}
          </tbody>;
        })}
      </table>
      {!filtered.length ? <p className="empty"> {emptyText}</p>
      : <p className="note docker-count">共 {filtered.length} 项</p>}
    </div>
  );
}
