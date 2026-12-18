import type { Database } from './model';

export type MavenInstallation = NonNullable<Database['mavens']>[number];

export const mavenPathKey = (path: string) =>
  /^(?:[a-z]:[\\/]|\\\\)/i.test(path) ? path.replace(/[\\/]+$/, '').replaceAll('/', '\\').toLowerCase() : path;

export const isMavenExecutable = (path: string) =>
  /^(?:[a-z]:[\\/]|\\\\|\/)/i.test(path) && /[\\/]mvn(?:\.cmd|\.bat|\.exe)?$/i.test(path) && !/["\r\n\0]/.test(path);

export const mavenInstallationName = (path: string) => {
  const parts = path.split(/[\\/]/);
  return (parts.at(-2)?.toLowerCase() === 'bin' ? parts.at(-3) : parts.at(-2)) || '本机 Maven';
};

/** 旧配置的显式路径也出现在注册列表中，本地构建仍使用原来的可执行文件。 */
export function mavenInstallations(db: Database): MavenInstallation[] {
  const configured = new Map((db.mavens ?? []).map((entry) => [mavenPathKey(entry.path), entry]));
  for (const { mavenPath, tool } of db.services) {
    if (tool === 'wrapper' || !mavenPath || configured.has(mavenPathKey(mavenPath))) continue;
    configured.set(mavenPathKey(mavenPath), { name: mavenInstallationName(mavenPath), path: mavenPath });
  }
  return [...configured.values()];
}

/** 将曾选用应用默认 Maven 的服务转成显式路径，保持它们原有的构建工具。 */
export function normalizeMavenConfiguration(db: Database): Database {
  if (db.defaultMaven === undefined && db.services.every((service) =>
    service.useDefaultMaven === undefined || service.tool === 'wrapper')) return db;
  const { defaultMaven, ...config } = db;
  return { ...config, services: db.services.map((entry) => {
    // Wrapper 从未读取应用默认值，保留旧字段以兼容已经保存的定时计划指纹。
    if (entry.tool === 'wrapper' || entry.useDefaultMaven === undefined) return entry;
    const { useDefaultMaven, ...service } = entry;
    return { ...service, mavenPath: useDefaultMaven ? defaultMaven ?? '' : service.mavenPath };
  }) };
}
