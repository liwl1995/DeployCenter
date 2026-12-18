import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { withoutIcon, type Task } from '../src/model';
import type { Approval } from '../src/platform';
import { confirmProduction } from '../src/presentation';
import { releaseReviewDuration, type ReleasePreview, type ReleaseRequest, type ReleaseReview, type ReleaseRow, type ReleaseRun } from '../src/serial-release';
import { approvalSchema, credentialsSchema, filterPreparedOverrides, prepareSchema } from './validate';

type Authorization = {
  previews: readonly ReleasePreview[];
  buildCompatibility: Map<string, boolean | undefined>;
  credentials: Record<string, string>;
  approval: Approval;
};
const requestSchema = prepareSchema.omit({ historyId: true, dryRun: true, retryOf: true });
const policySchema = z.enum(['stop', 'continue']);
const journalSchema = z.object({
  state: z.enum(['running', 'cancelling', 'paused', 'done']),
  message: z.string(),
  failurePolicy: policySchema,
  cancelRequested: z.literal(true).optional(),
  rows: z.array(z.object({
    request: requestSchema,
    name: z.string(),
    targets: z.array(z.string()),
    state: z.enum(['queued', 'starting', 'running', 'success', 'partial', 'failed', 'cancelled', 'unknown', 'skipped']),
    taskId: z.string().regex(/^[\w-]{1,150}$/).optional(),
    elapsed: z.number().optional(),
    detail: z.string().optional(),
  })).min(1),
});

type DeploymentAccess = {
  prepare(request: ReleaseRequest, owned: boolean, javaChecks?: Map<string, Promise<string>>): Promise<{ task: Task; token: string; allowMavenNonzero?: boolean }>;
  start(token: string, credentials: Record<string, string>, approval: Approval, releaseId: string,
    beforeLaunch: (task: Task) => void): Promise<Task>;
  cancel(id: string): void | Promise<void>;
  readTask(id: string): Task | undefined | Promise<Task | undefined>;
  active(): boolean;
  unfinished(): boolean;
  blocked(): string | undefined;
};

function reviewedDetails(task: Task) {
  const service = { ...withoutIcon(task.service), name: undefined, description: undefined,
    git: { ...task.service.git, message: undefined } };
  return JSON.stringify({
    service,
    build: task.buildContext,
    artifact: { path: task.artifact.path, ...(task.build === 'existing' && { size: task.artifact.size, sha256: task.artifact.sha256 }) },
    failurePolicy: task.failurePolicy,
    targets: task.targets.map(({ target, server, backup }) => ({
      target: { ...withoutIcon(target), name: target.production ? target.name : undefined,
        hasOldJar: undefined, version: undefined, currentHash: undefined, lastDeploy: undefined,
        healthState: undefined, currentCommit: undefined },
      server: { ...withoutIcon(server), name: undefined, note: undefined },
      backup,
    })),
  });
}

function releaseProblem(error: unknown, fallback = '无法完成本机预检，请检查构建环境和 JAR 文件') {
  if (error instanceof z.ZodError)
    return error.issues.map((issue) => {
      const field = issue.path[0];
      if (field === 'note') return '备注最多 2000 个字符';
      if (field === 'targetIds') return '请选择有效的部署目标，目标不得重复';
      if (field === 'overrides') return '备份覆盖配置无效，请检查选中的部署目标';
      if (field === 'observationOverrides') return '日志观察时间须为 10–3600 秒';
      return '服务发布配置无效，请检查构建方式、目标和临时设置';
    }).filter((message, index, all) => all.indexOf(message) === index).join('。');
  const value = (error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method .*?: (?:Error: )?/, '');
  if (/ENOENT|ENOTDIR/.test(value)) return '本地项目、构建工具或 JAR 路径不存在，请检查服务配置';
  if (/EACCES|EPERM/.test(value)) return '无法读取本地路径，请检查访问权限';
  return /[\u4e00-\u9fff]/.test(value) ? value.split('\n')[0] : fallback;
}

const localPathKey = (value: string) => {
  const file = path.resolve(value);
  return process.platform === 'win32' ? file.toLowerCase() : file;
};

function assertSameJar(prior: ReleaseRow, task: Task) {
  if (prior.request.build !== 'existing' || !prior.request.jarPath) return;
  if (!prior.jar || localPathKey(task.artifact.path) !== localPathKey(prior.jar.path) ||
      task.artifact.size !== prior.jar.size || (prior.jar.sha256 && task.artifact.sha256 !== prior.jar.sha256))
    throw new Error('无法确认所选 JAR 与原文件一致，请结束本轮后重新选择并确认');
}

const running = (task: Task) => task.status === 'running' || task.status === 'cancelling';
const unknown = (task: Task) => task.status === 'interrupted' || task.targets.some((item) => item.status === 'unknown');
const inFlight = (row: ReleaseRow) => row.state === 'starting' || row.state === 'running' || row.state === 'unknown';

/** 每次只交给现有控制器一个服务。清单日志只记录进度与请求，审批和口令留在内存。 */
export class SerialRelease {
  private run: ReleaseRun | null = null;
  private review?: ReleaseReview & { until: number; buildCompatibility: Map<string, boolean | undefined> };
  private authorization?: Authorization;
  private dispatching = false;
  private previewing = false;
  private settling = false;
  private cancelRequested = false;
  private terminalEvent?: string;

  constructor(private api: DeploymentAccess, private persist: (run: ReleaseRun) => void,
    private changed: (run: ReleaseRun) => void, saved?: ReleaseRun) {
    if (saved) {
      this.restore(saved);
      if (saved !== this.run) this.persist(this.run!);
    }
  }

  private restore(saved: ReleaseRun) {
    if (!saved.id || (saved.state === 'done' && !saved.finishedAt))
      saved = { ...saved, id: saved.id ?? 'RL-' + randomUUID(),
        finishedAt: saved.state === 'done' ? saved.finishedAt ?? Date.now() : undefined };
    const requiresCheck = saved.rows.some(inFlight);
    this.cancelRequested = saved.state === 'cancelling' || saved.cancelRequested === true;
    this.run = saved.state === 'done' || saved.state === 'paused' ? saved : {
      ...saved,
      state: 'paused',
      cancelRequested: this.cancelRequested ? true : undefined,
      message: requiresCheck
        ? '应用已重新打开。请先核实已启动的任务，再重新确认未执行的服务。'
        : '应用已重新打开。请重新确认未执行的服务。',
    };
    if (this.cancelRequested && this.run.state !== 'done' && !requiresCheck)
      this.run = { ...this.run, state: 'done', message: '已取消', finishedAt: Date.now(),
        rows: saved.rows.map((row) => row.state === 'queued' ? { ...row, state: 'skipped', detail: '已取消' } : row) };
  }

  get = () => this.run;
  active = () => this.run?.state === 'running' || this.run?.state === 'cancelling';
  ownsTask = (id: string) => this.active() && !!this.run?.rows.some((row) => row.taskId === id && inFlight(row));

  importLegacy(raw: string) {
    if (this.run) return;
    const saved = journalSchema.parse(JSON.parse(raw));
    if (new Set(saved.rows.map((row) => row.request.serviceId)).size !== saved.rows.length)
      throw new Error('旧清单包含重复服务，无法导入。');
    this.restore(saved);
    try { this.persist(this.run!); }
    catch (error) { this.run = null; this.cancelRequested = false; throw error; }
  }

  private update(run: ReleaseRun, durable = false) {
    run = { ...run, cancelRequested: this.cancelRequested ? true : undefined };
    if (run.state === 'paused' && run.message !== this.run?.message)
      run.pauses = [...(run.pauses ?? []), { time: Date.now(), reason: run.message }].slice(-100);
    try {
      this.persist(run);
    } catch {
      if (durable) throw new Error('无法保存本次发布进度。未启动下一个服务。');
      run = { ...run, state: 'paused', message: '无法保存发布进度。请检查本机数据目录后核实任务。' };
      this.authorization = undefined;
    }
    this.run = run;
    this.changed(run);
  }

  private replace(row: ReleaseRow, state = this.run!.state, message = this.run!.message, durable = false) {
    this.update({
      ...this.run!,
      state,
      message,
      rows: this.run!.rows.map((item) => item.request.serviceId === row.request.serviceId ? row : item),
    }, durable);
  }

  async preview(value: unknown, resume = false, progress?: (processed: number, total: number) => void): Promise<ReleaseReview> {
    this.assertAvailable();
    if (this.previewing) throw new Error('清单正在预检，请稍候');
    const rows = z.array(z.unknown()).min(1).max(500).parse(value);
    const previews: ReleasePreview[] = [];
    const problems: NonNullable<ReleaseReview['problems']> = [];
    const javaChecks = new Map<string, Promise<string>>();
    const buildCompatibility = new Map<string, boolean | undefined>();
    const services = new Set<string>();
    const original = this.run;
    this.review = undefined;
    this.previewing = true;
    try {
      for (const [index, row] of rows.entries()) {
        const serviceId = row && typeof row === 'object' && 'serviceId' in row && typeof row.serviceId === 'string'
          ? row.serviceId : '';
        try {
          const request = requestSchema.parse(filterPreparedOverrides(row));
          if (services.has(request.serviceId)) throw new Error('同一服务不能重复发布');
          services.add(request.serviceId);
          const prior = resume && original?.state === 'paused'
            ? original.rows.find((entry) => entry.state === 'queued' && entry.request.serviceId === request.serviceId)
            : undefined;
          if (resume && !prior) throw new Error('未执行的服务已变化，请重新核对清单');
          const { task, allowMavenNonzero } = await this.api.prepare(request, false, javaChecks);
          if (prior) assertSameJar(prior, task);
          buildCompatibility.set(request.serviceId, allowMavenNonzero);
          previews.push({ request, task });
        } catch (error) {
          problems.push({ serviceId, reason: releaseProblem(error) });
        }
        progress?.(index + 1, rows.length);
      }
      this.assertAvailable();
      if (problems.length) return { token: '', previews, problems };
      const review = { token: randomUUID(), previews, expiresAt: Date.now() + releaseReviewDuration };
      this.review = { ...review, until: review.expiresAt, buildCompatibility };
      return review;
    } finally { this.previewing = false; }
  }

  private assertAvailable() {
    if (this.dispatching || this.settling || this.active())
      throw new Error('已有清单正在执行。');
    const reason = this.api.blocked();
    if (reason) throw new Error(reason);
    if (this.api.active()) throw new Error('请等待当前任务结束。');
    if (this.api.unfinished()) throw new Error('请先核实尚未结束的部署任务。');
  }

  begin(token: string, values: unknown, rawApproval: unknown, rawPolicy: unknown, resume: boolean) {
    this.assertAvailable();
    if (this.previewing) throw new Error('清单正在预检，请稍候');
    const review = this.review;
    if (!review || review.token !== token || review.until <= Date.now())
      throw new Error('清单确认已过期，请返回并重新检查。');
    const { previews } = review;
    const credentials = credentialsSchema.parse(values);
    const approval = approvalSchema.parse(rawApproval);
    const policy = policySchema.parse(rawPolicy);
    if (resume && (this.run?.state !== 'paused' || this.run.rows.some(inFlight) || this.cancelRequested))
      throw new Error('请先核实当前服务。');
    if (!resume && this.run?.state === 'paused') throw new Error('请先结束或继续上一次清单。');
    const requested = previews.map(({ request }) => request.serviceId);
    if ((!resume && requested.length < 2) || !requested.length || new Set(requested).size !== requested.length)
      throw new Error('请至少选择两个服务。');
    const queued = resume ? this.run!.rows.filter((row) => row.state === 'queued') : [];
    if (resume) {
      const expected = queued.map((row) => requestSchema.parse(filterPreparedOverrides(row.request)));
      if (JSON.stringify(previews.map(({ request }) => request)) !== JSON.stringify(expected))
        throw new Error('未执行的服务已变化，请重新核对清单。');
      previews.forEach(({ task }, index) => assertSameJar(queued[index], task));
    }
    if (previews.some(({ task }) => !confirmProduction(task, approval.productionNames ?? {})))
      throw new Error('请逐项输入正式环境名称。');
    if (!approval.allowWeak && previews.some(({ task }) => task.targets.some(({ target }) => target.hashPolicy === 'size-confirm')))
      throw new Error('请明确确认弱校验策略。');
    const pending = previews.map(({ task, request }): ReleaseRow => ({
      request, name: task.service.name, targets: task.targets.map((item) => item.target.name), state: 'queued',
      jar: request.jarPath ? { path: task.artifact.path, size: task.artifact.size, sha256: task.artifact.sha256 } : undefined,
    }));
    const previousCancellation = this.cancelRequested;
    this.cancelRequested = false;
    try {
      this.update({
        id: resume ? this.run!.id ?? 'RL-' + randomUUID() : 'RL-' + randomUUID(),
        state: 'running', message: '', pauses: resume ? this.run!.pauses : undefined,
        startedAt: resume ? this.run!.startedAt ?? Date.now() : Date.now(),
        failurePolicy: resume ? this.run!.failurePolicy : policy,
        rows: resume ? [...this.run!.rows.filter((row) => row.state !== 'queued'), ...pending] : pending,
      }, true);
    } catch (error) {
      this.cancelRequested = previousCancellation;
      throw error;
    }
    this.review = undefined;
    this.authorization = { previews, buildCompatibility: review.buildCompatibility, credentials: { ...credentials }, approval };
    void this.next();
  }

  private pause(message: string) {
    this.authorization = undefined;
    if (this.run && this.run.state !== 'done') this.update({ ...this.run, state: 'paused', message });
  }

  private finish(message?: string, resolvedRows = this.run!.rows) {
    this.authorization = undefined;
    const rows = resolvedRows.map((row): ReleaseRow => row.state === 'queued'
      ? { ...row, state: 'skipped', detail: message || '按清单策略停止后续服务' } : row);
    // 正常完成和中断核实共用汇总规则。取消和主动结束保留各自的提示。
    const result = message ?? (rows.every((row) => row.state === 'success') ? '全部成功' :
      rows.some((row) => row.state === 'success' || row.state === 'partial') ? '部分成功' : '发布失败');
    this.update({
      ...this.run!,
      state: 'done', message: result, rows, finishedAt: Date.now(),
    });
  }

  private async next() {
    if (!this.run || this.run.state !== 'running' || this.dispatching || !this.authorization) return;
    const row = this.run.rows.find((item) => item.state === 'queued');
    if (!row) {
      this.finish();
      return;
    }
    const authorization = this.authorization;
    const preview = authorization.previews.find((item) => item.request.serviceId === row.request.serviceId);
    if (!preview) { this.pause('请重新核对待执行服务。'); return; }
    this.dispatching = true;
    let launchCommitted = false;
    let started: Task | undefined;
    try {
      if (this.api.unfinished()) throw new Error('仍有部署任务待核实。');
      if (this.cancelRequested) return;
      // 每次重新预检，避免前一服务执行过久导致令牌过期，也防止确认过的信息变化。
      const prepared = await this.api.prepare(row.request, true);
      if (this.cancelRequested) return;
      if (reviewedDetails(prepared.task) !== reviewedDetails(preview.task) ||
          prepared.allowMavenNonzero !== authorization.buildCompatibility.get(row.request.serviceId))
        throw new Error('服务配置或产物已变化，请重新核对后续服务。');
      const dispatch: ReleaseRow = { ...row, taskId: prepared.task.id, state: 'starting' };
      const serverIds = new Set(prepared.task.targets.map((item) => item.server.id));
      started = await this.api.start(prepared.token,
        Object.fromEntries(Object.entries(authorization.credentials).filter(([id]) => serverIds.has(id))),
        authorization.approval, this.run.id!, (task) => {
          if (this.cancelRequested) throw new Error('已取消，未启动当前服务。');
          if (task.id !== dispatch.taskId) throw new Error('执行任务与清单记录不一致。');
          this.replace(dispatch, 'running', '', true);
          launchCommitted = true;
        });
      if (!launchCommitted || started.id !== dispatch.taskId)
        throw new Error('执行任务与清单记录不一致。');
      this.replace({ ...dispatch, state: 'running' }, this.cancelRequested ? 'cancelling' : 'running');
      if (this.cancelRequested && running(started)) await this.api.cancel(started.id);
    } catch (error) {
      const explanation = error instanceof Error ? error.message : String(error);
      const fenced = this.run?.rows.find((item) => item.request.serviceId === row.request.serviceId && inFlight(item));
      if (fenced || started) {
        this.authorization = undefined;
        const uncertain = fenced ?? { ...row, taskId: started!.id };
        this.replace({ ...uncertain, state: 'unknown', detail: explanation }, 'paused',
          row.name + ' 启动结果待核实。请先核实原任务。');
      } else if (this.cancelRequested) this.finish('已取消');
      else {
        this.authorization = undefined;
        this.replace({ ...row, detail: '尚未启动 · ' + explanation }, 'paused',
          row.name + ' 尚未启动 · ' + explanation + ' 请处理原因后重新确认未执行的服务。');
      }
    } finally {
      this.dispatching = false;
      if (this.cancelRequested && this.get()?.state === 'cancelling' && !launchCommitted) this.finish('已取消');
    }
    if (started && this.terminalEvent === started.id) await this.check(started.id, true);
  }

  observe(task: Task) {
    if (!running(task) &&
        this.run && (this.run.state === 'running' || this.run.state === 'cancelling') &&
        this.run.rows.some((row) => row.taskId === task.id && inFlight(row))) {
      if (this.dispatching || this.settling) this.terminalEvent = task.id;
      else void this.check(task.id, true);
    }
  }

  async check(id?: string, automatic = false) {
    if (this.dispatching || this.settling || !this.run || this.run.state === 'done') return;
    const row = this.run.rows.find((item) => inFlight(item) && item.taskId && (!id || item.taskId === id));
    if (!row?.taskId) return;
    this.settling = true;
    if (this.terminalEvent === row.taskId) this.terminalEvent = undefined;
    let proceed = false;
    try {
      if (!automatic && this.api.active()) {
        this.pause('当前部署任务尚未完成保存，请稍后再刷新核实结果。');
        return;
      }
      const task = await this.api.readTask(row.taskId);
      if (!task || task.service.id !== row.request.serviceId) {
        this.authorization = undefined;
        this.replace({ ...row, state: 'unknown' }, 'paused',
          '本机暂时无法读取原任务。请核实原任务后再处理后续服务。');
        return;
      }
      if (task.status === 'running' || task.status === 'cancelling') {
        if (!automatic) this.pause('当前任务仍在执行，请等待结束后再核实。');
        return;
      }
      if (unknown(task)) {
        this.replace({ ...row, state: 'unknown', elapsed: task.elapsed }, 'paused', '当前服务结果待核实。请在任务详情中核实原任务。');
        this.authorization = undefined;
        return;
      }
      const failure = task.targets.find((item) => item.error);
      const detail = failure ? releaseProblem(failure.error, '目标部署失败，请查看执行日志') :
        task.buildSteps.some((step) => step.status === 'failed') ? '构建失败，请查看执行日志' : undefined;
      const unverifiedTargets = task.targets.filter((item) => item.status === 'unverified').length;
      if (task.status === 'interrupted') return;
      const resolved: ReleaseRow = { ...row, state: task.status, elapsed: task.elapsed, detail, failureTarget: failure?.target.name, unverifiedTargets };
      const rows = this.run.rows.map((item) => item === row ? resolved : item);
      // 子任务结果和清单去向一起保存，避免崩溃恢复时丢失停止策略。
      if (this.cancelRequested || task.status === 'cancelled') this.finish('已取消', rows);
      else if (task.status !== 'success' && this.run.failurePolicy === 'stop') this.finish(undefined, rows);
      else if (!rows.some((item) => item.state === 'queued')) this.finish(undefined, rows);
      else if (this.run.state === 'paused') {
        this.update({ ...this.run, rows, message: '原任务已核实。可重新确认后续服务。' });
      } else {
        this.update({ ...this.run, rows });
        proceed = automatic && this.run.state === 'running';
      }
    } catch {
      this.pause('本机暂时无法读取已启动任务的结果。请核实原任务后再处理后续服务。');
    } finally {
      this.settling = false;
      if (this.terminalEvent === row.taskId) {
        this.terminalEvent = undefined;
        if (this.run.rows.some((item) => item.taskId === row.taskId && (item.state === 'running' || item.state === 'starting')))
          void this.check(row.taskId, automatic);
      }
    }
    if (proceed) void this.next();
  }

  async cancel() {
    if (!this.run || this.run.state !== 'running') return;
    this.cancelRequested = true;
    this.update({ ...this.run, state: 'cancelling', message: '正在等待当前服务到达安全点，后续服务不会启动。' });
    if (this.dispatching) return;
    const row = this.run.rows.find(inFlight);
    if (row?.taskId) {
      try { await this.api.cancel(row.taskId); }
      catch { this.pause('未能确认取消请求。请检查当前任务并核实结果，后续服务不会启动。'); }
    } else this.finish('已取消');
  }

  end() {
    if (this.run?.state === 'paused' && !this.dispatching && !this.settling) this.finish('已结束 · 保留原任务状态');
  }
}
