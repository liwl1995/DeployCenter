import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import type { Database, Server } from '../src/model';
import { dockerConfirmation, dockerImageIdPattern, dockerJobTabs, type DockerJob, type DockerRead, type DockerReadResult, type DockerRow, type DockerSnapshot, type DockerTab, type DockerVolumeTransfer, type DockerWrite } from '../src/docker-management';
import type { Transport } from './ssh';
import type { ReadConnector, ReadTransport } from './ssh-read-pool';
import { dockerResources } from './docker-resources';
import { dockerCommand, dockerExec, dockerRunArgs } from './docker-command';
import { dockerTargets, readDockerSnapshot, type ComposeProject } from './docker-inventory';
import { composeArgs, findComposeDirectory, previewComposeFile, putComposeFile, readComposeFile, validateCompose } from './docker-compose-workspace';
import { MemoryCredentials } from './native-capabilities';
import { plainPath } from './managed-path';
import { DockerLogReader, type DockerConnector } from './docker-log-reader';
import { DockerJobJournal, DockerJobRecordError, appendJobLine, type DockerJobHistory, type DockerRunningJob } from './docker-job-journal';
import { DockerExit, runWrite, runStreamingWrite, transfer, verifyLocalVolume } from './docker-execution';

type FilePicker = (kind: 'save-image' | 'backup-volume' | 'restore-volume', name: string) => Promise<string | undefined>;
type Inventory = Awaited<ReturnType<typeof readDockerSnapshot>>;
const localNames = { containers: '容器', images: '镜像', compose: 'Compose 项目', networks: '网络', volumes: '数据卷' };
const operationNames: Record<string, string> = { start: '启动', stop: '停止', restart: '重启', pause: '暂停', unpause: '恢复运行', rm: '删除',
  rename: '重命名', tag: '添加标签', push: '推送', save: '保存', up: '应用配置', pull: '拉取', connect: '连接容器', disconnect: '断开容器',
  backup: '备份', restore: '恢复' };

function titleOf(command: DockerWrite) {
  if (command.kind === 'run') return '运行容器 · ' + command.config.name;
  if (command.kind === 'cleanup') return '清理 Docker 资源';
  if (command.kind === 'compose-register') return (command.yaml ? '导入' : '关联') + ' Compose 项目 · ' + command.name;
  if (command.kind === 'compose-rebind') return '沿用 Compose 登记';
  if (command.kind === 'image-pull') return '拉取镜像 · ' + command.name;
  if (command.kind === 'image' && command.action === 'save') return '导出镜像 · ' + command.id;
  if (command.kind === 'image' && command.action === 'untag') return '移除镜像标签 · ' + command.id;
  if (command.kind === 'network-create') return '创建网络 · ' + command.name;
  if (command.kind === 'volume-create') return '创建数据卷 · ' + command.name;
  if (command.kind === 'volume' && command.action === 'backup-compose') return '备份 Compose 数据卷';
  if (command.kind === 'volume' && command.action === 'restore-copy') return '恢复到新数据卷 · ' + command.name;
  return operationNames[command.action] + { container: '容器', image: '镜像', compose: ' Compose 项目', network: '网络', volume: '数据卷' }[command.kind];
}

class ComposeRegistrationsUnavailable extends Error {}
const registrationPath = z.string().refine((value) => path.posix.isAbsolute(value) && !/[\0\r\n]/.test(value));
const registrationFile = z.record(z.string(), z.array(z.object({
  name: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,62}$/),
  files: z.array(registrationPath).min(1),
  directory: registrationPath.optional(),
}).passthrough()).refine((projects) => new Set(projects.map((project) => project.name)).size === projects.length));
const registrationWarning = '无法读取本机 Compose 登记文件 compose.json。当前仅显示服务器可发现的资源，容器管理暂时只读。';
export class DockerManagement {
  private readonly file: string;
  private readonly registrationBackup: string;
  private recoveringRegistration = false;
  private readonly journal: DockerJobJournal;
  private active?: DockerRunningJob;
  private readonly logs: DockerLogReader;
  private inventoryRead?: { id: string; abort: AbortController };

  constructor(dataDir: string, private readonly connect: DockerConnector, private readonly pick: FilePicker, private readonly blocked: () => string | undefined,
    logIdentity: (server: Server, supplied: string) => string = () => '', history?: DockerJobHistory,
    onJob?: (job: DockerJob) => void, private readonly connectRead: ReadConnector = connect) {
    this.file = path.join(dataDir, 'docker-management', 'compose.json');
    this.registrationBackup = this.file + '.backup';
    this.logs = new DockerLogReader(connect, logIdentity);
    this.journal = new DockerJobJournal(history, onJob);
  }
  cancelInventory(id?: string) {
    const query = this.inventoryRead;
    if (!query || (id && query.id !== id)) return;
    this.inventoryRead = undefined;
    query.abort.abort();
  }
  closeLogConnection(viewId?: string) { this.logs.closeLogConnection(viewId); }
  reconcileLogConnection(servers: Server[]) { this.logs.reconcileLogConnection(servers); }

  busy() { return !!this.active || this.recoveringRegistration; }
  listJobs(): DockerJob[] {
    return this.journal.list();
  }
  cancel(id: string) {
    if (this.active?.id !== id || !this.active.canCancel) throw new Error('任务已进入远端执行阶段，请等待结果');
    this.active.canCancel = false;
    this.active.abort.abort();
    this.active.report?.();
  }
  private key(server: Server) {
    return JSON.stringify([server.id, server.host, server.port, server.user, server.auth, server.alias, server.sshConfigFile]);
  }
  private rebindPlan(registered: Record<string, ComposeProject[]>, server: Server, discovered: Map<string, ComposeProject>) {
    const current = this.key(server);
    const previous = Object.keys(registered).filter((key) => {
      if (key === current) return false;
      try {
        const parts: unknown = JSON.parse(key);
        return Array.isArray(parts) && parts[0] === server.id;
      } catch { return false; }
    }).sort();
    const projects = new Map<string, ComposeProject>();
    let conflict = false;
    for (const key of previous) for (const entry of registered[key]) {
      const siblings = [projects.get(entry.name), discovered.get(entry.name)];
      if (siblings.some((existing) => existing?.files.length && (
        JSON.stringify(existing.files) !== JSON.stringify(entry.files) ||
        (existing.directory && entry.directory && existing.directory !== entry.directory)
      ))) conflict = true;
      projects.set(entry.name, entry);
    }
    const revision = createHash('sha256').update(JSON.stringify([current, registered[current] || [],
      previous.map((key) => [key, registered[key]])])).digest('hex');
    return { revision, previous, projects: [...projects.values()], conflict };
  }
  private async saveRegistrations(entries: Record<string, ComposeProject[]>, verify?: () => Promise<void>) {
    await mkdir(plainPath(path.dirname(this.file)), { recursive: true });
    const content = JSON.stringify(entries, null, 2);
    await this.writeRegistration(this.file, content, verify);
    await this.writeRegistration(this.registrationBackup, content);
  }
  private async registrations(): Promise<Record<string, ComposeProject[]>> {
    try {
      return this.parseRegistration(await readFile(plainPath(this.file)));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
      throw new ComposeRegistrationsUnavailable(registrationWarning);
    }
  }
  private parseRegistration(content: Buffer) {
    return registrationFile.parse(JSON.parse(content.toString('utf8')));
  }
  private async verifiedRegistrationBackup() {
    const backup = await readFile(plainPath(this.registrationBackup));
    this.parseRegistration(backup);
    return backup;
  }
  private async writeRegistration(file: string, content: string | Buffer, beforeReplace?: () => Promise<void>) {
    const candidate = plainPath(file + '.' + randomUUID() + '.tmp');
    try {
      await writeFile(candidate, content, { flag: 'wx' });
      await beforeReplace?.();
      await rename(candidate, plainPath(file));
    } finally {
      await rm(candidate, { force: true });
    }
  }
  async restoreComposeRegistration() {
    if (this.busy()) throw new Error('有容器任务正在执行，请等待完成。');
    this.recoveringRegistration = true;
    try {
      const file = plainPath(this.file);
      const original = await readFile(file);
      const healthy = (() => {
        try { this.parseRegistration(original); return true; }
        catch { return false; }
      })();
      if (healthy) throw new Error('登记文件可正常读取，请刷新列表。');
      const backup = await this.verifiedRegistrationBackup().catch(() => { throw new Error('未找到可用的 Compose 登记备份。'); });
      const preserved = file + '.damaged-' + randomUUID();
      await writeFile(preserved, original, { flag: 'wx' });
      await this.writeRegistration(file, backup, async () => {
        if (!(await readFile(plainPath(file))).equals(original)) throw new Error('登记文件已被修改，请刷新后重试。');
      });
      return path.basename(preserved);
    } finally {
      this.recoveringRegistration = false;
    }
  }
  private async inventory(transport: ReadTransport, db: Database, server: Server, mode: 'write' | 'read' | 'list' = 'write',
    options?: Pick<Extract<DockerRead, { kind: 'list' }>, 'priority' | 'tabs'> & {
      signal?: AbortSignal; onProgress?: (snapshot: DockerSnapshot) => void;
    }) {
    let warning: string | undefined;
    const registered = await this.registrations().catch((error) => {
      if (mode === 'write' || !(error instanceof ComposeRegistrationsUnavailable)) throw error;
      warning = error.message;
      return undefined;
    });
    const canRestore = warning ? await this.verifiedRegistrationBackup().then(() => true, () => false) : undefined;
    const withWarning = (snapshot: DockerSnapshot) => warning
      ? { ...snapshot, registrationWarning: warning, registrationCanRestore: canRestore }
      : snapshot;
    const inventory = await readDockerSnapshot(transport, db, server, registered?.[this.key(server)] || [], {
      includeVolumeDates: mode === 'list',
      retryMissingContainer: mode !== 'write',
      ...options,
      onProgress: options?.onProgress && ((snapshot) => options.onProgress!(withWarning(snapshot))),
    });
    inventory.snapshot = withWarning(inventory.snapshot);
    if (registered && mode === 'list' && (!options || inventory.snapshot.inventory?.compose?.state === 'ready')) {
      const plan = this.rebindPlan(registered, server, inventory.projects);
      if (plan.conflict) inventory.snapshot.registrationRebindWarning = '保留了旧 Compose 登记，但存在同名项目使用不同配置文件。请核对服务器项目路径。';
      else if (plan.projects.length) inventory.snapshot.registrationRebind = {
        revision: plan.revision, projects: plan.projects.map(({ name, files }) => ({ name, files })),
      };
    }
    return inventory;
  }
  async read(db: Database, server: Server, supplied: string, request: DockerRead,
    onInventory?: (snapshot: DockerSnapshot) => void): Promise<DockerReadResult> {
    if (request.kind === 'logs' && request.viewId && server.auth !== 'alias') {
      return this.logs.readWithConnection(server, supplied, { ...request, viewId: request.viewId });
    }
    if (request.kind === 'list' && request.requestId && onInventory) {
      this.cancelInventory();
      const query = { id: request.requestId, abort: new AbortController() };
      this.inventoryRead = query;
      const signal = query.abort.signal;
      let close: (() => void) | undefined;
      try {
        const session = await this.connectRead(server, supplied, signal);
        let closed = false;
        close = () => {
          if (closed) return;
          closed = true;
          session.transport.close();
        };
        signal.addEventListener('abort', close, { once: true });
        signal.throwIfAborted();
        await session.transport.connect();
        const mask = new MemoryCredentials({ active: session.credential || supplied });
        const redact = (snapshot: DockerSnapshot): DockerSnapshot => {
          const inventory = Object.fromEntries(Object.entries(snapshot.inventory ?? {}).map(([tab, state]) => [
            tab, 'reason' in state ? { ...state, reason: mask.redact(state.reason).slice(0, 512) } : state,
          ]));
          return { ...snapshot, inventory };
        };
        try {
          const { snapshot } = await this.inventory(session.transport, db, server, 'list', {
            priority: request.priority, tabs: request.tabs, signal, onProgress: (snapshot) => onInventory(redact(snapshot)),
          });
          return { kind: 'list', snapshot: redact(snapshot) };
        } finally { mask.clear(); }
      } finally {
        if (this.inventoryRead === query) this.inventoryRead = undefined;
        if (close) {
          signal.removeEventListener('abort', close);
          close();
        }
      }
    }
    if (request.kind === 'list' || request.kind === 'monitor' || request.kind === 'stats' || request.kind === 'top') {
      const { transport, credential } = await this.connectRead(server, supplied);
      const mask = new MemoryCredentials({ active: credential || supplied });
      try {
        await transport.connect();
        if (request.kind === 'list') return { kind: 'list', snapshot: (await this.inventory(transport, db, server, 'list')).snapshot };
        if (request.kind === 'monitor') return { kind: 'monitor', ...(await dockerResources(transport, (value) => mask.redact(value))) };
        const args = request.kind === 'stats' ? ['container', 'stats', '--no-stream', '--', request.id] :
          ['container', 'top', request.id, '-eo', 'pid,ppid,user,comm'];
        return { kind: 'text', text: mask.redact((await dockerExec(transport, args,
          { message: '无法读取运行资源，请确认容器正在运行' })).stdout) };
      } catch (error) {
        throw new Error(mask.redact(error instanceof Error ? error.message : String(error)));
      } finally {
        transport.close();
        mask.clear();
      }
    }
    const session = await this.connect(server, supplied);
    try {
      // OpenSSH 别名的日志命令本身会完整认证，省去额外的探测连接。
      if (request.kind === 'logs' && server.auth === 'alias') return await this.logs.readText(session, request);
      await session.transport.connect();
      const t = session.transport;
      if (request.kind === 'storage') {
        // 磁盘统计需要遍历镜像层和数据卷，大仓库可能超过普通只读命令的时限。
        const timeout = 90_000;
        const result = await t.exec(dockerCommand(['system', 'df', '--format', 'json']), { timeout });
        if (result.code < 0 || result.code === 255) throw new Error('Docker 存储统计超时或连接中断，请重试');
        if (!result.code && result.stdout.trim()) {
          try {
            const data = result.stdout.trim();
            const entries: Record<string, unknown>[] = data.startsWith('[')
              ? JSON.parse(data)
              : data.split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line));
            if (entries.length && entries.every((entry) => typeof entry?.Type === 'string')) {
              return { kind: 'storage', rows: entries.map((entry) => ({
                name: String(entry.Type), total: String(entry.TotalCount ?? entry.Total ?? '—'), active: String(entry.Active ?? '—'),
                size: String(entry.Size ?? '—'), reclaimable: String(entry.Reclaimable ?? '—'),
              })) };
            }
          } catch { /* 不支持结构化输出的 CLI 继续显示原始统计。 */ }
        }
        return { kind: 'text', text: (await dockerExec(t, ['system', 'df'], { timeout })).stdout };
      }
      if (request.kind === 'logs') return await this.logs.readText(session, request);
      if (request.kind === 'compose-config' || request.kind === 'compose-file' || request.kind === 'compose-check' || request.kind === 'compose-services') {
        const inventory = await this.inventory(t, db, server, 'read', { tabs: ['compose'] });
        const project = this.project(inventory, request.id);
        if (request.kind === 'compose-file')
          return { kind: 'text', text: await previewComposeFile(t, project, request.index, request.file) };
        if (request.kind === 'compose-config')
          return { kind: 'config', ...(await readComposeFile(t, project)) };
        if (request.kind === 'compose-services') {
          const { stdout } = await dockerExec(t, [...composeArgs(project), 'config', '--services'], { message: '无法读取配置中的服务' });
          return { kind: 'services', names: stdout.trim().split(/\r?\n/).map((name) => name.trim()).filter(Boolean) };
        }
        const services = await validateCompose(t, project, inventory.targets, request.yaml);
        return { kind: 'text', text: '校验通过\n' + services.join('\n') };
      }
      throw new Error('未知 Docker 操作');
    } finally {
      session.transport.close();
    }
  }
  start(db: Database, server: Server, supplied: string, command: DockerWrite, confirmation: string) {
    if (this.busy()) throw new Error('已有容器任务正在执行，或正在恢复 Compose 登记');
    const reason = this.blocked();
    if (reason) throw new Error(reason);
    const required = dockerConfirmation(command, server.name, dockerTargets(db, server).some((target) => target.production));
    if (required && confirmation !== required) throw new Error('确认内容不匹配');
    const job: DockerRunningJob = {
      id: randomUUID(), server: server.name, serverId: server.id, refreshTabs: dockerJobTabs(command), title: titleOf(command), status: 'running',
      started: Date.now(), lines: [], canCancel: true, abort: new AbortController(),
    };
    appendJobLine(job, '准备操作，等待 SSH 连接和资源核对', job.started);
    if ('id' in command && !(command.kind === 'image' && command.action === 'save')) job.target = command.id;
    if (command.kind === 'cleanup') job.target = command.entries.length + ' 项资源';
    this.journal.saveJob(job, { supplied });
    this.active = job;
    this.journal.add(job);
    this.journal.emitJob(job, { supplied });
    void this.execute(db, server, supplied, command, job);
    return this.journal.redactJob(job, { supplied });
  }
  private async execute(db: Database, server: Server, supplied: string, command: DockerWrite, job: DockerRunningJob) {
    let transport: Transport | undefined;
    let secret = supplied;
    let update: ReturnType<typeof setTimeout> | undefined;
    const publish = () => this.journal.emitJob(job, { supplied, active: secret });
    if (this.journal.publishing) job.report = () => {
      if (update) return;
      update = setTimeout(() => { update = undefined; publish(); }, 160);
      update.unref();
    };
    try {
      const session = await this.connect(server, supplied, job.abort.signal);
      transport = session.transport;
      secret = session.credential || secret;
      job.abort.signal.throwIfAborted();
      await transport.connect();
      const inventory = await this.inventory(transport, db, server);
      job.abort.signal.throwIfAborted();
      if (job.target && 'id' in command) {
        const tab = { container: 'containers', image: 'images', compose: 'compose', network: 'networks', volume: 'volumes' } as const;
        job.target = inventory.snapshot.resources[tab[command.kind]].find((row) => row.id === command.id)?.name || job.target;
      }
      const perform = await this.prepare(transport, db, server, inventory, command, job, secret);
      job.abort.signal.throwIfAborted();
      job.canCancel = false;
      appendJobLine(job, command.kind === 'compose-rebind' ? '配置核对通过，正在更新本机 Compose 登记' : '资源核对通过，正在执行远端操作');
      this.journal.saveJob(job, { supplied, active: secret });
      publish();
      await perform();
      job.status = 'done';
      appendJobLine(job, '操作完成');
    } catch (error) {
      if (job.abort.signal.aborted) {
        job.status = 'cancelled';
        appendJobLine(job, '已取消，未执行远端写操作');
      } else {
        job.status = job.canCancel || error instanceof DockerExit || error instanceof ComposeRegistrationsUnavailable ||
          error instanceof DockerJobRecordError ? 'failed' : 'unknown';
        const message = error instanceof Error ? error.message : '操作失败';
        appendJobLine(job, secret ? message.split(secret).join('••••••') : message);
        if (job.status === 'unknown') appendJobLine(job, '请刷新列表及远端状态后决定下一步');
      }
    } finally {
      job.canCancel = false;
      if (command.kind === 'cleanup' && !job.cleanupReported) {
        for (const label of new Set(command.entries.map(({ tab, id }) => localNames[tab] + ' · ' + id))) {
          appendJobLine(job, '未执行 · ' + (secret ? label.split(secret).join('••••••') : label));
        }
      }
      job.finished = Date.now();
      try { this.journal.saveJob(job, { supplied, active: secret }); }
      catch { appendJobLine(job, '当前任务结果未能保存到本地记录。'); }
      finally {
        clearTimeout(update);
        job.report = undefined;
        this.active = undefined;
        transport?.close();
        publish();
      }
    }
  }
  private row(inventory: Inventory, tab: DockerTab, id: string) {
    const row = inventory.snapshot.resources[tab].find((item) => item.id === id);
    if (!row) throw new Error(localNames[tab] + '不存在或已变化，请刷新列表');
    return row;
  }
  private project(inventory: Inventory, id: string) {
    const project = inventory.projects.get(id);
    if (!project) throw new Error('Compose 项目已变化，请刷新列表');
    return project;
  }
  private unlocked(row: DockerRow) {
    if (row.protected) throw new Error(row.protected);
  }
  private remove(inventory: Inventory, tab: Exclude<DockerTab, 'images'>, id: string) {
    const row = this.row(inventory, tab, id);
    this.unlocked(row);
    if (!row.removable) throw new Error(row.name + ' 正在运行或被引用');
    return [{ containers: 'container', compose: 'compose', networks: 'network', volumes: 'volume' }[tab], 'rm', '--', row.id];
  }
  private async removeImage(t: Transport, row: DockerRow, untag: boolean) {
    const expectedId = row.facts[0][1];
    const state = await dockerExec(t, ['image', 'inspect', '--format', '{"id":{{json .Id}},"tags":{{json .RepoTags}}}', '--', row.id])
      .then(({ stdout }) => z.object({ id: z.string().regex(dockerImageIdPattern), tags: z.array(z.string()).nullable() }).parse(JSON.parse(stdout)))
      .catch(() => { throw new DockerExit('无法核实当前镜像和标签，请刷新列表后重试。'); });
    const tags = new Set(state.tags || []);
    if (state.id !== expectedId) throw new DockerExit('标签所指向的镜像已变化，请刷新后重新确认。');
    if (untag && tags.size < 2) throw new DockerExit('该镜像只剩一个标签，请刷新后重新确认。');
    if (!untag && (row.id === expectedId ? tags.size > 0 : tags.size !== 1))
      throw new DockerExit('镜像的标签已变化，请刷新后重新确认。');
    // 使用用户确认的标签或无标签镜像 ID，禁止强制删除或连带清理父镜像。
    await runWrite(t, ['image', 'rm', '--no-prune', '--', row.id]);
  }
  private async prepare(t: Transport, db: Database, server: Server, state: Inventory, command: DockerWrite, job: DockerRunningJob, credential: string): Promise<() => Promise<unknown>> {
    switch (command.kind) {
      case 'run': {
        const config = command.config;
        if (state.targets.has(config.name) || state.snapshot.resources.containers.some((row) => row.name === config.name))
          throw new Error('容器名称已使用或由部署目标保留');
        const image = this.row(state, 'images', config.image);
        const network = state.snapshot.resources.networks.find((entry) => entry.name === config.network);
        if (!network || network.protected === '由 Compose 项目管理') throw new Error('请选择可用的独立容器网络');
        if (config.ports.length && ['host', 'none'].includes(network.name)) throw new Error('此网络模式不支持端口映射');
        for (const mount of config.mounts) {
          if (mount.type === 'volume') this.unlocked(this.row(state, 'volumes', mount.source));
        }
        // 只启动本次预检确认的镜像 ID，避免同名标签在执行时被换成另一份镜像。
        const id = image.facts[0][1];
        const env = config.env.length ? config.env.map((entry) => entry.key + '=' + entry.value).join('\n') + '\n' : undefined;
        return () => runWrite(t, dockerRunArgs(config, id), env);
      }
      case 'container': {
        const row = this.row(state, 'containers', command.id);
        if (command.project) {
          if (row.project !== command.project || row.columns[0] !== 'Compose' || !['start', 'stop', 'restart'].includes(command.action))
            throw new Error('该容器不允许从此 Compose 项目执行操作');
          this.unlocked(this.row(state, 'compose', command.project));
        } else this.unlocked(row);
        if (command.action === 'rm') return () => runWrite(t, this.remove(state, 'containers', row.id));
        if (command.action === 'rename') {
          if (!command.name || state.targets.has(command.name)) throw new Error('请输入可用的容器名称');
          return () => runWrite(t, ['container', 'rename', '--', row.id, command.name!]);
        }
        return () => runWrite(t, ['container', command.action, '--', row.id]);
      }
      case 'image-pull':
        return () => runStreamingWrite(t, ['image', 'pull', ...(command.platform ? ['--platform', command.platform] : []), '--', command.name], job, credential);
      case 'image': {
        const row = this.row(state, 'images', command.id);
        if (command.action === 'rm' || command.action === 'untag') {
          if (command.imageId !== row.facts[0][1]) throw new DockerExit('镜像已变化，请刷新后重新确认。');
          if (command.action === 'untag') {
            if (dockerImageIdPattern.test(row.id) || (row.imageTagCount || 0) < 2)
              throw new DockerExit('当前没有可保留的其他标签，请刷新后重试。');
            return () => this.removeImage(t, row, true);
          }
          if (!row.removable) throw new DockerExit('镜像仍被引用或已带标签，请刷新后重试。');
          if ((row.imageTagCount || 0) > 1) throw new DockerExit('该镜像有多个标签，请使用「移除标签」。');
          return () => this.removeImage(t, row, false);
        }
        if (command.action === 'tag') {
          if (!command.name || state.snapshot.resources.images.some((item) => item.id === command.name))
            throw new Error('请选择尚未使用的镜像标签');
          return () => runWrite(t, ['image', 'tag', '--', row.facts[0][1], command.name!]);
        }
        if (command.action === 'push') return () => runStreamingWrite(t, ['image', 'push', '--', row.id], job, credential);
        const file = await this.pick('save-image', row.name);
        if (!file) { job.abort.abort(); throw job.abort.signal.reason; }
        return () => transfer(t, ['image', 'save', '--', row.id], { output: file });
      }
      case 'compose-register': {
        if (!state.snapshot.compose) throw new Error('服务器未检测到 Docker Compose V2');
        if (state.projects.has(command.name)) throw new Error('已有同名项目，请刷新后在列表中操作');
        const project = await findComposeDirectory(t, command.name, command.directory, command.yaml !== undefined);
        await validateCompose(t, project, state.targets, command.yaml);
        return async () => {
          const entries = await this.registrations();
          if (command.yaml !== undefined) await putComposeFile(t, project, command.yaml);
          const key = this.key(server);
          entries[key] = [...(entries[key] || []), project];
          await this.saveRegistrations(entries);
        };
      }
      case 'compose-rebind': {
        const entries = await this.registrations();
        const original = JSON.stringify(entries);
        const plan = this.rebindPlan(entries, server, state.projects);
        if (!plan.projects.length || plan.conflict || plan.revision !== command.revision)
          throw new DockerExit('Compose 登记或项目路径已变化，请刷新并重新核对。');
        if (!state.snapshot.compose) throw new DockerExit('服务器未检测到 Docker Compose V2。');
        for (const project of plan.projects) {
          try { await validateCompose(t, project, state.targets); }
          catch { throw new DockerExit('无法校验项目 ' + project.name + '，请核对配置文件路径和内容。'); }
        }
        return async () => {
          const key = this.key(server);
          const merged = new Map(plan.projects.map((project) => [project.name, project]));
          for (const project of entries[key] || []) merged.set(project.name, project);
          entries[key] = [...merged.values()];
          for (const previous of plan.previous) delete entries[previous];
          await this.saveRegistrations(entries, async () => {
            if (JSON.stringify(await this.registrations()) !== original)
              throw new DockerExit('本机 Compose 登记已变化，请刷新后重试。');
          });
        };
      }
      case 'compose': {
        this.unlocked(this.row(state, 'compose', command.id));
        const project = this.project(state, command.id);
        if (command.action === 'save') {
          if (command.yaml === undefined || !command.revision) throw new Error('请先读取配置文件');
          await validateCompose(t, project, state.targets, command.yaml);
          return () => putComposeFile(t, project, command.yaml!, command.revision);
        }
        await validateCompose(t, project, state.targets);
        const args = command.action === 'up' ? ['up', '--detach']
          : command.action === 'rm' ? ['rm', '--stop', '--force'] : [command.action];
        const argv = [...composeArgs(project), ...args];
        if (command.action === 'up' || command.action === 'pull') return () => runStreamingWrite(t, argv, job, credential);
        return () => runWrite(t, argv);
      }
      case 'network-create':
        this.ensureName(state, 'networks', command.name);
        return () => runWrite(t, ['network', 'create', '--driver', 'bridge', ...(command.subnet ? ['--subnet', command.subnet] : []), '--', command.name]);
      case 'network': {
        const row = this.row(state, 'networks', command.id);
        this.unlocked(row);
        if (command.action === 'rm') return () => runWrite(t, this.remove(state, 'networks', row.id));
        if (!command.container) throw new Error('请选择独立容器');
        this.unlocked(this.row(state, 'containers', command.container));
        return () => runWrite(t, ['network', command.action, '--', row.id, command.container!]);
      }
      case 'volume-create':
        this.ensureName(state, 'volumes', command.name);
        return () => runWrite(t, ['volume', 'create', '--driver', 'local', '--', command.name]);
      case 'volume': {
        const row = this.row(state, 'volumes', command.id);
        const composeBackup = command.action === 'backup-compose';
        const restoreCopy = command.action === 'restore-copy';
        const project = row.composeVolume?.project;
        if (composeBackup || restoreCopy) {
          if (!project) throw new DockerExit('当前卷不属于可识别的 Compose 项目，请刷新列表。');
          if (composeBackup && row.composeVolume?.backupBlock) throw new DockerExit(row.composeVolume.backupBlock);
        } else if (!row.removable) throw new Error('请先解除容器引用，并确认数据卷由 Docker 管理页维护');
        if (command.action === 'rm') return () => runWrite(t, this.remove(state, 'volumes', row.id));
        if (row.state !== 'local') throw new Error('仅支持本地驱动数据卷的备份与恢复');
        const helper = state.snapshot.resources.images.find((item) => item.id === 'busybox:1.37');
        if (!helper) throw new Error('请先在镜像页拉取 busybox:1.37');
        const backup = command.action === 'backup' || composeBackup;
        const target = restoreCopy ? command.name : row.id;
        if (!target || (restoreCopy && target === row.id)) throw new DockerExit('请选择不同于原卷的新数据卷名称。');
        if (restoreCopy) this.ensureName(state, 'volumes', target);
        const file = await this.pick(backup ? 'backup-volume' : 'restore-volume', row.name);
        if (!file) { job.abort.abort(); throw job.abort.signal.reason; }
        const targetLabel = credential ? target.split(credential).join('••••••') : target;
        const mount = 'type=volume,source=' + target + ',target=/data,volume-nocopy' + (backup ? ',readonly' : '');
        const args = ['run', '--rm', '--pull=never', '--network=none', '--read-only', '--security-opt=no-new-privileges',
          '--mount', mount, ...(backup ? [] : ['--interactive']), '--', helper.facts[0][1]];
        const report = (progress: DockerVolumeTransfer) => { job.volumeTransfer = progress; job.report?.(); };
        return async () => {
          const verifySource = async () => {
            const refreshed = await this.inventory(t, db, server);
            const volume = this.row(refreshed, 'volumes', row.id);
            if (volume.composeVolume?.project !== project) throw new DockerExit('数据卷或所属项目已变化，请刷新后重试。');
            if (volume.composeVolume?.backupBlock) throw new DockerExit(volume.composeVolume.backupBlock);
            await verifyLocalVolume(t, row.id, 'com.docker.compose.project', project!);
          };
          if (composeBackup) await verifySource();
          if (restoreCopy) {
            const refreshed = await this.inventory(t, db, server);
            this.ensureName(refreshed, 'volumes', target);
            // Docker 对已有同名卷可能返回成功。用任务标签验证目标由本次创建。
            const marker = 'com.yotoo.deploy-center.restore';
            await runWrite(t, ['volume', 'create', '--driver', 'local', '--label', marker + '=' + job.id, '--', target]);
            await verifyLocalVolume(t, target, marker, job.id);
            const created = this.row(await this.inventory(t, db, server), 'volumes', target);
            if (!created.removable) throw new DockerExit('新数据卷已经被引用或已由 Compose 管理，请核实后重试。');
            appendJobLine(job, '已创建独立卷 ' + targetLabel + '。上传中断时请核实该卷的内容。');
          }
          // Docker 挂载时可能自动创建缺失的同名空卷，确认原卷仍在后再发布备份文件。
          if (backup) await transfer(t, [...args, 'tar', '-C', '/data', '-czf', '-', '.'], { output: file }, report,
            composeBackup ? verifySource : undefined);
          else await transfer(t, [...args, 'sh', '-c', 'test -z "$(ls -A /data)" && tar -C /data -xzf -'], { input: file }, report);
          if (restoreCopy) appendJobLine(job, '新数据卷 ' + targetLabel + ' 已恢复，请核实内容后再切换 Compose 配置。');
        };
      }
      case 'cleanup': {
        const unique = new Map(command.entries.map((entry) => [entry.tab + ':' + entry.id, entry]));
        const redact = (value: string) => credential ? value.split(credential).join('••••••') : value;
        const list = [...unique.values()].map(({ tab, id }) => {
          const name = localNames[tab] + ' · ' + (state.snapshot.resources[tab].find((row) => row.id === id)?.name || id);
          try {
            if (tab === 'images') {
              if (!dockerImageIdPattern.test(id)) throw new DockerExit('批量清理只接受未被容器引用的无标签镜像。');
              const row = this.row(state, tab, id);
              if (!row.removable) throw new DockerExit('镜像仍被容器引用或已带标签，请刷新后重试。');
              return { name, perform: () => this.removeImage(t, row, false) };
            }
            const args = this.remove(state, tab, id);
            return { name, perform: () => runWrite(t, args) };
          }
          catch (reason) { return { name, error: reason instanceof Error ? reason.message : '无法核对资源' }; }
        });
        const rejected = list.find((item) => !item.perform);
        if (rejected) {
          job.cleanupReported = true;
          for (const item of list) appendJobLine(job, redact(item.error
            ? '核对失败 · ' + item.name + ' · ' + item.error : '未执行 · ' + item.name));
          throw new DockerExit(rejected.error);
        }
        return async () => {
          job.cleanupReported = true;
          for (const [index, item] of list.entries()) {
            try {
              await item.perform!();
              appendJobLine(job, redact('已移除 · ' + item.name));
              this.journal.saveJob(job, { active: credential });
              job.report?.();
            } catch (reason) {
              if (!(reason instanceof DockerJobRecordError)) appendJobLine(job, redact(
                (reason instanceof DockerExit ? '失败 · ' : '结果待核实 · ') + item.name +
                (reason instanceof Error ? ' · ' + reason.message : ''),
              ));
              for (const remaining of list.slice(index + 1)) appendJobLine(job, redact('未执行 · ' + remaining.name));
              throw reason;
            }
          }
        };
      }
    }
  }
  private ensureName(state: Inventory, tab: DockerTab, name: string) {
    if (state.snapshot.resources[tab].some((item) => item.name === name))
      throw new Error('已存在同名' + localNames[tab]);
  }
}
