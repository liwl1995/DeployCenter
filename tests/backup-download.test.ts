/** @vitest-environment node */
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import { expect, it, vi } from 'vitest';
import { downloadBackup } from '../electron/backup-download';
import type { Transport } from '../electron/ssh';

it('备份下载校验、内容变化和取消后的临时文件清理', async () => {
  const dir = await mkdtemp(path.resolve('.backup-download-test-'));
  try {
    const data = Buffer.from('备份内容');
    const hash = createHash('sha256').update(data).digest('hex');
    const fakeTransport = (body: Buffer) => ({
      connect: vi.fn(),
      exec: vi.fn().mockResolvedValue({ code: 0, stdout: data.length + ' 12 34 56\n' + hash + '  -', stderr: '' }),
      channel: vi.fn().mockResolvedValue({ input: new PassThrough(), output: Readable.from([body]),
        error: new PassThrough(), stop: vi.fn(), done: Promise.resolve(0) }),
    } as unknown as Transport);
    const output = path.join(dir, 'verified.jar');
    const choose = vi.fn().mockResolvedValue(output);
    const remote = '/fixture/backups/app.jar';
    const progress = vi.fn();
    await expect(downloadBackup(fakeTransport(data), remote, { hash }, choose, new AbortController().signal, progress)).resolves.toBe(true);
    expect(await readFile(output)).toEqual(data);
    expect(choose).toHaveBeenCalledWith(data.length, hash);
    expect(progress).toHaveBeenCalledWith(data.length, data.length);
    await expect(downloadBackup(fakeTransport(Buffer.alloc(data.length)), remote, { hash }, choose,
      new AbortController().signal, progress)).rejects.toThrow('SHA-256');
    expect(await readFile(output)).toEqual(data);
    const cancel = new AbortController();
    await expect(downloadBackup(fakeTransport(data), remote, { hash }, choose, cancel.signal, () => cancel.abort()))
      .rejects.toThrow();
    expect(await readdir(dir)).toEqual(['verified.jar']);
  } finally {
    const base = path.resolve('.');
    if (path.dirname(dir) !== base || !path.basename(dir).startsWith('.backup-download-test-')) throw new Error('测试路径越界');
    await rm(dir, { recursive: true, force: true });
  }
});
