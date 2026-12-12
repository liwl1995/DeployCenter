import { ChevronDown, ChevronRight } from 'lucide-react';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { Input } from './design/ui/input';
import { workspaceIcons } from './design/shell/workspace-icons';
import { EntityIcon } from './entity-icons';
import { serverAddress, type Database, type EntityIcon as EntityIconConfig } from './model';
import { workspacePages, type WorkspacePage } from './workspace-model';

export type SearchDestination =
  | { kind: 'service' | 'server' | 'target'; id: string }
  | { kind: 'page'; page: WorkspacePage };

type Result = {
  destination: SearchDestination;
  title: string;
  detail?: string;
  keywords?: string;
  icon?: EntityIconConfig;
};

export function WorkspaceSearch({ db, visiblePages, onChoose }: {
  db: Database;
  visiblePages: readonly WorkspacePage[];
  onChoose: (destination: SearchDestination) => void;
}) {
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const [collapsed, setCollapsed] = useState(() => new Set<string>());
  const prefix = useId();
  const input = useRef<HTMLInputElement>(null);
  const activeOption = useRef<HTMLButtonElement>(null);
  const keyword = query.trim().toLowerCase();
  const services = new Map(db.services.map((service) => [service.id, service]));
  const servers = new Map(db.servers.map((server) => [server.id, server]));
  const groups: { label: string; entries: Result[] }[] = [
    { label: '服务', entries: db.services.map((s) => ({
      destination: { kind: 'service', id: s.id }, title: s.name,
      detail: [s.code, s.description].filter(Boolean).join(' · '), keywords: s.root, icon: s.icon,
    })) },
    { label: '服务器', entries: db.servers.map((s) => ({
      destination: { kind: 'server', id: s.id }, title: s.name, detail: serverAddress(s),
      keywords: [s.host, s.alias, s.note, s.user].join(' '), icon: s.icon,
    })) },
    { label: '部署目标', entries: db.targets.map((t) => {
      const service = services.get(t.serviceId);
      const server = servers.get(t.serverId);
      return {
        destination: { kind: 'target', id: t.id }, title: t.name, icon: t.icon,
        detail: [service?.name || '未关联服务', server?.name || '未关联服务器', server && serverAddress(server)]
          .filter(Boolean).join(' · '),
        keywords: [service?.code, server?.host, server?.alias].filter(Boolean).join(' '),
      };
    }) },
    { label: '功能', entries: workspacePages.filter(({ page }) => visiblePages.includes(page)).map(({ page, name }) => ({
      destination: { kind: 'page', page }, title: name,
    })) },
  ];
  const matched = groups.map(({ label, entries }) => ({
    label,
    entries: entries.filter((entry) => [entry.title, entry.detail, entry.keywords].join(' ').toLowerCase().includes(keyword)),
  })).filter(({ entries }) => entries.length > 0);
  const groupId = (label: string) => prefix + '-group-' + groups.findIndex((group) => group.label === label);
  const results = matched.filter(({ label }) => !collapsed.has(label))
    .flatMap(({ label, entries }) => entries.map((entry) => ({ entry, label })));
  const positions = new Map(results.map(({ entry }, index) => [entry, index]));
  const index = Math.min(active, results.length - 1);
  const optionId = (i: number) => prefix + '-option-' + i;
  useLayoutEffect(() => {
    if (document.activeElement === input.current) activeOption.current?.scrollIntoView?.({ block: 'nearest' });
  }, [index, keyword, collapsed]);

  return (
    <div className="service-picker workspace-search">
      <label className="field">
        <span className="sr-only">搜索工作区</span>
        <Input
          ref={input}
          data-autofocus
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={index >= 0}
          aria-controls={index >= 0 ? groupId(results[index].label) : undefined}
          aria-activedescendant={index >= 0 ? optionId(index) : undefined}
          placeholder="搜索服务、服务器、部署目标或功能"
          value={query}
          onChange={(event) => { setQuery(event.target.value); setActive(0); }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || index < 0) return;
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault();
              setActive((index + (event.key === 'ArrowDown' ? 1 : -1) + results.length) % results.length);
            } else if (event.key === 'Enter') {
              event.preventDefault();
              onChoose(results[index].entry.destination);
            }
          }}
        />
      </label>
      <div className="service-picker-results">
        {matched.map(({ label, entries }) => {
          const open = !collapsed.has(label);
          const DisclosureIcon = open ? ChevronDown : ChevronRight;
          return (
            <div key={label}>
              <button type="button" className="workspace-search-group" aria-expanded={open}
                aria-controls={groupId(label)} onClick={() => {
                  setCollapsed((previous) => {
                    const next = new Set(previous);
                    if (next.has(label)) next.delete(label);
                    else next.add(label);
                    return next;
                  });
                  setActive(0);
                }}>
                <DisclosureIcon size={13} aria-hidden="true" />
                {label}
              </button>
              <div role="listbox" id={groupId(label)} aria-label={label} hidden={!open}>
                {open && entries.map((entry) => {
                  const position = positions.get(entry)!;
                  const { destination } = entry;
                  const Icon = destination.kind === 'page' ? workspaceIcons[destination.page] : undefined;
                  return (
                    <button key={optionId(position)} id={optionId(position)} type="button" tabIndex={-1}
                      ref={position === index ? activeOption : undefined}
                      className="service-result"
                      role="option"
                      aria-selected={position === index}
                      onClick={() => onChoose(destination)}>
                      <span className="service-icon">{destination.kind === 'page'
                        ? Icon && <Icon size={16} aria-hidden="true" />
                        : <EntityIcon kind={destination.kind} icon={entry.icon} size={16} strokeWidth={1.5} />}</span>
                      <span className="grow"><strong>{entry.title}</strong>{entry.detail && <small>{entry.detail}</small>}</span>
                      <ChevronRight size={15} aria-hidden="true" />
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })}
        {!matched.length && <p className="empty" role="status">没有匹配的结果，请换个关键词。</p>}
      </div>
    </div>
  );
}
