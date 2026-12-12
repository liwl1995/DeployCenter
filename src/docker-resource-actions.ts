import type { TextField } from './DockerDialogs';
import type { MenuAction } from './EntityActions';
import type { DockerRead, DockerRow, DockerRun, DockerSnapshot, DockerTab, DockerWrite } from './docker-management';
import { nameForImage } from './docker-resource-presentation';

export function dockerResourceActions(tab: DockerTab, row: DockerRow, {
  locked, lockReason, snapshot, canRun, hasVolumeHelper, confirm, form, inspect, openLogs, startForm, openMembers, openConfig,
}: {
  locked: boolean;
  lockReason?: string;
  snapshot?: DockerSnapshot;
  canRun: boolean;
  hasVolumeHelper: boolean | undefined;
  confirm: (title: string, command: DockerWrite, details: [string, string][], message?: string) => void;
  form: (title: string, fields: TextField[], build: (values: Record<string, string>) => DockerWrite, note?: string) => void;
  inspect: (title: string, request: DockerRead) => void;
  openLogs: (row: DockerRow) => void;
  startForm: (seed?: Partial<DockerRun>) => void;
  openMembers: (row: DockerRow) => void;
  openConfig: (row: DockerRow) => void;
}): MenuAction[] {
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
      }, protect || !source || !canRun, !canRun ? '等待运行容器所需的资源清单。' : undefined),
      command('删除容器', { kind: 'container', action: 'rm', id: row.id }, locked || !row.removable,
        { message: '删除容器可写层，保留镜像和数据卷。', destructive: true }),
    ];
  }
  if (tab === 'images') {
    const imageId = row.facts.find(([label]) => label === '镜像 ID')?.[1];
    const untag = row.id !== imageId && (row.imageTagCount || 0) > 1;
    return [
      label('运行容器', () => startForm({ image: row.id }), locked || !canRun, lockReason || (!canRun ? '等待运行容器所需的资源清单。' : undefined)),
      label('添加标签', () => form('添加镜像标签', [{ name: 'name', label: '仓库名与新标签', placeholder: 'nginx:review' }],
        (values) => ({ kind: 'image', id: row.id, action: 'tag', name: values.name.trim() })), locked, lockReason),
      command('推送至仓库', { kind: 'image', action: 'push', id: row.id }, locked || row.id.startsWith('sha256:'),
        { message: '使用服务器上已有的仓库凭据推送当前标签。', reason: row.id.startsWith('sha256:') ? '请先添加仓库标签。' : undefined }),
      command('导出到本机', { kind: 'image', action: 'save', id: row.id }, locked),
      command(untag ? '移除标签' : '删除镜像', { kind: 'image', action: untag ? 'untag' : 'rm', id: row.id, imageId },
        locked || !imageId || (!untag && !row.removable), {
          message: untag
            ? '移除此标签后，其他标签仍可使用该镜像。后续按此标签启动或部署时，可能需要重新拉取或添加标签。'
            : row.id === imageId ? '删除未被容器引用的无标签镜像。'
              : '删除该镜像及其最后一个标签。后续按此标签启动或部署时，可能需要重新拉取或导入。',
          destructive: true, reason: !untag && !row.removable ? '镜像仍被容器引用，或已带有其他标签。' : undefined,
        }),
    ];
  }
  if (tab === 'compose') {
    const configReason = row.configFiles?.length === 0 ? '请先关联服务器上的 Compose 配置。' : undefined;
    const memberReason = configReason || (!row.members?.length ? '项目尚无容器，请在查看配置中应用配置。' : undefined);
    const lifecycle = (name: string, action: 'start' | 'stop' | 'restart' | 'rm', message?: string) =>
      command(name, { kind: 'compose', action, id: row.id }, protect || !!memberReason,
        { message, destructive: action === 'rm', reason: memberReason });
    return [
      label('服务与日志', () => openMembers(row)),
      label('查看配置', () => openConfig(row)),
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
  const composeVolume = row.composeVolume;
  if (composeVolume) {
    const transferReason = row.state !== 'local' ? '仅支持本地驱动的数据卷。'
      : !hasVolumeHelper ? '请先在镜像页拉取 busybox:1.37。' : undefined;
    const backupReason = composeVolume.backupBlock || transferReason || lockReason;
    return [
      label('备份到本机', () => confirm('确认备份 Compose 数据卷', { kind: 'volume', action: 'backup-compose', id: row.id },
        [['数据卷', row.name], ['Compose 项目', composeVolume.project]],
        '请确认引用此卷的容器和外部写入方均已停止。备份将以只读方式访问原卷。'), !!backupReason, backupReason),
      label('恢复到新数据卷', () => form('恢复到新数据卷', [{ name: 'name', label: '新数据卷名称', placeholder: row.name + '-restored' }],
        (values) => ({ kind: 'volume', id: row.id, action: 'restore-copy', name: values.name.trim() }),
        '将备份写入新建的独立空卷。核实恢复内容后，再手动切换 Compose 配置。'),
        locked || !hasVolumeHelper, !hasVolumeHelper ? '请先在镜像页拉取 busybox:1.37。' : lockReason),
      command('删除数据卷', { kind: 'volume', action: 'rm', id: row.id }, true, { destructive: true }),
    ];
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
}
