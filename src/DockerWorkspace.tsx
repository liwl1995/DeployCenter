import { Clock3, Container, Database as DatabaseIcon, KeyRound, Layers, Network, Plus, RefreshCw, Search, Upload, X } from 'lucide-react';
import { lazy, Suspense, useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { AppPageHeader } from './design/shell/AppPageHeader';
import { workspaceIcons } from './design/shell/workspace-icons';
import { Button } from './design/ui/button';
import { PageTabs } from './design/ui/page-tabs';
import { DockerActionForm, DockerCleanup, DockerComposeEditor, DockerLogWorkspace, DockerReadModal, dockerError, type DockerComposeDraft, type TextField } from './DockerDialogs';
import { DockerPortSummary, DockerResourceDetails, shortDockerId } from './DockerResourceDetails';
import { dockerConfirmation, dockerDefaultPortBinding, dockerLogServerKey, dockerTabs, imageIdValue, type DockerJob, type DockerLogRead, type DockerRead, type DockerRow, type DockerRun, type DockerSnapshot, type DockerTab, type DockerWrite } from './docker-management';
import { MoreMenu, type MenuAction } from './EntityActions';
import { VirtualLogs } from './LogViewer';
import { operationLabels } from './operations';
import type { Database } from './model';
import type { DesktopAPI } from './platform';
import { Badge, Field, Modal } from './ui';

type Page = DockerTab | 'tools';
type EditableDialog =
  | { kind: 'form'; title: string; fields: TextField[]; build: (values: Record<string, string>) => DockerWrite; note?: string; draft?: Record<string, string> }
  | { kind: 'config'; row: DockerRow; draft?: DockerComposeDraft };
type Dialog = EditableDialog
  | { kind: 'credential' }
  | { kind: 'run'; seed: Partial<DockerRun> }
  | { kind: 'confirm'; title: string; command: DockerWrite; details: [string, string][]; message?: string; returnTo?: EditableDialog }
  | { kind: 'read'; title: string; request: DockerRead }
  | { kind: 'members'; row: DockerRow }
  | { kind: 'cleanup' }
  | { kind: 'jobs'; id?: string };

const icons = { containers: Container, images: Layers, compose: Layers, networks: Network, volumes: DatabaseIcon };
const DockerIcon = workspaceIcons.images;
const ImageWorkspace = lazy(() => import('./ImageWorkspace').then(({ ImageWorkspace }) => ({ default: ImageWorkspace })));
const DockerRunForm = lazy(() => import('./DockerRunForm').then(({ DockerRunForm }) => ({ default: DockerRunForm })));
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

const healthLabels: Record<string, string> = { healthy: '健康', unhealthy: '不健康', starting: '健康检查启动中' };
const resourceFilters = (page: Page, row: DockerRow) => {
  if (page === 'networks' || page === 'volumes') return [
    row.members?.length ? '有引用' : '无引用', ...(row.protected ? ['受保护'] : []),
  ];
  return page === 'containers' ? [row.state, row.columns[0]] : [row.state];
};
const containerOwner = (row: DockerRow) => row.project && row.columns[0] !== '部署目标' ? 'Compose · ' + row.project : row.columns[0];
const imageTag = (name: string) => name.lastIndexOf(':') > name.lastIndexOf('/') && !name.startsWith('sha256:') ? name.lastIndexOf(':') : -1;
const nameForImage = (row: DockerRow, page: Page) => page === 'images' && row.id.startsWith('sha256:') ? imageIdValue(row.id) : row.name;
const resourceDisplayName = (row: DockerRow, page: Page) =>
  (page === 'images' && row.id.startsWith('sha256:')) || (page === 'volumes' && row.name.length > 28)
    ? shortDockerId(nameForImage(row, page)) : row.name;
const lifecycleKind = (label: string) => {
  if (label.startsWith(operationLabels.start) || label === '恢复运行') return 'start';
  if (label.startsWith(operationLabels.stop)) return 'stop';
  if (label.startsWith(operationLabels.restart)) return 'restart';
  return undefined;
};
const shortPath = (path: string) => path.length > 40 ? path.slice(0, 12) + '…' + path.slice(-27) : path;
const validTime = (time?: string) => time && !time.startsWith('0001-') ? Date.parse(time) : NaN;
const dateLabel = (time: string) => Number.isFinite(validTime(time)) ? new Date(time).toLocaleString() : '—';
function runtimeLabel(row: DockerRow) {
  const start = validTime(row.startedAt);
  if (row.running && Number.isFinite(start)) {
    const minutes = Math.max(0, Math.floor((Date.now() - start) / 60_000));
    if (minutes >= 1440) return '运行 ' + Math.floor(minutes / 1440) + ' 天';
    if (minutes >= 60) return '运行 ' + Math.floor(minutes / 60) + ' 小时';
    return minutes ? '运行 ' + minutes + ' 分钟' : '运行不足 1 分钟';
  }
  if (row.exitCode !== undefined && ['已停止', '重启中', '异常退出'].includes(row.state)) return '退出码 ' + row.exitCode;
  return '';
}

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

export function DockerWorkspace({ api, db, serviceId, saved, followLogs, dataDir, serverId, onServer, onCredentialSaved, onOpenServers, onCopy, onNotify }: {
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
  onNotify: (message: string) => void;
}) {
  const id = useId();
  const [page, setPage] = useState<Page>('containers');
  const [toolsOpened, setToolsOpened] = useState(false);
  const [importRequest, setImportRequest] = useState<{ server: string; id: number }>();
  const [dialog, setDialog] = useState<Dialog>();
  const [result, setResult] = useState<Record<string, DockerSnapshot>>({});
  const [error, setError] = useState('');
  const [working, setWorking] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [updated, setUpdated] = useState<Record<string, number>>({});
  const [imageTasksRequest, setImageTasksRequest] = useState(0);
  const [composeServices, setComposeServices] = useState<{ key: string; names?: string[]; error?: string }>();
  const [jobs, setJobs] = useState<DockerJob[]>([]);
  const [jobQuery, setJobQuery] = useState('');
  const [jobServer, setJobServer] = useState('');
  const [jobResult, setJobResult] = useState<DockerJob['status'] | ''>('');
  const [dialogError, setDialogError] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [credentials, setCredentials] = useState('');
  const [aliasAddresses, setAliasAddresses] = useState<Record<string, string>>({});
  const [view, setView] = useState<Record<string, { query: string; filter: string; expanded?: string; grouped?: boolean; folded?: string[] }>>({});
  const secrets = useRef(new Map<string, string>());
  const refreshAfterJob = useRef(new Map<string, string>());
  const requestId = useRef(0);
  const [logs, setLogs] = useState<{ name: string; serverKey: string; request: DockerLogRead & { viewId: string } }>();
  const resources = useRef<HTMLDivElement>(null);
  const scrollPositions = useRef(new Map<string, number>());
  const selectedTrigger = useRef<HTMLButtonElement>(null);
  const drawerClose = useRef<HTMLButtonElement>(null);
  const jobList = useRef<HTMLDivElement>(null);
  const jobBack = useRef<HTMLButtonElement>(null);
  const jobListOrigin = useRef<{ id: string; scrollTop: number }>(undefined);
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
  const credentialMode = server?.credentialMode;
  const snapshot = currentId ? result[currentId] : undefined;
  const isProduction = !!server && (snapshot?.production || db.targets.some((target) => target.serverId === currentId && target.production));
  const busy = jobs.some((job) => job.status === 'running');
  const locked = working || busy || !!error || !!snapshot?.registrationWarning;
  const lockReason = working ? '正在读取或提交，请稍候。' : busy ? '请等待当前容器任务完成。'
    : error ? '请先刷新服务器资源。' : snapshot?.registrationWarning ? '请修复 Compose 登记后刷新。' : undefined;
  const hasVolumeHelper = snapshot?.resources.images.some((row) => row.id === 'busybox:1.37');
  const activeViewKey = currentId + ':' + page;
  const activeView = view[activeViewKey] || { query: '', filter: '' };
  const setActiveView = (patch: Partial<(typeof view)[string]>) =>
    setView((previous) => ({ ...previous, [activeViewKey]: { ...(previous[activeViewKey] || { query: '', filter: '' }), ...patch } }));
  const hasSnapshot = !!snapshot;
  useLayoutEffect(() => {
    if (hasSnapshot && resources.current) resources.current.scrollTop = scrollPositions.current.get(activeViewKey) || 0;
  }, [activeViewKey, hasSnapshot]);

  const read = useCallback((request: DockerRead) => {
    if (!currentId) return Promise.reject(new Error('请选择服务器'));
    return api.dockerRead(currentId, secrets.current.get(currentId) || '', request);
  }, [api, currentId]);
  const load = useCallback(async (target: string, supplied = '') => {
    const sequence = ++requestId.current;
    setWorking(true);
    setRefreshing(true);
    setError('');
    try {
      const response = await api.dockerRead(target, supplied, { kind: 'list' });
      if (response.kind === 'list' && response.credentialSaved) onCredentialSaved(target);
      if (sequence === requestId.current && response.kind === 'list') {
        if (response.credentialSaved) secrets.current.delete(target);
        else if (supplied) secrets.current.set(target, supplied);
        setResult((previous) => ({ ...previous, [target]: response.snapshot }));
        setUpdated((previous) => ({ ...previous, [target]: Date.now() }));
        setView((previous) => {
          let next = previous;
          for (const { value } of dockerTabs) {
            const key = target + ':' + value;
            const filter = previous[key]?.filter;
            if (filter && !response.snapshot.resources[value].some((row) => resourceFilters(value, row).includes(filter))) {
              next = { ...next, [key]: { ...previous[key], filter: '' } };
            }
          }
          return next;
        });
      }
    } catch (reason) {
      if (sequence === requestId.current) setError(dockerError(reason));
    } finally {
      if (sequence === requestId.current) { setWorking(false); setRefreshing(false); }
    }
  }, [api, onCredentialSaved]);
  const requiresPassword = auth === 'password' && credentialMode === 'ask' && !!currentId && !secrets.current.has(currentId);
  const credentialError = /请输入 SSH 登录密码|已存凭据无法解密|认证失败|private\s*key|passphrase/i.test(error);
  const allowCredential = server && auth !== 'alias' && !working &&
    (requiresPassword || credentialError || (!snapshot && auth === 'key' && !!error));
  useEffect(() => {
    setError('');
    setWorking(false);
    setRefreshing(false);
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
  const close = () => { jobListOrigin.current = undefined; setCredentials(''); setDialog(undefined); setDialogError(''); };
  const showPage = (next: Page) => {
    if (next === 'tools') setToolsOpened(true);
    setPage(next);
  };
  const confirm = (title: string, command: DockerWrite, details: [string, string][] = [], message?: string, returnTo?: EditableDialog) => {
    setConfirmation('');
    open({ kind: 'confirm', title, command, details, message, returnTo });
  };
  const dismissConfirmation = () => {
    if (dialog?.kind === 'confirm' && dialog.returnTo) open(dialog.returnTo);
    else close();
  };
  const form = (title: string, fields: TextField[], build: (values: Record<string, string>) => DockerWrite, note?: string) =>
    open({ kind: 'form', title, fields, build, note });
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
      refreshAfterJob.current.set(job.id, currentId);
      setJobs((previous) => [job, ...previous.filter((entry) => entry.id !== job.id)]);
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
    const command = (label: string, write: DockerWrite, disabled = locked,
      { message, destructive, reason }: { message?: string; destructive?: boolean; reason?: string } = {}): MenuAction =>
      ({ label, onClick: () => confirm(label, write, [['资源', nameForImage(row, tab)]], message), disabled,
        reason: disabled ? row.protected || reason || lockReason : undefined, destructive });
    const label = (name: string, onClick: () => void, disabled = false, reason?: string): MenuAction =>
      ({ label: name, onClick, disabled, reason: disabled ? reason : undefined });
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
        command('删除容器', { kind: 'container', action: 'rm', id: row.id }, locked || !row.removable,
          { message: '删除容器可写层，保留镜像和数据卷。', destructive: true }),
      ];
    }
    if (tab === 'images') return [
      label('运行容器', () => startForm({ image: row.id }), locked, lockReason),
      label('添加标签', () => form('添加镜像标签', [{ name: 'name', label: '仓库名与新标签', placeholder: 'nginx:review' }],
        (values) => ({ kind: 'image', id: row.id, action: 'tag', name: values.name.trim() })), locked, lockReason),
      command('推送至仓库', { kind: 'image', action: 'push', id: row.id }, locked || row.id.startsWith('sha256:'),
        { message: '使用服务器上已有的仓库凭据推送当前标签。', reason: row.id.startsWith('sha256:') ? '请先添加仓库标签。' : undefined }),
      command('导出到本机', { kind: 'image', action: 'save', id: row.id }, locked),
      command('删除镜像', { kind: 'image', action: 'rm', id: row.id }, locked || !row.removable,
        { message: '删除未引用的镜像标签。', destructive: true, reason: !row.removable ? '镜像仍被容器引用。' : undefined }),
    ];
    if (tab === 'compose') {
      const configReason = row.configFiles?.length === 0 ? '请先关联服务器上的 Compose 配置。' : undefined;
      const memberReason = configReason || (!row.members?.length ? '项目尚无容器，请在查看配置中应用配置。' : undefined);
      const lifecycle = (name: string, action: 'start' | 'stop' | 'restart' | 'rm', message?: string) =>
        command(name, { kind: 'compose', action, id: row.id }, protect || !!memberReason,
          { message, destructive: action === 'rm', reason: memberReason });
      return [
        label('服务与日志', () => open({ kind: 'members', row })),
        label('查看配置', () => open({ kind: 'config', row })),
        label('校验配置', () => inspect('校验配置 · ' + row.name, { kind: 'compose-check', id: row.id }), !!configReason, configReason),
        command('拉取服务镜像', { kind: 'compose', action: 'pull', id: row.id }, protect || !!configReason, { reason: configReason }),
        lifecycle('启动已有容器', 'start'),
        lifecycle('停止项目', 'stop'),
        lifecycle('重启项目', 'restart'),
        lifecycle('移除项目容器', 'rm', '停止并移除项目容器，保留镜像和数据卷。'),
      ];
    }
    if (tab === 'networks') {
      const members = new Set(row.members);
      const independent = snapshot?.resources.containers.filter((entry) => !entry.protected) || [];
      const action = (name: string, connecting: boolean) => {
        const options = independent.filter((entry) => connecting !== members.has(entry.id)).map((entry) => ({ value: entry.id, label: entry.name }));
        return label(name, () => form(name, [{ name: 'id', label: '容器', options }],
          (values) => ({ kind: 'network', action: connecting ? 'connect' : 'disconnect', id: row.id, container: values.id }),
          '网络 · ' + row.name),
        protect || !options.length, row.protected || (!options.length
          ? connecting ? '没有可连接的独立容器。' : '没有可断开的独立容器。'
          : lockReason));
      };
      return [action('连接容器', true), action('断开容器', false),
        command('删除网络', { kind: 'network', action: 'rm', id: row.id }, locked || !row.removable,
          { destructive: true, reason: !row.removable ? '请先断开此网络上的容器。' : undefined })];
    }
    const volumeReference = row.members?.length ? '请先移除引用此卷的容器。' : undefined;
    const canTransferVolume = row.removable && row.state === 'local' && hasVolumeHelper;
    const transferReason = volumeReference || (row.state !== 'local' ? '仅支持本地驱动的数据卷。'
      : !hasVolumeHelper ? '请先在镜像页拉取 busybox:1.37。' : undefined);
    return [
      command('备份到本机', { kind: 'volume', action: 'backup', id: row.id }, locked || !canTransferVolume,
        { message: '备份未引用的数据卷。', reason: transferReason }),
      command('从备份恢复', { kind: 'volume', action: 'restore', id: row.id }, locked || !canTransferVolume,
        { message: '将备份写入空卷。', destructive: true, reason: transferReason }),
      command('删除数据卷', { kind: 'volume', action: 'rm', id: row.id }, locked || !row.removable,
        { message: '将永久删除卷和其中的文件。', destructive: true, reason: volumeReference }),
    ];
  };

  const items = page === 'tools' ? [] : snapshot?.resources[page] || [];
  const availableFilters = new Set(items.flatMap((row) => resourceFilters(page, row)));
  const filterOptions = page === 'networks' || page === 'volumes'
    ? ['有引用', '无引用', '受保护'].filter((option) => availableFilters.has(option)) : [...availableFilters];
  const activeFilter = availableFilters.has(activeView.filter) ? activeView.filter : '';
  const query = activeView.query.trim().toLowerCase();
  const filtered = items.filter((row) => {
    return (!activeFilter || resourceFilters(page, row).includes(activeFilter)) &&
      (!query || [row.name, row.id, row.subtitle || '', row.project || '', ...row.columns].some((part) => part.toLowerCase().includes(query)));
  });
  const selected = filtered.find((row) => row.id === activeView.expanded &&
    (!activeView.grouped || !activeView.folded?.includes(row.project || '')));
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
  const composeId = page === 'compose' && selected?.configFiles?.length ? selected.id : '';
  const composeKey = currentId + ':' + composeId + ':' + (currentId ? updated[currentId] : 0);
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
  const groups = new Map<string, DockerRow[]>();
  for (const row of filtered) {
    const key = page === 'containers' && activeView.grouped ? row.project || '' : '';
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  const version = snapshot ? 'Docker ' + snapshot.engine + (snapshot.compose ? ' · Compose ' + snapshot.compose : '') : '';
  const lastUpdated = currentId && updated[currentId] ? new Date(updated[currentId]).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
  const activeJob = dialog?.kind === 'jobs' ? jobs.find((job) => job.id === dialog.id) : undefined;
  const activeJobId = activeJob?.id;
  const jobServers = [...new Set([...jobs.map((job) => job.server), jobServer].filter(Boolean))].sort((left, right) => left.localeCompare(right));
  const jobTerm = jobQuery.trim().toLocaleLowerCase();
  const jobFilterActive = !!(jobServer || jobResult || jobTerm);
  const visibleJobs = jobs.filter((job) => (!jobServer || job.server === jobServer) && (!jobResult || job.status === jobResult) &&
    (!jobTerm || [job.title, job.target, job.server].some((value) => value?.toLocaleLowerCase().includes(jobTerm))));
  useLayoutEffect(() => {
    if (activeJobId) {
      jobBack.current?.focus();
      return;
    }
    const list = jobList.current;
    const origin = jobListOrigin.current;
    if (dialog?.kind !== 'jobs' || !list || !origin) return;
    jobListOrigin.current = undefined;
    const scroll = list.closest('.modal-content');
    if (scroll) scroll.scrollTop = origin.scrollTop;
    const button = [...list.querySelectorAll<HTMLElement>('[data-docker-job]')].find((entry) => entry.dataset.dockerJob === origin.id);
    if (button) button.focus({ preventScroll: true });
    else list.querySelector('select')?.focus({ preventScroll: true });
  }, [activeJobId, dialog?.kind]);
  const proof = dialog?.kind === 'confirm' && server ? dockerConfirmation(dialog.command, server.name, !!isProduction) : '';
  return (<>
    {activeLogs && server && <DockerLogWorkspace name={activeLogs.name} server={server.name} request={activeLogs.request}
      read={read} followLogs={followLogs} onBack={backFromLogs} onExport={api.dockerExportLoadedLogs} onNotify={onNotify} />}
    <section className="docker-workspace" hidden={!!activeLogs} onKeyDown={(event) => {
      if (event.key === 'Escape' && !event.defaultPrevented && selected && !dialog) {
        event.preventDefault();
        closeDrawer();
      }
    }}>
      <AppPageHeader className="desktop-page-header docker-header" title="容器管理" icon={<DockerIcon size={20} strokeWidth={1.5} />} truncateTitle
        titleExtra={page !== 'tools' && <div className="row docker-server">
            <select aria-label="选择服务器" value={currentId || ''} disabled={working || !db.servers.length}
              onChange={(event) => { close(); setLogs(undefined); onServer(event.target.value); }}>
              <option value="">请选择服务器</option>
              {db.servers.map((entry) => <option key={entry.id} value={entry.id}>
                {entry.auth === 'alias' ? aliasAddresses[entry.id] || entry.alias : entry.host}
              </option>)}
            </select>
            {snapshot && <small className={'docker-state docker-server-status ' + (error ? 'docker-state-warn' : 'docker-state-good')} title={error ? '刷新失败 · ' + version : version}>
              <i /><span>Docker {snapshot.engine}</span>{snapshot.compose && <span className="docker-server-compose"> · Compose {snapshot.compose}</span>}
            </small>}
        </div>}
        actions={<>
          {page !== 'tools' && snapshot && <Button variant="ghost" size="icon-compact" title="存储与清理" aria-label="存储与清理" onClick={() => open({ kind: 'cleanup' })}><DatabaseIcon size={16} /></Button>}
          <Button variant="ghost" size="icon-compact" className="docker-jobs-button" title={busy ? '任务记录 · 执行中' : '任务记录'} aria-label={busy ? '任务记录 · 执行中' : '任务记录'}
            onClick={() => open({ kind: 'jobs' })}><Clock3 size={16} />{busy && <i />}</Button>
        </>} />
      <PageTabs<Page> className="service-workspace-tabs docker-tabs" aria-label="容器管理" value={page} onValueChange={showPage}
        items={tabs} idPrefix={id} controls={(value) => id + '-' + value + '-panel'} />
      {toolsOpened && <div className="docker-tools" id={id + '-tools-panel'} role="tabpanel" aria-labelledby={id + '-tools'} hidden={page !== 'tools'}>
        <Suspense fallback={<p className="empty" role="status">正在加载镜像工具…</p>}>
          <ImageWorkspace api={api} db={db} saved={saved} serviceId={serviceId} dataDir={dataDir} followLogs={followLogs} embedded
            importServer={importRequest?.server} importSignal={importRequest?.id} jobsSignal={imageTasksRequest}
            onBackToImages={importRequest ? () => showPage('images') : undefined}
            onOpenDockerJobs={() => open({ kind: 'jobs' })} />
        </Suspense>
      </div>}
      {page !== 'tools' && <section className="docker-resource-panel" id={id + '-' + page + '-panel'} role="tabpanel" aria-labelledby={id + '-' + page}>
        <div className="docker-resources">
        {server ? <>
          {error && <div className="warning row spread wrap" role="alert"><span>{error}</span>
            <Button variant="neutral" size="compact" disabled={working} onClick={() => allowCredential ? open({ kind: 'credential' }) : void load(server.id, secrets.current.get(server.id))}>{allowCredential ? '输入 SSH 凭据' : '重试'}</Button></div>}
          {!snapshot && <p className="empty" role="status">{working ? '正在连接服务器并读取 Docker 资源…' : requiresPassword ? '请输入 SSH 登录密码后读取 Docker 资源。' : error ? '检查连接和服务器 Docker 权限后重试。' : '正在准备读取 Docker 资源…'}</p>}
          {allowCredential && !error && <div className="row docker-credential-action"><Button variant="neutral" size="compact" onClick={() => open({ kind: 'credential' })}><KeyRound size={14} />输入 SSH 凭据</Button></div>}
          {snapshot && <>
            {snapshot.registrationWarning && <p className="warning" role="alert">{snapshot.registrationWarning}</p>}
            <div className="row spread wrap docker-toolbar">
              <div className="row wrap">
                <label className="search-box"><Search size={15} /><input type="search" aria-label={'搜索' + (dockerTabs.find((item) => item.value === page)?.label || '资源')}
                  placeholder={'搜索' + (dockerTabs.find((item) => item.value === page)?.label || '资源')}
                  value={activeView.query} onChange={(e) => setActiveView({ query: e.target.value })} /></label>
                <select value={activeFilter} aria-label="筛选状态" onChange={(e) => setActiveView({ filter: e.target.value })}>
                  <option value="">全部</option>{filterOptions.map((state) => <option key={state} value={state}>{state}</option>)}
                </select>
                {page === 'containers' && <label className="row docker-group-option"><input type="checkbox" checked={!!activeView.grouped}
                  onChange={(e) => setActiveView({ grouped: e.target.checked })} />按项目分组</label>}
              </div>
              <div className="row wrap">
                {lastUpdated && <small className="docker-updated" aria-live="polite">更新于 {lastUpdated}</small>}
                <Button variant="ghost" size="icon-compact" aria-label="刷新" title={refreshing ? '正在刷新' : '刷新'} aria-busy={refreshing} disabled={working}
                  onClick={() => void load(server.id, secrets.current.get(server.id))}><RefreshCw size={15} className={refreshing ? 'docker-refreshing' : undefined} /></Button>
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
            <div className="docker-table-wrap" ref={resources} aria-busy={refreshing}
              onScroll={(event) => scrollPositions.current.set(activeViewKey, event.currentTarget.scrollTop)}>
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
              {!filtered.length ? <p className="empty">{items.length ? '没有匹配的资源，请调整搜索或筛选。' : '当前服务器暂无资源。'}</p>
              : <p className="note docker-count">共 {filtered.length} 项</p>}
            </div>
          </>}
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
            {page === 'compose' && <section className="docker-detail-group">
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
            {drawerPrimary.map((action) => <span key={action.label} title={action.reason}>
              <Button variant={action.label === '服务与日志' ? 'default' : 'neutral'} data-docker-lifecycle={lifecycleKind(action.label)} size="compact"
                disabled={action.disabled} aria-description={action.reason} onClick={action.onClick}>{action.label}</Button>
            </span>)}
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
      {dialog?.kind === 'run' && snapshot && <Suspense fallback={<Modal title="运行容器" wide onClose={close}>
        <p className="note" role="status">正在加载容器配置…</p>
      </Modal>}>
        <DockerRunForm snapshot={snapshot} seed={dialog.seed} onClose={close}
          onPreview={(config) => confirm('确认运行容器', { kind: 'run', config }, runDetails(config),
            config.ports.some((row) => !row.address) ? dockerDefaultPortBinding : undefined)} />
      </Suspense>}
      {dialog?.kind === 'form' && <DockerActionForm title={dialog.title} fields={dialog.fields} note={dialog.note} draft={dialog.draft} onClose={close}
        onSubmit={(values) => {
          const command = dialog.build(values);
          const details = dialog.fields.filter((field) => !field.yaml).map((field): [string, string] => [
            field.label, field.options?.find((option) => option.value === values[field.name])?.label || values[field.name],
          ]);
          confirm('确认' + dialog.title, command, details, dialog.note, command.kind === 'compose-register' ? { ...dialog, draft: values } : undefined);
        }} />}
      {dialog?.kind === 'confirm' && server && <Modal title={dialog.title} wide={dialog.command.kind === 'run'} onClose={dismissConfirmation} closeDisabled={working} footer={<>
        <Button variant="neutral" onClick={() => dialog.command.kind === 'run' ? startForm(dialog.command.config) : dismissConfirmation()} disabled={working}>
          {dialog.command.kind === 'run' || dialog.returnTo ? '返回编辑' : '取消'}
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
                {(['start', 'stop', 'restart'] as const).map((action) => <Button size="compact" variant="neutral" key={action} data-docker-lifecycle={action}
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
      {dialog?.kind === 'cleanup' && snapshot && <DockerCleanup snapshot={snapshot} read={read} onClose={close} onVolumes={() => { close(); showPage('volumes'); }}
        onReview={(entries, names) => confirm('确认清理资源', { kind: 'cleanup', entries }, [['清理对象', names.join('、')]], '执行前会再次核对状态和引用关系。')} />}
      {dialog?.kind === 'jobs' && <Modal title={activeJob?.title || '任务记录'} wide onClose={close} footer={<>
        {activeJob && <Button ref={jobBack} variant="neutral" onClick={() => open({ kind: 'jobs' })}>返回任务记录</Button>}
        {activeJob?.canCancel && <Button variant="neutral" onClick={() => void api.dockerCancel(activeJob.id).catch((reason) => setDialogError(dockerError(reason)))}>取消任务</Button>}
        <Button variant="neutral" onClick={close}>{activeJob?.status === 'running' ? '后台执行' : '关闭'}</Button>
      </>}>
        <div className="docker-modal-stack">
          {activeJob ? <>
            <p className="note" role="status">{activeJob.server} · {statuses[activeJob.status]}{activeJob.status === 'running' && !activeJob.canCancel ? ' · 正在执行远端操作' : ''}</p>
            <p className="note">开始于 {new Date(activeJob.started).toLocaleString()}{activeJob.finished && ' · 结束于 ' + new Date(activeJob.finished).toLocaleString()}</p>
            {activeJob.target && <p className="note">资源 · {activeJob.target}</p>}
            <div className="docker-log-body"><VirtualLogs compact grouped={false} initialFollow={followLogs} entries={activeJob.lines.map((text, index) => ({ text, id: String(index) }))} /></div>
          </> : <div ref={jobList} className="docker-modal-stack">
            <div className="row wrap docker-job-filters">
              <input type="search" aria-label="搜索任务" placeholder="搜索任务、资源或服务器" value={jobQuery}
                onChange={(event) => setJobQuery(event.target.value)} />
              <label className="row">服务器
                <select value={jobServer} onChange={(event) => setJobServer(event.target.value)}>
                  <option value="">全部服务器</option>
                  {jobServers.map((name) => <option key={name} value={name}>{name}</option>)}
                </select>
              </label>
              <label className="row">执行结果
                <select value={jobResult} onChange={(event) => setJobResult(event.target.value as DockerJob['status'] | '')}>
                  <option value="">全部结果</option>
                  {Object.entries(statuses).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
              </label>
              {jobFilterActive && <Button variant="quiet" size="compact" onClick={() => {
                setJobQuery('');
                setJobServer('');
                setJobResult('');
                jobList.current?.querySelector('input')?.focus({ preventScroll: true });
              }}>清空筛选</Button>}
            </div>
            {jobFilterActive && !!visibleJobs.length && <p className="note" role="status">匹配 {visibleJobs.length} 条任务</p>}
            {!visibleJobs.length && <p className="note" role="status">{jobFilterActive ? '没有符合筛选条件的任务。' : '暂无容器任务记录。'}</p>}
            {visibleJobs.map((job) => <div className="row spread wrap docker-task-row" key={job.id}>
              <div className="docker-task-summary">
                <span>{job.title}{job.target && ' · ' + job.target}</span>
                <p className="note">{job.server} · {new Date(job.started).toLocaleString()}</p>
              </div>
              <div className="row">{statuses[job.status]}<Button variant="neutral" size="compact" data-docker-job={job.id}
                onClick={(event) => {
                  jobListOrigin.current = { id: job.id, scrollTop: event.currentTarget.closest('.modal-content')?.scrollTop || 0 };
                  open({ kind: 'jobs', id: job.id });
                }}>查看详情</Button></div>
            </div>)}
            <Button variant="neutral" size="compact" onClick={() => { close(); setImageTasksRequest((value) => value + 1); showPage('tools'); }}>查看镜像包任务</Button>
          </div>}
          {dialogError && <p className="warning" role="alert">{dialogError}</p>}
        </div>
      </Modal>}
    </section>
  </>);
}
