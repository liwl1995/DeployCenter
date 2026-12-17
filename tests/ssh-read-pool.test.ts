// @vitest-environment node
import { expect, it, vi } from 'vitest';
import { SshReadPool } from '../electron/ssh-read-pool';
import { createTransport, memoryChannel, sshFailure, type Transport } from '../electron/ssh';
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

it('变更信任关闭旧握手和未验证连接，只保留呈现新指纹的握手', async () => {
  const pool = new SshReadPool();
  let finish!: () => void;
  const handshake = new Promise<void>((resolve) => { finish = resolve; });
  const factory = (key?: string) => () => ({
    connect: () => handshake, close: vi.fn(), presentedHostKey: () => key,
  }) as unknown as Transport;
  const previous = pool.acquire(server, '', 'fixture-old', factory('old-host-key'));
  const unverified = pool.acquire(server, '', 'fixture-waiting', factory());
  const approved = pool.acquire(server, '', 'fixture-approved', factory('new-host-key'));
  try {
    const oldReady = expect(previous.connect()).rejects.toThrow();
    const waiting = expect(unverified.connect()).rejects.toThrow();
    const newReady = approved.connect();
    pool.invalidate((entry, key) => entry.id === server.id && key !== 'new-host-key');
    finish();
    await Promise.all([oldReady, waiting, newReady]);
  } finally { pool.invalidate(() => true); }
});
it('排队共享截止时间，超时移除后按顺序交接通道', async () => {
  vi.useFakeTimers();
  const pool = new SshReadPool(60000, 1);
  const calls: string[] = [];
  let finish!: () => void;
  const lease = pool.acquire(server, 'pin', '', () => ({
    connect: async () => {}, close() {},
    exec: async (command: string) => {
      calls.push(command);
      if (command === 'first') await new Promise<void>((resolve) => { finish = resolve; });
      return { code: 0, stdout: '', stderr: '' };
    },
  }) as Transport);
  try {
    const first = lease.exec('first');
    const expired = expect(lease.exec('late', { timeout: 20 })).rejects.toThrow('超时');
    const next = [lease.exec('second'), lease.exec('third')];
    await vi.advanceTimersByTimeAsync(25);
    await expired;
    expect(calls).toEqual(['first']);
    finish();
    await Promise.all([first, ...next]);
    expect(calls).toEqual(['first', 'second', 'third']);
  } finally { lease.close(); pool.invalidate(() => true); vi.useRealTimers(); }
});
it('建立超时只关闭迟到的 SSH 通道，不泄露底层错误中的凭据', async () => {
  vi.useFakeTimers();
  const t = createTransport(server, { pins: {}, trust: async () => false });
  let opened!: (ch: ReturnType<typeof memoryChannel>) => void;
  const ch = memoryChannel();
  const stop = vi.spyOn(ch, 'stop');
  vi.spyOn(t, 'channel').mockImplementation(() => new Promise((resolve) => { opened = resolve; }));
  try {
    const done = expect(t.exec('test', { timeout: 5 })).rejects.toThrow('通道建立超时');
    await vi.advanceTimersByTimeAsync(6);
    await done;
    opened(ch);
    await vi.advanceTimersByTimeAsync(0);
    expect(stop).toHaveBeenCalledOnce();
    expect(sshFailure('Permission denied secret').message).not.toContain('secret');
    expect(sshFailure('ENOTFOUND').message).toContain('解析');
  } finally { t.close(); vi.useRealTimers(); }
});
