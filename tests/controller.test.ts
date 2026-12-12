// @vitest-environment node
import { describe, it, expect, afterEach, vi } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Storage } from '../electron/storage';
import { Controller } from '../electron/controller';
import { seed } from '../src/model';
import { BlobWriter, ZipWriter, TextReader } from '@zip.js/zip.js';
import type { ControlMessage, WorkerMessage } from '../electron/contracts';
const created: { store: Storage; dir: string }[] = [];
async function fixture() {
  const base = path.resolve('.test-data');
  await fs.mkdir(base, { recursive: true });
  const dir = await fs.mkdtemp(path.join(base, 'controller-'));
  const store = new Storage(dir, {
    encrypt: async (s) => Buffer.from(s),
    decrypt: async (b) => b.toString(),
  });
  const db = seed();
  db.history = [];
  db.taskHistory = {};
  store.saveConfig(db);
  created.push({ store, dir });
  return store;
}
afterEach(async () => {
  for (const { store, dir } of created.splice(0)) {
    store.close();
    if (!path.resolve(dir).startsWith(path.resolve('.test-data') + path.sep))
      throw new Error('测试目录越界');
    await fs.rm(dir, { recursive: true, force: true });
  }
});
describe('主进程任务确认与持久化边界', () => {
  it('未知服务、其他服务目标、重复目标均在 worker 启动前拒绝', async () => {
    const storage = await fixture();
    let workers = 0;
    const c = new Controller(
      storage,
      () => {
        workers++;
        return { send() {}, close() {} };
      },
      () => {},
    );
    const request = {
      serviceId: 'missing',
      targetIds: ['t19'],
      build: 'existing',
      overrides: {},
      failurePolicy: 'stop',
    };
    await expect(c.prepare(request)).rejects.toThrow('服务');
    await expect(c.prepare({ ...request, serviceId: 'crm', targetIds: ['t72'] })).rejects.toThrow(
      '不属于',
    );
    await expect(
      c.prepare({ ...request, serviceId: 'crm', targetIds: ['t19', 't19'] }),
    ).rejects.toThrow();
    expect(workers).toBe(0);
  });
  it('确认 token 缺失或过期不能启动任务', async () => {
    const storage = await fixture();
    const c = new Controller(
      storage,
      () => {
        throw new Error('不应创建 worker');
      },
      () => {},
    );
    await expect(
      c.start('not-issued', {}, { productionWord: '', allowWeak: true, protectCurrent: true }),
    ).rejects.toThrow('确认已过期');
  });
  it('正式与弱校验确认由主进程拦截；状态先存储，再发事件，崩溃不自动继续', async () => {
    const storage = await fixture(),
      db = storage.database(),
      dir = created.at(-1)!.dir;
    db.services[0].root = dir;
    db.services[0].jarDir = '.';
    db.services[0].jarName = 'fixture.jar';
    db.targets[0].production = true;
    db.targets[0].hashPolicy = 'size-confirm';
    storage.saveConfig(db);
    const zip = new ZipWriter(new BlobWriter(), { useWebWorkers: false });
    await zip.add('META-INF/MANIFEST.MF', new TextReader('Manifest-Version: 1.0\r\n'));
    await fs.writeFile(
      path.join(dir, 'fixture.jar'),
      Buffer.from(await (await zip.close()).arrayBuffer()),
    );
    let callback: (m: WorkerMessage) => void = () => {},
      exit = () => {},
      workers = 0;
    const calls: ControlMessage[] = [];
    const c = new Controller(
      storage,
      (onMessage, onExit) => {
        workers++;
        callback = onMessage;
        exit = onExit;
        return { send: (m) => calls.push(m), close() {} };
      },
      (event) => {
        if (event.kind === 'task')
          expect(storage.task(event.task.id)?.status).toBe(event.task.status);
      },
    );
    const prepared = await c.prepare({
      serviceId: 'crm',
      targetIds: ['t19'],
      build: 'existing',
      ...(process.platform === 'win32' ? {} : { jarPath: path.join(dir, 'fixture.jar') }),
      overrides: {},
      failurePolicy: 'stop',
    });
    await expect(
      c.start(prepared.token, {}, { productionWord: '', allowWeak: true, protectCurrent: true }),
    ).rejects.toThrow('环境名称');
    await expect(
      c.start(
        prepared.token,
        {},
        {
          productionWord: '',
          productionNames: { t19: db.targets[0].name },
          allowWeak: false,
          protectCurrent: true,
        },
      ),
    ).rejects.toThrow('弱校验');
    expect(workers).toBe(0);
    const started = await c.start(
      prepared.token,
      {},
      {
        productionWord: '',
        productionNames: { t19: db.targets[0].name },
        allowWeak: true,
        protectCurrent: true,
      },
    );
    expect(c.active()).toBe(true);
    expect(calls[0].kind).toBe('begin');
    started.targets[0].status = 'running';
    callback({ kind: 'snapshot', task: started });
    exit();
    expect(c.active()).toBe(false);
    expect(storage.task(started.id)?.status).toBe('interrupted');
    expect(storage.task(started.id)?.targets[0].status).toBe('unknown');
  });
  it('保存信任失败时保留待确认请求和旧指纹，仍可拒绝', async () => {
    const storage = await fixture();
    storage.trust('fixture:22', { key: 'old', fingerprint: 'old' });
    const c = new Controller(
      storage,
      () => ({ send() {}, close() {} }),
      () => {},
    );
    const pending = c.trust.request(
      {
        id: 'write-failed',
        endpoint: 'fixture:22',
        server: 'fixture',
        fingerprint: 'new',
        changed: true,
      },
      'new',
    );
    const save = vi.spyOn(storage, 'trust').mockImplementation(() => {
      throw new Error('写入失败');
    });
    expect(() => c.trust.answer('write-failed', true, 'TRUST')).toThrow('写入失败');
    expect(c.trust.current()?.id).toBe('write-failed');
    expect(storage.pins()['fixture:22'].key).toBe('old');
    save.mockRestore();
    c.trust.answer('write-failed', false);
    expect(await pending).toBe(false);
  });
  it('首次确认才保存指纹，变更指纹必须准确输入 TRUST，拒绝保留原记录', async () => {
    const storage = await fixture();
    const c = new Controller(
      storage,
      () => ({ send() {}, close() {} }),
      () => {},
    );
    const request = {
      id: 'one',
      server: 'test',
      endpoint: '127.0.0.1:10022',
      fingerprint: 'SHA256:test',
      changed: false,
    };
    const pending = c.trust.request(request, 'fixture-key');
    expect(storage.pins()).toEqual({});
    c.trust.answer('one', true);
    expect(await pending).toBe(true);
    expect(storage.pins()[request.endpoint].key).toBe('fixture-key');
    const changed = c.trust.request({ ...request, id: 'two', changed: true }, 'different-key');
    for (const word of ['', 'trust', ' TRUST', 'TRUST '])
      expect(() => c.trust.answer('two', true, word)).toThrow('输入 TRUST');
    c.trust.answer('two', false);
    expect(await changed).toBe(false);
    expect(storage.pins()[request.endpoint].key).toBe('fixture-key');
    const confirmed = c.trust.request({ ...request, id: 'three', changed: true }, 'new-key');
    c.trust.answer('three', true, 'TRUST');
    expect(await confirmed).toBe(true);
    expect(storage.pins()[request.endpoint].key).toBe('new-key');
  });

  it('只读握手取消或指纹已被其他连接更新时，不接受过期的信任确认', async () => {
    const storage = await fixture();
    const events = vi.fn();
    const c = new Controller(storage, () => ({ send() {}, close() {} }), events);
    const request = { id: 'old-approval', endpoint: '127.0.0.1:10022', server: 'fixture', fingerprint: 'SHA256:old', changed: false };
    const old = c.trust.request(request, 'old-key', { verifyCurrentPin: true });
    storage.trust(request.endpoint, { key: 'new-key', fingerprint: 'SHA256:new' });
    c.trust.answer(request.id, true);
    expect(await old).toBe(false);
    expect(storage.pins()[request.endpoint].key).toBe('new-key');
    const abort = new AbortController();
    const cancelled = c.trust.request({ ...request, id: 'cancelled' }, 'old-key', { signal: abort.signal, verifyCurrentPin: true });
    abort.abort();
    expect(await cancelled).toBe(false);
    expect(c.trust.current()).toBeUndefined();
    expect(events).toHaveBeenCalledWith({ kind: 'trust-closed', id: 'cancelled' });
  });
});
