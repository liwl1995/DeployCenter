import { shortDockerId } from './DockerResourceDetails';
import { imageIdValue, type DockerRow, type DockerTab } from './docker-management';

export const healthLabels: Record<string, string> = { healthy: '健康', unhealthy: '不健康', starting: '健康检查启动中' };
export const resourceFilters = (page: DockerTab | 'tools', row: DockerRow) => {
  if (page === 'networks' || page === 'volumes') return [
    row.members?.length ? '有引用' : '无引用', ...(row.protected ? ['受保护'] : []),
  ];
  return page === 'containers' ? [row.state, row.columns[0]] : [row.state];
};
export const containerOwner = (row: DockerRow) => row.project && row.columns[0] !== '部署目标' ? 'Compose · ' + row.project : row.columns[0];
export const imageTag = (name: string) => name.lastIndexOf(':') > name.lastIndexOf('/') && !name.startsWith('sha256:') ? name.lastIndexOf(':') : -1;
export const nameForImage = (row: DockerRow, page: DockerTab | 'tools') => page === 'images' && row.id.startsWith('sha256:') ? imageIdValue(row.id) : row.name;
export const resourceDisplayName = (row: DockerRow, page: DockerTab | 'tools') =>
  (page === 'images' && row.id.startsWith('sha256:')) || (page === 'volumes' && row.name.length > 28)
    ? shortDockerId(nameForImage(row, page)) : row.name;
export const shortPath = (path: string) => path.length > 40 ? path.slice(0, 12) + '…' + path.slice(-27) : path;
const validTime = (time?: string) => time && !time.startsWith('0001-') ? Date.parse(time) : NaN;
export const dateLabel = (time: string) => Number.isFinite(validTime(time)) ? new Date(time).toLocaleString() : '—';
export function runtimeLabel(row: DockerRow) {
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
