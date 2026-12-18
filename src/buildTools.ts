import type { Database, Service } from './model';
import { isMavenExecutable, mavenInstallations, mavenInstallationName, mavenPathKey } from './maven';

export type ToolKind = 'jdk' | 'maven';
export type Installation = { name: string; path: string };
export const toolsFor = (db: Database, kind: ToolKind) => kind === 'jdk' ? db.jdks : mavenInstallations(db);

export function toolPath(kind: ToolKind, raw: string) {
  const value = raw.trim().replace(/^"(.*)"$/, '$1').replace(/[\\/]+$/, '');
  if (!value) return '';
  if (kind === 'jdk') return value.replace(/[\\/]bin[\\/]javac?(?:\.exe)?$/i, '').replace(/[\\/]bin$/i, '');
  if (isMavenExecutable(value)) return value;
  if (/\.(?:exe|bat|cmd)$/i.test(value)) return value;
  const sep = value.includes('\\') ? '\\' : '/';
  return value + (/[\\/]bin$/i.test(value) ? '' : sep + 'bin') + sep + (value.startsWith('/') ? 'mvn' : 'mvn.cmd');
}

export function toolName(kind: ToolKind, path: string, entries: Installation[]) {
  if (!path) return '';
  const base = kind === 'jdk' ? path.split(/[\\/]/).at(-1) || 'JDK' : mavenInstallationName(path);
  return availableName(base, entries);
}

export function availableName(base: string, entries: Installation[]) {
  const names = new Set(entries.map((item) => item.name.trim().toLowerCase()));
  let name = base;
  for (let n = 2; names.has(name.toLowerCase()); n++) name = base + ' (' + n + ')';
  return name;
}

export function toolErrors(kind: ToolKind, entry: Installation, others: Installation[]) {
  const name = entry.name.trim();
  const path = entry.path.trim();
  return {
    name: !name ? '请输入显示名称' : others.some((item) => item.name.trim().toLowerCase() === name.toLowerCase()) ? '名称已存在，请换一个名称' : '',
    path: !path ? '请选择安装路径' : !/^(?:[a-z]:[\\/]|\\\\|\/)/i.test(path) || /["\r\n\0]/.test(path)
      ? '请输入完整的绝对路径' : kind === 'maven' && !isMavenExecutable(path) ? '请选择 Maven 的 mvn.cmd'
      : others.some((item) => mavenPathKey(item.path) === mavenPathKey(path)) ? '此路径已登记' : '',
  };
}

export function referencesTool(service: Service, kind: ToolKind, tool: Installation) {
  return kind === 'jdk' ? service.jdk === tool.name
    : service.tool !== 'wrapper' && !!service.mavenPath && mavenPathKey(service.mavenPath) === mavenPathKey(tool.path);
}

/** 只调整当前服务的引用，不改写已确认的任务和计划。 */
export function updateTools(db: Database, kind: ToolKind, additions: Installation[], original?: Installation) {
  const entries = toolsFor(db, kind);
  const index = original ? entries.findIndex((item) => item.path === original.path && item.name === original.name) : -1;
  if (original && index < 0) throw new Error('工具配置已变化，请重新打开');
  const next = [...entries];
  if (original) next.splice(index, 1);
  for (const entry of additions) {
    const errors = toolErrors(kind, entry, next);
    if (errors.path || errors.name) throw new Error(errors.path || errors.name);
    next.splice(original ? index : next.length, 0, entry);
  }
  const services = db.services.map((service) => {
    if (!original || !referencesTool(service, kind, original)) return service;
    if (!additions.length) throw new Error('仍有服务引用此工具');
    if (kind === 'jdk' && entries.filter((item) => item.name === original.name).length > 1)
      throw new Error('存在同名 JDK，请先为关联服务指定唯一的 JDK');
    return kind === 'jdk' ? { ...service, jdk: additions[0].name } : { ...service, mavenPath: additions[0].path };
  });
  if (kind === 'jdk') return { ...db, jdks: next, services };
  // 服务旧路径只提供虚拟行，不因编辑另一套工具而永久登记。
  const mavens = next.filter((item) => additions.includes(item) || db.mavens?.includes(item));
  return { ...db, mavens, services };
}
