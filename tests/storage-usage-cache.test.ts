import { expect, it, vi } from 'vitest';
import { StorageUsageCache } from '../electron/storage-usage-cache';

it('合并同时发起的统计请求，重新进入时复用缓存，手动刷新才重新扫描', async () => {
  const scan = vi.fn().mockResolvedValueOnce(10).mockResolvedValueOnce(20);
  const cache = new StorageUsageCache<number>(scan);
  await expect(Promise.all([cache.read(), cache.read(true), cache.read()])).resolves.toEqual([10, 10, 10]);
  expect(scan).toHaveBeenCalledTimes(1);
  await expect(cache.read()).resolves.toBe(10);
  await expect(cache.read(true)).resolves.toBe(20);
  await expect(cache.read()).resolves.toBe(20);
  expect(scan).toHaveBeenCalledTimes(2);
});

it('清理时让正在扫描的旧结果失效，新请求只共用一次后续扫描', async () => {
  let finish!: (value: number) => void;
  const scan = vi.fn().mockImplementationOnce(() => new Promise<number>((resolve) => {
    finish = resolve;
  })).mockResolvedValueOnce(5);
  const cache = new StorageUsageCache<number>(scan);
  const previous = cache.read();
  cache.invalidate();
  const next = cache.read();
  const alsoNext = cache.read(true);
  finish(10);
  await expect(previous).resolves.toBe(10);
  await expect(Promise.all([next, alsoNext, cache.read()])).resolves.toEqual([5, 5, 5]);
  expect(scan).toHaveBeenCalledTimes(2);
});

it('扫描失败后保留上一份成功结果，后续允许重试', async () => {
  const scan = vi.fn().mockResolvedValueOnce(10).mockRejectedValueOnce(new Error('读取失败')).mockResolvedValueOnce(20);
  const cache = new StorageUsageCache<number>(scan);
  await cache.read();
  await expect(cache.read(true)).rejects.toThrow('读取失败');
  await expect(cache.read()).resolves.toBe(10);
  await expect(cache.read(true)).resolves.toBe(20);
});
it('页面统计请求在清理后只返回新的占用', async () => {
  let finish!: (bytes: number) => void;
  const scan = vi.fn().mockImplementationOnce(() => new Promise<number>((resolve) => { finish = resolve; }))
    .mockResolvedValueOnce(4);
  const cache = new StorageUsageCache<number>(scan);
  const pending = cache.latest();
  cache.invalidate();
  finish(20);
  expect(await pending).toBe(4);
  expect(await cache.latest()).toBe(4);
  expect(scan).toHaveBeenCalledTimes(2);
});
