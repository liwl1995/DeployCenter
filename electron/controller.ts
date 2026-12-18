import { isDeepStrictEqual } from 'node:util';
import { scheduleConfiguration, schedulePins, validScheduleTime } from './scheduler';
import type { ReleaseSchedule } from '../src/schedules';
import { scheduleResult, scheduleWindow } from '../src/schedules';
import { workbenchPath, workbenchScope } from './workbench';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { createTask, startTask, targetSteps } from '../src/engine';
import { confirmProduction } from '../src/presentation';
import { canRollback } from '../src/records';
import { backupPath, localJar, type Artifact, type Task } from '../src/model';
import type { Approval, DesktopEvent, TrustRequest } from '../src/platform';
import { inspectJar, resolveBuild, gitInfo, checkBuildSource } from './files';
import { Storage } from './storage';
import { parsePrepare, parseApproval, credentialsSchema, validateBackup } from './validate';
import type { ControlMessage, WorkerInput, WorkerMessage } from './contracts';

export type WorkerHandle = { send(value: ControlMessage): void; close(): void };
export type WorkerFactory = (
  onMessage: (message: WorkerMessage) => void,
  onExit: () => void,
) => WorkerHandle;
export class TrustBroker {
  private requests = new Map<
    string,
    { request: TrustRequest; key: string; resolve: (yes: boolean) => void; timer: NodeJS.Timeout; verifyCurrentPin?: boolean }
  >();
  constructor(
    private storage: Storage,
    private emit: (event: DesktopEvent) => void,
  ) {}
  request(request: TrustRequest, key: string, { signal, verifyCurrentPin }: {
    signal?: AbortSignal; verifyCurrentPin?: boolean;
  } = {}) {
    if (signal?.aborted) return Promise.resolve(false);
    return new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => this.answer(request.id, false), 90000);
      const cancel = () => this.answer(request.id, false);
      this.requests.set(request.id, { request, key, timer, verifyCurrentPin, resolve: (accepted) => {
        signal?.removeEventListener('abort', cancel);
        resolve(accepted);
      } });
      signal?.addEventListener('abort', cancel, { once: true });
      this.emit({ kind: 'trust', request });
    });
  }
  answer(id: string, accepted: boolean, confirmation = '') {
    const pending = this.requests.get(id);
    if (!pending) return;
    const current = accepted && pending.verifyCurrentPin ? this.storage.pins()[pending.request.endpoint] : undefined;
    const superseded = accepted && pending.verifyCurrentPin &&
      current?.key !== pending.key && current?.fingerprint !== pending.request.previousFingerprint;
    if (pending.request.changed && accepted && !superseded && confirmation !== 'TRUST')
      throw new Error('请核实新指纹并输入 TRUST 才能更新信任');
    // 写入成功后再结束握手请求，保存失败时仍可重试或拒绝连接。
    if (accepted && !superseded)
      this.storage.trust(pending.request.endpoint, {
        key: pending.key,
        fingerprint: pending.request.fingerprint,
      });
    clearTimeout(pending.timer);
    this.requests.delete(id);
    pending.resolve(accepted && !superseded);
    this.emit({ kind: 'trust-closed', id });
  }
  current() {
    return [...this.requests.values()][0]?.request;
  }
  cancel() {
    for (const id of [...this.requests.keys()]) this.answer(id, false);
  }
}
export class Controller {
  private prepared = new Map<
    string,
    {
      task: Task;
      until: number;
      jdks: { name: string; path: string }[];
      compatibility: boolean;
      configuration: string;
    }
  >();
  private worker?: WorkerHandle;
  private current?: Task;
  private activeCredentials: Record<string, string> = {};
  readonly trust: TrustBroker;
  constructor(
    readonly storage: Storage,
    private factory: WorkerFactory,
    private emit: (event: DesktopEvent) => void,
    private options: {
      resolveBuild?: typeof resolveBuild;
      onFinished?: (task: Task, credentials: Record<string, string>) => void;
      operationBlock?: (task: Task) => string | undefined;
      releaseActive?: () => boolean;
    } = {},
  ) {
    this.trust = new TrustBroker(storage, emit);
  }
  active() {
    return !!this.worker;
  }
  private assertRelease(owned = false) {
    if (!owned && this.options.releaseActive?.()) throw new Error('串行发布清单正在执行，请等待或取消清单');
  }
  private assertOperations(task: Task) {
    const reason = this.options.operationBlock?.(task);
    if (reason) throw new Error(reason);
  }
  async prepare(value: unknown, owned = false, javaChecks?: Map<string, Promise<string>>) {
    this.assertRelease(owned);
    if (this.storage.recovery) throw new Error('请先确认配置恢复，禁止覆盖原始数据');
    if (this.storage.hasUnreadableTasks())
      throw new Error('有无法读取的任务记录，请先检查数据库备份并核实远端状态。');
    if (this.active()) throw new Error('请等待当前任务结束');
    const request = parsePrepare(value),
      db = this.storage.database();
    if (request.retryOf) {
      const source = this.storage.task(request.retryOf);
      const availability = this.storage.artifacts.availability(request.retryOf);
      if (!availability.available) throw new Error(availability.reason);
      if (
        !source ||
        ['running', 'cancelling', 'interrupted'].includes(source.status) ||
        request.historyId ||
        request.build !== 'existing' ||
        source.service.id !== request.serviceId ||
        request.jarPath !== source.artifact.path ||
        request.targetIds.some((id) => !source.targets.some((r) => r.target.id === id))
      )
        throw new Error('重试范围与原任务不一致，请重新选择部署目标');
    }
    const history = request.historyId
      ? db.history.find((h) => h.id === request.historyId)
      : undefined;
    if (request.historyId && (!history || !canRollback(db, history)))
      throw new Error('历史记录没有有效备份，或目标配置已变化');
    const s = db.services.find((s) => s.id === request.serviceId);
    if (!s) throw new Error('服务不存在');
    const targets = request.targetIds.map((id) => {
      const target = db.targets.find((t) => t.id === id && t.serviceId === s.id);
      if (!target) throw new Error('部署目标不属于当前服务');
      return target;
    });
    if (!request.dryRun) for (const target of targets) workbenchPath(target);
    if (history && (targets.length !== 1 || targets[0].id !== history.target.id))
      throw new Error('回滚必须使用历史记录对应的单个目标');
    for (const b of Object.values(request.overrides)) validateBackup(b);
    await mkdir(path.join(this.storage.dataDir, 'tmp'), { recursive: true });
    const service = structuredClone(s);
    service.git = history
      ? { ...history.service.git, commit: history.backupVersion || history.target.version }
      : await gitInfo(s.root, request.build === 'rebuild' && !request.dryRun);
    let artifact: Artifact;
    let resolved: Awaited<ReturnType<typeof resolveBuild>> | undefined;
    if (history) {
      if (!history.backupSize || (!history.backupHash && targets[0].hashPolicy !== 'size-confirm'))
        throw new Error('该历史备份缺少真实的大小或哈希记录，不能直接回滚');
      artifact = {
        name: path.posix.basename(history.backupPath!),
        path: history.backupPath!,
        size: history.backupSize,
        modified: new Date(0).toISOString(),
        exists: true,
        source: 'remote',
        sha256: history.backupHash,
      };
    } else if (request.build === 'existing')
      artifact = await inspectJar(request.jarPath || localJar(service));
    else {
      resolved = await (this.options.resolveBuild || resolveBuild)(
        service,
        db.jdks,
        path.join(this.storage.dataDir, 'tmp'),
        {}, undefined, javaChecks,
      );
      const file = localJar(service);
      const info = await stat(file).catch(() => undefined);
      artifact = {
        name: service.jarName,
        path: file,
        size: info?.size || 0,
        modified: info?.mtime.toISOString() || new Date(0).toISOString(),
        exists: !!info,
        source: 'unknown',
      };
    }
    if (request.retryOf) {
      const source = this.storage.task(request.retryOf)!;
      if (!source.artifact.sha256 || artifact.sha256 !== source.artifact.sha256)
        throw new Error('原固定产物内容已变化，请重新构建或选择现有 JAR');
      artifact = {
        ...artifact,
        name: source.artifact.name,
        modified: source.artifact.modified,
        originalPath: source.artifact.originalPath,
      };
    }
    const task = createTask(
      db,
      service,
      targets,
      request.overrides,
      request.build,
      artifact,
      history,
    );
    task.failurePolicy = request.failurePolicy;
    task.dryRun = request.dryRun;
    task.retryOf = request.retryOf;
    if (request.retryOf) task.deployedCommit = this.storage.task(request.retryOf)?.deployedCommit;
    task.note = request.note ?? service.git.message ?? '';
    for (const run of task.targets) {
      const override = request.observationOverrides?.[run.target.id];
      if (override) {
        if (override.enabled && run.target.mode === 'jar' && !run.target.appLogPath)
          throw new Error('此目标尚未配置应用日志路径，请编辑目标后启用观察');
        run.target.observation = override;
      }
    }
    if (resolved)
      task.buildContext = {
        ...task.buildContext,
        tool: resolved.tool,
        command:
          '"' +
          resolved.tool +
          '" ' +
          resolved.args.map((a) => (/\s/.test(a) ? '"' + a + '"' : a)).join(' '),
        workDir: resolved.cwd,
        jdkPath: resolved.jdkPath,
      };
    if (task.dryRun) {
      task.buildSteps = [
        {
          key: 'local',
          label: '检查本地目录、JDK 与构建工具（不执行构建）',
          status: 'pending',
          elapsed: 0,
        },
      ];
      for (const r of task.targets)
        r.steps = [
          { key: 'connect', label: '连接并验证服务器身份', status: 'pending', elapsed: 0 },
          {
            key: 'preflight',
            label: '只读检查目录、权限、空间和任务锁',
            status: 'pending',
            elapsed: 0,
          },
          ...(r.target.mode === 'docker'
            ? [
                {
                  key: 'mount',
                  label: '只读检查容器与挂载路径',
                  status: 'pending' as const,
                  elapsed: 0,
                },
              ]
            : []),
        ];
    } else
      for (const r of task.targets)
        r.steps.splice(
          r.steps.findIndex((s) => s.key === 'stop'),
          0,
          {
            key: 'permissions',
            label: '停机前设置并检查文件权限与属主',
            elapsed: 0,
            status: 'pending',
          },
        );
    const token = randomBytes(24).toString('hex');
    this.prepared.set(token, {
      task,
      until: Date.now() + 15 * 60000,
      jdks: structuredClone(db.jdks),
      compatibility: db.settings.allowMavenNonzero,
      configuration: scheduleConfiguration(db, task),
    });
    for (const [key, value] of this.prepared)
      if (value.until < Date.now()) this.prepared.delete(key);
    return { task, token, allowMavenNonzero: resolved ? db.settings.allowMavenNonzero : undefined };
  }
  private async credentials(task: Task, values: unknown) {
    const provided = credentialsSchema.parse(values);
    const result: Record<string, string> = {};
    for (const r of task.targets) {
      const s = r.server;
      if (s.auth === 'alias') continue;
      const value =
        provided[s.id] ||
        (s.credentialMode === 'windows' ? await this.storage.credential(s.id) : undefined) ||
        '';
      if (s.auth === 'password' && !value) throw new Error('请填写登录密码：' + s.name);
      result[s.id] = value;
      if (s.credentialMode === 'windows' && provided[s.id])
        await this.storage.saveCredential(s.id, value);
    }
    return result;
  }
  async start(
    token: string,
    values: unknown,
    rawApproval: unknown,
    schedule?: { at: number; replaces?: string },
    releaseId?: string,
    beforeLaunch?: (task: Task) => void,
  ) {
    this.assertRelease(!!releaseId);
    if (schedule) validScheduleTime(schedule.at);
    if (this.active()) throw new Error('已有任务正在执行');
    const pending = this.prepared.get(token);
    if (!pending || pending.until < Date.now()) throw new Error('确认已过期，请重新检查部署概要');
    const approval: Approval = parseApproval(rawApproval);
    const task = structuredClone(pending.task);
    if (!task.dryRun && !confirmProduction(task, approval.productionNames || {}))
      throw new Error('请逐项输入本次正式目标的环境名称，确认部署位置');
    if (
      !task.dryRun &&
      task.targets.some((r) => r.target.hashPolicy === 'size-confirm') &&
      !approval.allowWeak
    )
      throw new Error('请明确确认弱校验策略');
    if (task.operation === 'rollback')
      for (const r of task.targets) {
        r.backup.enabled = approval.protectCurrent;
        r.steps = targetSteps(r.target, r.backup, true);
        r.steps.splice(
          r.steps.findIndex((s) => s.key === 'stop'),
          0,
          {
            key: 'permissions',
            label: '停机前设置并检查文件权限与属主',
            elapsed: 0,
            status: 'pending',
          },
        );
      }
    if (task.retryOf) {
      const availability = this.storage.artifacts.availability(task.retryOf);
      if (!availability.available) throw new Error(availability.reason);
    }
    task.protectCurrent = approval.protectCurrent;
    const checkConfiguration = () => {
      if (scheduleConfiguration(this.storage.database(), task) !== pending.configuration)
        throw new Error('确认期间关键配置已变化，请重新准备');
    };
    checkConfiguration();
    if (task.operation === 'deploy' && task.build === 'rebuild')
      await (this.options.resolveBuild || resolveBuild)(
        task.service,
        pending.jdks,
        path.join(this.storage.dataDir, 'tmp'),
      );
    let original: ReleaseSchedule | undefined;
    if (schedule) {
      if (task.dryRun || task.operation !== 'deploy') throw new Error('只能为正式部署创建定时计划');
      for (const r of task.targets) {
        if (r.server.auth !== 'alias' && r.server.credentialMode !== 'windows')
          throw new Error('定时发布请先将服务器认证改为 Windows 加密保存，再重新确认');
      }
      if (schedule.replaces) {
        original = this.storage.schedule(schedule.replaces);
        if (!original || original.replacementId && original.state !== 'superseded' ||
            ['preparing', 'executing', 'interrupted'].includes(original.state))
          throw new Error('原计划正在处理、待核实或不存在');
        if (original.task.service.id !== task.service.id) throw new Error('替换计划必须与原计划属于同一服务');
      }
    }
    const credentials = await this.credentials(task, values);
    if (!task.dryRun && task.operation === 'deploy' && task.build === 'rebuild')
      checkBuildSource(task.service.git, await gitInfo(task.service.root, true));
    // 读取凭据期间配置可能被另一请求更新，不能发布未经确认的新配置。
    this.assertRelease(!!releaseId);
    if (this.active()) throw new Error('已有任务正在执行');
    this.assertOperations(task);
    checkConfiguration();
    if (schedule) {
      validScheduleTime(schedule.at);
      if (original && JSON.stringify(this.storage.schedule(original.id)) !== JSON.stringify(original))
        throw new Error('原计划状态已变化，请刷新后再准备');
    }
    const started = startTask(task);
    started.releaseId = releaseId;
    // 启动校验结束后才提交清单派发记录，记录保存失败时不能进入工作进程。
    beforeLaunch?.(started);
    if (schedule) {
      started.preparation = true;
      for (const run of started.targets)
        run.steps = [
          {
            key: 'connect',
            label: '只读检查连接、权限、空间和线上版本',
            status: 'pending',
            elapsed: 0,
          },
        ];
      started.scheduleId = 'SP-' + randomUUID();
      const plan: ReleaseSchedule = {
        id: started.scheduleId,
        createdAt: Date.now(),
        scheduledAt: schedule.at,
        state: 'preparing',
        reason: '正在检查连接并准备固定产物',
        preparationId: started.id,
        replacesId: original?.id,
        task: structuredClone(started),
        approval,
        configuration: pending.configuration,
        pins: '',
      };
      validScheduleTime(plan.scheduledAt);
      this.storage.claimSchedule(plan, started, original);
      this.emit({ kind: 'schedules', schedules: this.storage.schedules() });
    }
    this.activeCredentials = credentials;
    this.prepared.delete(token);
    this.launch({
      kind: schedule ? 'schedule-prepare' : 'deploy',
      task: started,
      dataDir: this.storage.dataDir,
      jdks: pending.jdks,
      allowMavenNonzero: pending.compatibility,
      credentials: this.activeCredentials,
      pins: this.storage.pins(),
      allowWeak: approval.allowWeak,
    });
    return started;
  }
  /** 计划只引用准备好的快照，到点不再解析构建环境或读取原始 JAR。 */
  async startScheduled(plan: ReleaseSchedule, canDispatch = () => true) {
    this.assertRelease();
    if (this.active()) throw new Error('已有任务正在执行');
    if (this.storage.recovery || this.storage.hasUnreadableTasks())
      throw new Error('请先核实本地恢复记录');
    if (scheduleConfiguration(this.storage.database(), plan.task) !== plan.configuration)
      throw new Error('计划配置已变化');
    const task = createTask(
      this.storage.database(),
      plan.task.service,
      plan.task.targets.map((r) => r.target),
      Object.fromEntries(plan.task.targets.map((r) => [r.target.id, r.backup])),
      'existing',
      plan.task.artifact,
    );
    task.targets.forEach((r, i) => {
      r.server = structuredClone(plan.task.targets[i].server);
    });
    if (plan.taskId) task.id = plan.taskId;
    for (const r of task.targets)
      r.plannedBackupPath = backupPath(r.target, r.backup, task.id, new Date(task.startedAt));
    task.note = plan.task.note;
    task.failurePolicy = plan.task.failurePolicy;
    task.deployedVersion = plan.task.deployedVersion;
    task.deployedCommit = plan.task.deployedCommit;
    task.scheduleBaselines = structuredClone(plan.task.scheduleBaselines);
    task.scheduleAliases = structuredClone(plan.task.scheduleAliases);
    task.scheduleAliasKeys = structuredClone(plan.task.scheduleAliasKeys);
    task.preparation = true;
    task.scheduleId = plan.id;
    const credentials = await this.credentials(task, {});
    this.assertRelease();
    if (this.active()) throw new Error('已有任务正在执行');
    this.assertOperations(task);
    if (
      scheduleConfiguration(this.storage.database(), plan.task) !== plan.configuration ||
      schedulePins(plan.task, this.storage.pins()) !== plan.pins
    )
      throw new Error('计划配置或主机信任已变化');
    const current = this.storage.schedule(plan.id);
    if (!current || !['ready', 'waiting'].includes(current.state) || JSON.stringify(current) !== JSON.stringify(plan)) return;
    if (!canDispatch() || Date.now() < current.scheduledAt || Date.now() > current.scheduledAt + scheduleWindow) return;
    this.activeCredentials = credentials;
    plan.taskId = task.id;
    plan.state = 'executing';
    plan.reason = '正在重新预检，即将上传部署';
    this.storage.claimSchedule(plan, task);
    this.launch({
      kind: 'schedule-deploy',
      task,
      scheduleDeadline: plan.scheduledAt + scheduleWindow,
      dataDir: this.storage.dataDir,
      jdks: [],
      allowMavenNonzero: false,
      credentials,
      pins: this.storage.pins(),
      allowWeak: plan.approval.allowWeak,
    });
  }
  private finishSchedule(task: Task) {
    if (!task.scheduleId) return;
    const plan = this.storage.schedule(task.scheduleId);
    if (!plan || ['cancelled', 'missed', 'confirmation'].includes(plan.state)) return;
    if (task.id === plan.preparationId) {
      const source = plan.replacesId && this.storage.schedule(plan.replacesId);
      if (task.status === 'success' && source && source.state === 'paused' && source.replacementId === plan.id &&
          !this.storage.artifacts.availability(task.id).available) {
        plan.state = 'failed';
        plan.reason = '替换计划的固定产物不可用，原计划保持暂停';
      } else if (task.status === 'success') {
        plan.task = structuredClone(task);
        plan.pins = schedulePins(task, this.storage.pins());
        const expired = Date.now() > plan.scheduledAt + scheduleWindow;
        plan.state = expired ? 'missed' : 'ready';
        plan.reason = expired ? '准备结束时已超过最晚启动时间' : '产物已固定，等待发布时间';
      } else {
        plan.state = task.status === 'cancelled' ? 'cancelled' : 'failed';
        plan.reason = '准备未完成，请查看准备日志并重新准备';
      }
    } else if (task.preparation && task.scheduleCheck === 'expired') {
      plan.state = 'missed';
      plan.reason = '执行前检查超过最晚启动时间，未上传或切换';
    } else if (task.preparation && task.scheduleCheck === 'locked') {
      plan.state = Date.now() <= plan.scheduledAt + scheduleWindow ? 'waiting' : 'missed';
      plan.nextAttemptAt = Date.now() + 10000;
      plan.reason = '目标有远端任务锁，窗口内稍后重试；不会接管锁';
    } else if (task.preparation && task.scheduleCheck === 'changed') {
      plan.state = 'confirmation';
      plan.reason = '线上版本、连接配置或主机身份已变化，请查看日志并重新准备确认';
    } else {
      Object.assign(plan, scheduleResult(task));
      if (task.preparation && plan.state === 'failed')
        plan.reason = '执行前检查失败，请查看任务日志';
    }
    if (!['ready', 'waiting', 'confirmation'].includes(plan.state)) plan.finishedAt ??= Date.now();
    this.storage.finishSchedule(plan);
    this.emit({ kind: 'schedules', schedules: this.storage.schedules() });
  }
  async recover(taskId: string, values: unknown) {
    this.assertRelease();
    if (this.active()) throw new Error('请先结束当前任务');
    const task = this.storage.task(taskId);
    if (task?.preparation) throw new Error('准备任务未执行远端部署，请在发布计划中重新准备');
    if (!task || task.status !== 'interrupted') throw new Error('没有对应的中断任务');
    const db = this.storage.database();
    const pins = this.storage.pins();
    for (const r of task.targets.filter((r) => r.remote && r.remote.phase !== 'complete')) {
      const current = db.servers.find((s) => s.id === r.server.id);
      if (
        !current ||
        current.host !== r.server.host ||
        current.port !== r.server.port ||
        current.alias !== r.server.alias ||
        current.user !== r.server.user ||
        current.auth !== r.server.auth ||
        current.keyPath !== r.server.keyPath ||
        current.sshConfigFile !== r.server.sshConfigFile ||
        (current.auth !== 'alias' && r.hostFingerprint && pins[current.host.toLowerCase().replace(/^\[|\]$/g, '') + ':' + current.port]?.fingerprint !== r.hostFingerprint)
      )
        throw new Error('服务器身份已变化，请先恢复原连接配置再核实');
    }
    if (!task.targets.some((r) => r.remote && r.remote.phase !== 'complete')) {
      const succeeded = task.targets.some((r) => r.status === 'success' || r.status === 'unverified');
      const incomplete = task.targets.some((r) => r.status !== 'success' && r.status !== 'unverified');
      task.status = succeeded
        ? incomplete ? 'partial' : 'success'
        : task.targets.some((r) => r.status === 'cancelled') &&
          task.targets.every((r) => ['cancelled', 'skipped', 'pending'].includes(r.status))
          ? 'cancelled' : 'failed';
      task.endedAt = Date.now();
      for (const r of task.targets)
        if (r.status === 'pending' || r.status === 'running') r.status = 'skipped';
      this.storage.complete(task);
      this.finishSchedule(task);
      this.emit({ kind: 'task', task });
      return task;
    }
    const credentials = await this.credentials(
      { ...task, targets: task.targets.filter((r) => r.remote && r.remote.phase !== 'complete') },
      values,
    );
    this.assertRelease();
    if (this.active()) throw new Error('已有任务正在执行');
    const latest = this.storage.database();
    if (!isDeepStrictEqual(task, this.storage.task(taskId)) ||
        schedulePins(task, pins) !== schedulePins(task, this.storage.pins()) ||
        scheduleConfiguration(db, task) !== scheduleConfiguration(latest, task))
      throw new Error('核实期间任务、连接或目标已变化，请重新核实');
    this.assertOperations(task);
    this.activeCredentials = credentials;
    task.status = 'running';
    this.launch({
      kind: 'recover',
      task,
      dataDir: this.storage.dataDir,
      jdks: db.jdks,
      allowMavenNonzero: db.settings.allowMavenNonzero,
      credentials: this.activeCredentials,
      pins: this.storage.pins(),
      allowWeak: task.targets.some((r) => r.target.hashPolicy === 'size-confirm'),
    });
    return task;
  }
  private launch(input: WorkerInput) {
    input.artifactSources = this.storage.artifacts.sources();
    if (['deploy', 'schedule-deploy'].includes(input.kind) && !input.task.dryRun)
      input.workbenchReceipts = this.storage.workbenchReceipts(
        new Set(input.task.targets.map((run) => workbenchScope(run.target, run.server))),
      );
    let logWriteFailed = false;
    this.current = input.task;
    this.storage.saveTask(input.task);
    this.emit({ kind: 'task', task: input.task });
    const finish = (task: Task) => {
      const worker = this.worker;
      this.worker = undefined;
      this.current = task;
      this.trust.cancel();
      this.finishSchedule(task);
      this.storage.complete(task);
      try {
        if (!task.preparation) this.options.onFinished?.(task, this.activeCredentials);
      } catch {
        /* 系统通知和观察失败不能改变已经提交的部署结果。 */
      } finally {
        this.activeCredentials = {};
      }
      this.emit({ kind: 'task', task, committed: true });
      this.emit({ kind: 'database', database: this.storage.database() });
      worker?.close();
    };
    const worker: WorkerHandle = this.factory(
      (message) => {
        if (this.worker !== worker) return;
        if (message.kind === 'schedule-dispatch') {
          let error: string | undefined;
          try {
            if (
              input.kind !== 'schedule-deploy' ||
              message.task.id !== input.task.id ||
              message.task.scheduleId !== input.task.scheduleId ||
              message.task.preparation
            )
              throw new Error('计划任务身份不符');
            if (logWriteFailed) throw new Error('准备日志写入失败');
            this.storage.saveTask(message.task);
            this.current = message.task;
            this.emit({ kind: 'task', task: message.task });
          } catch {
            error = '本机未能保存发布启动状态，未授权上传或执行远端命令';
          }
          this.worker?.send({ kind: 'schedule-dispatch-result', error });
        } else if (message.kind === 'snapshot') {
          this.current = message.task;
          if (!logWriteFailed) this.storage.saveTask(message.task);
          this.emit({ kind: 'task', task: message.task });
        } else if (message.kind === 'log') {
          try {
            const offset = this.storage.appendLog(
              message.taskId,
              message.text,
              message.targetId,
              message.context,
            );
            this.emit({ ...message, offset });
          } catch {
            logWriteFailed = true;
          }
        } else if (message.kind === 'handoff') {
          const { receipt, task, targetId } = message;
          let error: string | undefined;
          try {
            const target = task.targets[task.active];
            if (
              task.id !== input.task.id ||
              target?.target.id !== targetId ||
              target.remote?.protocol !== 2 ||
              target.remote.phase !== 'complete' ||
              receipt.owner !== task.id + '-' + targetId ||
              receipt.scope !== workbenchScope(target.target, target.server)
            )
              throw new Error('任务身份不符');
            if (logWriteFailed) throw new Error('本机完整日志写入失败');
            this.storage.persistWorkbench(task, targetId, receipt);
          } catch {
            error = '本机未能保存完整结果和日志，远端工作台已保留。';
          }
          this.worker?.send({ kind: 'handoff-result', owner: receipt.owner, error });
        } else if (message.kind === 'workbench-cleaned') {
          try {
            this.storage.workbenchCleaned(message.receipt);
          } catch {
            // 远端已清理；保留本机确认仍可在下一次连接时安全核实。
          }
        } else if (message.kind === 'trust' && input.kind === 'schedule-deploy') {
          this.worker?.send({ kind: 'trust-result', id: message.request.id, accepted: false });
        } else if (message.kind === 'trust')
          void this.trust
            .request(message.request, message.key)
            .then((accepted) =>
              this.worker?.send({ kind: 'trust-result', id: message.request.id, accepted }),
            );
        else if (message.kind === 'done') {
          if (logWriteFailed && !message.task.dryRun) {
            // 保留最近一次已持久化的偏移，恢复时重新读取尚未完整保存的日志。
            const saved = this.storage.task(input.task.id) || structuredClone(input.task);
            saved.status = 'interrupted';
            for (const run of saved.targets) {
              if (run.status === 'running' || run.status === 'rollingback') run.status = 'unknown';
              if (run.status === 'unknown') run.error = '本机完整日志写入失败，请核实中断任务。';
            }
            finish(saved);
          } else finish(message.task);
        }
        else if (message.kind === 'fatal') {
          const task = structuredClone(this.current!);
          task.status = 'interrupted';
          for (const r of task.targets)
            if (r.status === 'running' || r.status === 'rollingback') {
              r.status = 'unknown';
              r.error = message.error;
            }
          finish(task);
        }
      },
      () => {
        // 上一个进程的退出通知可能晚于清单派发下一个服务。
        if (this.worker === worker && this.current) {
          const task = structuredClone(this.current);
          task.status = 'interrupted';
          for (const r of task.targets)
            if (r.status === 'running' || r.status === 'rollingback') {
              r.status = 'unknown';
              r.error = '部署工作进程退出，不能确认远端结果';
            }
          finish(task);
        }
      },
    );
    this.worker = worker;
    worker.send({ kind: 'begin', value: input });
  }
  cancel(taskId: string) {
    if (!this.current || this.current.id !== taskId || !this.worker) return;
    this.trust.cancel();
    this.worker.send({ kind: 'cancel' });
  }
  credentialFor(serverId: string) {
    return this.activeCredentials[serverId];
  }
}
