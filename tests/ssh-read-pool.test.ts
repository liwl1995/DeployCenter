// @vitest-environment node
import { expect, it, vi } from 'vitest';
import { SshReadPool } from '../electron/ssh-read-pool';
import type { Transport } from '../electron/ssh';
import type { Server } from '../src/model';

const server: Server = {
  id: 'fixture', name: '测试服务器', host: '127.0.0.1', port: 22, user: 'test', auth: 'password',
  alias: '', keyPath: '', note: '', credentialMode: 'ask',
};

it('相同身份共用握手，租约之间独立释放，更新身份时关闭旧连接', async () => {
  const pool = new SshReadPool();
  const close = vi.fn();
  const connect = vi.fn(async () => {});
  const factory = vi.fn(() => ({ connect, close, isConnected: () => true,
    exec: vi.fn(async () => ({ stdout: 'read', stderr: '', code: 0 })) }) as unknown as Transport);
  try {
    const first = pool.acquire(server, 'pin', 'credential', factory);
    const second = pool.acquire(server, 'pin', 'credential', factory);
    await Promise.all([first.connect(), second.connect()]);
    expect(connect).toHaveBeenCalledTimes(1);
    first.close();
    await expect(second.exec('read')).resolves.toMatchObject({ code: 0 });
    expect(close).not.toHaveBeenCalled();
    const changed = pool.acquire({ ...server, port: 2222 }, 'pin', 'credential', factory);
    const separate = pool.acquire(server, 'pin', 'different credential', factory);
    await Promise.all([changed.connect(), separate.connect()]);
    expect(connect).toHaveBeenCalledTimes(3);
    const rotated = pool.acquire(server, 'new pin', 'credential', factory);
    await rotated.connect();
    expect(close).toHaveBeenCalledTimes(2);
    await expect(second.exec('read')).rejects.toThrow();
    pool.reconcile([{ ...server, port: 2222 }]);
    expect(close).toHaveBeenCalledTimes(3);
    await expect(rotated.exec('read')).rejects.toThrow();
    changed.close();
    separate.close();
  } finally { pool.invalidate(() => true); }
});

it('限制独立查询通道，取消排队请求不触碰已在运行的通道，空闲后关闭', async () => {
  vi.useFakeTimers();
  const pool = new SshReadPool(60_000, 1);
  let finish!: (result: Awaited<ReturnType<Transport['exec']>>) => void;
  const exec = vi.fn(() => new Promise<Awaited<ReturnType<Transport['exec']>>>((resolve) => { finish = resolve; }));
  const close = vi.fn();
  const factory = () => ({ connect: async () => {}, exec, close }) as unknown as Transport;
  try {
    const abort = new AbortController();
    const first = pool.acquire(server, 'pin', '', factory);
    const second = pool.acquire(server, 'pin', '', factory, abort.signal);
    await first.connect();
    const active = first.exec('first');
    const waiting = second.exec('waiting');
    await vi.advanceTimersByTimeAsync(0);
    expect(exec).toHaveBeenCalledTimes(1);
    abort.abort();
    await expect(waiting).rejects.toThrow();
    expect(close).not.toHaveBeenCalled();
    finish({ stdout: '', stderr: '', code: 0 });
    await active;
    first.close();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(close).toHaveBeenCalledTimes(1);
    expect(exec).toHaveBeenCalledTimes(1);
  } finally { pool.invalidate(() => true); vi.useRealTimers(); }
});
