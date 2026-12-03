import type { Database, Server } from '../src/model';
import type { DockerRow, DockerSnapshot } from '../src/docker-management';
import type { Transport } from './ssh';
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

async function inspectContainerList(transport: Transport) {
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

export async function readDockerSnapshot(transport: Transport, db: Database, server: Server, linked: ComposeProject[],
  { includeVolumeDates = false, retryMissingContainer = false } = {}) {
  const engine = (await dockerExec(transport, ['version', '--format', '{{.Server.Version}}'], {
    message: '无法读取服务器 Docker 版本，请检查 Docker 服务及 SSH 用户权限',
  })).stdout.trim();
  const composeResult = await transport.exec("docker compose version --short", { timeout: 10000 });
  const compose = composeResult.code === 0 ? composeResult.stdout.trim() : '';
  const containers = await inspectContainerList(transport).catch((error) => {
    // 只读清单重新列举一次，写操作始终拒绝使用存在竞态的快照。
    if (retryMissingContainer && error instanceof StaleContainerList) return inspectContainerList(transport);
    throw error;
  });
  const images = lines<Image>((await dockerExec(transport, ['image', 'ls', '--no-trunc', '--format', format])).stdout);
  const networks = lines<Network>((await dockerExec(transport, ['network', 'ls', '--no-trunc', '--format', format])).stdout);
  const subnets = new Map<string, string>();
  for (let at = 0; at < networks.length; at += 50) {
    const batch = await transport.exec(dockerCommand(['network', 'inspect', '--format', '{"id":{{json .Id}},"config":{{json .IPAM.Config}}}',
      '--', ...networks.slice(at, at + 50).map((network) => network.ID)]), { timeout: 10000 });
    // 列表生成期间网络可能被其他 Docker 客户端删除，保留其余可用信息。
    for (const row of lines<{ id: string; config: { Subnet?: string }[] | null }>(batch.stdout))
      subnets.set(row.id, row.config?.map((item) => item.Subnet).filter(Boolean).join('、') || '—');
  }
  const volumes = lines<Volume>((await dockerExec(transport, ['volume', 'ls', '--format', format])).stdout);
  const volumeDates = new Map<string, string>();
  for (let at = 0; includeVolumeDates && at < volumes.length; at += 50) {
    const batch = await transport.exec(dockerCommand(['volume', 'inspect', '--format', '{"name":{{json .Name}},"date":{{json .CreatedAt}}}',
      '--', ...volumes.slice(at, at + 50).map((volume) => volume.Name)]), { timeout: 10000 });
    for (const row of lines<{ name: string; date?: string }>(batch.stdout)) {
      if (row.date) volumeDates.set(row.name, row.date);
    }
  }
  const targets = protectedTargetNames(db, server);
  const projects = new Map(linked.map((entry) => [entry.name, entry]));
  if (compose) {
    const listing = await transport.exec("docker compose ls --all --format json", { timeout: 20000 });
    if (listing.code === 0 && listing.stdout.trim()) {
      const entries = JSON.parse(listing.stdout) as { Name: string; ConfigFiles?: string }[];
      for (const entry of entries) {
        if (isComposeProject(entry.Name) && !projects.has(entry.Name))
          projects.set(entry.Name, { name: entry.Name, files: entry.ConfigFiles?.split(',').filter(Boolean) || [] });
      }
    }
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
  const reason = '由部署目标管理';
  const resourceContainers = containers.map((item): DockerRow => {
    const name = containerName(item);
    const project = label(item, 'project') || undefined;
    const running = item.State?.Status === 'running';
    const state = ({ running: '运行中', exited: '已停止', created: '未启动', paused: '已暂停',
      restarting: '重启中', dead: '异常退出', removing: '移除中' } as Record<string, string>)[item.State?.Status || ''] || '未知';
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
  const imageRows = new Map(images.map((item) => [
    item.Repository === '<none>' || item.Tag === '<none>' ? item.ID : item.Repository + ':' + item.Tag, item,
  ]));
  const tagCounts = new Map<string, number>();
  for (const [reference, item] of imageRows) {
    if (reference !== item.ID) tagCounts.set(item.ID, (tagCounts.get(item.ID) || 0) + 1);
  }
  const resourceImages = [...imageRows].map(([reference, item]): DockerRow => {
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
  const resourceProjects = [...projects.values()].map((project): DockerRow => {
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
  const resourceNetworks = networks.map((network): DockerRow => {
    const members = containers.filter((item) => Object.values(item.NetworkSettings?.Networks || {}).some((entry) => entry.NetworkID === network.ID)).map((item) => item.Id);
    const connected = resourceContainers.filter((item) => members.includes(item.id)).map((item) => item.name);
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
  const resourceVolumes = volumes.map((volume): DockerRow => {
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
  const snapshot: DockerSnapshot = {
    engine, compose, production: dockerTargets(db, server).some((target) => target.production),
    resources: { containers: resourceContainers, images: resourceImages, compose: resourceProjects, networks: resourceNetworks, volumes: resourceVolumes },
  };
  return { snapshot, projects, containers, targets };
}
