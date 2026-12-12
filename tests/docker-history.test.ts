// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { DockerManagement } from '../electron/docker-management';
import { Storage } from '../electron/storage';
import type { Transport } from '../electron/ssh';
import { seed } from '../src/model';
import { dockerJobLimit, type DockerJob } from '../src/docker-management';

const crypto = { encrypt: async (value: string) => Buffer.from(value), decrypt: async (value: Buffer) => value.toString() };

it('完成任务重启后可查，未结束任务保留日志并只恢复为待核实', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'deploy-docker-history-'));
  let store = new Storage(dir, crypto);
  const db = seed();
  db.targets = [];
  const password = 'fixture-private-password';
  const server = { ...db.servers[0], name: 'fixture-' + password };
  const exec = vi.fn(async (command: string) => {
    if (command.startsWith("docker 'network' 'create'")) {
      expect(store.listDockerJobs()[0]).toMatchObject({ status: 'running', canCancel: false });
    }
    return { code: 0, stdout: '', stderr: '' };
  });
  const transport = { connect: vi.fn(), exec, close: vi.fn() } as unknown as Transport;
  const connect = vi.fn(async () => ({ transport, credential: password }));
  const events: DockerJob[] = [];
  const manager = () => new DockerManagement(dir, connect, async () => undefined, () => undefined, undefined, store, (event) => events.push(event));
  try {
    const first = manager();
    const job = first.start(db, server, password, { kind: 'network-create', name: 'sample' }, '');
    await vi.waitFor(() => expect(first.busy()).toBe(false));
    const saved = store.listDockerJobs()[0];
    expect(saved).toMatchObject({ id: job.id, status: 'done', finished: expect.any(Number), canCancel: false });
    expect(saved.lines.at(-1)).toBe('操作完成');
    expect(saved.lineTimes).toHaveLength(saved.lines.length);
    expect(saved.lineTimes?.[0]).toBe(saved.started);
    expect(saved.lineTimes?.at(-1)).toBeLessThanOrEqual(saved.finished!);
    expect(JSON.stringify(saved)).not.toContain(password);
    expect(events.map(({ id, status, canCancel, serverId, refreshTabs }) => ({ id, status, canCancel, serverId, refreshTabs }))).toEqual([
      { id: job.id, status: 'running', canCancel: true, serverId: server.id, refreshTabs: ['networks'] },
      { id: job.id, status: 'running', canCancel: false, serverId: server.id, refreshTabs: ['networks'] },
      { id: job.id, status: 'done', canCancel: false, serverId: server.id, refreshTabs: ['networks'] },
    ]);
    expect(JSON.stringify(events)).not.toContain(password);
    store.saveDockerJob({ ...saved, id: 'interrupted', status: 'running', finished: undefined,
      lines: ['已经开始执行'], lineTimes: undefined });
    store.close();
    store = new Storage(dir, crypto);
    const restored = manager();
    expect(restored.busy()).toBe(false);
    expect(restored.listJobs()).toMatchObject([
      { id: 'interrupted', status: 'unknown', canCancel: false, lines: ['已经开始执行', expect.stringContaining('核实远端状态')],
        lineTimes: [null, expect.any(Number)] },
      { id: job.id, status: 'done', lineTimes: saved.lineTimes },
    ]);
    expect(store.listDockerJobs()[0].status).toBe('unknown');
    expect(connect).toHaveBeenCalledTimes(1);
  } finally {
    store.close();
    await rm(dir, { recursive: true, force: true });
  }
});

it('本地记录失败时拦截远端写入，并保留最近新增的任务记录', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'deploy-docker-history-limit-'));
  const store = new Storage(dir, crypto);
  try {
    const record: DockerJob = { id: '', server: 'fixture', status: 'done', title: '创建网络', started: 0, lines: [], canCancel: false };
    for (let index = 0; index < dockerJobLimit + 2; index++) {
      store.saveDockerJob({ ...record, id: String(index), started: -index });
    }
    const records = store.listDockerJobs();
    expect(records).toHaveLength(dockerJobLimit);
    expect(records[0].id).toBe(String(dockerJobLimit + 1));
    expect(records.at(-1)?.id).toBe('2');

    const db = seed();
    db.targets = [];
    const exec = vi.fn().mockResolvedValue({ code: 0, stdout: '', stderr: '' });
    const transport = { connect: vi.fn(), exec, close: vi.fn() } as unknown as Transport;
    const connect = vi.fn(async () => ({ transport }));
    const saveDockerJob = vi.fn().mockImplementation((job: DockerJob) => {
      if (!job.canCancel) throw new Error('fixture disk failure');
    });
    const manager = new DockerManagement(dir, connect, async () => undefined, () => undefined, undefined,
      { listDockerJobs: () => [], saveDockerJob });
    manager.start(db, db.servers[0], '', { kind: 'network-create', name: 'fixture' }, '');
    await vi.waitFor(() => expect(manager.busy()).toBe(false));
    expect(manager.listJobs()[0].status).toBe('failed');
    expect(manager.listJobs()[0].lines).toContain('无法写入本地容器任务记录，请检查数据目录。');
    expect(exec.mock.calls.some(([command]) => String(command).startsWith("docker 'network' 'create'"))).toBe(false);
    saveDockerJob.mockImplementation(() => { throw new Error('fixture disk failure'); });
    expect(() => manager.start(db, db.servers[0], '', { kind: 'network-create', name: 'fixture' }, '')).toThrow('无法写入本地容器任务记录');
    expect(connect).toHaveBeenCalledTimes(1);
  } finally {
    store.close();
    await rm(dir, { recursive: true, force: true });
  }
});
