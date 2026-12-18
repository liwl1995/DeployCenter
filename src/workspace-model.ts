import type { Database, Preset } from './model';
import type { DesktopAPI } from './platform';
export const workspacePages = [
  { page: 'deploy', name: '一键部署', group: '操作' },
  { page: 'task', name: '当前任务', group: '操作' },
  { page: 'schedules', name: '发布计划', group: '操作' },
  { page: 'release-manifest', name: '发布清单', group: '操作' },
  { page: 'history', name: '部署历史', group: '操作' },
  { page: 'services', name: '服务管理', group: '配置' },
  { page: 'targets', name: '部署目标', group: '配置' },
  { page: 'servers', name: '服务器', group: '配置' },
  { page: 'tools', name: '构建环境', group: '配置' },
  { page: 'images', name: '容器管理', group: '配置' },
  { page: 'settings', name: '设置', group: '配置' },
] as const;
export type WorkspacePage = (typeof workspacePages)[number]['page'];
export function presetReason(db: Database, p: Preset) {
  const service = db.services.find((item) => item.id === p.serviceId);
  if (!service) return '预设引用的服务已删除（' + p.serviceId + '），请编辑预设并重新选择。';
  const invalid = p.targetIds.filter((id) => !db.targets.some((t) => t.id === id && t.serviceId === p.serviceId));
  if (invalid.length) return '部署目标已删除或归属已变化（' + invalid.join('、') + '），请编辑预设。';
  if (!p.targetIds.length) return '尚未选择部署目标，请编辑预设。';
  if (!service.root.trim()) return '请先填写服务的项目根目录。';
  if (!service.jarDir.trim() || !service.jarName.trim()) return '请先配置服务的产物目录和本地 JAR 文件名。';
  if (p.build === 'rebuild' && service.jdk && !db.jdks.some((item) => item.name === service.jdk))
    return '构建 JDK 已删除，请先更新服务的构建配置。';
  return '';
}
/** 预设只带选择，仍进入既有 prepare / 确认 / start 安全边界。 */
export async function preparePreset(api: DesktopAPI, db: Database, p: Preset) {
  const reason = presetReason(db, p);
  if (reason) throw new Error(reason);
  await api.save(db);
  return api.prepare({
    serviceId: p.serviceId,
    targetIds: [...p.targetIds],
    build: p.build,
    overrides: structuredClone(p.overrides),
    failurePolicy: p.failurePolicy,
  });
}
export function localComparison(input: {
  ahead?: number;
  behind?: number;
  sameJar?: boolean;
  newerJar?: boolean;
  dirty?: boolean;
}) {
  if (input.ahead !== undefined && input.behind !== undefined) {
    const suffix = input.dirty ? '；本地有未提交修改' : '';
    if (input.ahead && input.behind) return '本地与线上提交已分叉' + suffix;
    if (input.ahead) return '本地比线上新 ' + input.ahead + ' 个提交' + suffix;
    if (input.behind) return '本地比线上旧 ' + input.behind + ' 个提交' + suffix;
    if (input.sameJar) return '本地提交和 JAR 均与线上相同' + suffix;
    return '本地提交与线上相同；JAR ' + (input.newerJar ? '比线上新' : '差异无法判断') + suffix;
  }
  return input.sameJar ? '本地 JAR 与线上相同' : input.newerJar ? '本地 JAR 比线上新' : '无法判断';
}
