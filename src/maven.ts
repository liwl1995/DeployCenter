import type { Database, Service } from './model';

export type MavenInstallation = NonNullable<Database['mavens']>[number];

export const mavenPathKey = (path: string) =>
  /^(?:[a-z]:[\\/]|\\\\)/i.test(path) ? path.replaceAll('/', '\\').toLowerCase() : path;

export const isMavenExecutable = (path: string) =>
  /^(?:[a-z]:[\\/]|\\\\|\/)/i.test(path) && /[\\/]mvn(?:\.cmd|\.bat|\.exe)?$/i.test(path) && !/["\r\n\0]/.test(path);

export const mavenInstallationName = (path: string) => {
  const parts = path.split(/[\\/]/);
  return (parts.at(-2)?.toLowerCase() === 'bin' ? parts.at(-3) : parts.at(-2)) || '本机 Maven';
};

/** 旧配置的显式路径也出现在注册列表中，本地构建仍使用原来的可执行文件。 */
export function mavenInstallations(db: Database): MavenInstallation[] {
  const configured = new Map((db.mavens ?? []).map((entry) => [mavenPathKey(entry.path), entry]));
  for (const { mavenPath } of db.services) {
    if (!mavenPath || configured.has(mavenPathKey(mavenPath))) continue;
    configured.set(mavenPathKey(mavenPath), { name: mavenInstallationName(mavenPath), path: mavenPath });
  }
  return [...configured.values()];
}

/** 确认和任务快照锁定实际选用的 Maven 路径，避免默认值修改影响已确认的构建。 */
export function buildService(db: Database, service: Service): Service {
  return service.useDefaultMaven && service.tool !== 'wrapper'
    ? { ...service, useDefaultMaven: undefined, mavenPath: db.defaultMaven ?? '' }
    : service;
}
