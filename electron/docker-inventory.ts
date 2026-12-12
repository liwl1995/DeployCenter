import type { Database, Server } from '../src/model';
import { dockerContainerStateLabel, dockerTabs, type DockerInventoryState, type DockerRow, type DockerSnapshot, type DockerTab } from '../src/docker-management';
import type { ReadTransport } from './ssh-read-pool';
import { dockerCommand, dockerExec } from './docker-command';
import { dockerFailureReason } from './docker-output';

type Container = {
  Id: string;
  Name: string;
  Image: string;
  Config?: { Image?: string; Labels?: Record<string, string> };
  State?: { Status?: string; StartedAt?: string; ExitCode?: number; Health?: string };
  HostConfig?: { RestartPolicy?: { Name?: string } };
  Mounts?: { Type: string; Name?: string; Source: string; Destination: string; RW?: boolean }[];
  NetworkSettings?: {
    Networks?: Record<string, { NetworkID?: string }>;
    Ports?: Record<string, { HostIp: string; HostPort: string }[] | null>;
  };
};
type Image = { ID: string; Repository: string; Tag: string; Size: string };
type Network = { ID: string; Name: string; Driver: string; Scope: string; Labels?: string };
type Volume = { Name: string; Driver: string; Labels?: string; Scope?: string };
export type ComposeProject = { name: string; files: string[]; directory?: string };

const format = '{{json .}}';
const lines = <T>(value: string) => value.trim().split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line) as T);
const label = (container: Container, suffix: string) => container.Config?.Labels?.['com.docker.compose.' + suffix];
const containerName = (container: Container) => container.Name.replace(/^\//, '');
const isComposeProject = (name: string) => /^[a-z0-9][a-z0-9_-]{0,62}$/.test(name);

export function dockerTargets(db: Database, server: Server) {
  const ids = new Set(db.servers.filter((entry) => entry.id === server.id || (
    server.auth === 'alias' ? entry.auth === 'alias' && entry.alias === server.alias && entry.sshConfigFile === server.sshConfigFile
      : entry.auth !== 'alias' && entry.host.toLowerCase() === server.host.toLowerCase() && entry.port === server.port
  )).map((entry) => entry.id));
  return db.targets.filter((target) => ids.has(target.serverId));
}

export function protectedTargetNames(db: Database, server: Server) {
  return new Set(dockerTargets(db, server).filter((target) => target.mode === 'docker')
    .map((target) => target.container.trim()).filter(Boolean));
}

export function protectedContainer(container: Container, targets: Set<string>) {
  return [containerName(container), container.Id, ...[...targets].filter((target) => /^[a-f0-9]{12,63}$/.test(target) && container.Id.startsWith(target))]
    .some((name) => targets.has(name));
}

class StaleContainerList extends Error {}

async function inspectContainerList(transport: ReadTransport) {
  const list = await dockerExec(transport, ['container', 'ls', '--all', '--quiet', '--no-trunc']);
  const ids = list.stdout.trim().split(/\s+/).filter(Boolean);
  if (ids.some((id) => !/^[a-f0-9]{64}$/.test(id)) || ids.length > 8000)
    throw new Error('容器列表超出管理范围，请检查服务器资源数量');
  const result: Container[] = [];
  for (let at = 0; at < ids.length; at += 50) {
    // 只传回界面需要的字段。环境变量、健康检查脚本等保留在服务器。
    const fields = '{"Id":{{json .Id}},"Name":{{json .Name}},"Image":{{json .Image}},"Config":{"Image":{{json .Config.Image}},"Labels":{"com.docker.compose.project":{{json (index .Config.Labels "com.docker.compose.project")}},"com.docker.compose.project.working_dir":{{json (index .Config.Labels "com.docker.compose.project.working_dir")}},"com.docker.compose.project.config_files":{{json (index .Config.Labels "com.docker.compose.project.config_files")}},"com.docker.compose.service":{{json (index .Config.Labels "com.docker.compose.service")}}}},"State":{"Status":{{json .State.Status}},"StartedAt":{{json .State.StartedAt}},"ExitCode":{{json .State.ExitCode}},"Health":{{with index .State "Health"}}{{json .Status}}{{else}}null{{end}}},"HostConfig":{"RestartPolicy":{{json .HostConfig.RestartPolicy}}},"Mounts":{{json .Mounts}},"NetworkSettings":{"Networks":{{json .NetworkSettings.Networks}},"Ports":{{json .NetworkSettings.Ports}}}}';
    const requested = ids.slice(at, at + 50);
    const batch = await transport.exec(dockerCommand(['container', 'inspect', '--format', fields, '--', ...requested]),
      { timeout: 30000, maxOutput: 8 * 1024 * 1024 });
    if (batch.code) {
      const errors = batch.stderr.trim().split(/\r?\n/);
      if (batch.code === 1 && errors.every((line) => {
        const missing = /^(?:Error(?: response from daemon)?:\s*)?No such (?:container|object):\s*([a-f0-9]{64})$/i.exec(line.trim())?.[1];
        return missing !== undefined && requested.includes(missing.toLowerCase());
      })) throw new StaleContainerList('容器列表在读取期间已变化，请刷新后重试');
      const reason = batch.code < 0 || batch.code === 255
        ? '远端连接中断或命令超时' : dockerFailureReason(batch.stderr) || dockerFailureReason(batch.stdout);
      throw new Error(reason ? '无法读取容器详情。' + reason : '无法读取容器详情，请刷新后重试');
    }
    const containers = lines<Container>(batch.stdout);
    const received = new Set(containers.map((entry) => entry?.Id));
    if (containers.length !== requested.length || requested.some((id) => !received.has(id))) {
      throw new Error('容器详情返回不完整，请刷新后重试');
    }
    result.push(...containers);
  }
  return result;
}

const reason = '由部署目标管理';

function containerRows(containers: Container[], targets: Set<string>) {
  return containers.map((item): DockerRow => {
    const name = containerName(item);
    const project = label(item, 'project') || undefined;
    const running = item.State?.Status === 'running';
    const state = dockerContainerStateLabel(item.State?.Status);
    const bindings = Object.entries(item.NetworkSettings?.Ports || {}).flatMap(([entry, published]) =>
      published?.length ? published.map((host) => host.HostIp + ':' + host.HostPort + ' → ' + entry) : [entry]);
    const ports = bindings.join('、') || '—';
    const owned = protectedContainer(item, targets);
    return {
      id: item.Id, name, subtitle: item.Config?.Image || item.Image.slice(0, 19), state, running, project, service: label(item, 'service') || undefined,
      startedAt: item.State?.StartedAt, exitCode: item.State?.ExitCode, health: item.State?.Health || undefined,
      tone: item.State?.Health === 'unhealthy' ? 'bad' : running ? 'good' : state === '已暂停' || state === '重启中' ? 'warn' : state === '异常退出' ? 'bad' : undefined,
      columns: [owned ? '部署目标' : project ? 'Compose' : '独立容器', ports],
      ports: bindings,
      mounts: (item.Mounts || []).map((mount) => ({ source: mount.Name || mount.Source, destination: mount.Destination, type: mount.Type, readonly: mount.RW === false })),
      lists: [{ label: '网络', values: Object.keys(item.NetworkSettings?.Networks || {}) }],
      protected: owned ? reason : project ? '由 Compose 项目管理' : undefined,
      removable: !owned && !project && ['exited', 'created', 'dead'].includes(item.State?.Status || ''),
      facts: [['容器 ID', item.Id], ['镜像 ID', item.Image], ['端口映射', ports],
        ['重启策略', item.HostConfig?.RestartPolicy?.Name || 'no'],
        ['网络', Object.keys(item.NetworkSettings?.Networks || {}).join('、') || '—'],
        ['挂载', item.Mounts?.map((m) => (m.Name || m.Source) + ' → ' + m.Destination).join('、') || '—'],
        ...(project ? [['Compose 服务', label(item, 'service') || '—'] as [string, string]] : [])],
    };
  });
}

function imageRows(images: Image[], containers: Container[]) {
  const imageRows = new Map(images.map((item) => [
    item.Repository === '<none>' || item.Tag === '<none>' ? item.ID : item.Repository + ':' + item.Tag, item,
  ]));
  const tagCounts = new Map<string, number>();
  for (const [reference, item] of imageRows) {
    if (reference !== item.ID) tagCounts.set(item.ID, (tagCounts.get(item.ID) || 0) + 1);
  }
  return [...imageRows].map(([reference, item]): DockerRow => {
    const members = containers.filter((container) => container.Image === item.ID).map(containerName);
    const imageTagCount = tagCounts.get(item.ID) || 0;
    return {
      id: reference, name: reference === item.ID ? item.ID.slice(0, 19) : reference,
      state: members.length ? '使用中' : '未使用', tone: members.length ? 'good' : undefined,
      columns: [item.Size, item.ID.slice(0, 19)], removable: !members.length && (reference !== item.ID || !imageTagCount), imageTagCount,
      lists: [{ label: '引用容器', values: members }],
      facts: [['镜像 ID', item.ID], ['大小', item.Size], ['引用容器', members.join('、') || '—']],
    };
  });
}

function projectRows(projects: Map<string, ComposeProject>, containers: Container[], resourceContainers: DockerRow[]) {
  return [...projects.values()].map((project): DockerRow => {
    const members = resourceContainers.filter((item) => item.project === project.name);
    const services = new Set(containers.filter((item) => label(item, 'project') === project.name)
      .map((item) => label(item, 'service')).filter((service): service is string => !!service));
    const active = members.filter((item) => item.running).length;
    return {
      id: project.name, name: project.name, subtitle: project.directory || project.files[0], configFiles: project.files,
      state: active ? (active === members.length ? '运行中' : '部分运行') : members.length ? '已停止' : '未创建',
      tone: active ? (active === members.length ? 'good' : 'warn') : undefined,
      columns: [services.size ? String(services.size) : '—', String(members.length)],
      protected: members.some((item) => item.protected === reason) ? '项目包含部署目标关联的容器' : undefined,
      facts: [['配置文件', project.files.join('、') || '—'], ['服务', [...services].join('、') || '—']],
      lists: [{ label: '配置文件', values: project.files }, { label: '服务', values: [...services] }],
      members: members.map((item) => item.id),
      containerCounts: { running: active, total: members.length },
    };
  });
}

function networkRows(networks: Network[], subnets: Map<string, string>, containers: Container[]) {
  return networks.map((network): DockerRow => {
    const consumers = containers.filter((item) => Object.values(item.NetworkSettings?.Networks || {}).some((entry) => entry.NetworkID === network.ID));
    const members = consumers.map((item) => item.Id);
    const connected = consumers.map(containerName);
    const ownership = ['bridge', 'none', 'host'].includes(network.Name) ? '系统默认网络'
      : network.Labels?.includes('com.docker.compose.project=') ? '由 Compose 项目管理' : undefined;
    return {
      id: network.ID, name: network.Name, state: network.Driver || '—',
      columns: [subnets.get(network.ID) || '—', String(members.length)], protected: ownership,
      removable: !ownership && !members.length, members,
      lists: [{ label: '连接容器', values: connected }],
      facts: [['网络 ID', network.ID], ['驱动', network.Driver], ['子网', subnets.get(network.ID) || '—'], ['范围', network.Scope], ['连接容器', connected.join('、') || '—']],
    };
  });
}

function volumeRows(volumes: Volume[], volumeDates: Map<string, string>, containers: Container[]) {
  return volumes.map((volume): DockerRow => {
    const consumers = containers.filter((item) => item.Mounts?.some((mount) => mount.Type === 'volume' && mount.Name === volume.Name));
    const members = consumers.map((item) => item.Id);
    const names = consumers.map(containerName);
    const project = volume.Labels?.split(',').find((entry) => entry.startsWith('com.docker.compose.project='))?.split('=')[1];
    const owned = !!project || volume.Labels?.includes('com.docker.compose.project=') === true;
    const composeVolume = project && isComposeProject(project) ? {
      project, backupBlock: consumers.some((item) => label(item, 'project') !== project)
        ? '其他项目或独立容器也在引用此卷。'
        : consumers.some((item) => !['created', 'exited'].includes(item.State?.Status || ''))
          ? '请先停止所有引用此卷的 Compose 容器。' : undefined,
    } : undefined;
    return {
      id: volume.Name, name: volume.Name, createdAt: volumeDates.get(volume.Name), state: volume.Driver, columns: [members.length ? '使用中' : '未使用', volume.Scope || '—'],
      removable: !owned && !members.length, protected: owned ? '由 Compose 项目管理' : undefined, members, composeVolume,
      lists: [{ label: '引用容器', values: names }],
      facts: [['驱动', volume.Driver], ['引用容器', names.join('、') || '—']],
    };
  });
}

const listedResourceErrors = {
  network: { name: '网络子网', missing: /^(?:Error(?: response from daemon)?:\s*)?(?:No such network:\s*(\S+)|network\s+(\S+)\s+not found)$/i },
  volume: { name: '数据卷信息', missing: /^(?:Error(?: response from daemon)?:\s*)?(?:No such volume:\s*(\S+)|volume\s+(\S+)\s+not found|get\s+(\S+):\s*no such volume)$/i },
};

async function inspectListedResources<T>(transport: ReadTransport, kind: keyof typeof listedResourceErrors,
  identifiers: string[], template: string, identify: (row: T) => string) {
  const { name, missing } = listedResourceErrors[kind];
  const facts = new Map<string, T>();
  for (let at = 0; at < identifiers.length; at += 50) {
    const batchIds = identifiers.slice(at, at + 50);
    const expected = new Set(batchIds);
    const batch = await transport.exec(dockerCommand([kind, 'inspect', '--format', template, '--', ...batchIds]), { timeout: 10000 });
    if (batch.code < 0 || batch.code === 255) throw new Error('读取' + name + '时连接中断或超时');
    // 仅容忍这一批中明确已被删除的资源，其他失败由各页签显示。
    if (batch.code && (batch.code !== 1 || !batch.stderr.trim().split(/\r?\n/).every((line) => {
      const match = missing.exec(line.trim());
      return !!match && expected.delete(match[1] || match[2] || match[3]);
    }))) {
      const reason = dockerFailureReason(batch.stderr) || dockerFailureReason(batch.stdout);
      throw new Error('无法读取' + name + '。' + (reason || '请刷新后重试。'));
    }
    for (const row of lines<T>(batch.stdout)) {
      const id = identify(row);
      if (!expected.delete(id)) throw new Error(name + '返回了不匹配的资源，请刷新后重试。');
      facts.set(id, row);
    }
    if (expected.size) throw new Error(name + '返回不完整，请刷新后重试。');
  }
  return facts;
}

async function readNetworks(transport: ReadTransport) {
  const networks = lines<Network>((await dockerExec(transport, ['network', 'ls', '--no-trunc', '--format', format])).stdout);
  const facts = await inspectListedResources<{ id: string; config: { Subnet?: string }[] | null }>(
    transport, 'network', networks.map(({ ID }) => ID),
    '{"id":{{json .Id}},"config":{{json .IPAM.Config}}}', (row) => row.id);
  const subnets = new Map([...facts].map(([id, row]) =>
    [id, row.config?.map((item) => item.Subnet).filter(Boolean).join('、') || '—']));
  return { networks: networks.filter(({ ID }) => facts.has(ID)), subnets };
}

async function readVolumes(transport: ReadTransport, includeVolumeDates: boolean) {
  const volumes = lines<Volume>((await dockerExec(transport, ['volume', 'ls', '--format', format])).stdout);
  const volumeDates = new Map<string, string>();
  if (!includeVolumeDates) return { volumes, volumeDates };
  const facts = await inspectListedResources<{ name: string; date?: string }>(
    transport, 'volume', volumes.map(({ Name }) => Name),
    '{"name":{{json .Name}},"date":{{json .CreatedAt}}}', (row) => row.name);
  for (const [name, row] of facts) if (row.date) volumeDates.set(name, row.date);
  return { volumes: volumes.filter(({ Name }) => facts.has(Name)), volumeDates };
}

function mergeComposeContainers(projects: Map<string, ComposeProject>, containers: Container[]) {
  for (const item of containers) {
    const name = label(item, 'project');
    if (!name || !isComposeProject(name)) continue;
    const files = label(item, 'project.config_files')?.split(',').filter(Boolean) || [];
    const directory = label(item, 'project.working_dir');
    const found = projects.get(name);
    if (!found?.files.length) projects.set(name, { name, files, directory });
    else if (!found.directory && directory) projects.set(name, { ...found, directory });
  }
}

function unverifiedRows(tab: DockerTab, rows: DockerRow[]): DockerRow[] {
  return rows.map((row) => ({
    ...row,
    removable: false,
    tone: undefined,
    state: tab === 'images' || tab === 'compose' ? '待确认' : row.state,
    columns: tab === 'volumes' ? ['待确认', row.columns[1]]
      : tab === 'networks' ? [row.columns[0], '—']
        : tab === 'compose' ? ['—', '—'] : row.columns,
    members: undefined,
    containerCounts: undefined,
    composeVolume: undefined,
    lists: row.lists?.filter((entry) => entry.label === '配置文件'),
    facts: row.facts.filter(([name]) => !['引用容器', '连接容器', '服务'].includes(name)),
  }));
}

type InventoryOptions = {
  includeVolumeDates?: boolean;
  retryMissingContainer?: boolean;
  priority?: DockerTab;
  tabs?: DockerTab[];
  signal?: AbortSignal;
  onProgress?: (snapshot: DockerSnapshot) => void;
};

export async function readDockerSnapshot(transport: ReadTransport, db: Database, server: Server, linked: ComposeProject[],
  { includeVolumeDates = false, retryMissingContainer = false, priority, tabs, signal, onProgress }: InventoryOptions = {}) {
  const engine = (await dockerExec(transport, ['version', '--format', '{{.Server.Version}}'], {
    message: '无法读取服务器 Docker 版本，请检查 Docker 服务及 SSH 用户权限',
  })).stdout.trim();
  const targets = protectedTargetNames(db, server);
  const snapshot: DockerSnapshot = {
    engine, compose: '', production: dockerTargets(db, server).some((target) => target.production),
    resources: { containers: [], images: [], compose: [], networks: [], volumes: [] },
  };
  const selected = [...new Set(tabs ?? dockerTabs.map(({ value }) => value))];
  const state: Partial<Record<DockerTab, DockerInventoryState>> = {};
  if (onProgress) {
    for (const tab of selected) state[tab] = { state: 'pending' };
    snapshot.inventory = state;
  }
  const projects = new Map(linked.map((entry) => [entry.name, entry]));
  const ready = new Map<DockerTab, () => DockerRow[]>();
  let containers: Container[] = [];
  let containerRowsCache: DockerRow[] = [];
  let containerStatus: 'pending' | 'ready' | 'error' = 'pending';
  const message = (error: unknown) => error instanceof Error ? error.message : '无法读取资源，请重试。';
  const publish = () => {
    if (signal?.aborted) return;
    // 镜像引用、项目归属、网络和卷的使用情况均依赖同一份容器快照。
    for (const [tab, build] of ready) {
      if (tab !== 'containers' && containerStatus === 'pending') continue;
      try {
        const rows = build();
        snapshot.resources[tab] = containerStatus === 'error' ? unverifiedRows(tab, rows) : rows;
        if (onProgress) state[tab] = containerStatus === 'error'
          ? { state: 'unverified', reason: '容器清单读取失败，资源引用和归属待确认。' }
          : { state: 'ready', updated: Date.now() };
      } catch (error) {
        if (!onProgress) throw error;
        state[tab] = { state: 'error', reason: message(error) };
      }
      ready.delete(tab);
    }
    onProgress?.({ ...snapshot, resources: { ...snapshot.resources }, inventory: { ...state } });
  };
  const collect: Record<DockerTab, () => Promise<() => DockerRow[]>> = {
    containers: async () => {
      containers = await inspectContainerList(transport).catch((error) => {
        // 写操作拒绝使用存在竞态的快照。只读查询允许重新列举一次。
        if (retryMissingContainer && error instanceof StaleContainerList) return inspectContainerList(transport);
        throw error;
      });
      containerRowsCache = containerRows(containers, targets);
      return () => containerRowsCache;
    },
    images: async () => {
      const images = lines<Image>((await dockerExec(transport, ['image', 'ls', '--no-trunc', '--format', format])).stdout);
      return () => imageRows(images, containers);
    },
    compose: async () => {
      const version = await transport.exec('docker compose version --short', { timeout: 10000 });
      snapshot.compose = version.code === 0 ? version.stdout.trim() : '';
      if (onProgress && (version.code < 0 || version.code === 255)) throw new Error('读取 Compose 版本时连接中断或超时');
      if (snapshot.compose) {
        const listing = await transport.exec('docker compose ls --all --format json', { timeout: 20000 });
        if (onProgress && listing.code !== 0) throw new Error('无法列出 Compose 项目，请检查连接和权限');
        if (listing.code === 0 && listing.stdout.trim()) {
          const entries = JSON.parse(listing.stdout) as { Name: string; ConfigFiles?: string }[];
          for (const entry of entries) {
            if (isComposeProject(entry.Name) && !projects.has(entry.Name))
              projects.set(entry.Name, { name: entry.Name, files: entry.ConfigFiles?.split(',').filter(Boolean) || [] });
          }
        }
      }
      return () => {
        if (snapshot.compose) mergeComposeContainers(projects, containers);
        return projectRows(projects, containers, containerRowsCache);
      };
    },
    networks: async () => {
      const { networks, subnets } = await readNetworks(transport);
      return () => networkRows(networks, subnets, containers);
    },
    volumes: async () => {
      const { volumes, volumeDates } = await readVolumes(transport, includeVolumeDates);
      return () => volumeRows(volumes, volumeDates, containers);
    },
  };
  const order = [...new Set<DockerTab>(['containers', ...(priority && selected.includes(priority) ? [priority] : []), ...selected])];
  const run = async (tab: DockerTab) => {
    signal?.throwIfAborted();
    try {
      const build = await collect[tab]();
      if (tab === 'containers') containerStatus = 'ready';
      if (selected.includes(tab)) ready.set(tab, build);
    } catch (error) {
      if (!onProgress || signal?.aborted) throw error;
      if (tab === 'containers') containerStatus = 'error';
      if (selected.includes(tab)) state[tab] = { state: 'error', reason: message(error) };
    }
    publish();
  };

  if (onProgress) {
    publish();
    let next = 0;
    const workers = Array.from({ length: Math.min(3, order.length) }, async () => {
      while (next < order.length && !signal?.aborted) await run(order[next++]);
    });
    const settled = await Promise.allSettled(workers);
    signal?.throwIfAborted();
    const failed = settled.find((item) => item.status === 'rejected');
    if (failed) throw failed.reason;
  } else {
    for (const tab of order) await run(tab);
  }
  return { snapshot, projects, containers, targets };
}
