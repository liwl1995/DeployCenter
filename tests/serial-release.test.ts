// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { createTask } from '../src/engine';
import { seed, type Task } from '../src/model';
import type { Approval, DesktopAPI, PrepareRequest } from '../src/platform';
import { SerialRelease } from '../electron/serial-release';
import { Storage } from '../electron/storage';
import { saveReleaseComposition, saveReleaseTemplate } from '../electron/release-composition';
import { nextReleaseDraft, type ReleaseComposition } from '../src/serial-release';
import { DataDirectory, migrationDestination } from '../electron/data-directory';
import { Controller } from '../electron/controller';
import { ReleaseScheduler, scheduleConfiguration, schedulePins } from '../electron/scheduler';
import type { ReleaseSchedule } from '../src/schedules';
import type { WorkerMessage, WorkerInput } from '../electron/contracts';

const approval: Approval = { productionWord: '', productionNames: {}, allowWeak: false, protectCurrent: true };
const base = path.resolve('.test-data');
const directories: string[] = [];
const stores: Storage[] = [];
const crypto = { encrypt: async (secret: string) => Buffer.from(secret), decrypt: async (secret: Buffer) => secret.toString() };

function openStorage(dir: string) {
  const storage = new Storage(dir, crypto);
  stores.push(storage);
  return storage;
}

afterEach(async () => {
  for (const store of stores.splice(0)) {
    if (store.isOpen()) await store.settle();
    store.close();
  }
  for (const dir of directories.splice(0)) {
    const resolved = fs.realpathSync(dir);
    if (!resolved.startsWith(fs.realpathSync(base) + path.sep)) throw new Error('测试目录越界');
    fs.rmSync(resolved, { recursive: true, force: true });
  }
});

function fixture() {
  const db = seed();
  const services = [db.services[0], { ...db.services[0], id: 'second', name: '服务二' }];
  const targets = services.map((service, index) => ({
    ...db.targets[0], id: 'release-target-' + index, production: false, serviceId: service.id,
  }));
  const requests = services.map((service, i): PrepareRequest => ({
    serviceId: service.id, targetIds: [targets[i].id], build: 'rebuild', overrides: {}, failurePolicy: 'stop',
  }));
  const snapshots = new Map<string, Task>();
  const tasks = new Map<string, Task>();
  fs.mkdirSync(base, { recursive: true });
  const dir = fs.mkdtempSync(path.join(base, 'serial-release-'));
  directories.push(dir);
  const store = openStorage(dir);
  const prepare = vi.fn(async (request: PrepareRequest) => {
    const index = services.findIndex((service) => service.id === request.serviceId);
    const task = createTask(db, services[index], [targets[index]], request.overrides, request.build);
    const token = 'token-' + snapshots.size;
    task.id = 'task-' + snapshots.size;
    snapshots.set(token, task);
    return { task, token };
  });
  const start = vi.fn(async (token: string, _credentials: Record<string, string>,
    _approval: Approval, _releaseId: string, beforeLaunch: (task: Task) => void) => {
    const task = structuredClone(snapshots.get(token)!);
    beforeLaunch(task);
    tasks.set(task.id, task);
    return task;
  });
  const cancel = vi.fn<DesktopAPI['cancel']>(async () => {});
  const api = {
    prepare, start, cancel, readTask: async (id: string) => structuredClone(tasks.get(id)!),
    unfinished: () => [...tasks.values()].some((task) => task.status === 'interrupted'),
    active: () => false,
    blocked: () => undefined,
  };
  const make = (storage = store) => new SerialRelease(api, (run) => storage.saveReleaseRun(run), () => {}, storage.releaseRun());
  const release = make();
  const last = () => [...tasks.values()].at(-1)!;
  const end = (status: Exclude<Task['status'], 'running' | 'cancelling'>, task = last()) => {
    task.status = status;
    task.targets[0].status = status === 'interrupted' ? 'unknown' : status === 'partial' ? 'failed' : status;
    task.elapsed = 12;
    release.observe(structuredClone(task));
  };
  async function begin(policy: PrepareRequest['failurePolicy']) {
    const review = await release.preview(requests);
    release.begin(review.token, { [db.servers[0].id]: 'memory-only' }, approval, policy, false);
    await vi.waitFor(() => expect(start).toHaveBeenCalledTimes(1));
  }
  return { begin, release, make, last, end, start, cancel, requests, prepare, services, store, dir, db };
}

describe('串行发布清单', () => {
  it('汇总所有服务的预检错误，忽略未选择目标的覆盖且不给发布令牌', async () => {
    const f = fixture();
    const requests = f.requests.map((row) => ({ ...row,
      observationOverrides: { ignored: { seconds: -1 } },
    }));
    f.prepare.mockRejectedValueOnce(new Error('ENOENT: no such file or directory'))
      .mockRejectedValueOnce(new Error('未配置构建 JDK'));
    const progress = vi.fn();
    const blocked = await f.release.preview(requests, false, progress);
    expect(blocked).toMatchObject({ token: '', previews: [], problems: [
      { serviceId: requests[0].serviceId, reason: expect.stringContaining('路径不存在') },
      { serviceId: requests[1].serviceId, reason: '未配置构建 JDK' },
    ] });
    expect(progress.mock.calls).toEqual([[1, 2], [2, 2]]);
    expect(f.prepare.mock.calls.every(([request]) =>
      Object.keys(request.observationOverrides ?? {}).length === 0)).toBe(true);
    expect(() => f.release.begin(blocked.token, {}, approval, 'stop', false)).toThrow('确认已过期');
    const review = await f.release.preview(requests);
    const now = vi.spyOn(Date, 'now').mockReturnValue(review.expiresAt! + 1);
    try { expect(() => f.release.begin(review.token, {}, approval, 'stop', false)).toThrow('确认已过期'); }
    finally { now.mockRestore(); }
  });

  it('草稿仅保留待授权文件引用，模板和下一轮移除单次覆盖', async () => {
    const f = fixture();
    const database = seed();
    const target = database.targets[0];
    const formal = { ...target, id: 'formal-target', production: true };
    database.targets = [{ ...target, production: false }, formal];
    f.store.saveConfig(database);
    const jar = { path: 'demo.jar', size: 100, sha256: 'a'.repeat(64) };
    const value: ReleaseComposition = {
      policy: 'continue', rows: [{
        serviceId: target.serviceId, targetIds: [target.id, formal.id], build: 'existing',
        overrides: { [target.id]: target.backup }, targetPolicy: 'continue',
        jarPath: jar.path, jar, note: '本次备注',
      }],
    };
    saveReleaseComposition(f.store, value);
    const draft = f.store.releaseWorkspace().draft!;
    expect(draft.rows[0]).toMatchObject({ targetIds: [target.id], jar, note: '本次备注' });
    expect(draft.rows[0].jarPath).toBeUndefined();
    const [template] = saveReleaseTemplate(f.store, value, '常用清单');
    expect(template.composition).toMatchObject({ policy: 'continue', rows: [{
      build: 'existing', targetIds: [target.id], targetPolicy: 'continue', overrides: {},
    }] });
    expect(template.composition.rows[0].jar).toBeUndefined();
    expect(template.composition.rows[0].note).toBeUndefined();
    expect(nextReleaseDraft(value.rows, database)[0]).toEqual({
      serviceId: target.serviceId, build: 'existing', targetIds: [target.id], overrides: {},
    });
    saveReleaseComposition(f.store, { rows: [], policy: null });
    expect(f.store.releaseWorkspace()).toEqual({ templates: [template] });
  });

  it('恢复执行时拒绝原自选 JAR 的同路径同大小替换', async () => {
    const f = fixture();
    const request = { ...f.requests[0], build: 'existing' as const, jarPath: path.resolve(f.dir, 'demo.jar') };
    const jar = { path: request.jarPath, size: 100, sha256: 'a'.repeat(64) };
    f.store.saveReleaseRun({ id: 'RL-resume', state: 'paused', failurePolicy: 'stop', message: '等待复核',
      rows: [{ request, jar, name: f.services[0].name, targets: ['验收目标'], state: 'queued' }] });
    const resumed = f.make();
    const prepare = f.prepare.getMockImplementation()!;
    f.prepare.mockImplementation(async (value) => {
      const result = await prepare(value);
      result.task.artifact = { ...result.task.artifact, ...jar, sha256: 'b'.repeat(64) };
      return result;
    });
    const blocked = await resumed.preview([request], true);
    expect(blocked.problems?.[0].reason).toContain('无法确认所选 JAR 与原文件一致');
    const normalPreview = await resumed.preview([request]);
    expect(() => resumed.begin(normalPreview.token, {}, approval, 'stop', true))
      .toThrow('无法确认所选 JAR 与原文件一致');
    expect(f.start).not.toHaveBeenCalled();
  });

  it('清单摘要独立保留，清理预览与实际删除一致', () => {
    const f = fixture();
    const finished = Date.now();
    for (const [index, request] of f.requests.entries()) {
      const row = { name: f.services[index].name, targets: ['验收目标'], state: 'success' as const, request };
      f.store.saveReleaseRun({ id: 'RL-fixture-' + index, state: 'done', failurePolicy: 'stop',
        message: '全部成功', rows: [row], startedAt: finished - 1000, finishedAt: finished + index });
    }
    expect(f.store.releaseHistory().map(({ id }) => id)).toEqual(['RL-fixture-1', 'RL-fixture-0']);
    expect(f.store.releaseHistory()[0].rows[0]).not.toHaveProperty('request');
    const preview = f.store.previewHistoryRetention({ historyLimit: 1, historyDays: 0 });
    expect(preview.releases).toBe(1);
    expect(f.store.applyHistoryRetention(preview.token, true).releases).toBe(1);
    expect(f.store.releaseHistory().map(({ id }) => id)).toEqual(['RL-fixture-1']);
  });

  it('主进程在提交派发前拒绝启动时，保留可重新确认的服务且不自动继续', async () => {
    const f = fixture();
    f.start.mockRejectedValueOnce(new Error('无法解密保存的凭据'));
    await f.begin('continue');
    await vi.waitFor(() => expect(f.release.get()?.state).toBe('paused'));
    expect(f.store.releaseRun()?.rows[0]).toMatchObject({ state: 'queued', detail: expect.stringContaining('尚未启动') });
    expect(f.store.releaseRun()?.rows[0].taskId).toBeUndefined();
    expect(f.start).toHaveBeenCalledTimes(1);
    const restored = f.make();
    expect(restored.get()?.state).toBe('paused');
    const review = await restored.preview(f.requests);
    restored.begin(review.token, {}, approval, 'continue', true);
    await vi.waitFor(() => expect(restored.get()?.rows[0].state).toBe('running'));
    expect(f.start).toHaveBeenCalledTimes(2);
  });

  it('提交派发后发生异常且无法读取任务时，保留任务引用并阻止重新发起', async () => {
    const f = fixture();
    f.start.mockImplementationOnce(async (_token, _credentials, _approval, _id, beforeLaunch) => {
      const { task } = await f.prepare.mock.results.at(-1)!.value;
      beforeLaunch(task);
      throw new Error('工作进程交接结果未知');
    });
    await f.begin('continue');
    await vi.waitFor(() => expect(f.store.releaseRun()).toMatchObject({
      state: 'paused', rows: [{ state: 'unknown', taskId: expect.any(String) }, { state: 'queued' }],
    }));
    const restored = f.make();
    await restored.check();
    expect(restored.get()?.rows[0].state).toBe('unknown');
    const review = await restored.preview(f.requests);
    expect(() => restored.begin(review.token, {}, approval, 'continue', true)).toThrow('核实当前服务');
    expect(f.start).toHaveBeenCalledTimes(1);
  });

  it('旧窗口记录只导入一次，数据目录切换后从 SQLite 打开暂停状态', async () => {
    const f = fixture();
    const legacy = {
      state: 'running', message: '', failurePolicy: 'stop',
      rows: [{ request: f.requests[0], name: '服务一', targets: ['测试'], state: 'queued' }],
    };
    expect(() => f.release.importLegacy('{"rows":[]}')).toThrow();
    expect(f.store.releaseRun()).toBeUndefined();
    f.release.importLegacy(JSON.stringify({ ...legacy, credentials: { sample: 'must-not-persist' } }));
    f.release.importLegacy(JSON.stringify({ ...legacy, state: 'done' }));
    expect(f.store.releaseRun()).toMatchObject({ state: 'paused' });
    expect(JSON.stringify(f.store.releaseRun())).not.toContain('must-not-persist');
    expect(f.start).not.toHaveBeenCalled();
    const parent = fs.mkdtempSync(path.join(base, 'serial-release-moved-'));
    directories.push(parent);
    const settings = path.join(parent, 'control');
    const locator = new DataDirectory(settings, f.dir);
    await locator.locate();
    locator.markOwned(f.dir);
    const moved = migrationDestination(parent);
    await locator.migrate(moved, () => undefined, () => f.store.pause(), () => f.store.resume(), () => {});
    expect((await new DataDirectory(settings, f.dir).locate()).directory).toBe(moved);
    const recovered = f.make(openStorage(moved));
    expect(recovered.get()).toMatchObject({ state: 'paused', rows: [{ state: 'queued' }] });
    expect(f.start).not.toHaveBeenCalled();
  });

  it('确认由主进程保存，过期或替换的确认无法认领执行权', async () => {
    const f = fixture();
    const first = await f.release.preview(f.requests);
    const second = await f.release.preview(f.requests);
    expect(() => f.release.begin(first.token, {}, approval, 'continue', false)).toThrow('确认已过期');
    expect(f.release.active()).toBe(false);
    f.release.begin(second.token, {}, approval, 'continue', false);
    expect(f.release.active()).toBe(true);
    await vi.waitFor(() => expect(f.start).toHaveBeenCalledTimes(1));
  });

  it('两项服务之间没有 worker 时，手动部署和到点的定时发布仍需等待', async () => {
    const f = fixture();
    for (const server of f.db.servers) server.auth = 'alias';
    for (const service of f.services) service.root = f.dir;
    f.db.services = f.services;
    f.db.targets = f.services.map((service, index) => ({
      ...f.db.targets[0], id: f.requests[index].targetIds[0], serviceId: service.id, production: false,
    }));
    f.store.saveConfig(f.db);
    const workers: { input: WorkerInput; report: (message: WorkerMessage) => void; exit: () => void }[] = [];
    const controller = new Controller(f.store, (report, exit) => ({
      send(message) { if (message.kind === 'begin') workers.push({ input: message.value, report, exit }); },
      close() {},
    }), (event) => {
      if (event.kind === 'task' && event.committed) release.observe(event.task);
    }, {
      releaseActive: () => release.active(),
      resolveBuild: async () => ({
        tool: 'mvn', args: [], cwd: f.dir, java: 'java', jdkPath: f.dir, env: { JAVA_HOME: f.dir, PATH: '' },
        run: async () => { throw new Error('此测试不启动 Maven'); },
      }),
    });
    let unblock!: () => void;
    const between = new Promise<void>((resolve) => { unblock = resolve; });
    const release: SerialRelease = new SerialRelease({
      async prepare(request, owned) {
        if (owned && request.serviceId === f.requests[1].serviceId) await between;
        return controller.prepare(request, owned);
      },
      start: (token, credentials, value, releaseId, beforeLaunch) =>
        controller.start(token, credentials, value, undefined, releaseId, beforeLaunch),
      cancel: (id) => controller.cancel(id),
      readTask: (id) => f.store.task(id),
      active: () => controller.active(),
      unfinished: () => f.store.unfinished().length > 0,
      blocked: () => scheduler.isDispatching() ? '定时发布正在启动' : undefined,
    }, (run) => f.store.saveReleaseRun(run), () => {});
    const scheduler = new ReleaseScheduler(f.store, controller, release.active, () => {}, () => 1_000_000, () => 1_000_000);
    const task = createTask(f.db, f.services[1], [f.db.targets[1]], {}, 'existing');
    const plan: ReleaseSchedule = {
      id: 'SP-release', state: 'ready', reason: '', createdAt: 1, scheduledAt: 1_000_000,
      preparationId: task.id, task, approval,
      configuration: scheduleConfiguration(f.db, task), pins: schedulePins(task, {}),
    };
    f.store.saveSchedule(plan);
    const manual = await controller.prepare(f.requests[0]);
    const review = await release.preview(f.requests);
    release.begin(review.token, {}, approval, 'continue', false);
    await vi.waitFor(() => expect(workers).toHaveLength(1));
    const complete = (index: number) => {
      const { input, report } = workers[index];
      const result = structuredClone(input.task);
      result.status = 'success';
      result.targets[0].status = 'success';
      report({ kind: 'done', task: result });
    };
    try {
      complete(0);
      expect(controller.active()).toBe(false);
      expect(release.active()).toBe(true);
      await expect(controller.prepare(f.requests[0])).rejects.toThrow('串行发布清单');
      await expect(controller.start(manual.token, {}, approval)).rejects.toThrow('串行发布清单');
      await expect(controller.startScheduled(plan)).rejects.toThrow('串行发布清单');
      await scheduler.tick();
      expect(f.store.schedules()[0].state).toBe('waiting');
      expect(workers).toHaveLength(1);
    } finally { unblock(); }
    // 第二项启动前还会重跑 Git 和本机检查，繁忙环境下可能超过默认等待时间。
    await vi.waitFor(() => {
      expect(release.get()?.state, release.get()?.message).toBe('running');
      expect(workers).toHaveLength(2);
    }, { timeout: 8000 });
    workers[0].exit();
    expect(controller.active()).toBe(true);
    complete(1);
    await vi.waitFor(() => expect(release.get()?.message).toBe('全部成功'));
    expect(release.active()).toBe(false);
    expect(release.get()?.id).toMatch(/^RL-/);
    expect(f.store.summaries().map(({ releaseId }) => releaseId)).toEqual([release.get()?.id, release.get()?.id]);
    expect(f.store.database().history.map(({ releaseId }) => releaseId)).toEqual([release.get()?.id, release.get()?.id]);
    await expect(controller.prepare(f.requests[0])).resolves.toHaveProperty('token');
  });

  it.each([
    ['failed', 'failed', '发布失败'],
    ['failed', 'partial', '部分成功'],
    ['failed', 'success', '部分成功'],
    ['success', 'success', '全部成功'],
    ['failed', 'cancelled', '已取消'],
  ] as const)('首个服务 %s、最后一个服务 %s，直接完成与核实后完成均显示「%s」', async (first, last, message) => {
    for (const interrupted of [false, true]) {
      const f = fixture();
      await f.begin('continue');
      f.end(first);
      await vi.waitFor(() => expect(f.start).toHaveBeenCalledTimes(2));
      if (interrupted) {
        f.end('interrupted');
        await vi.waitFor(() => expect(f.release.get()).toMatchObject({ state: 'paused', rows: [{ state: first }, { state: 'unknown' }] }));
      }
      f.end(last);
      if (interrupted) await f.release.check();
      await vi.waitFor(() => expect(f.release.get()?.state).toBe('done'));
      expect(f.release.get()?.rows.map((row) => row.state)).toEqual([first, last]);
      expect(f.release.get()?.message).toBe(message);
      expect(f.start).toHaveBeenCalledTimes(2);
    }
  });

  it.each(['stop', 'continue'] as const)('按清单策略 %s 处理失败，单服务目标策略仍沿用配置', async (policy) => {
    const f = fixture();
    await f.begin(policy);
    expect(f.prepare).toHaveBeenCalledTimes(3);
    expect(f.last().service.id).toBe(f.requests[0].serviceId);
    expect(f.last().failurePolicy).toBe('stop');
    f.end('failed');
    if (policy === 'stop') {
      await vi.waitFor(() => expect(f.release.get()?.state).toBe('done'));
      expect(f.release.get()?.message).toBe('发布失败');
      expect(f.release.get()?.rows.map((row) => row.state)).toEqual(['failed', 'skipped']);
      expect(f.start).toHaveBeenCalledTimes(1);
    } else {
      await vi.waitFor(() => expect(f.start).toHaveBeenCalledTimes(2));
      expect(f.last().service.id).toBe(f.requests[1].serviceId);
      f.end('success');
      await vi.waitFor(() => expect(f.release.get()?.message).toBe('部分成功'));
    }
    expect(JSON.stringify(f.store.releaseRun())).not.toContain('memory-only');
  });

  it('重启后暂停，核实原任务并重新确认后才发布剩余服务', async () => {
    const f = fixture();
    await f.begin('continue');
    const id = f.release.get()?.id;
    f.store.close();
    const recovered = f.make(openStorage(f.dir));
    expect(recovered.get()?.state).toBe('paused');
    f.last().status = 'interrupted';
    f.last().targets[0].status = 'unknown';
    await recovered.check();
    expect(recovered.get()?.rows[0].state).toBe('unknown');
    expect(f.start).toHaveBeenCalledTimes(1);
    f.last().status = 'success';
    f.last().targets[0].status = 'success';
    await recovered.check();
    expect(recovered.get()?.rows.map((row) => row.state)).toEqual(['success', 'queued']);
    const review = await recovered.preview(f.requests.slice(1));
    recovered.begin(review.token, {}, approval, 'continue', true);
    expect(recovered.get()?.id).toBe(id);
    await vi.waitFor(() => expect(f.start).toHaveBeenCalledTimes(2));
  });

  it('部分成功时分别记录失败原因和未验证的目标数量', async () => {
    const f = fixture();
    await f.begin('stop');
    const target = f.last().targets[0];
    target.error = '应用未启动';
    f.last().targets.push({ ...structuredClone(target), status: 'unverified', error: undefined });
    f.end('partial');
    await vi.waitFor(() => expect(f.store.releaseRun()).toMatchObject({
      message: '部分成功',
      rows: [{ state: 'partial', unverifiedTargets: 1, detail: '应用未启动' }, { state: 'skipped' }],
    }));
  });

  it('暂停时保留中断现场，取消等任务结束并跳过后续服务', async () => {
    const interrupted = fixture();
    await interrupted.begin('continue');
    interrupted.end('interrupted');
    await vi.waitFor(() => expect(interrupted.release.get()?.state).toBe('paused'));
    expect(interrupted.start).toHaveBeenCalledTimes(1);
    interrupted.release.end();
    expect(interrupted.release.get()).toMatchObject({ state: 'done', message: '已结束 · 保留原任务状态' });
    expect(interrupted.release.get()?.rows.map((row) => row.state)).toEqual(['unknown', 'skipped']);
    const cancelled = fixture();
    await cancelled.begin('continue');
    await cancelled.release.cancel();
    expect(cancelled.cancel).toHaveBeenCalledWith(cancelled.last().id);
    cancelled.end('success');
    await vi.waitFor(() => expect(cancelled.release.get()?.message).toBe('已取消'));
    expect(cancelled.release.get()?.rows.map((row) => row.state)).toEqual(['success', 'skipped']);
    expect(cancelled.start).toHaveBeenCalledTimes(1);
  });

  it('取消途中断线并重启，核实原任务后仍按取消收尾', async () => {
    const f = fixture();
    await f.begin('continue');
    await f.release.cancel();
    f.end('interrupted');
    await vi.waitFor(() => expect(f.release.get()?.state).toBe('paused'));
    f.store.close();
    const recovered = f.make(openStorage(f.dir));
    f.end('success');
    await recovered.check();
    expect(recovered.get()).toMatchObject({ state: 'done', message: '已取消', rows: [{ state: 'success' }, { state: 'skipped' }] });
    expect(f.start).toHaveBeenCalledTimes(1);
  });

  it('服务设置变化后需重新确认，不用旧确认启动', async () => {
    const f = fixture();
    await f.begin('continue');
    f.services[1].git = { ...f.services[1].git, commit: 'changed' };
    f.end('success');
    await vi.waitFor(() => expect(f.release.get()?.state).toBe('paused'));
    expect(f.release.get()?.message).toContain('配置或产物已变化');
    expect(f.start).toHaveBeenCalledTimes(1);
  });

  it('启动前正在重新检查时取消，两个服务都不会启动', async () => {
    const f = fixture();
    const previews = await f.release.preview(f.requests);
    const original = f.prepare.getMockImplementation()!;
    let releaseCheck!: () => void;
    const wait = new Promise<void>((resolve) => { releaseCheck = resolve; });
    f.prepare.mockImplementationOnce(async (request) => { await wait; return original(request); });
    f.release.begin(previews.token, {}, approval, 'stop', false);
    await vi.waitFor(() => expect(f.prepare).toHaveBeenCalledTimes(3));
    await f.release.cancel();
    releaseCheck();
    await vi.waitFor(() => expect(f.release.get()?.message).toBe('已取消'));
    expect(f.release.get()?.rows.map((row) => row.state)).toEqual(['skipped', 'skipped']);
    expect(f.start).not.toHaveBeenCalled();
  });
});
