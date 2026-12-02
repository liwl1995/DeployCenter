import { ChevronDown, ChevronRight, Clock3, Container, Database as DatabaseIcon, Layers, Network, Plus, RefreshCw, Search, Server as ServerIcon, Upload } from 'lucide-react';
import { Fragment, lazy, Suspense, useCallback, useEffect, useId, useRef, useState } from 'react';
import { AppPageHeader } from './design/shell/AppPageHeader';
import { workspaceIcons } from './design/shell/workspace-icons';
import { Button } from './design/ui/button';
import { PageTabs } from './design/ui/page-tabs';
import { DockerActionForm, DockerCleanup, DockerComposeEditor, DockerLogWorkspace, DockerReadModal, dockerError, type TextField } from './DockerDialogs';
import { DockerPortSummary, DockerResourceDetails, shortDockerId } from './DockerResourceDetails';
import { dockerConfirmation, dockerTabs, type DockerJob, type DockerRead, type DockerRow, type DockerRun, type DockerSnapshot, type DockerTab, type DockerWrite } from './docker-management';
import { DockerRunForm } from './DockerRunForm';
import { MoreMenu, type MenuAction } from './EntityActions';
import { VirtualLogs } from './LogViewer';
import type { Database } from './model';
import type { DesktopAPI } from './platform';
import { Badge, Field, Modal } from './ui';

type Page = DockerTab | 'tools';
type Dialog =
  | { kind: 'credential' }
  | { kind: 'run'; seed: Partial<DockerRun> }
  | { kind: 'form'; title: string; fields: TextField[]; build: (values: Record<string, string>) => DockerWrite; note?: string }
  | { kind: 'confirm'; title: string; command: DockerWrite; details: [string, string][]; message?: string }
  | { kind: 'read'; title: string; request: DockerRead }
  | { kind: 'config'; row: DockerRow }
  | { kind: 'members'; row: DockerRow }
  | { kind: 'cleanup' }
  | { kind: 'jobs'; id?: string };

const icons = { containers: Container, images: Layers, compose: Layers, networks: Network, volumes: DatabaseIcon };
const DockerIcon = workspaceIcons.images;
const ImageWorkspace = lazy(() => import('./ImageWorkspace').then(({ ImageWorkspace }) => ({ default: ImageWorkspace })));
const columns: Record<DockerTab, [string, string, string, string]> = {
  containers: ['名称 / 镜像', '状态', '归属', '端口'],
  images: ['镜像', '使用情况', '大小', '镜像 ID'],
  compose: ['项目 / 目录', '状态', '服务', '容器'],
  networks: ['名称', '驱动', '子网', '连接容器'],
  volumes: ['名称', '驱动', '使用情况', '范围'],
};
const statuses: Record<DockerJob['status'], string> = {
  running: '执行中', done: '已完成', failed: '失败', unknown: '结果待核实', cancelled: '已取消',
};
const tabs = [...dockerTabs, { value: 'tools' as const, label: <span className="row"><Layers size={14} />镜像工具</span> }];

function runDetails(config: DockerRun): [string, string][] {
  return [
    ['容器', config.name], ['镜像', config.image], ['网络', config.network], ['重启策略', config.restart],
    ['端口映射', config.ports.map((row) => (row.address ? row.address + ':' : '') + row.host + ' → ' + row.container + '/' + row.protocol).join('、') || '—'],
    ['环境变量', config.env.map((row) => row.key + '=••••••').join('、') || '—'],
    ['挂载', config.mounts.map((row) => row.source + ' → ' + row.target + (row.readonly ? '（只读）' : '（读写）')).join('、') || '—'],
    ['CPU / 内存', (config.cpu || '不限') + ' / ' + (config.memory ? config.memory + ' MiB' : '不限')],
    ['命令参数', config.args.length ? config.args.length + ' 项' : '使用镜像默认值'],
  ];
}

export function DockerWorkspace({ api, db, serviceId, saved, followLogs, dataDir, serverId, onServer, onCredentialSaved, onOpenServers }: {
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
}) {
  const id = useId();
  const [page, setPage] = useState<Page>('containers');
  const [toolsOpened, setToolsOpened] = useState(false);
  const [importRequest, setImportRequest] = useState<{ server: string; id: number }>();
  const [dialog, setDialog] = useState<Dialog>();
  const [result, setResult] = useState<Record<string, DockerSnapshot>>({});
  const [error, setError] = useState('');
  const [working, setWorking] = useState(false);
  const [jobs, setJobs] = useState<DockerJob[]>([]);
  const [jobOnly, setJobOnly] = useState(false);
  const [dialogError, setDialogError] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [credentials, setCredentials] = useState('');
  const [aliasAddresses, setAliasAddresses] = useState<Record<string, string>>({});
  const [view, setView] = useState<Record<string, { query: string; filter: string; expanded?: string }>>({});
  const secrets = useRef(new Map<string, string>());
  const refreshAfterJob = useRef(new Map<string, string>());
  const requestId = useRef(0);
  const [logs, setLogs] = useState<{ name: string; request: DockerRead }>();
  const resources = useRef<HTMLElement>(null);
  const logOrigin = useRef<{ scrollTop: number; focus: HTMLElement | null; members?: Extract<Dialog, { kind: 'members' }> }>(undefined);
  const server = db.servers.find((item) => item.id === serverId);
  const currentId = server?.id;
  const auth = server?.auth;
  const credentialMode = server?.credentialMode;
  const snapshot = currentId ? result[currentId] : undefined;
  const isProduction = !!server && (snapshot?.production || db.targets.some((target) => target.serverId === currentId && target.production));
  const busy = jobs.some((job) => job.status === 'running');
  const locked = working || busy || !!error;
  const activeViewKey = currentId + ':' + page;
  const activeView = view[activeViewKey] || { query: '', filter: '' };
  const setActiveView = (patch: Partial<typeof activeView>) => setView((previous) => ({ ...previous, [activeViewKey]: { ...activeView, ...patch } }));

  const read = useCallback((request: DockerRead) => {
    if (!currentId) return Promise.reject(new Error('请选择服务器'));
    return api.dockerRead(currentId, secrets.current.get(currentId) || '', request);
  }, [api, currentId]);
  const load = useCallback(async (target: string, supplied = '') => {
    const sequence = ++requestId.current;
    setWorking(true);
    setError('');
    try {
      const response = await api.dockerRead(target, supplied, { kind: 'list' });
      if (response.kind === 'list' && response.credentialSaved) onCredentialSaved(target);
      if (sequence === requestId.current && response.kind === 'list') {
        if (response.credentialSaved) secrets.current.delete(target);
        else if (supplied) secrets.current.set(target, supplied);
        setResult((previous) => ({ ...previous, [target]: response.snapshot }));
      }
    } catch (reason) {
      if (sequence === requestId.current) setError(dockerError(reason));
    } finally {
      if (sequence === requestId.current) setWorking(false);
    }
  }, [api, onCredentialSaved]);
  const requiresPassword = auth === 'password' && credentialMode === 'ask' && !!currentId && !secrets.current.has(currentId);
  const credentialError = /请输入 SSH 登录密码|已存凭据无法解密|认证失败|private\s*key|passphrase/i.test(error);
  const allowCredential = server && auth !== 'alias' && !working &&
    (requiresPassword || credentialError || (!snapshot && auth === 'key' && !!error));
  useEffect(() => {
    setError('');
    setWorking(false);
    if (currentId && (auth !== 'password' || credentialMode === 'windows' || secrets.current.has(currentId)))
      void load(currentId, secrets.current.get(currentId));
    return () => { requestId.current++; };
  }, [currentId, load, auth, credentialMode]);
  useEffect(() => () => { secrets.current.clear(); }, []);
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

  useEffect(() => {
    let alive = true;
    let running = '';
    let timer: ReturnType<typeof setTimeout>;
    const check = async () => {
      try {
        const items = await api.dockerJobs();
        if (!alive) return;
        setJobs(items);
        let refreshCurrent = !!running && !items.some((job) => job.id === running && job.status === 'running');
        for (const job of items) if (job.status !== 'running' && refreshAfterJob.current.has(job.id)) {
          refreshCurrent ||= refreshAfterJob.current.get(job.id) === currentId;
          refreshAfterJob.current.delete(job.id);
        }
        if (refreshCurrent) {
          if (currentId && (secrets.current.has(currentId) || !requiresPassword)) void load(currentId, secrets.current.get(currentId));
        }
        running = items.find((job) => job.status === 'running')?.id || '';
      } catch { /* 例如数据迁移期间，任务视图保持最后一次有效状态。 */ }
      if (alive) timer = setTimeout(check, running ? 700 : 1400);
    };
    void check();
    return () => { alive = false; clearTimeout(timer); };
  }, [api, currentId, load, requiresPassword]);
  useEffect(() => api.onEvent((event) => {
    if (event.kind === 'image-job' && event.job.kind === 'import' && event.job.status === 'success' &&
        currentId && !requiresPassword && event.job.server === server?.name) void load(currentId, secrets.current.get(currentId));
  }), [api, currentId, load, requiresPassword, server?.name]);

  const open = (next: Dialog) => { setDialogError(''); setDialog(next); };
  const close = () => { setCredentials(''); setDialog(undefined); setDialogError(''); };
  const showPage = (next: Page) => {
    if (next === 'tools') setToolsOpened(true);
    setPage(next);
  };
  const confirm = (title: string, command: DockerWrite, details: [string, string][] = [], message?: string) => {
    setConfirmation('');
    open({ kind: 'confirm', title, command, details, message });
  };
  const form = (title: string, fields: TextField[], build: (values: Record<string, string>) => DockerWrite, note?: string) =>
    open({ kind: 'form', title, fields, build, note });
  const inspect = (title: string, request: DockerRead) => open({ kind: 'read', title, request });
  const openLogs = (row: DockerRow) => {
    logOrigin.current = { scrollTop: resources.current?.scrollTop || 0,
      focus: document.activeElement instanceof HTMLElement ? document.activeElement : null,
      members: dialog?.kind === 'members' ? dialog : undefined };
    close();
    setLogs({ name: row.name, request: { kind: 'logs', id: row.id } });
  };
  const backFromLogs = () => {
    const origin = logOrigin.current;
    setLogs(undefined);
    if (origin?.members) open(origin.members);
    requestAnimationFrame(() => {
      if (resources.current && origin) resources.current.scrollTop = origin.scrollTop;
      if (origin?.focus?.isConnected) origin.focus.focus({ preventScroll: true });
    });
  };
  const launch = async (command: DockerWrite) => {
    if (!currentId || working) return;
    setWorking(true);
    setDialogError('');
    try {
      const job = await api.dockerStart(currentId, secrets.current.get(currentId) || '', command, confirmation);
      refreshAfterJob.current.set(job.id, currentId);
      setJobs((previous) => [job, ...previous.filter((entry) => entry.id !== job.id)]);
      setJobOnly(false);
      open({ kind: 'jobs', id: job.id });
    } catch (reason) {
      setDialogError(dockerError(reason));
    } finally {
      setWorking(false);
    }
  };
  const startForm = (seed: Partial<DockerRun> = {}) => open({ kind: 'run', seed });
  const composeRegister = (importing: boolean) => form(importing ? '导入 Compose' : '关联已有项目', [
    { name: 'name', label: '项目名称', placeholder: 'web-demo' },
    { name: 'directory', label: '服务器项目目录', placeholder: '/srv/compose/web-demo' },
    ...(importing ? [{ name: 'yaml', label: 'compose.yaml', yaml: true }] : []),
  ], (values) => ({ kind: 'compose-register', name: values.name.trim(), directory: values.directory.trim(), yaml: importing ? values.yaml : undefined }),
  importing ? '服务器校验通过后保存到项目目录。导入后可在项目列表应用配置。' : '使用服务器目录中已有的 Compose 配置。');

  const getMenu = (tab: DockerTab, row: DockerRow): MenuAction[] => {
    const protect = !!row.protected || locked;
    const command = (label: string, write: DockerWrite, disabled = locked, message?: string, destructive = false): MenuAction =>
      ({ label, onClick: () => confirm(label, write, [['资源', row.name]], message), disabled, reason: disabled ? row.protected : undefined, destructive });
    const label = (name: string, onClick: () => void, disabled = false): MenuAction => ({ label: name, onClick, disabled });
    if (tab === 'containers') {
      const imageId = row.facts.find(([name]) => name === '镜像 ID')?.[1];
      const source = snapshot?.resources.images.find((item) => item.facts[0][1] === imageId);
      const lifecycle = (name: string, action: Extract<DockerWrite, { kind: 'container' }>['action'], disabled: boolean) =>
        command(name, { kind: 'container', id: row.id, action }, protect || disabled);
      return [
        label('查看日志', () => openLogs(row)),
        label('资源使用', () => inspect('资源使用 · ' + row.name, { kind: 'stats', id: row.id }), !row.running),
        label('查看进程（只读）', () => inspect('容器进程 · ' + row.name, { kind: 'top', id: row.id }), !row.running),
        lifecycle('启动', 'start', !!row.running || row.state === '已暂停'), lifecycle('停止', 'stop', !row.running),
        lifecycle('重启', 'restart', !row.running), row.state === '已暂停' ? lifecycle('恢复运行', 'unpause', false) : lifecycle('暂停', 'pause', !row.running),
        label('重命名', () => form('重命名容器', [{ name: 'name', label: '新容器名称', value: row.name }],
          (value) => ({ kind: 'container', id: row.id, action: 'rename', name: value.name.trim() })), protect),
        label('复制为新容器', () => {
          if (!source) return;
          const restart = row.facts.find(([name]) => name === '重启策略')?.[1] as DockerRun['restart'] | undefined;
          const network = row.facts.find(([name]) => name === '网络')?.[1].split('、')[0];
          startForm({ name: row.name + '-copy', image: source.id,
            ...(restart && ['no', 'always', 'unless-stopped', 'on-failure'].includes(restart) ? { restart } : {}),
            ...(snapshot?.resources.networks.some((item) => item.name === network && item.protected !== '由 Compose 项目管理') ? { network } : {}) });
        }, protect || !source),
        command('删除容器', { kind: 'container', action: 'rm', id: row.id }, locked || !row.removable, '删除容器可写层，保留镜像和数据卷。', true),
      ];
    }
    if (tab === 'images') return [
      label('运行容器', () => startForm({ image: row.id }), locked),
      label('添加标签', () => form('添加镜像标签', [{ name: 'name', label: '仓库名与新标签', placeholder: 'nginx:review' }],
        (values) => ({ kind: 'image', id: row.id, action: 'tag', name: values.name.trim() })), locked),
      command('推送至仓库', { kind: 'image', action: 'push', id: row.id }, locked || row.id.startsWith('sha256:'), '使用服务器上已有的仓库凭据推送当前标签。'),
      command('导出到本机', { kind: 'image', action: 'save', id: row.id }, locked),
      command('删除镜像', { kind: 'image', action: 'rm', id: row.id }, locked || !row.removable, '删除未引用的镜像标签。', true),
    ];
    if (tab === 'compose') return [
      label('服务与日志', () => open({ kind: 'members', row })),
      label('查看配置', () => open({ kind: 'config', row })),
      label('校验配置', () => inspect('校验配置 · ' + row.name, { kind: 'compose-check', id: row.id })),
      command('拉取服务镜像', { kind: 'compose', action: 'pull', id: row.id }, protect),
      command('应用配置', { kind: 'compose', action: 'up', id: row.id }, protect, '可能会创建或重建项目容器。'),
      command('启动已有容器', { kind: 'compose', action: 'start', id: row.id }, protect || !row.members?.length),
      command('停止项目', { kind: 'compose', action: 'stop', id: row.id }, protect || !row.members?.length),
      command('重启项目', { kind: 'compose', action: 'restart', id: row.id }, protect || !row.members?.length),
      command('移除项目容器', { kind: 'compose', action: 'rm', id: row.id }, protect || !row.members?.length, '停止并移除项目容器，保留镜像和数据卷。', true),
    ];
    if (tab === 'networks') {
      const members = new Set(row.members);
      const independent = snapshot?.resources.containers.filter((entry) => !entry.protected) || [];
      const action = (name: string, connecting: boolean) => {
        const options = independent.filter((entry) => connecting !== members.has(entry.id)).map((entry) => ({ value: entry.id, label: entry.name }));
        return label(name, () => form(name, [{ name: 'id', label: '容器', options }],
          (values) => ({ kind: 'network', action: connecting ? 'connect' : 'disconnect', id: row.id, container: values.id })),
        protect || !options.length);
      };
      return [action('连接容器', true), action('断开容器', false),
        command('删除网络', { kind: 'network', action: 'rm', id: row.id }, locked || !row.removable, undefined, true)];
    }
    return [
      command('备份到本机', { kind: 'volume', action: 'backup', id: row.id }, locked || !row.removable, '备份未引用的数据卷。服务器需已有 busybox:1.37。'),
      command('从备份恢复', { kind: 'volume', action: 'restore', id: row.id }, locked || !row.removable, '将备份写入空卷。服务器需已有 busybox:1.37。', true),
      command('删除数据卷', { kind: 'volume', action: 'rm', id: row.id }, locked || !row.removable, '将永久删除卷和其中的文件。', true),
    ];
  };

  const items = page === 'tools' ? [] : snapshot?.resources[page] || [];
  const filtered = items.filter((row) => {
    const query = activeView.query.trim().toLowerCase();
    return (!activeView.filter || [row.state, ...row.columns].includes(activeView.filter)) &&
      (!query || [row.name, row.id, row.subtitle || '', ...row.columns].some((part) => part.toLowerCase().includes(query)));
  });
  const availableFilters = [...new Set(items.flatMap((row) => page === 'containers' ? [row.state, row.columns[0]] : [row.state]))];
  const activeJob = dialog?.kind === 'jobs' ? jobs.find((job) => job.id === dialog.id) : undefined;
  const proof = dialog?.kind === 'confirm' && server ? dockerConfirmation(dialog.command, server.name, !!isProduction) : '';
  return (<>
    {logs && server && <DockerLogWorkspace name={logs.name} server={server.name} request={logs.request} read={read} followLogs={followLogs} onBack={backFromLogs} />}
    <section className="docker-workspace" hidden={!!logs && !!server}>
      <AppPageHeader className="desktop-page-header" title="容器管理" icon={<DockerIcon size={20} strokeWidth={1.5} />} truncateTitle
        actions={<Button variant="neutral" size="compact" onClick={() => { setJobOnly(false); open({ kind: 'jobs' }); }}><Clock3 size={15} />任务记录{busy ? ' · 执行中' : ''}</Button>} />
      <div className="row spread docker-server">
        <div className="row docker-server-context">
          <div className="row">
            <label htmlFor={id + '-server'} className="row muted"><ServerIcon size={16} />服务器</label>
            <select id={id + '-server'} aria-label="选择服务器" value={currentId || ''} disabled={working || !db.servers.length}
              onChange={(event) => { close(); setLogs(undefined); onServer(event.target.value); }}>
              <option value="">请选择服务器</option>
              {db.servers.map((entry) => <option key={entry.id} value={entry.id}>
                {entry.auth === 'alias' ? aliasAddresses[entry.id] || entry.alias : entry.host}
              </option>)}
            </select>
          </div>
          {snapshot && <div className="row docker-server-status"><span className="docker-state docker-state-good"><i />Docker 可用</span>
            <small title={'Docker ' + snapshot.engine + (snapshot.compose ? ' · Compose ' + snapshot.compose : '')}>Docker {snapshot.engine}{snapshot.compose && ' · Compose ' + snapshot.compose}</small></div>}
        </div>
        {(snapshot || allowCredential) && <div className="row docker-server-actions">
          {snapshot && <Button variant="ghost" size="compact" onClick={() => open({ kind: 'cleanup' })}><DatabaseIcon size={15} />存储与清理</Button>}
          {allowCredential && <Button variant="neutral" size="compact" disabled={working} onClick={() => open({ kind: 'credential' })}>输入 SSH 凭据</Button>}
        </div>}
      </div>
      <PageTabs<Page> className="service-workspace-tabs docker-tabs" aria-label="容器管理" value={page} onValueChange={showPage}
        items={tabs} idPrefix={id} controls={(value) => id + '-' + value + '-panel'} />
      {toolsOpened && <div className="docker-tools" id={id + '-tools-panel'} role="tabpanel" aria-labelledby={id + '-tools'} hidden={page !== 'tools'}>
        <Suspense fallback={<p className="empty" role="status">正在加载镜像工具…</p>}>
          <ImageWorkspace api={api} db={db} saved={saved} serviceId={serviceId} dataDir={dataDir} followLogs={followLogs} embedded
            importServer={importRequest?.server} importSignal={importRequest?.id} />
        </Suspense>
      </div>}
      {page !== 'tools' && <section ref={resources} className="docker-resources" id={id + '-' + page + '-panel'} role="tabpanel" aria-labelledby={id + '-' + page}>
        {server ? <>
          {error && <div className="warning row spread wrap" role="alert"><span>{error}</span>
            <Button variant="neutral" size="compact" disabled={working} onClick={() => allowCredential ? open({ kind: 'credential' }) : void load(server.id, secrets.current.get(server.id))}>重试</Button></div>}
          {!snapshot && <p className="empty" role="status">{working ? '正在连接服务器并读取 Docker 资源…' : requiresPassword ? '请输入 SSH 登录密码后读取 Docker 资源。' : error ? '检查连接和服务器 Docker 权限后重试。' : '正在准备读取 Docker 资源…'}</p>}
          {snapshot && <>
            <div className="row spread wrap docker-toolbar">
              <div className="row wrap">
                <label className="search-box"><Search size={15} /><input type="search" aria-label={'搜索' + (dockerTabs.find((item) => item.value === page)?.label || '资源')}
                  placeholder={'搜索' + (dockerTabs.find((item) => item.value === page)?.label || '资源')}
                  value={activeView.query} onChange={(e) => setActiveView({ query: e.target.value })} /></label>
                <select value={activeView.filter} aria-label="筛选状态" onChange={(e) => setActiveView({ filter: e.target.value })}>
                  <option value="">全部</option>{availableFilters.map((state) => <option key={state}>{state}</option>)}
                </select>
              </div>
              <div className="row wrap">
                <Button variant="ghost" size="icon-compact" aria-label="刷新" title="刷新" disabled={working} onClick={() => void load(server.id, secrets.current.get(server.id))}><RefreshCw size={15} /></Button>
                {page === 'containers' && <Button size="compact" disabled={locked || !snapshot.resources.images.length} onClick={() => startForm()}><Plus size={14} />运行容器</Button>}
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
            {page === 'compose' && !snapshot.compose && <p className="notice">该服务器未检测到 Docker Compose V2。</p>}
            <div className="docker-table-wrap">
              <table className="docker-table" data-resource={page} aria-label={dockerTabs.find((item) => item.value === page)?.label + '列表'}>
                <colgroup>
                  <col />
                  <col className="docker-status-column" />
                  <col className="docker-meta-column" />
                  <col className="docker-value-column" />
                  <col className="docker-action-column" />
                </colgroup>
                <thead><tr>{[...columns[page], '操作'].map((column) => <th scope="col" key={column}>{column}</th>)}</tr></thead>
                <tbody>{filtered.map((row) => {
                  const Icon = icons[page];
                  const expanded = row.id === activeView.expanded;
                  const details = id + '-resource-' + row.id;
                  const expand = () => setActiveView({ expanded: expanded ? undefined : row.id });
                  const actions = getMenu(page, row);
                  const imageId = page === 'images' ? row.facts.find(([label]) => label === '镜像 ID')?.[1] : undefined;
                  return <Fragment key={row.id}>
                    <tr className="docker-record" data-expanded={expanded}>
                      <td><button type="button" className="docker-identity" onClick={expand} aria-expanded={expanded} aria-controls={details}>
                        <span className="record-icon"><Icon size={16} /></span><span className="docker-identity-text"><strong title={row.name}>{row.name}</strong>
                          {row.subtitle && <small className="path" title={row.subtitle}>{row.subtitle}</small>}</span>
                      </button></td>
                      <td><span className={'docker-state' + (row.tone ? ' docker-state-' + row.tone : '')}>
                        {(page === 'containers' || page === 'compose' || page === 'images') && <i />}
                        <span className="docker-cell-text" title={row.state}>{row.state}</span>
                        {!!row.containerCounts?.total && <span className="docker-state-count">{row.containerCounts.running}/{row.containerCounts.total}</span>}
                      </span></td>
                      <td><span className="docker-cell-text" title={row.columns[0]}>{page === 'containers' && row.columns[0] === '部署目标' ? <Badge kind="warn">{row.columns[0]}</Badge> : row.columns[0]}</span></td>
                      <td className={page === 'images' ? 'path' : undefined}>{page === 'containers' && row.ports
                        ? <DockerPortSummary ports={row.ports} />
                        : <span className="docker-cell-text" title={imageId || row.columns[1]}>{imageId ? shortDockerId(imageId.replace(/^sha256:/, '')) : row.columns[1]}</span>}</td>
                      <td><div className="row docker-actions">
                        <MoreMenu label={row.name + ' 的更多操作'} actions={actions} iconOnly trigger="···" />
                        <Button variant="ghost" size="icon-compact" aria-label={(expanded ? '收起 ' : '展开 ') + row.name + ' 详情'} aria-expanded={expanded} aria-controls={details} onClick={expand}>
                          {expanded ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
                        </Button>
                      </div></td>
                    </tr>
                    <tr hidden={!expanded} id={details} className="docker-detail"><td colSpan={5}>
                      {expanded && <DockerResourceDetails row={row} actions={page === 'compose' && <Button variant="neutral" size="compact" onClick={() => open({ kind: 'config', row })}>查看配置</Button>} />}
                    </td></tr>
                  </Fragment>;
                })}</tbody>
              </table>
            </div>
            {!filtered.length ? <p className="empty">{items.length ? '没有匹配的资源，请调整搜索或筛选。' : '当前服务器暂无资源。'}</p>
              : <p className="note docker-count">共 {filtered.length} 项</p>}
          </>}
        </> : db.servers.length ? <p className="empty" role="status">请先选择服务器。</p>
          : <div className="empty"><p>尚未配置服务器。</p><Button variant="neutral" size="compact" onClick={onOpenServers}>打开服务器管理</Button></div>}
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
      {dialog?.kind === 'run' && snapshot && <DockerRunForm snapshot={snapshot} seed={dialog.seed} onClose={close}
        onPreview={(config) => confirm('确认运行容器', { kind: 'run', config }, runDetails(config))} />}
      {dialog?.kind === 'form' && <DockerActionForm title={dialog.title} fields={dialog.fields} note={dialog.note} onClose={close}
        onSubmit={(values) => confirm('确认' + dialog.title, dialog.build(values), dialog.fields.filter((field) => !field.yaml)
          .map((field) => [field.label, field.options?.find((option) => option.value === values[field.name])?.label || values[field.name]]), dialog.note)} />}
      {dialog?.kind === 'confirm' && server && <Modal title={dialog.title} wide={dialog.command.kind === 'run'} onClose={close} closeDisabled={working} footer={<>
        <Button variant="neutral" onClick={() => dialog.command.kind === 'run' ? startForm(dialog.command.config) : close()} disabled={working}>
          {dialog.command.kind === 'run' ? '返回编辑' : '取消'}
        </Button>
        <Button onClick={() => void launch(dialog.command)} disabled={locked || (!!proof && confirmation !== proof)}>
          {dialog.command.kind === 'run' ? '创建并运行' : '确认执行'}
        </Button>
      </>}>
        <div className="docker-modal-stack">
          <p className="note">{server.name}{isProduction ? ' · 正式服务器' : ''}</p>
          {dialog.message && <p className="notice">{dialog.message}</p>}
          {!!dialog.details.length && <dl className="docker-confirm-facts">{dialog.details.map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{value || '—'}</dd></div>)}</dl>}
          {proof && <Field label={'输入 ' + proof + ' 确认'}><input value={confirmation} onChange={(event) => setConfirmation(event.target.value)} /></Field>}
          {dialogError && <p role="alert" className="warning">{dialogError}</p>}
        </div>
      </Modal>}
      {dialog?.kind === 'read' && <DockerReadModal title={dialog.title} request={dialog.request} read={read} onClose={close} />}
      {dialog?.kind === 'config' && <DockerComposeEditor name={dialog.row.id} read={read} locked={!!dialog.row.protected || locked} onClose={close}
        onSave={(yaml, revision) => confirm('确认保存 Compose 配置', { kind: 'compose', id: dialog.row.id, action: 'save', yaml, revision }, [['项目', dialog.row.name]])} />}
      {dialog?.kind === 'members' && <Modal title={'服务与日志 · ' + dialog.row.name} wide onClose={close} footer={<Button variant="neutral" onClick={close}>关闭</Button>}>
        <div className="docker-modal-stack">
          {snapshot?.resources.containers.filter((row) => dialog.row.members?.includes(row.id)).map((row) => (
            <div className="row spread wrap docker-task-row" key={row.id}>
              <span>{row.name} · {row.state}</span>
              <div className="row wrap">
                <Button variant="neutral" size="compact" onClick={() => openLogs(row)}>日志</Button>
                {(['start', 'stop', 'restart'] as const).map((action) => <Button size="compact" variant="neutral" key={action}
                  disabled={locked || !!dialog.row.protected || (action === 'start' ? !!row.running : !row.running)}
                  onClick={() => confirm(({ start: '启动', stop: '停止', restart: '重启' })[action] + '服务', { kind: 'container', id: row.id, project: dialog.row.id, action }, [['容器', row.name]])}>
                  {({ start: '启动', stop: '停止', restart: '重启' })[action]}
                </Button>)}
              </div>
            </div>
          ))}
          {!dialog.row.members?.length && <p className="note">当前项目没有容器。应用配置后可管理服务。</p>}
        </div>
      </Modal>}
      {dialog?.kind === 'cleanup' && snapshot && <DockerCleanup snapshot={snapshot} read={read} onClose={close}
        onReview={(entries, names) => confirm('确认清理资源', { kind: 'cleanup', entries }, [['清理对象', names.join('、')]], '执行前会再次核对状态和引用关系。')} />}
      {dialog?.kind === 'jobs' && <Modal title={activeJob?.title || '任务记录'} wide onClose={close} footer={<>
        {activeJob && <Button variant="neutral" onClick={() => open({ kind: 'jobs' })}>返回任务记录</Button>}
        {activeJob?.canCancel && <Button variant="neutral" onClick={() => void api.dockerCancel(activeJob.id).catch((reason) => setDialogError(dockerError(reason)))}>取消任务</Button>}
        <Button variant="neutral" onClick={close}>{activeJob?.status === 'running' ? '后台执行' : '关闭'}</Button>
      </>}>
        <div className="docker-modal-stack">
          {activeJob ? <>
            <p className="note" role="status">{activeJob.server} · {statuses[activeJob.status]}{activeJob.status === 'running' && !activeJob.canCancel ? ' · 正在执行远端操作' : ''}</p>
            <div className="docker-log-body"><VirtualLogs compact grouped={false} initialFollow={followLogs} entries={activeJob.lines.map((text, index) => ({ text, id: String(index) }))} /></div>
          </> : <>
            <label className="row"><input type="checkbox" checked={jobOnly} onChange={(event) => setJobOnly(event.target.checked)} />仅显示执行中的任务</label>
            {jobs.filter((job) => !jobOnly || job.status === 'running').map((job) => <div className="row spread wrap docker-task-row" key={job.id}>
              <span>{job.title} · {job.server}</span><div className="row">{statuses[job.status]}<Button variant="neutral" size="compact" onClick={() => open({ kind: 'jobs', id: job.id })}>查看详情</Button></div>
            </div>)}
            <p className="note">镜像构建和导入任务可在「镜像工具」的「镜像包」中查看。</p>
          </>}
          {dialogError && <p className="warning" role="alert">{dialogError}</p>}
        </div>
      </Modal>}
    </section>
  </>);
}
