import { emptyDatabase } from './defaults';
import { redactCredentials } from './credential-redaction';
import { mavenPathKey, normalizeMavenConfiguration } from './maven';
import type { Database, History, Server } from './model';

export type TransferOptions = { services: string[]; environment: boolean; history: boolean; standalone: boolean };
export type ImportPreview = { token: string; file: string; source: Database };
export const defaultTransfer = (db: Database): TransferOptions => ({
  services: db.services.map((service) => service.id), environment: true, history: false, standalone: true,
});
export const historyKey = (h: History) => JSON.stringify([h.taskId, h.target.id]);
export const serverIdentity = (s: Server) =>
  JSON.stringify([s.auth, s.host, s.port, s.user, s.alias, s.keyPath, s.sshConfigFile]);

// 配置交换只携带选中的配置和可选摘要，不赋予其他机器上的快照、备份任何操作资格。
export function transferData(db: Database, options = defaultTransfer(db)): Database {
  const data = emptyDatabase();
  const ids = new Set(options.services);
  data.services = normalizeMavenConfiguration(db).services.filter((s) => ids.has(s.id));
  data.targets = db.targets.filter((t) => ids.has(t.serviceId));
  const required = new Set(data.targets.map((t) => t.serverId));
  const linked = new Set(db.targets.map((t) => t.serverId));
  data.servers = db.servers.filter((s) => required.has(s.id) || (options.standalone && !linked.has(s.id)));
  data.lastService = data.services[0]?.id ?? '';
  if (options.environment) {
    data.jdks = db.jdks;
    data.mavens = db.mavens;
  }
  if (options.history) {
    data.history = db.history.filter((h) => ids.has(h.service.id)).map((h) => {
      const task = db.taskHistory[h.taskId];
      data.taskHistory[h.taskId] = { id: task.id, started: task.started, elapsed: task.elapsed, buildSteps: [], buildLogs: [] };
      const { id, taskId, operation, time, status, elapsed, build, service, target, server, artifact } = h;
      return { id, taskId, operation, time, status, elapsed, build,
        service: { id: service.id, name: service.name, git: { branch: '', commit: service.git.commit, time: '' } },
        target: { id: target.id, name: target.name, serverId: target.serverId, directory: target.directory,
          fileName: target.fileName, mode: target.mode, container: target.container, containerJar: target.containerJar, version: target.version },
        server: { id: server.id, name: server.name, host: server.host, port: server.port, user: server.user, auth: server.auth, alias: server.alias },
        artifact: { name: artifact.name, size: artifact.size, modified: artifact.modified, path: '', exists: false, source: 'unknown' },
        backupCreated: false, steps: [], logs: [] };
    });
  }
  return data;
}

export function exportData(db: Database, options?: TransferOptions): Database {
  return JSON.parse(JSON.stringify(transferData(db, options), (key, value) => {
    if (key !== 'credentialMode' && /password|passwd|passphrase|privatekey|secret|credential|token|authorization|api[_-]?key/i.test(key))
      return undefined;
    if (typeof value !== 'string') return value;
    return redactCredentials(value
      .replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-]*PRIVATE KEY-----|$)/gi, '[已隐藏私钥]')
      .replace(/(\/\/)[^/\s:@]+:[^/\s@]+@/g, '$1[已隐藏]@')
      .replace(/((?:password|passwd|token|secret|api[_-]?key|passphrase)\s*(?:[:=]\s*|\s+))("[^"]*"|'[^']*'|[^\s]+)/gi, '$1[已隐藏]'), []);
  }));
}

export function transferDiff(local: Database, data: Database) {
  function compare<T>(label: string, incoming: T[], existing: T[], key: (item: T) => string,
    name: (item: T) => string, conflict?: (before: T, after: T) => string) {
    const byId = new Map(existing.map((item) => [key(item), item]));
    const rows = incoming.map((item) => {
      const old = byId.get(key(item));
      const reason = old && conflict?.(old, item);
      const status = !old ? '新增' : reason ? '冲突' : JSON.stringify(old) === JSON.stringify(item) ? '不变' : '更新';
      return { name: name(item), status, reason };
    });
    return { label, rows };
  }
  return [
    compare('服务', data.services, local.services, (s) => s.id, (s) => s.name),
    compare('服务器', data.servers, local.servers, (s) => s.id, (s) => s.name, (a, b) =>
      serverIdentity(a) !== serverIdentity(b) || (a.credentialMode === 'windows' && b.credentialMode !== 'windows')
        ? '连接或认证变更，原凭据将失效' : ''),
    compare('部署目标', data.targets, local.targets, (t) => t.id, (t) => t.name, (a, b) =>
      (a.production || b.production) && (a.serverId !== b.serverId || a.directory !== b.directory ||
        a.fileName !== b.fileName || a.production !== b.production) ? '正式目标位置或环境变化' : ''),
    compare('JDK', data.jdks, local.jdks, (j) => j.name, (j) => j.name),
    compare('Maven', data.mavens ?? [], local.mavens ?? [], (m) => mavenPathKey(m.path), (m) => m.name),
    compare('历史摘要', data.history, local.history, historyKey, (h) => h.service.name + ' · ' + h.target.name, () => '保留本机记录'),
  ].filter((group) => group.rows.length);
}
