import { ArrowLeft, Clock3, Database as DatabaseIcon, KeyRound, Layers, Plus, RefreshCw, Search, Upload, X } from 'lucide-react';
import { lazy, Suspense, useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { AppPageHeader } from './design/shell/AppPageHeader';
import { workspaceIcons } from './design/shell/workspace-icons';
import { Button } from './design/ui/button';
import { PageTabs } from './design/ui/page-tabs';
import { DockerActionForm, DockerCleanup, DockerComposeDiff, DockerComposeEditor, DockerLogWorkspace, DockerReadModal, dockerError, type DockerComposeDraft, type TextField } from './DockerDialogs';
import type { Notify } from './Toast';
import { EntitySelect } from './EntitySelect';
import { DockerResourceDetails } from './DockerResourceDetails';
import { dockerConfirmation, dockerDefaultPortBinding, dockerJobTabs, dockerLogServerKey, dockerTabs, imageIdValue, type DockerJob, type DockerLogRead, type DockerRead, type DockerRow, type DockerRun, type DockerTab, type DockerWrite } from './docker-management';
import { MoreMenu } from './EntityActions';
import { DockerTaskHistory, type DockerTaskKey } from './DockerTaskHistory';
import { operationLabels } from './operations';
import type { Database } from './model';
import type { DesktopAPI } from './platform';
import { Field, Modal } from './ui';
import { useImageJobs } from './use-image-jobs';
import { useDockerInventory } from './use-docker-inventory';
import { DockerResourceMonitor } from './DockerResourceMonitor';
import { useDockerJobs } from './use-docker-jobs';
import { DockerResourceTable, type DockerResourceView } from './DockerResourceTable';
import { dockerResourceActions } from './docker-resource-actions';
import { containerOwner, dateLabel, healthLabels, resourceDisplayName, resourceFilters, runtimeLabel } from './docker-resource-presentation';

type Page = DockerTab | 'tools';
type EditableDialog =
  | { kind: 'config'; row: DockerRow; draft?: DockerComposeDraft }
  | { kind: 'form'; title: string; fields: TextField[]; build: (values: Record<string, string>) => DockerWrite; note?: string; draft?: Record<string, string>; guardChanges?: boolean }
  | { kind: 'cleanup'; selectedKeys?: string[] };
type Dialog = EditableDialog
  | { kind: 'credential' }
  | { kind: 'restore-compose' }
  | { kind: 'run'; seed: Partial<DockerRun> }
  | { kind: 'confirm'; title: string; command: DockerWrite; details: [string, string][]; message?: string; returnTo?: EditableDialog }
  | { kind: 'read'; title: string; request: DockerRead }
  | { kind: 'members'; row: DockerRow }
  | { kind: 'jobs'; key?: DockerTaskKey };

const DockerIcon = workspaceIcons.images;
const ImageWorkspace = lazy(() => import('./ImageWorkspace').then(({ ImageWorkspace }) => ({ default: ImageWorkspace })));
const DockerRunForm = lazy(() => import('./DockerRunForm').then(({ DockerRunForm }) => ({ default: DockerRunForm })));
const tabs = [...dockerTabs, { value: 'tools' as const, label: <span className="row"><Layers size={14} />镜像工具</span> }];

const lifecycleKind = (label: string) => {
  if (label.startsWith(operationLabels.start) || label === '恢复运行') return 'start';
  if (label.startsWith(operationLabels.stop)) return 'stop';
  if (label.startsWith(operationLabels.restart)) return 'restart';
  return undefined;
};
const isStopAction = (command: DockerWrite) =>
  ((command.kind === 'container' || command.kind === 'compose') && command.action === 'stop') ||
  (command.kind === 'network' && command.action === 'disconnect');
function runDetails(config: DockerRun): [string, string][] {
  return [
    ['容器', config.name], ['镜像', imageIdValue(config.image)], ['网络', config.network], ['重启策略', config.restart],
    ['端口映射', config.ports.map(({ address, host, container, protocol }) => {
      const binding = address ? (address.includes(':') ? '[' + address + ']' : address) + ':' : 'Docker 默认 · ';
      return binding + host + ' → ' + container + '/' + protocol;
    }).join('、') || '—'],
    ['环境变量', config.env.map((row) => row.key + '=••••••').join('、') || '—'],
    ['挂载', config.mounts.map((row) => row.source + ' → ' + row.target + (row.readonly ? '（只读）' : '（读写）')).join('、') || '—'],
    ['CPU / 内存', (config.cpu || '不限') + ' / ' + (config.memory ? config.memory + ' MiB' : '不限')],
    ['命令参数', config.args.length ? config.args.length + ' 项' : '使用镜像默认值'],
  ];
}

export function DockerWorkspace({ api, db, serviceId, saved, followLogs, dataDir, serverId, onServer, onCredentialSaved, onOpenServers, onCopy, onNotify,
  buildDraftVersion, onBuildDraftChange, onLeaveImageTools }: {
  api: DesktopAPI;
  db: Database;
  serviceId: string;
  saved: string[];
  followLogs: boolean;
  dataDir: string;
  serverId: string;
  onServer: (id: string) => void;
  onCredentialSaved: (id: string) => void;
  onOpenServers: () => void;
  onCopy: (value: string) => Promise<void>;
  onNotify: Notify;
  buildDraftVersion: number;
  onBuildDraftChange: (dirty: boolean) => void;
  onLeaveImageTools: (action: () => void) => void;
}) {
  const id = useId();
  const [page, setPage] = useState<Page>('containers');
  const [toolsOpened, setToolsOpened] = useState(false);
  const previousResourcePage = useRef<DockerTab>('containers');
  const historyOriginPage = useRef<Page>('containers');
  const [imageTaskFromHistory, setImageTaskFromHistory] = useState<string>();
  const [importRequest, setImportRequest] = useState<{ server: string; id: number }>();
  const [dialog, setDialog] = useState<Dialog>();
  const [working, setWorking] = useState(false);
  const [composeServices, setComposeServices] = useState<{ key: string; names?: string[]; error?: string }>();
  const imageHistory = useImageJobs(api);
  const [dialogError, setDialogError] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [credentials, setCredentials] = useState('');
  const [aliasAddresses, setAliasAddresses] = useState<Record<string, string>>({});
  const [view, setView] = useState<Record<string, DockerResourceView>>({});
  const [logs, setLogs] = useState<{ name: string; serverKey: string; request: DockerLogRead & { viewId: string } }>();
  const [monitor, setMonitor] = useState(false);
  const resources = useRef<HTMLDivElement>(null);
  const scrollPositions = useRef(new Map<string, number>());
  const selectedTrigger = useRef<HTMLButtonElement>(null);
  const drawerClose = useRef<HTMLButtonElement>(null);
  const membersList = useRef<HTMLDivElement>(null);
  const logOrigin = useRef<{ scrollTop: number; focus: HTMLElement | null;
    member?: { dialog: Extract<Dialog, { kind: 'members' }>; id: string; scrollTop: number } }>(undefined);
  const server = db.servers.find((item) => item.id === serverId);
  const currentId = server?.id;
  const logServerKey = server ? dockerLogServerKey(server) : undefined;
  const activeLogs = logs?.serverKey === logServerKey ? logs : undefined;
  const logViewId = activeLogs?.request.viewId;
  useEffect(() => {
    if (!logViewId) return;
    return () => { void api.dockerCloseLog(logViewId).catch(() => {}); };
  }, [api, logViewId]);
  useEffect(() => { if (logs && !activeLogs) setLogs(undefined); }, [logs, activeLogs]);
  const auth = server?.auth;
  const { snapshot, error, refreshing, secrets, requiresPassword, load } =
    useDockerInventory(api, server, page === 'tools' ? 'images' : page, onCredentialSaved);
  const refreshFinishedJob = (job: DockerJob) => {
    if (currentId && job.serverId === currentId && !requiresPassword && job.status !== 'cancelled' && job.refreshTabs?.length)
      void load(currentId, secrets.current.get(currentId), job.refreshTabs);
  };
  const { jobs, error: jobError, recordStarted } = useDockerJobs(api, refreshFinishedJob);
  const tabState = page === 'tools' ? undefined : snapshot?.inventory?.[page];
  const ready = (...tabs: DockerTab[]) => tabs.every((tab) => snapshot?.inventory?.[tab]?.state === 'ready');
  const canRun = ready('containers', 'images', 'networks', 'volumes');
  const isProduction = !!server && (snapshot?.production || db.targets.some((target) => target.serverId === currentId && target.production));
  const busy = jobs.some((job) => job.status === 'running');
  const taskRunning = busy || imageHistory.jobs?.some((job) => job.status === 'running');
  const locked = working || busy || !!error || !!snapshot?.registrationWarning || tabState?.state !== 'ready';
  const lockReason = working ? '正在读取或提交，请稍候。' : busy ? '请等待当前容器任务完成。'
    : error ? '请先刷新服务器资源。' : snapshot?.registrationWarning ? '请修复 Compose 登记后刷新。'
      : tabState?.state !== 'ready' ? '请先刷新并核实当前资源。' : undefined;
  const hasVolumeHelper = ready('images') && snapshot?.resources.images.some((row) => row.id === 'busybox:1.37');
  const activeViewKey = currentId + ':' + page;
  const monitoring = monitor && page === 'containers' && !activeLogs;
  const activeView = view[activeViewKey] || { query: '', filter: '' };
  const setActiveView = (patch: Partial<(typeof view)[string]>) =>
    setView((previous) => ({ ...previous, [activeViewKey]: { ...(previous[activeViewKey] || { query: '', filter: '' }), ...patch } }));
  const hasSnapshot = !!snapshot;
  useLayoutEffect(() => {
    if (hasSnapshot && resources.current) resources.current.scrollTop = scrollPositions.current.get(activeViewKey) || 0;
  }, [activeViewKey, hasSnapshot, monitoring]);

  const read = useCallback((request: DockerRead) => {
    if (!currentId) return Promise.reject(new Error('请选择服务器'));
    return api.dockerRead(currentId, secrets.current.get(currentId) || '', request);
  }, [api, currentId]);
  const credentialError = /请输入 SSH 登录密码|已存凭据无法解密|认证失败|private\s*key|passphrase/i.test(error);
  const allowCredential = server && auth !== 'alias' && !working && !refreshing &&
    (requiresPassword || credentialError || (!snapshot && auth === 'key' && !!error));
  useEffect(() => {
    if (!snapshot || !currentId) return;
    setView((previous) => {
      let next = previous;
      for (const { value } of dockerTabs) {
        if (snapshot.inventory?.[value]?.state !== 'ready') continue;
        const key = currentId + ':' + value;
        const filter = previous[key]?.filter;
        if (filter && !snapshot.resources[value].some((row) => resourceFilters(value, row).includes(filter)))
          next = { ...next, [key]: { ...previous[key], filter: '' } };
      }
      return next;
    });
  }, [snapshot, currentId]);
  useEffect(() => {
    let active = true;
    const aliases = db.servers.filter((item) => item.auth === 'alias');
    // 与服务器管理共用本机 SSH Config 解析，选择前不连接远端。
    void Promise.all(aliases.map(async (item) => {
      try { return [item.id, (await api.resolveAlias(item.id)).host || item.alias] as const; }
      catch { return [item.id, item.alias] as const; }
    })).then((items) => { if (active) setAliasAddresses(Object.fromEntries(items)); });
    return () => { active = false; };
  }, [api, db.servers]);

  useEffect(() => api.onEvent((event) => {
    if (event.kind === 'image-job' && event.job.kind === 'import' && event.job.status === 'success' &&
        currentId && !requiresPassword && event.job.server === server?.name) void load(currentId, secrets.current.get(currentId), ['images']);
  }), [api, currentId, load, requiresPassword, server?.name]);

  const open = (next: Dialog) => { setDialogError(''); setDialog(next); };
  const close = () => { setCredentials(''); setDialog(undefined); setDialogError(''); };
  const showPage = (next: Page) => {
    if (next === 'tools') {
      if (page !== 'tools') previousResourcePage.current = page;
      setToolsOpened(true);
    }
    setPage(next);
  };
  const openTaskFromHistory = (key?: DockerTaskKey) => {
    if (key?.startsWith('image:')) {
      historyOriginPage.current = page;
      close();
      setImageTaskFromHistory(key.slice('image:'.length));
      showPage('tools');
    } else open({ kind: 'jobs', key });
  };
  const historyButton = <Button variant="ghost" size="icon-compact" className="docker-jobs-button"
    title={taskRunning ? '任务记录 · 执行中' : '任务记录'} aria-label="任务记录"
    aria-description={taskRunning ? '有任务执行中' : undefined}
    onClick={() => open({ kind: 'jobs' })}><Clock3 size={16} />{taskRunning && <i />}</Button>;
  const confirm = (title: string, command: DockerWrite, details: [string, string][] = [], message?: string, returnTo?: EditableDialog) => {
    setConfirmation('');
    open({ kind: 'confirm', title, command, details, message, returnTo });
  };
  const dismissConfirmation = () => {
    if (dialog?.kind === 'confirm' && dialog.returnTo) open(dialog.returnTo);
    else close();
  };
  const form = (title: string, fields: TextField[], build: (values: Record<string, string>) => DockerWrite, note?: string, guardChanges = false) =>
    open({ kind: 'form', title, fields, build, note, guardChanges });
  const inspect = (title: string, request: DockerRead) => open({ kind: 'read', title, request });
  const openLogs = (row: DockerRow) => {
    if (!logServerKey) return;
    logOrigin.current = { scrollTop: resources.current?.scrollTop || 0,
      focus: document.activeElement instanceof HTMLElement ? document.activeElement : null,
      member: dialog?.kind === 'members'
        ? { dialog, id: row.id, scrollTop: membersList.current?.closest('.modal-content')?.scrollTop || 0 } : undefined };
    close();
    setLogs({ name: row.name, serverKey: logServerKey, request: { kind: 'logs', id: row.id, viewId: crypto.randomUUID() } });
  };
  const backFromLogs = () => {
    const origin = logOrigin.current;
    logOrigin.current = undefined;
    setLogs(undefined);
    if (origin?.member) open(origin.member.dialog);
    requestAnimationFrame(() => {
      if (resources.current && origin) resources.current.scrollTop = origin.scrollTop;
      const member = origin?.member;
      if (member && membersList.current) {
        const content = membersList.current.closest('.modal-content');
        if (content) content.scrollTop = member.scrollTop;
        [...membersList.current.querySelectorAll<HTMLButtonElement>('[data-docker-member-log]')]
          .find((button) => button.dataset.dockerMemberLog === member.id)?.focus({ preventScroll: true });
      } else if (origin?.focus?.isConnected) origin.focus.focus({ preventScroll: true });
    });
  };
  const launch = async (command: DockerWrite) => {
    if (!currentId || working) return;
    setWorking(true);
    setDialogError('');
    try {
      const job = await api.dockerStart(currentId, secrets.current.get(currentId) || '', command, confirmation);
      recordStarted({ ...job, serverId: job.serverId ?? currentId, refreshTabs: job.refreshTabs ?? dockerJobTabs(command) });
      open({ kind: 'jobs', key: `docker:${job.id}` });
    } catch (reason) {
      setDialogError(dockerError(reason));
    } finally {
      setWorking(false);
    }
  };
  const startForm = (seed: Partial<DockerRun> = {}) => open({ kind: 'run', seed });
  const restoreCompose = async () => {
    if (!currentId || working) return;
    setWorking(true);
    setDialogError('');
    try {
      const preserved = await api.dockerRestoreComposeRegistration();
      close();
      onNotify('success', '已恢复 Compose 登记', '原文件保留为 ' + preserved);
      await load(currentId, secrets.current.get(currentId));
    } catch (reason) {
      setDialogError(dockerError(reason));
    } finally {
      setWorking(false);
    }
  };
  const composeRegister = (importing: boolean) => form(importing ? '导入 Compose' : '关联已有项目', [
    { name: 'name', label: '项目名称', placeholder: 'web-demo' },
    { name: 'directory', label: '服务器项目目录', placeholder: '/srv/compose/web-demo' },
    ...(importing ? [{ name: 'yaml', label: 'compose.yaml', yaml: true }] : []),
  ], (values) => ({ kind: 'compose-register', name: values.name.trim(), directory: values.directory.trim(), yaml: importing ? values.yaml : undefined }),
  importing ? '服务器校验通过后保存到项目目录。导入后可在项目列表应用配置。' : '使用服务器目录中已有的 Compose 配置。', true);

  const getMenu = (tab: DockerTab, row: DockerRow) => dockerResourceActions(tab, row, {
    locked, lockReason, snapshot, canRun, hasVolumeHelper, confirm, form, inspect, openLogs, startForm,
    openMembers: (row) => open({ kind: 'members', row }), openConfig: (row) => open({ kind: 'config', row }),
  });

  const items = page === 'tools' ? [] : snapshot?.resources[page] || [];
  const availableFilters = new Set(tabState?.state === 'unverified' ? [] : items.flatMap((row) => resourceFilters(page, row)));
  const filterOptions = page === 'networks' || page === 'volumes'
    ? ['有引用', '无引用', '受保护'].filter((option) => availableFilters.has(option)) : [...availableFilters];
  const activeFilter = availableFilters.has(activeView.filter) ? activeView.filter : '';
  const query = activeView.query.trim().toLowerCase();
  const filtered = items.filter((row) => {
    return (!activeFilter || resourceFilters(page, row).includes(activeFilter)) &&
      (!query || [row.name, row.id, row.subtitle || '', row.project || '', ...row.columns].some((part) => part.toLowerCase().includes(query)));
  });
  const selected = !monitoring ? filtered.find((row) => row.id === activeView.expanded &&
    (!activeView.grouped || !activeView.folded?.includes(row.project || ''))) : undefined;
  const selectedSubtitle = page === 'containers' && selected?.subtitle ? imageIdValue(selected.subtitle) : selected?.subtitle;
  const drawerActions = selected && page !== 'tools' ? getMenu(page, selected) : [];
  const drawerPrimaryLabels = !selected ? [] : {
    containers: ['查看日志', '重启', selected.running ? '停止' : selected.state === '已暂停' ? '恢复运行' : '启动'],
    images: ['运行容器', '导出到本机'],
    compose: ['服务与日志', '查看配置', selected.containerCounts?.running ? '停止项目' : '启动已有容器'],
    networks: ['连接容器', '断开容器'],
    volumes: ['备份到本机'],
    tools: [],
  }[page];
  const drawerPrimary = drawerActions.filter((action) => drawerPrimaryLabels.includes(action.label));
  const drawerMore = page === 'containers' ? [] : drawerActions.filter((action) => !drawerPrimaryLabels.includes(action.label));
  const drawerReasons = page === 'networks' || page === 'volumes'
    ? [...new Set(drawerPrimary.flatMap((action) => action.reason ? [action.reason] : []))].filter((reason) => reason !== selected?.protected)
    : [];
  const composeId = page === 'compose' && ready('compose') && selected?.configFiles?.length ? selected.id : '';
  const composeKey = currentId + ':' + composeId + ':' + snapshot?.inventory?.compose?.updated;
  useEffect(() => {
    if (!composeId) return;
    let active = true;
    void read({ kind: 'compose-services', id: composeId }).then((result) => {
      if (result.kind !== 'services') throw new Error('服务器未返回有效的服务列表。');
      if (active) setComposeServices({ key: composeKey, names: result.names });
    }).catch((reason) => {
      if (active) setComposeServices({ key: composeKey, error: dockerError(reason) });
    });
    return () => { active = false; };
  }, [composeId, composeKey, read]);
  const memberOrder = (project: DockerRow) => (snapshot?.resources.containers || []).filter((row) => project.members?.includes(row.id))
    .sort((a, b) => Number(!!a.running && a.health !== 'unhealthy') - Number(!!b.running && b.health !== 'unhealthy'));
  const composeMembers = selected && page === 'compose' ? memberOrder(selected) : [];
  const selectedServices = composeServices?.key === composeKey ? composeServices : undefined;
  const missingServices = (selectedServices?.names || []).filter((name) => !composeMembers.some((member) => member.service === name));
  const closeDrawer = () => {
    const trigger = selectedTrigger.current;
    setActiveView({ expanded: undefined });
    trigger?.focus({ preventScroll: true });
  };
  const version = snapshot ? 'Docker ' + snapshot.engine + (snapshot.compose ? ' · Compose ' + snapshot.compose : '') : '';
  const lastUpdated = tabState?.updated ? new Date(tabState.updated).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
  const tabPending = tabState?.state === 'pending';
  const tabError = tabState?.state === 'error' || tabState?.state === 'unverified' ? tabState : undefined;
  const proof = dialog?.kind === 'confirm' && server ? dockerConfirmation(dialog.command, server.name, !!isProduction) : '';
  const configDiff = dialog?.kind === 'confirm' && dialog.command.kind === 'compose' && dialog.command.action === 'save'
    && dialog.returnTo?.kind === 'config' ? dialog.returnTo.draft : undefined;
  return (<>
    {activeLogs && server && <DockerLogWorkspace name={activeLogs.name} server={server.name} request={activeLogs.request}
      read={read} followLogs={followLogs} onBack={backFromLogs} onExport={api.dockerExportLoadedLogs} onNotify={onNotify} />}
    <section className="docker-workspace" hidden={!!activeLogs} onKeyDown={(event) => {
      if (event.key === 'Escape' && !event.defaultPrevented && selected && !dialog) {
        event.preventDefault();
        closeDrawer();
      }
    }}>
      {page !== 'tools' && <><AppPageHeader className="desktop-page-header docker-header" title="容器管理" icon={<DockerIcon size={20} strokeWidth={1.5} />} truncateTitle
        titleExtra={<div className="row docker-server">
            <EntitySelect kind="server" aria-label="选择服务器" value={currentId || ''} disabled={working || !db.servers.length}
              onValueChange={(value) => { close(); setLogs(undefined); onServer(value); }}
              empty={{ value: '', label: '请选择服务器' }}
              options={db.servers.map((entry) => ({ value: entry.id, icon: entry.icon,
                label: entry.auth === 'alias' ? aliasAddresses[entry.id] || entry.alias : entry.host }))} />
            {snapshot && <small className={'docker-state docker-server-status ' + (error ? 'docker-state-warn' : 'docker-state-good')} title={error ? '刷新失败 · ' + version : version}>
              <i /><span>Docker {snapshot.engine}</span>{snapshot.compose && <span className="docker-server-compose"> · Compose {snapshot.compose}</span>}
            </small>}
        </div>}
        actions={<>
          {snapshot && <Button variant="ghost" size="icon-compact" title="存储与清理" aria-label="存储与清理" disabled={!ready('containers', 'images', 'networks', 'volumes') || !!error} onClick={() => open({ kind: 'cleanup' })}><DatabaseIcon size={16} /></Button>}
          {historyButton}
        </>} />
      <PageTabs<Page> className="service-workspace-tabs docker-tabs" aria-label="容器管理" value={page} onValueChange={showPage}
        items={tabs} idPrefix={id} controls={(value) => id + '-' + value + '-panel'} /></>}
      {toolsOpened && <div className="docker-tools" id={id + '-tools-panel'} hidden={page !== 'tools'}>
        <Suspense fallback={<>
          <AppPageHeader className="desktop-page-header docker-header" title="镜像工具" actions={historyButton}
            leading={<Button variant="ghost" size="icon-compact" aria-label="容器管理" onClick={() => showPage(previousResourcePage.current)}><ArrowLeft size={16} /></Button>} />
          <p className="empty" role="status">正在加载镜像工具…</p>
        </>}>
          <ImageWorkspace api={api} db={db} saved={saved} serviceId={serviceId} dataDir={dataDir} followLogs={followLogs}
            buildDraftVersion={buildDraftVersion} onBuildDraftChange={onBuildDraftChange}
            history={imageHistory} importServer={importRequest?.server} importSignal={importRequest?.id}
            historyTaskId={imageTaskFromHistory} historyAction={historyButton}
            onBackToResources={() => onLeaveImageTools(() => {
              setImageTaskFromHistory(undefined);
              showPage(previousResourcePage.current);
            })}
            onLeaveHistoryTask={(returnToHistory) => {
              setImageTaskFromHistory(undefined);
              if (returnToHistory) {
                const origin = historyOriginPage.current;
                if (origin === 'tools') open({ kind: 'jobs' });
                else onLeaveImageTools(() => { showPage(origin); open({ kind: 'jobs' }); });
              }
            }}
            onBackToImages={importRequest ? () => onLeaveImageTools(() => showPage('images')) : undefined} />
        </Suspense>
      </div>}
      {page !== 'tools' && <section className="docker-resource-panel" id={id + '-' + page + '-panel'} role="tabpanel" aria-labelledby={id + '-' + page}>
        <div className="docker-resources">
        {server ? <>
          {error && <div className="warning row spread wrap" role="alert"><span>{error}</span>
            <Button variant="neutral" size="compact" disabled={working} onClick={() => allowCredential ? open({ kind: 'credential' }) : void load(server.id, secrets.current.get(server.id))}>{allowCredential ? '输入 SSH 凭据' : '重试'}</Button></div>}
          {!snapshot && <p className="empty" role="status">{refreshing ? '正在连接服务器并读取 Docker 资源…' : requiresPassword ? '请输入 SSH 登录密码后读取 Docker 资源。' : error ? '检查连接和服务器 Docker 权限后重试。' : '正在准备读取 Docker 资源…'}</p>}
          {allowCredential && !error && <div className="row docker-credential-action"><Button variant="neutral" size="compact" onClick={() => open({ kind: 'credential' })}><KeyRound size={14} />输入 SSH 凭据</Button></div>}
          {snapshot && (monitoring ? <DockerResourceMonitor key={logServerKey} rows={snapshot.resources.containers} read={read}
            onBack={() => setMonitor(false)} onDetail={(id, name) => inspect('资源使用 · ' + name, { kind: 'stats', id })} /> : <>
            {snapshot.registrationWarning && <div className="warning row spread wrap" role="alert">
              <span>{snapshot.registrationWarning}{!snapshot.registrationCanRestore && ' 未找到可用备份，请检查数据目录中的原文件。'}</span>
              {snapshot.registrationCanRestore && <Button variant="neutral" size="compact" disabled={working || busy || refreshing}
                onClick={() => open({ kind: 'restore-compose' })}>恢复 Compose 登记</Button>}
            </div>}
            {snapshot.registrationRebindWarning && <div className="warning" role="alert">{snapshot.registrationRebindWarning}</div>}
            {snapshot.registrationRebind && <div className="warning row spread wrap">
              <span>服务器连接信息已变更，原 Compose 登记待确认。</span>
              <Button variant="neutral" size="compact" disabled={locked} onClick={() => {
                const rebind = snapshot.registrationRebind!;
                confirm('沿用 Compose 登记', { kind: 'compose-rebind', revision: rebind.revision },
                  rebind.projects.map(({ name, files }) => [name, files.join('、')]),
                  '请确认当前连接对应原项目。校验配置路径通过后，将更新本机登记。');
              }}>沿用 Compose 登记</Button>
            </div>}
            <div className="row spread wrap docker-toolbar">
              <div className="row wrap">
                <div className="row">
                  <label className="search-box"><Search size={15} /><input type="search" aria-label={'搜索' + (dockerTabs.find((item) => item.value === page)?.label || '资源')}
                    placeholder={'搜索' + (dockerTabs.find((item) => item.value === page)?.label || '资源')}
                    value={activeView.query} onChange={(e) => setActiveView({ query: e.target.value })} /></label>
                  <select value={activeFilter} aria-label="筛选状态" onChange={(e) => setActiveView({ filter: e.target.value })}>
                    <option value="">全部</option>{filterOptions.map((state) => <option key={state} value={state}>{state}</option>)}
                  </select>
                </div>
                {page === 'containers' && <label className="row docker-group-option"><input type="checkbox" checked={!!activeView.grouped}
                  onChange={(e) => setActiveView({ grouped: e.target.checked })} />按项目分组</label>}
              </div>
              <div className="row wrap">
                <small className="docker-updated" aria-live="polite">{tabPending && !error ? '正在读取…'
                  : lastUpdated ? (tabError || error ? '上次更新 ' : '更新于 ') + lastUpdated : ''}</small>
                <Button variant="ghost" size="icon-compact" aria-label="刷新" title={refreshing ? '正在刷新' : '刷新'} aria-busy={refreshing} disabled={working}
                  onClick={() => void load(server.id, secrets.current.get(server.id))}><RefreshCw size={15} className={refreshing ? 'docker-refreshing' : undefined} /></Button>
                {page === 'containers' && <Button variant="neutral" size="compact" disabled={requiresPassword}
                  onClick={() => setMonitor(true)}>资源监控</Button>}
                {page === 'containers' && <Button size="compact" disabled={locked || !canRun || !snapshot.resources.images.length} onClick={() => startForm()}><Plus size={14} />运行容器</Button>}
                {page === 'images' && <>
                  <Button variant="neutral" size="compact" onClick={() => {
                    setImportRequest((old) => ({ server: server.id, id: (old?.id || 0) + 1 }));
                    showPage('tools');
                  }}><Upload size={15} />导入镜像包</Button>
                  <Button size="compact" disabled={locked} onClick={() => form('拉取镜像', [
                    { name: 'name', label: '镜像名与标签', placeholder: 'nginx:1.27-alpine' },
                    { name: 'platform', label: '平台', optional: true, options: [{ value: '', label: '服务器默认' }, { value: 'linux/amd64', label: 'linux/amd64' }, { value: 'linux/arm64', label: 'linux/arm64' }] },
                  ], (value) => ({ kind: 'image-pull', name: value.name.trim(), platform: value.platform }))}><Plus size={14} />拉取镜像</Button>
                </>}
                {page === 'compose' && <>
                  <Button variant="neutral" size="compact" disabled={locked || !snapshot.compose} onClick={() => composeRegister(false)}>关联已有项目</Button>
                  <Button size="compact" disabled={locked || !snapshot.compose} onClick={() => composeRegister(true)}><Plus size={14} />导入 Compose</Button>
                </>}
                {page === 'networks' && <Button size="compact" disabled={locked} onClick={() => form('创建网络', [
                  { name: 'name', label: '网络名称' }, { name: 'subnet', label: '子网（CIDR）', placeholder: '172.24.0.0/16', optional: true },
                ], (value) => ({ kind: 'network-create', name: value.name.trim(), subnet: value.subnet.trim() || undefined }))}><Plus size={14} />创建网络</Button>}
                {page === 'volumes' && <Button size="compact" disabled={locked} onClick={() => form('创建数据卷', [{ name: 'name', label: '数据卷名称' }],
                  (value) => ({ kind: 'volume-create', name: value.name.trim() }))}><Plus size={14} />创建数据卷</Button>}
              </div>
            </div>
            {tabError && <div className="warning row spread wrap" role="alert">
              <span>{tabError.reason}{tabError.state === 'error' && lastUpdated && ' 正在显示上次读取的清单。'}</span>
              <Button variant="neutral" size="compact" disabled={working || refreshing}
                onClick={() => void load(server.id, secrets.current.get(server.id), [page])}>重试此页</Button>
            </div>}
            {page === 'compose' && tabState?.state === 'ready' && !snapshot.compose && <p className="notice">该服务器未检测到 Docker Compose V2。</p>}
            <DockerResourceTable page={page} filtered={filtered} activeView={activeView} setActiveView={setActiveView}
              resources={resources} selectedTrigger={selectedTrigger} drawerClose={drawerClose} id={id}
              getMenu={getMenu} tabPending={tabPending} error={error}
              onScroll={(top) => scrollPositions.current.set(activeViewKey, top)}
              emptyText={items.length ? '没有匹配的资源，请调整搜索或筛选。'
                : error || tabError?.state === 'error' ? '当前清单读取失败，请重试。'
                : tabError ? '容器引用尚未确认，请刷新后重试。'
                : tabPending ? '正在读取当前清单…' : '当前服务器暂无资源。'} />
          </>)}
        </> : db.servers.length ? <p className="empty" role="status">请先选择服务器。</p>
          : <div className="empty"><p>尚未配置服务器。</p><Button variant="neutral" size="compact" onClick={onOpenServers}>打开服务器管理</Button></div>}
        </div>
        {selected && <aside key={page} id={id + '-drawer'} className="docker-drawer" aria-labelledby={id + '-drawer-title'}>
          <header className="row spread">
            <div className="docker-drawer-heading"><h2 id={id + '-drawer-title'}>{resourceDisplayName(selected, page)}</h2>
              {selectedSubtitle && <p className="note path" title={selectedSubtitle}>{selectedSubtitle}</p>}
            </div>
            <Button ref={drawerClose} variant="ghost" size="icon-compact" aria-label="关闭资源详情" title="关闭资源详情" onClick={closeDrawer}><X size={16} /></Button>
          </header>
          <div key={selected.id} className="docker-drawer-body">
            <DockerResourceDetails onCopy={onCopy} row={page === 'compose' ? { ...selected, lists: selected.lists?.filter((entry) => entry.label !== '服务'),
              facts: selected.facts.filter(([label]) => label !== '服务') } : selected}
              summary={page === 'containers' ? [
                ['状态', selected.state + (selected.health && healthLabels[selected.health] ? ' · ' + healthLabels[selected.health] : '')],
                ...(runtimeLabel(selected) ? [['运行情况', runtimeLabel(selected)] as [string, string]] : []),
                ['归属', containerOwner(selected)],
              ] : page === 'compose' ? [['状态', selected.state + (selected.containerCounts?.total ? ' · ' + selected.containerCounts.running + '/' + selected.containerCounts.total : '')]]
                : page === 'volumes' ? [
                  ['使用情况', selected.columns[0]], ['范围', selected.columns[1]],
                  ...(selected.name.length > 28 ? [['卷名', selected.name] as [string, string]] : []),
                  ...(selected.createdAt ? [['创建时间', dateLabel(selected.createdAt)] as [string, string]] : []),
                ] : []} />
              {page === 'compose' && tabState?.state !== 'unverified' && <section className="docker-detail-group">
              <h3>{selectedServices?.names ? '服务' : '已创建的服务'}</h3>
              <ul className="docker-detail-tags">
                {missingServices.map((name) => <li key={name} className="docker-detail-tag docker-member-warn">{name} · 未创建</li>)}
                {composeMembers.map((member) => <li key={member.id}
                className={'docker-detail-tag docker-member-' + (member.running && member.health !== 'unhealthy' ? 'good' : 'warn')}>
                {member.service || member.name} · {member.health === 'unhealthy' ? '不健康' : member.state}
              </li>)}</ul>
              {!composeMembers.length && !missingServices.length && <p className="note">暂无已创建的服务容器。</p>}
              {selectedServices?.error && <p className="note">{selectedServices.error}</p>}
              {composeId && !selectedServices && <p className="note" role="status">正在读取配置中的服务…</p>}
              {selected.configFiles && selected.configFiles.length !== 1 && <p className="note">
                {selected.configFiles.length ? '包含多个配置文件，请在服务器编辑原文件。' : '未找到服务器上的配置文件。'}
              </p>}
            </section>}
            {drawerReasons.length > 0 && <p className="note docker-detail-footer">{drawerReasons.join(' ')}</p>}
          </div>
          <footer className="row docker-drawer-actions">
            {drawerPrimary.map((action) => {
              const lifecycle = lifecycleKind(action.label);
              const stop = lifecycle === 'stop' || action.label === '断开容器';
              return <span key={action.label} title={action.reason}>
                <Button variant={stop ? 'stop' : action.label === '服务与日志' ? 'default' : 'neutral'}
                  data-docker-lifecycle={lifecycle} size="compact" disabled={action.disabled} aria-description={action.reason}
                  onClick={action.onClick}>{action.label}</Button>
              </span>;
            })}
            {drawerMore.length > 0 && <MoreMenu label="更多操作" actions={drawerMore} iconOnly trigger="···" />}
          </footer>
        </aside>}
      </section>}
      {dialog?.kind === 'credential' && server && <Modal title={'连接服务器 · ' + server.name} onClose={close} footer={<>
        <Button variant="neutral" onClick={close}>取消</Button>
        <Button disabled={server.auth === 'password' && !credentials} onClick={() => {
          const supplied = credentials;
          close();
          void load(server.id, supplied);
        }}>连接</Button>
      </>}>
        <Field label={server.auth === 'password' ? 'SSH 登录密码' : 'SSH 私钥口令'}><input type="password" autoComplete="off" value={credentials} onChange={(e) => setCredentials(e.target.value)} /></Field>
        <p className="note">{server.credentialMode === 'windows' ? '连接成功后通过 Windows 加密保存。' : '仅在当前容器管理页面使用。'}</p>
      </Modal>}
      {dialog?.kind === 'run' && snapshot && <Suspense fallback={<Modal title="运行容器" wide size="form" onClose={close}>
        <p className="note" role="status">正在加载容器配置…</p>
      </Modal>}>
        <DockerRunForm snapshot={snapshot} seed={dialog.seed} onClose={close}
          onPreview={(config) => confirm('确认运行容器', { kind: 'run', config }, runDetails(config),
            config.ports.some((row) => !row.address) ? dockerDefaultPortBinding : undefined)} />
      </Suspense>}
      {dialog?.kind === 'form' && <DockerActionForm title={dialog.title} fields={dialog.fields} note={dialog.note} draft={dialog.draft} guardChanges={dialog.guardChanges} onClose={close}
        onSubmit={(values) => {
          const command = dialog.build(values);
          const details = dialog.fields.filter((field) => !field.yaml).map((field): [string, string] => [
            field.label, field.options?.find((option) => option.value === values[field.name])?.label || values[field.name],
          ]);
          const canReturn = command.kind === 'compose-register' || (command.kind === 'volume' && command.action === 'restore-copy');
          confirm('确认' + dialog.title, command, details, dialog.note, canReturn ? { ...dialog, draft: values } : undefined);
        }} />}
      {dialog?.kind === 'confirm' && server && <Modal title={dialog.title} wide={dialog.command.kind === 'run' || !!configDiff} onClose={dismissConfirmation} closeDisabled={working} footer={<>
        <Button variant="neutral" onClick={() => dialog.command.kind === 'run' ? startForm(dialog.command.config) : dismissConfirmation()} disabled={working}>
          {dialog.returnTo?.kind === 'cleanup' ? '返回清理选择' : dialog.command.kind === 'run' || dialog.returnTo ? '返回编辑' : '取消'}
        </Button>
        <Button variant={isStopAction(dialog.command) ? 'stop' : 'default'}
          onClick={() => void launch(dialog.command)} disabled={locked || (!!proof && confirmation !== proof)}>
          {dialog.command.kind === 'run' ? '创建并运行' : '确认执行'}
        </Button>
      </>}>
        <div className="docker-modal-stack">
          <p className="note">{server.name}{isProduction ? ' · 正式服务器' : ''}</p>
          {dialog.message && <p className="notice">{dialog.message}</p>}
          {!!dialog.details.length && <dl className="docker-confirm-facts">{dialog.details.map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{value || '—'}</dd></div>)}</dl>}
          {configDiff && <DockerComposeDiff draft={configDiff} />}
          {proof && <Field label={'输入 ' + proof + ' 确认'}><input value={confirmation} onChange={(event) => setConfirmation(event.target.value)} /></Field>}
          {dialogError && <p role="alert" className="warning">{dialogError}</p>}
        </div>
      </Modal>}
      {dialog?.kind === 'read' && <DockerReadModal title={dialog.title} request={dialog.request} read={read} onClose={close} />}
      {dialog?.kind === 'restore-compose' && <Modal title="恢复 Compose 登记" onClose={close} closeDisabled={working} footer={<>
        <Button variant="neutral" disabled={working} onClick={close}>取消</Button>
        <Button busy={working} disabled={working || busy} onClick={() => void restoreCompose()}>从备份恢复</Button>
      </>}>
        <p>恢复本机 Docker 管理中的 Compose 项目登记。损坏的原文件会留在数据目录，供排查使用。</p>
        {dialogError && <p className="warning" role="alert">{dialogError}</p>}
      </Modal>}
      {dialog?.kind === 'config' && <DockerComposeEditor name={dialog.row.id} files={dialog.row.configFiles} read={read}
        locked={!!dialog.row.protected || locked} draft={dialog.draft} onClose={close}
        onApply={(draft) => confirm('应用配置', { kind: 'compose', id: dialog.row.id, action: 'up' }, [['项目', dialog.row.name]],
          '将应用服务器上已保存的配置，可能会创建或重建项目容器。', { ...dialog, draft })}
        onSave={(draft) => confirm('确认保存 Compose 配置', { kind: 'compose', id: dialog.row.id, action: 'save', yaml: draft.yaml, revision: draft.revision },
          [['项目', dialog.row.name]], undefined, { ...dialog, draft })} />}
      {dialog?.kind === 'members' && <Modal title={'服务与日志 · ' + dialog.row.name} wide onClose={close} footer={<Button variant="neutral" onClick={close}>关闭</Button>}>
        <div ref={membersList} className="docker-modal-stack">
          {memberOrder(dialog.row).map((row) => (
            <div className="row spread wrap docker-task-row" key={row.id}>
              <span>{row.name} · {row.state}</span>
              <div className="row wrap">
                <Button variant="neutral" size="compact" data-docker-member-log={row.id} onClick={() => openLogs(row)}>日志</Button>
                {(['start', 'stop', 'restart'] as const).map((action) => <Button size="compact" variant={action === 'stop' ? 'stop' : 'neutral'} key={action} data-docker-lifecycle={action}
                  disabled={locked || !!dialog.row.protected || (action === 'start' ? !!row.running : !row.running)}
                  onClick={() => confirm(operationLabels[action] + '服务', { kind: 'container', id: row.id, project: dialog.row.id, action }, [['容器', row.name]])}>
                  {operationLabels[action]}
                </Button>)}
              </div>
            </div>
          ))}
          {!dialog.row.members?.length && <p className="note">当前项目没有容器。应用配置后可管理服务。</p>}
        </div>
      </Modal>}
      {dialog?.kind === 'cleanup' && snapshot && <DockerCleanup snapshot={snapshot} read={read} selectedKeys={dialog.selectedKeys}
        onClose={close} onVolumes={() => { close(); showPage('volumes'); }}
        onReview={(entries, details, selectedKeys) => confirm('确认清理资源', { kind: 'cleanup', entries }, details,
          '执行前会再次核对资源状态、引用关系和镜像标签。',
          { kind: 'cleanup', selectedKeys })} />}
      <DockerTaskHistory api={api} open={dialog?.kind === 'jobs'} selectedKey={dialog?.kind === 'jobs' ? dialog.key : undefined}
        dockerJobs={jobs} dockerError={jobError} imageHistory={imageHistory} followLogs={followLogs} configuredServers={db.servers}
        onSelect={openTaskFromHistory} onClose={close} />
    </section>
  </>);
}
