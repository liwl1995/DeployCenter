import { createHash } from 'node:crypto';
import { scheduleCheckScript } from './schedule-remote';
import { LogBatcher } from './log-batcher';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { shellQuote as q, seconds, type RunTarget, type Step, type Task } from '../src/model';
import type { LogContext } from '../src/features';
import { applyRemoteFileState } from '../src/engine';
import { acceptBuild } from '../src/validation';
import { stripAnsi } from '../src/terminal-output';
import { checkBuildSource, jarPath } from './files';
import { nativeCapabilities } from './native-capabilities';
import { knownCommit, targetLabels } from '../src/presentation';
import type { EngineDependencies } from './capabilities';
import { applyRemoteJournal, targetOutcome } from './remote-events';
import { stepNames } from '../src/step-names';
import { localHealth } from './health';
import { mustExec, systemSsh, type Transport } from './ssh';
import {
  inspectDocker,
  preflightScript,
  runnerScript,
  remotePaths,
  writeRemoteFile,
  cleanupPrepared,
  launchRunner,
  dryRunScript,
  type DockerInfo,
} from './remote';
import { errorText, type WorkerInput, type WorkerMessage } from './contracts';
import type { TrustRequest } from '../src/platform';
import {
  cleanWorkbench,
  isFinalState,
  pollWorkbench,
  verifyWorkbench,
  workbenchHeader,
  workbenchScope,
  type FinalState,
  type Receipt,
} from './workbench';

const completed = (s: string) =>
  ['success', 'unverified', 'failed', 'rolledback', 'skipped', 'cancelled'].includes(s);
export class Deployment {
  task: Task;
  private cancelled = false;
  private controller = new AbortController();
  private transport?: Transport;
  private pendingLogs = new Map<string, string>();
  private outputBoundaries: { offset: number; step: Step }[] = [];
  private lastSnapshot = 0;
  private readonly localStepStarts = new WeakMap<Step, number>();
  private logBatch = new LogBatcher((message) => this.send(message));
  constructor(
    private input: WorkerInput,
    private send: (message: WorkerMessage) => void,
    private trust: (request: TrustRequest, key: string) => Promise<boolean>,
    private deps: EngineDependencies = nativeCapabilities(input.credentials, input.artifactSources),
    private persist?: (task: Task, targetId: string, receipt: Receipt) => Promise<void>,
    private authorizeSchedule?: (task: Task) => Promise<void>,
  ) {
    this.task = structuredClone(input.task);
  }
  private redact(text: string) {
    return this.deps.credentials.redact(text);
  }
  private log(text: string, r?: RunTarget, flush = false, contextStep?: Step, context: LogContext = {}) {
    if (this.task.scheduleId && text.includes('SCHEDULE_CHANGED:')) this.task.scheduleCheck = 'changed';
    const id = r?.target.id || 'build';
    const pending = (this.pendingLogs.get(id) || '') + text;
    const cut = flush ? pending.length : pending.lastIndexOf('\n') + 1;
    if (!cut) {
      this.pendingLogs.set(id, pending);
      return;
    }
    const lineText = pending.slice(0, cut);
    const safe = this.redact(context.source === 'remote' && context.kind === 'output' ? stripAnsi(lineText) : lineText);
    this.pendingLogs.set(id, pending.slice(cut));
    const step = contextStep ||
      (context.source === 'remote' && context.kind === 'output' ? undefined :
      (r ? r.steps : this.task.buildSteps).find((s) => s.status === 'running') ||
      (r ? r.steps[r.phase] : this.task.buildSteps[this.task.buildPhase]));
    if (!safe) return;
    const label = context.step ?? step?.label;
    this.logBatch.append({
      kind: 'log',
      taskId: this.task.id,
      targetId: r?.target.id,
      text: safe,
      context: {
        time: this.deps.clock.now(),
        ...context,
        step: label ? this.redact(label) : undefined,
        stepKey: context.stepKey ?? step?.key,
      },
    });
    const list = r ? r.logs : this.task.buildLogs;
    list.push(...safe.replace(/\r/g, '').split('\n').filter(Boolean));
    if (list.length > 1500) list.splice(0, list.length - 1500);
  }
  private logCommand(command: string, source: NonNullable<LogContext['source']>, r?: RunTarget, step?: Step) {
    this.log('执行命令（' + { local: '本机', remote: '远端', container: '容器内' }[source] + '）：' +
      command + '\n', r, false, step, { source, kind: 'command' });
  }
  private emit(force = false) {
    const now = this.deps.clock.now();
    this.task.updatedAt = now;
    this.task.elapsed = (now - this.task.startedAt) / 1000;
    const r = this.task.targets[this.task.active];
    if (r?.startedAt !== undefined && !completed(r.status)) r.elapsed = (now - r.startedAt) / 1000;
    for (const step of [...this.task.buildSteps, ...(r?.steps || [])]) {
      if (step.status !== 'running' || step.startedAt === undefined) continue;
      // 远端时间戳只用于计算最终耗时。实时计时从本机首次观察到运行时开始，恢复时接续已有耗时。
      const localStart = this.localStepStarts.get(step) ?? now - (step.elapsed ?? 0) * 1000;
      this.localStepStarts.set(step, localStart);
      step.elapsed = Math.max(0, now - localStart) / 1000;
    }
    if (force || now - this.lastSnapshot > 200) {
      this.lastSnapshot = now;
      this.logBatch.flush();
      const snapshot = structuredClone(this.task);
      snapshot.buildLogs = [];
      for (const target of snapshot.targets) target.logs = [];
      this.send({ kind: 'snapshot', task: snapshot });
    }
  }
  private start(step: Step) {
    step.status = 'running';
    step.startedAt = this.deps.clock.now();
    this.localStepStarts.set(step, step.startedAt);
    step.elapsed = 0;
    this.log(
      '开始：' + step.label + '。\n',
      this.task.targets.find((r) => r.steps.includes(step)),
      false,
      step,
      { kind: 'step' },
    );
    this.emit(true);
  }
  private finish(step: Step, status: Step['status'] = 'success') {
    step.status = status;
    step.endedAt = this.deps.clock.now();
    step.elapsed = (step.endedAt - (step.startedAt ?? step.endedAt)) / 1000;
    this.log(
      (status === 'success' ? '完成：' : status === 'skipped' ? '已跳过：' : '失败：') +
        step.label +
        ' · 耗时 ' +
        seconds(step.elapsed) +
        '。\n',
      this.task.targets.find((r) => r.steps.includes(step)),
      false,
      step,
      { kind: 'step', level: status === 'failed' ? 'error' : 'info' },
    );
    this.emit(true);
  }
  private async phase(r: RunTarget, key: string, action: () => Promise<void>) {
    const index = r.steps.findIndex((s) => s.key === key);
    if (index < 0) throw new Error('未知部署阶段：' + key);
    r.phase = index;
    const step = r.steps[index];
    this.start(step);
    try {
      await action();
      this.finish(step);
      r.phase = index + 1;
    } catch (e) {
      this.finish(
        step,
        this.cancelled && !r.remote?.phase.match(/running|launching/) ? 'skipped' : 'failed',
      );
      throw e;
    }
  }
  private makeTransport(r: RunTarget, cleanup = false) {
    return this.deps.remote(r.server, {
      credential: this.deps.credentials.get(r.server.id),
      signal: cleanup ? undefined : this.controller.signal,
      pins: this.input.pins,
      aliasIdentity: r.server.auth === 'alias' && !this.task.dryRun && !this.task.preparation ? {
        config: r.aliasConfigHash ?? this.task.scheduleAliases?.[r.server.id],
        fingerprint: r.hostFingerprint ?? this.task.scheduleAliasKeys?.[r.server.id],
        record: (config, fingerprint) => {
          r.aliasConfigHash = config;
          r.hostFingerprint = fingerprint;
        },
      } : undefined,
      trust: async (request, key) => {
        if (this.input.kind === 'recover') return false;
        if (this.input.kind === 'schedule-deploy') {
          this.task.scheduleCheck = 'changed';
          return false;
        }
        return this.trust(request, key);
      },
    });
  }
  async cancel() {
    const r = this.task.targets[this.task.active];
    const settling = r?.remote?.protocol === 2 && completed(r.status);
    if (settling && this.task.active === this.task.targets.length - 1) return;
    this.cancelled = true;
    this.task.status = 'cancelling';
    this.emit(true);
    // 已取得终态时只停止后续目标，不能打断正在进行的本机保存或工作台清理。
    if (settling) return;
    if (r?.remote && ['running', 'launching'].includes(r.remote.phase)) {
      try {
        if (r.remote.protocol === 2) await this.writeControl(r, 'cancel', '1');
        else await mustExec(this.transport!, 'printf 1 > ' + q(r.remote.jobDir + '/cancel'));
        this.log('已向远端写入取消请求，等待安全边界。\n', r);
      } catch {
        this.log('取消标记暂未送达；不会强制杀死远端切换，需核实执行结果。\n', r);
      }
    } else this.controller.abort();
  }
  async run() {
    try {
      await this.deps.files.mkdir(path.join(this.input.dataDir, 'tmp', this.task.id));
      if (this.task.dryRun) await this.dryRun();
      else if (this.input.kind === 'recover') await this.recover();
      else {
        if (this.input.kind === 'schedule-prepare') {
          await this.checkScheduledTargets(false);
          await this.build();
          // 构建后的真实大小参与空间预检，准备期间仍只读。
          await this.checkScheduledTargets(false);
        } else if (this.input.kind === 'schedule-deploy') {
          await this.checkScheduledTargets(true);
          const expected = this.task.artifact.sha256;
          const checked = await this.deps.files.snapshot(
            this.task.artifact.path,
            this.task.id,
            this.input.dataDir,
            this.controller.signal,
          );
          if (!expected || checked.sha256 !== expected)
            throw new Error('定时发布产物已变化或无法校验，请重新准备');
          if (this.input.scheduleDeadline && this.deps.clock.now() > this.input.scheduleDeadline) {
            this.task.scheduleCheck = 'expired';
            throw new Error('已超过最晚启动时间');
          }
          this.task.buildPhase = 3;
          for (const step of this.task.buildSteps) {
            step.status = 'skipped';
            step.label = '使用已准备的固定产物，不重新构建';
          }
          if (!this.authorizeSchedule) throw new Error('定时发布启动确认通道不可用');
          this.task.preparation = false;
          try {
            // 主进程先持久化实际发布状态再应答；崩溃后即使尚未收到远端快照也能进入中断核实。
            await this.authorizeSchedule(structuredClone(this.task));
          } catch (error) {
            this.task.preparation = true;
            throw error;
          }
          this.emit(true);
        } else await this.build();
        for (let i = 0; i < this.task.targets.length; i++) {
          this.task.active = i;
          const r = this.task.targets[i];
          if (this.cancelled) {
            r.status = 'skipped';
            continue;
          }
          if (this.input.kind === 'schedule-prepare') {
            r.status = 'success';
            continue;
          }
          await this.deployTarget(r);
          if (
            this.task.status === 'interrupted' ||
            this.task.scheduleCheck === 'changed' ||
            this.cancelled ||
            ((r.status === 'failed' || r.status === 'rolledback') &&
              this.task.failurePolicy === 'stop')
          ) {
            for (let j = i + 1; j < this.task.targets.length; j++)
              this.task.targets[j].status = 'skipped';
            break;
          }
        }
      }
    } catch (e) {
      this.log(errorText(e) + '\n', undefined, true);
      if (this.input.kind !== 'recover' && (this.task.buildPhase < 3 || this.task.preparation)) {
        const current = this.task.buildSteps[this.task.buildPhase];
        if (current) this.finish(current, this.cancelled ? 'skipped' : 'failed');
        for (const r of this.task.targets) if (r.status === 'pending') r.status = 'skipped';
        this.task.status = this.cancelled ? 'cancelled' : 'failed';
      } else {
        this.task.status = 'interrupted';
        for (const r of this.task.targets)
          if (
            r.remote &&
            r.remote.phase !== 'complete' &&
            ['running', 'rollingback'].includes(r.status)
          ) {
            r.status = 'unknown';
            r.error = errorText(e);
          }
      }
    } finally {
      this.transport?.close();
      this.log('', undefined, true);
      for (const r of this.task.targets) this.log('', r, true);
      if (this.task.status !== 'interrupted') {
        const failures = this.task.targets.some((r) => ['failed', 'rolledback'].includes(r.status));
        const successes = this.task.targets.some((r) =>
          ['success', 'unverified'].includes(r.status),
        );
        const incomplete = successes && this.task.targets.some((r) => !['success', 'unverified'].includes(r.status));
        this.task.status = incomplete && this.input.kind === 'recover'
          ? 'partial'
          : this.cancelled
          ? 'cancelled'
          : this.task.status === 'failed'
            ? 'failed'
            : failures
              ? successes
                ? 'partial'
                : 'failed'
              : successes
                ? 'success'
                : 'cancelled';
        this.task.endedAt = this.deps.clock.now();
      }
      this.emit(true);
      this.send({ kind: 'done', task: this.task });
      this.input.credentials = {};
      this.deps.credentials.clear();
    }
  }
  private async checkScheduledTargets(compare: boolean) {
    const baselines: Record<string, string> = {};
    const aliases: Record<string, string> = {};
    const aliasKeys: Record<string, string> = {};
    for (const r of this.task.targets) {
      if (this.cancelled) throw new Error('准备已取消');
      if (r.server.auth === 'alias') {
        const resolved = await this.deps.commands.run(
          systemSsh(),
          [
            ...(r.server.sshConfigFile ? ['-F', r.server.sshConfigFile] : []),
            '-G',
            '--',
            r.server.alias,
          ],
          { timeout: 15000, signal: this.controller.signal },
        );
        if (resolved.code || !resolved.stdout.trim())
          throw new Error('无法核实 SSH 别名的有效配置');
        const identity = createHash('sha256')
          .update(resolved.stdout.replace(/\r\n/g, '\n'))
          .digest('hex');
        if (compare && this.task.scheduleAliases?.[r.server.id] !== identity) {
          this.task.scheduleCheck = 'changed';
          throw new Error('SSH 别名有效配置已变化，请重新准备并确认');
        }
        aliases[r.server.id] = identity;
        // 由系统 OpenSSH 核实 known_hosts；同时固定实际主机指纹，避免等待期间信任文件被改写。
        const connected = await this.deps.commands.run(
          systemSsh(),
          [
            ...(r.server.sshConfigFile ? ['-F', r.server.sshConfigFile] : []),
            '-T',
            '-v',
            '-o',
            'BatchMode=yes',
            '-o',
            'StrictHostKeyChecking=yes',
            '-o',
            'UpdateHostKeys=no',
            '-o',
            'ConnectTimeout=10',
            '--',
            r.server.alias,
            'printf DEPLOY_CENTER_SCHEDULE_IDENTITY',
          ],
          { timeout: 30000, signal: this.controller.signal },
        );
        if (
          compare &&
          /REMOTE HOST IDENTIFICATION HAS CHANGED|Host key verification failed/i.test(
            connected.stderr,
          )
        ) {
          this.task.scheduleCheck = 'changed';
          throw new Error('SSH 别名主机信任已变化，请重新准备并确认');
        }
        const fingerprints = connected.stderr.match(/Server host key: [^\r\n]+/g);
        if (connected.code || !fingerprints?.length)
          throw new Error('无法核实 SSH 别名的实际主机指纹');
        const keys = createHash('sha256').update(fingerprints.join('\n')).digest('hex');
        if (compare && this.task.scheduleAliasKeys?.[r.server.id] !== keys) {
          this.task.scheduleCheck = 'changed';
          throw new Error('SSH 别名主机指纹已变化，请重新准备并确认');
        }
        aliasKeys[r.server.id] = keys;
      }
      this.transport = this.makeTransport(r);
      try {
        await this.transport.connect();
        const result = await this.transport.exec('bash -s', {
          input: scheduleCheckScript(this.task, r),
          timeout: 120000,
        });
        this.log(result.stdout + result.stderr, r, true);
        if (result.code) {
          if ((result.stdout + result.stderr).includes('SCHEDULE_LOCKED:'))
            this.task.scheduleCheck = 'locked';
          throw new Error('定时发布只读预检失败：' + result.stderr);
        }
        if (r.target.mode === 'docker') await inspectDocker(this.transport, r);
        const baseline = result.stdout
          .match(/(?:^|\n)DC_BASELINE=(absent|[a-fA-F0-9]{64})(?:\n|$)/)?.[1]
          .toLowerCase();
        if (!baseline) throw new Error('无法读取可靠的线上 JAR 指纹');
        if (compare && baseline !== this.task.scheduleBaselines?.[r.target.id]) {
          this.task.scheduleCheck = 'changed';
          throw new Error('线上版本已变化，请重新准备并确认');
        }
        baselines[r.target.id] = baseline;
        if (this.input.kind === 'schedule-prepare') {
          r.steps[0].status = 'success';
          r.status = 'success';
        }
      } catch (error) {
        r.error = this.redact(errorText(error));
        r.status = this.cancelled ? 'cancelled' : 'failed';
        if (this.input.kind === 'schedule-prepare') r.steps[0].status = 'failed';
        throw error;
      } finally {
        this.transport.close();
      }
      this.emit(true);
    }
    if (!compare) {
      this.task.scheduleBaselines = baselines;
      this.task.scheduleAliases = aliases;
      this.task.scheduleAliasKeys = aliasKeys;
    }
  }
  private async dryRun() {
    const t = this.task;
    this.start(t.buildSteps[0]);
    if (t.build === 'rebuild')
      await this.deps.commands.resolveBuild(
        t.service,
        this.input.jdks,
        path.join(this.input.dataDir, 'tmp', this.task.id),
        { signal: this.controller.signal },
      );
    else {
      const file = t.artifact.path || jarPath(t.service);
      if (!(await this.deps.files.stat(file))) throw new Error('本地 JAR 不存在：' + file);
    }
    this.finish(t.buildSteps[0]);
    t.buildPhase = 3;
    for (let i = 0; i < t.targets.length; i++) {
      t.active = i;
      const r = t.targets[i];
      if (this.cancelled) {
        r.status = 'skipped';
        continue;
      }
      r.startedAt = this.deps.clock.now();
      r.status = 'running';
      this.transport = this.makeTransport(r);
      try {
        await this.phase(r, 'connect', () => this.transport!.connect());
        await this.phase(r, 'preflight', async () => {
          const checked = await this.transport!.exec('bash -s', { input: dryRunScript(t, r) });
          this.log(checked.stdout + checked.stderr, r, true);
          if (checked.code) throw new Error(checked.stderr || checked.stdout);
        });
        if (r.target.mode === 'docker')
          await this.phase(r, 'mount', async () => {
            await inspectDocker(this.transport!, r);
          });
        r.status = 'success';
        r.phase = r.steps.length;
      } catch (e) {
        r.status = this.cancelled ? 'cancelled' : 'failed';
        r.error = this.redact(errorText(e));
        this.log(r.error + '\n', r, true);
      } finally {
        r.endedAt = this.deps.clock.now();
        r.elapsed = (r.endedAt - r.startedAt!) / 1000;
        this.transport?.close();
        this.emit(true);
      }
      if (r.status === 'failed' && t.failurePolicy === 'stop') {
        for (let j = i + 1; j < t.targets.length; j++) t.targets[j].status = 'skipped';
        break;
      }
    }
  }
  private async build() {
    const t = this.task,
      temp = path.join(this.input.dataDir, 'tmp', this.task.id);
    this.start(t.buildSteps[0]);
    const rebuilding = t.operation === 'deploy' && t.build === 'rebuild' && !t.dryRun;
    const resolved =
      t.operation === 'deploy' && t.build === 'rebuild'
        ? await this.deps.commands.resolveBuild(t.service, this.input.jdks, temp, {
            signal: this.controller.signal,
          })
        : undefined;
    const git = await this.deps.commands.gitInfo(t.service.root, rebuilding);
    if (rebuilding) checkBuildSource(t.service.git, git);
    if (t.operation !== 'rollback') t.service.git = git;
    if (resolved)
      t.buildContext = {
        ...t.buildContext,
        tool: resolved.tool,
        workDir: resolved.cwd,
        command: [resolved.tool, ...resolved.args].join(' '),
        jdkPath: resolved.jdkPath,
      };
    this.finish(t.buildSteps[0]);
    t.buildPhase = 1;
    this.start(t.buildSteps[1]);
    let artifactPath = t.artifact.path;
    if (t.operation === 'rollback') this.log('使用远端历史备份，跳过本地 Maven 和 JAR 构建。\n');
    else if (resolved) {
      const started = this.deps.clock.now();
      this.log('构建工作目录：' + resolved.cwd + '\n使用 JDK：' + resolved.jdkPath + '\n');
      const safeArgs = resolved.args.map((arg) =>
        /^(?:clean|compile|test|package|verify|install|--batch-mode|--quiet|-B|-q|-DskipTests(?:=true|=false)?|-Dmaven\.test\.skip=(?:true|false))$/.test(arg)
          ? arg : '[参数已隐藏]',
      );
      this.logCommand([resolved.tool, ...safeArgs].join(' '), 'local');
      const result = await resolved.run({
        signal: this.controller.signal,
        timeout: (t.service.buildTimeout || 1800) * 1000,
        encoding: t.service.logEncoding || 'auto',
        onData: (text) => {
          this.log(text, undefined, false, t.buildSteps[1], { source: 'local', kind: 'output' });
          this.emit();
        },
      });
      this.log('', undefined, true, t.buildSteps[1], { source: 'local', kind: 'output' });
      artifactPath = jarPath(t.service);
      const output = await this.deps.files.stat(artifactPath);
      if (
        !acceptBuild(
          {
            exitCode: result.code,
            successMarker: result.successMarker,
            validJar: !!output?.isFile() && output.size > 0,
            modified: output?.mtimeMs || 0,
            started,
          },
          this.input.allowMavenNonzero,
        )
      )
        throw new Error(
          `Maven 构建未通过（退出码 ${result.code}）。产物必须存在且晚于本次构建开始；若未更新请使用 clean 或明确选择现有 JAR。`,
        );
      if (result.code)
        this.log('警告：本次按兼容设置接受异常退出码；成功标记和新产物时间检查均通过。\n');
    } else this.log('跳过 Maven，使用已选择的本地 JAR。\n');
    this.finish(t.buildSteps[1]);
    t.buildPhase = 2;
    this.start(t.buildSteps[2]);
    if (t.operation !== 'rollback') {
      const confirmedArtifact = t.artifact;
      t.artifact = await this.deps.files.snapshot(
        artifactPath,
        t.id,
        this.input.dataDir,
        this.controller.signal,
      );
      if (
        t.build === 'existing' &&
        confirmedArtifact.sha256 &&
        t.artifact.sha256 !== confirmedArtifact.sha256
      )
        throw new Error('确认后 JAR 内容已变化，请重新检查并确认部署');
      if (t.retryOf)
        t.artifact = {
          ...t.artifact,
          name: confirmedArtifact.name,
          modified: confirmedArtifact.modified,
          originalPath: confirmedArtifact.originalPath,
        };
      t.deployedVersion =
        t.build === 'rebuild' && !git.dirty && !git.commit.includes('待计算')
          ? git.commit
          : t.artifact.sha256!.slice(0, 12);
      if (t.build === 'rebuild')
        t.deployedCommit = !git.dirty ? knownCommit(git.commit, t.artifact.sha256) : undefined;
      this.log('JAR 完整性校验通过，SHA-256：' + t.artifact.sha256 + '\n');
    } else {
      t.deployedVersion = t.service.git.commit;
      t.deployedCommit = knownCommit(t.service.git.commit, t.artifact.sha256);
      this.log('历史备份的实际文件大小和哈希将在远端校验。\n');
    }
    this.finish(t.buildSteps[2]);
    t.buildPhase = 3;
    this.emit(true);
  }
  private owner(r: RunTarget) {
    return this.task.id + '-' + r.target.id;
  }
  private async writeControl(r: RunTarget, name: 'cancel' | 'local-health', value: string) {
    const script =
      workbenchHeader(r.target, this.owner(r)) +
      [
        'dc_verify',
        'if [ -e "$JOB/' +
          name +
          '" ]; then [ "$(dc_value "$JOB/' +
          name +
          '")" = ' +
          q(value) +
          ' ];',
        'else (umask 077; set -C; printf "%s" ' + q(value) + ' > "$JOB/' + name + '"); fi',
      ].join('\n');
    await mustExec(this.transport!, 'bash -s', script);
  }
  private async retryWorkbenchCleanup(r: RunTarget) {
    const scope = workbenchScope(r.target, r.server);
    for (const receipt of this.input.workbenchReceipts || []) {
      if (receipt.scope !== scope) continue;
      try {
        await cleanWorkbench(this.transport!, r.target, receipt);
        this.send({ kind: 'workbench-cleaned', receipt });
      } catch {
        // 不覆盖远端现场。预检会在拿到锁后再次判断能否复用。
      }
    }
  }
  private async deployTarget(r: RunTarget) {
    this.outputBoundaries = [];
    r.startedAt = this.deps.clock.now();
    r.status = 'running';
    this.transport = this.makeTransport(r);
    let docker: DockerInfo | undefined;
    try {
      await this.phase(r, 'connect', async () => {
        await this.transport!.connect();
        if (r.server.auth !== 'alias') {
          const endpoint = r.server.host.toLowerCase().replace(/^\[|\]$/g, '') + ':' + r.server.port;
          r.hostFingerprint = this.input.pins[endpoint]?.fingerprint;
        }
        this.log('SSH 连接已建立：' + r.server.name + '\n', r);
      });
      if (this.task.operation === 'rollback') {
        if (!this.task.sourceBackup) throw new Error('缺少恢复来源');
        const size = Number(
          (await mustExec(this.transport!, 'stat -c%s -- ' + q(this.task.sourceBackup))).trim(),
        );
        if (!Number.isSafeInteger(size) || size <= 0 || size !== this.task.artifact.size)
          throw new Error('远端备份文件无效或大小与历史记录不一致');
      }
      if (r.target.mode === 'docker')
        await this.phase(r, 'mount', async () => {
          this.logCommand('docker inspect -- ' + q(r.target.container), 'remote', r);
          docker = await inspectDocker(this.transport!, r);
          r.target.mount = docker.mount;
          this.log(
            `检测到${docker.mount === 'file' ? '单文件' : '目录'}绑定：${docker.containerJar}。容器停止后原子替换。\n`,
            r,
          );
        });
      await this.retryWorkbenchCleanup(r);
      r.remote = remotePaths(this.task, r);
      this.emit(true);
      const checked = await this.transport.exec('bash -s', {
        input: preflightScript(this.task, r, this.input.allowWeak, docker),
        timeout: 120000,
      });
      this.log(checked.stdout + checked.stderr, r, true);
      if (checked.code) {
        if (this.input.kind === 'schedule-deploy' && this.task.active === 0 && checked.stderr.includes('目标已有任务锁')) {
          this.task.preparation = true;
          this.task.scheduleCheck = 'locked';
        }
        throw new Error('远端预检失败：' + checked.stderr.trim());
      }
      const metadata = (
        await mustExec(this.transport, 'cat -- ' + q(r.remote.jobDir + '/preflight'))
      ).split('\n');
      const fields = Object.fromEntries(metadata.filter(Boolean).map((line) => line.split('=', 2)));
      applyRemoteFileState(r, fields.old_exists === '1');
      if (this.input.kind === 'schedule-deploy') {
        const actual = fields.old_exists === '1' ? fields.old_hash.toLowerCase() : 'absent';
        if (actual !== this.task.scheduleBaselines?.[r.target.id]) {
          this.task.scheduleCheck = 'changed';
          throw new Error('取得部署锁后发现线上版本已变化，已阻止上传和切换');
        }
      }
      if (r.target.hasOldJar)
        r.backupVersion =
          fields.old_hash && fields.old_hash === r.target.currentHash
            ? r.target.version
            : fields.old_hash?.slice(0, 12) || '未知旧版本';
      if (fields.algorithm === 'none')
        this.log('警告：远端缺少哈希工具，本次经确认仅按字节数校验；此模式只允许普通 JAR。\n', r);
      await this.phase(r, 'upload', async () => {
        this.log(
          '部署文件：' +
            this.task.artifact.name +
            ' · ' +
            this.task.artifact.size +
            ' 字节。上传及校验完成前，当前服务继续运行。\n',
          r,
        );
        if (this.task.operation === 'rollback') {
          const source = this.task.sourceBackup!;
          const expected = this.task.artifact.sha256;
          const hash =
            fields.algorithm === 'none'
              ? ''
              : fields.algorithm === 'sha256sum'
                ? `sha256sum -- ${q(source)} | awk '{print $1}'`
                : fields.algorithm === 'shasum'
                  ? `shasum -a 256 -- ${q(source)} | awk '{print $1}'`
                  : `openssl dgst -sha256 ${q(source)} | awk '{print $NF}'`;
          if (expected && hash && (await mustExec(this.transport!, hash)).trim() !== expected)
            throw new Error('历史备份哈希与记录不一致，已阻止回滚');
          if (!expected && fields.algorithm !== 'none')
            throw new Error('历史备份缺少已记录哈希，不能静默信任更改过的文件');
          await mustExec(
            this.transport!,
            `test -f ${q(source)} && test ! -L ${q(source)} && cp -p -- ${q(source)} ${q(r.remote!.stagePath)}`,
          );
          r.upload = {
            total: this.task.artifact.size,
            bytes: this.task.artifact.size,
            percent: 100,
            speed: 0,
          };
        } else {
          const started = this.deps.clock.now();
          await this.transport!.upload(
            this.task.artifact.path,
            r.remote!.stagePath,
            (bytes) => {
              r.upload = {
                total: this.task.artifact.size,
                bytes,
                percent: Math.min(100, Math.round((bytes / this.task.artifact.size) * 100)),
                speed: bytes / Math.max(0.001, (this.deps.clock.now() - started) / 1000),
              };
              this.emit();
            },
            this.controller.signal,
          );
          const total = this.task.artifact.size;
          const elapsed = (this.deps.clock.now() - started) / 1000;
          const size = (total / 1048576).toFixed(1);
          const speed = elapsed > 0 ? total / elapsed : 0;
          r.upload = { bytes: total, total, speed, percent: 100 };
          this.log(
            '上传完成 · 100% · ' + size + ' / ' + size + ' MB' +
              (speed > 0 ? ' · 平均 ' + (speed / 1048576).toFixed(1) + ' MB/s' : '') +
              ' · 耗时 ' + seconds(elapsed) + '\n',
            r, false, undefined, { kind: 'upload' },
          );
        }
      });
      if (this.cancelled) throw new Error('操作已取消');
      await writeRemoteFile(
        this.transport,
        r.remote.jobDir + '/runner.sh',
        runnerScript(this.task, r, this.input.allowWeak, docker),
      );
      r.remote.phase = 'launching';
      this.emit(true);
      await mustExec(this.transport, 'bash -s', launchRunner(r, this.owner(r)));
      r.remote.phase = 'running';
      this.emit(true);
      await this.monitor(r);
    } catch (e) {
      const message = this.redact(errorText(e));
      const upload = r.steps.find((step) => step.key === 'upload');
      if (upload && (upload.status === 'failed' || upload.status === 'skipped') && r.upload.bytes > 0) {
        this.log(
          '上传' + (this.cancelled ? '已取消' : '失败') + ' · 最后记录 ' + r.upload.percent + '% · ' +
            (r.upload.bytes / 1048576).toFixed(1) + ' / ' + (r.upload.total / 1048576).toFixed(1) + ' MB\n',
          r, false, upload, { kind: 'upload', level: this.cancelled ? 'warning' : 'error' },
        );
      }
      this.log(message + '\n', r, true, upload?.status === 'failed' ? upload : undefined,
        { level: this.cancelled ? 'warning' : 'error' });
      r.error = message;
      if (r.remote && ['running', 'launching'].includes(r.remote.phase)) {
        r.status = 'unknown';
        this.task.status = 'interrupted';
        r.recovery =
          'SSH 中断或远端结果未确认。停止后续目标；使用“核实中断任务”读取原任务状态，禁止盲目重试。';
      } else {
        r.status = this.cancelled ? 'cancelled' : 'failed';
        if (r.remote) {
          try {
            this.transport?.close();
            this.transport = this.makeTransport(r, true);
            await this.transport.connect();
            const state = this.cancelled ? 'CANCELLED' : 'FAILED';
            if (await this.finishPrepared(r, state)) await this.finishWorkbench(r, state);
            else r.remote.phase = 'complete';
          } catch (cleanupError) {
            this.task.status = 'interrupted';
            r.recovery =
              '运行版本未被替换，但临时上传/任务锁尚未清理：' +
              this.redact(errorText(cleanupError));
          }
        }
      }
    } finally {
      r.endedAt = this.deps.clock.now();
      r.elapsed = (r.endedAt - r.startedAt) / 1000;
      this.transport?.close();
      this.emit(true);
    }
  }
  private journal(r: RunTarget, text: string) {
    for (const line of text.split('\n').filter(Boolean)) {
      applyRemoteJournal(r, line + '\n');
      const [, kind, key, status, detail] = line.split('\t');
      const step = r.steps.find((s) => s.key === key);
      if (kind === 'COMMAND' && step && detail && (status === 'remote' || status === 'container'))
        this.logCommand(detail, status, r, step);
      if (kind === 'DETAIL' && step && status)
        this.log(status + '\n', r, false, step);
      if (kind === 'STEP') {
        if (step && status === 'START') {
          this.localStepStarts.delete(step);
          step.elapsed = 0;
        }
        if (step && status === 'START' && detail && /^\d+$/.test(detail) && Number.isSafeInteger(Number(detail)))
          this.outputBoundaries.push({ offset: Number(detail), step });
        const label = stepNames[key] || step?.label || key;
        const result =
          status === 'START'
            ? '开始'
            : status === 'OK'
              ? '完成'
              : status === 'SKIP'
                ? '已跳过'
                : '失败';
        const reason = status === 'FAIL' && detail && /^\d+$/.test(detail) ? ' · 退出码 ' + detail
          : status === 'SKIP' && key === 'stop' && !r.target.hasOldJar ? ' · 没有旧版本'
          : status === 'SKIP' && key === 'backup' ? (r.target.hasOldJar ? ' · 未启用备份' : ' · 没有旧版本')
          : '';
        this.log(
          result +
            '：' +
            label +
            reason + (status === 'OK' || status === 'FAIL' ? ' · 耗时 ' + seconds(step?.elapsed || 0) : '') +
            '。\n',
          r,
          false,
          step,
          { kind: 'step', stepKey: key, step: step?.label ?? label,
            level: status === 'FAIL' ? 'error' : 'info' },
        );
      }
      if (kind === 'BACKUP')
        this.log('旧版本备份已保存：' + r.backupPath + '，共 ' + r.backupSize + ' 字节。\n', r);
    }
  }
  private remoteOutput(r: RunTarget, data: Buffer, offset: number, decoder: StringDecoder, flush = false) {
    // 按执行时写入的字节位置分配日志，远端一轮轮询可能同时带回多个步骤。
    const end = offset + data.length;
    let start = offset;
    let step = this.outputBoundaries.filter((boundary) => boundary.offset <= start).at(-1)?.step;
    for (const boundary of this.outputBoundaries) {
      if (boundary.offset <= offset) continue;
      if (boundary.offset >= end) break;
      this.log(decoder.write(data.subarray(start - offset, boundary.offset - offset)), r, false, step,
        { source: 'remote', kind: 'output' });
      start = boundary.offset;
      step = boundary.step;
    }
    const text = decoder.write(data.subarray(start - offset));
    this.log(text + (flush ? decoder.end() : ''), r, flush, step, { source: 'remote', kind: 'output' });
  }
  private async readRemote(
    r: RunTarget,
    final = false,
    packet?: { journal?: Buffer; output?: Buffer },
  ) {
    const remote = r.remote!;
    const journal =
      packet?.journal ??
      (await this.transport!.read(remote.jobDir + '/journal', remote.journalOffset));
    const last = journal.lastIndexOf(10);
    if (last >= 0) {
      this.journal(r, journal.subarray(0, last + 1).toString('utf8'));
      remote.journalOffset += last + 1;
    }
    for (let i = 0; i < 20; i++) {
      const data =
        packet?.output ??
        (await this.transport!.read(remote.jobDir + '/output.log', remote.logOffset));
      if (!data.length) break;
      const end = final ? data.length : data.lastIndexOf(10) + 1;
      if (!end) {
        if (data.length >= 262144) {
          this.log('警告：远端单行输出过长，日志按块保留。\n', r);
          this.remoteOutput(r, data, remote.logOffset, new StringDecoder('utf8'), true);
          remote.logOffset += data.length;
        }
        break;
      }
      this.remoteOutput(r, data.subarray(0, end), remote.logOffset, new StringDecoder('utf8'), final);
      remote.logOffset += end;
      if (packet?.output || data.length < 262144) break;
    }
  }
  private applyFinalState(r: RunTarget, state: FinalState) {
    r.status = targetOutcome(state);
    if (state === 'ROLLBACK_FAILED') {
      r.error = '新版本失败且自动回滚失败';
      r.recovery = '请查看回滚阶段日志，原备份未删除：' + (r.backupPath || '无可用备份');
    } else if (state === 'ROLLEDBACK') r.recovery = '已恢复旧 JAR，并按目标配置重新启动和检查。';
    else if (state === 'FAILED')
      r.recovery = r.backupCreated
        ? '已保留有效备份。如需恢复，请发起回滚并确认。'
        : '无本次有效备份，请查看日志和排查命令，必要时选择更早的历史备份。';
    if (['success', 'unverified'].includes(r.status)) r.phase = r.steps.length;
    this.log(
      `目标结果：${this.task.dryRun && r.status === 'success' ? '检查通过' : targetLabels[r.status]}。\n`,
      r,
      true,
      r.steps.find((step) => step.status === 'failed') || r.steps.at(-1),
      { level: r.status === 'failed' ? 'error' : r.status === 'unverified' ? 'warning' : 'info' },
    );
  }
  private async finishPrepared(r: RunTarget, state: 'CANCELLED' | 'FAILED') {
    const result = (
      await mustExec(
        this.transport!,
        'bash -s',
        workbenchHeader(r.target, this.owner(r)) +
          [
            'dc_path "$JOB"; dc_path "$LOCK"',
            'if ! dc_lock; then printf NOT_OURS; exit 0; fi',
            'dc_verify',
            'current="$(dc_value "$JOB/state")"',
            'if dc_terminal "$current"; then printf "%s" "$current"; exit 0; fi',
            '[ "$current" = PREPARED ] && [ ! -e "$JOB/pid" ] && [ ! -L "$JOB/pid" ]',
            '(umask 077; set -C; printf "%s" ' + q(state) + ' > "$JOB/state.next")',
            'mv -f -- "$JOB/state.next" "$JOB/state"; printf "%s" ' + q(state),
          ].join('\n'),
      )
    ).trim();
    if (result === 'NOT_OURS') return false;
    if (result !== state) throw new Error('远端已留下其他结果，请重新核实');
    return true;
  }
  private async finishWorkbench(r: RunTarget, state: FinalState) {
    const job = r.remote!;
    const journalDecoder = new StringDecoder('utf8');
    const logDecoder = new StringDecoder('utf8');
    let journalTail = '';
    const receipt = await verifyWorkbench(
      this.transport!,
      r,
      this.owner(r),
      state,
      (file, chunk, offset) => {
        if (file === 'journal') {
          journalTail += journalDecoder.write(
            chunk.subarray(Math.max(0, job.journalOffset - offset)),
          );
          const end = journalTail.lastIndexOf('\n') + 1;
          if (end > 0) {
            this.journal(r, journalTail.slice(0, end));
            journalTail = journalTail.slice(end);
          }
          if (journalTail.length > 65536) throw new Error('远端步骤日志格式异常');
        } else if (file === 'output.log') {
          const start = Math.max(0, job.logOffset - offset);
          this.remoteOutput(r, chunk.subarray(start), offset + start, logDecoder);
        }
      },
    );
    if (journalTail || journalDecoder.end()) throw new Error('远端步骤日志没有完整结束');
    const journalSize = receipt.files.find((file) => file.file === 'journal')!.size;
    const logSize = receipt.files.find((file) => file.file === 'output.log')!.size;
    if (job.journalOffset > journalSize || job.logOffset > logSize)
      throw new Error('远端日志在确认前缩短，已保留现场');
    this.log(logDecoder.end(), r, true,
      this.outputBoundaries.filter((boundary) => boundary.offset < logSize).at(-1)?.step,
      { source: 'remote', kind: 'output' });
    this.applyFinalState(r, state);
    r.endedAt = this.deps.clock.now();
    r.elapsed = (r.endedAt - (r.startedAt || r.endedAt)) / 1000;
    const checkpoint = structuredClone(this.task);
    const target = checkpoint.targets[checkpoint.active];
    target.remote!.phase = 'complete';
    target.remote!.finalState = state;
    target.remote!.journalOffset = journalSize;
    target.remote!.logOffset = logSize;
    if (!this.persist) throw new Error('本机工作台保存通道不可用');
    this.logBatch.flush();
    await this.persist(checkpoint, r.target.id, receipt);
    Object.assign(job, target.remote);
    try {
      await cleanWorkbench(this.transport!, r.target, receipt);
      this.send({ kind: 'workbench-cleaned', receipt });
    } catch (e) {
      r.cleanupWarning = '远程工作文件待清理：' + this.redact(errorText(e));
      this.log(r.cleanupWarning + '\n', r, true);
    }
  }
  private async monitor(r: RunTarget) {
    let empty = 0;
    // 每次核实原任务先读远端回执，避免写回后断线导致重复探测。
    let healthWritten = false;
    while (true) {
      const versioned = r.remote?.protocol === 2;
      const polled = versioned
        ? await pollWorkbench(this.transport!, r, this.owner(r), {
            journal: r.remote!.journalOffset,
            log: r.remote!.logOffset,
          })
        : undefined;
      const state =
        polled?.state ??
        (await mustExec(this.transport!, 'cat -- ' + q(r.remote!.jobDir + '/state'))).trim();
      if (isFinalState(state)) {
        if (polled) {
          // 终态公布到监督进程真正退出之间可能相隔一个轮询周期。
          if (polled.alive) {
            await this.deps.clock.sleep(1000);
            continue;
          }
          await this.finishWorkbench(r, state);
        } else {
          // 旧任务仍可按原地址核实，不尝试删除旧目录。
          await this.readRemote(r, true);
          r.remote!.phase = 'complete';
          this.applyFinalState(r, state);
        }
        return;
      }
      if (!['RUNNING', 'LAUNCHING', 'PREPARED', 'AWAITING_LOCAL'].includes(state))
        throw new Error('无法识别远端任务状态：' + state);
      await this.readRemote(r, false, polled);
      this.emit(true);
      if (state === 'AWAITING_LOCAL' && !healthWritten) {
        const file = q(r.remote!.jobDir + '/local-health');
        const verify = versioned ? workbenchHeader(r.target, this.owner(r)) + 'dc_verify\n' : 'set -e\n';
        const saved = (await mustExec(this.transport!, 'bash -s', verify +
          'file=' + file + '\n[ ! -L "$file" ] || exit 1\n' +
          'if [ -e "$file" ]; then [ -f "$file" ] && [ -O "$file" ] && cat -- "$file"; else printf ABSENT; fi'
        )).trim();
        if (saved === 'PASS' || saved === 'FAIL') healthWritten = true;
        else if (saved !== 'ABSENT') throw new Error('无法核实远端本机健康检查结果');
      }
      if (state === 'AWAITING_LOCAL' && !healthWritten) {
        const passed = await localHealth(
          { ...r.target.health, startDelay: 0 },
          this.deps.clock,
          this.controller.signal,
          (text) => this.log(text, r, false, r.steps.find((step) => step.key === 'health'), { source: 'local' }),
        );
        if (versioned) await this.writeControl(r, 'local-health', passed ? 'PASS' : 'FAIL');
        else
          await mustExec(
            this.transport!,
            'printf ' + q(passed ? 'PASS' : 'FAIL') + ' > ' + q(r.remote!.jobDir + '/local-health'),
          );
        healthWritten = true;
      }
      const alive =
        polled?.alive ??
        !(
          await this.transport!.exec(
            'pid=$(cat ' +
              q(r.remote!.jobDir + '/pid') +
              ' 2>/dev/null || true); case "$pid" in ""|*[!0-9]*) exit 1;; esac; kill -0 "$pid" 2>/dev/null',
          )
        ).code;
      if (!alive && ++empty >= 3)
        throw new Error('远端任务进程已退出或身份无法核对，且没有最终结果，必须人工核实');
      if (alive) empty = 0;
      await this.deps.clock.sleep(1000);
    }
  }
  private async recover() {
    const t = this.task,
      r = t.targets.find((r) => r.remote && r.remote.phase !== 'complete');
    if (!r) throw new Error('没有可核实的远端任务');
    t.active = t.targets.indexOf(r);
    this.transport = this.makeTransport(r, true);
    await this.transport.connect();
    const state =
      r.remote!.protocol === 2
        ? (await pollWorkbench(this.transport, r, this.owner(r))).state
        : (await mustExec(this.transport, 'cat -- ' + q(r.remote!.jobDir + '/state'))).trim();
    if (state === 'PREPARED') {
      if (r.remote!.protocol === 2) {
        if (!(await this.finishPrepared(r, 'CANCELLED'))) throw new Error('远端任务 ID 已变化');
        await this.finishWorkbench(r, 'CANCELLED');
      } else {
        await cleanupPrepared(this.transport, t, r);
        r.status = 'cancelled';
        r.remote!.phase = 'complete';
      }
      this.log('已核实尚未启动的上传任务，未修改运行版本。\n', r);
    } else {
      r.status = 'running';
      this.log('只核实原任务，不重复上传、备份或替换，也不继续其他目标。\n', r);
      await this.monitor(r);
    }
    for (let i = t.active + 1; i < t.targets.length; i++) t.targets[i].status = 'skipped';
    if (t.status === 'interrupted') t.status = 'running';
    r.endedAt = this.deps.clock.now();
    r.elapsed = (r.endedAt - (r.startedAt || r.endedAt)) / 1000;
    this.log('核实结束，累计耗时 ' + seconds(r.elapsed) + '\n', r);
  }
}
