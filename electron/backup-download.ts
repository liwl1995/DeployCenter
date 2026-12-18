import path from 'node:path';
import { createHash } from 'node:crypto';
import { statfs } from 'node:fs/promises';
import { shellQuote as q } from '../src/model';
import type { Transport } from './ssh';
import { plainPath } from './managed-path';
import { saveLogFile } from './log-export';

export async function downloadBackup(transport: Transport, source: string, expected: { size?: number; hash?: string },
  choose: (size: number, hash: string) => Promise<string | undefined>, signal: AbortSignal, progress: (bytes: number, total: number) => void) {
  if (!source.startsWith('/') || path.posix.dirname(source) === '/' || /[\r\n\0]/.test(source))
    throw new Error('备份路径无效');
  const base = q(path.posix.dirname(source));
  const file = q('./' + path.posix.basename(source));
  const check = `set -eu; cd -P -- ${base}; [ "$(pwd -P)" = ${base} ]; [ ! -L ${file} ] && [ -f ${file} ]; exec 3< ${file}; [ -f /proc/self/fd/3 ]; `;
  const inspect = async () => {
    const result = await transport.exec(check + `stat -Lc '%s %Y %d %i' /proc/self/fd/3; if command -v sha256sum >/dev/null 2>&1; then sha256sum <&3; elif command -v shasum >/dev/null 2>&1; then shasum -a 256 <&3; else openssl dgst -sha256 <&3; fi`,
      { signal, timeout: 120000, maxOutput: 4096 });
    const [metadata, checksum] = result.stdout.trim().split(/\r?\n/);
    const size = Number(metadata?.split(' ')[0]);
    const hash = checksum?.match(/\b[a-f\d]{64}\b/i)?.[0].toLowerCase();
    if (result.code || !Number.isSafeInteger(size) || size <= 0 || !hash)
      throw new Error('无法确认远程备份的文件类型、大小或 SHA-256');
    return { size, hash, metadata };
  };
  await transport.connect();
  const before = await inspect();
  if ((expected.size && before.size !== expected.size) || (expected.hash && before.hash !== expected.hash.toLowerCase()))
    throw new Error('远程备份与历史记录不一致');
  const destination = await choose(before.size, before.hash);
  if (!destination || signal.aborted) return false;
  const target = plainPath(destination);
  const disk = await statfs(path.dirname(target), { bigint: true });
  if (disk.bsize * disk.bavail < BigInt(before.size)) throw new Error('保存位置的可用空间不足');
  await saveLogFile(target, async (output) => {
    const channel = await transport.channel(check + `[ "$(stat -Lc '%s %Y %d %i' /proc/self/fd/3)" = ${q(before.metadata)} ]; cat <&3`);
    const done = channel.done.catch(() => -1);
    const stop = () => channel.stop();
    let received = 0;
    let lastUpdate = 0;
    let idle = setTimeout(stop, 60000);
    const hash = createHash('sha256');
    signal.addEventListener('abort', stop, { once: true });
    channel.error.resume();
    try {
      signal.throwIfAborted();
      channel.input.end();
      for await (const chunk of channel.output) {
        clearTimeout(idle);
        idle = setTimeout(stop, 60000);
        signal.throwIfAborted();
        received += chunk.length;
        if (received > before.size) throw new Error('下载时备份大小发生变化');
        hash.update(chunk);
        await output.writeFile(chunk);
        if (Date.now() - lastUpdate >= 100 || received === before.size) {
          lastUpdate = Date.now();
          progress(received, before.size);
        }
      }
      if (await done || received !== before.size || hash.digest('hex') !== before.hash)
        throw new Error('下载未通过大小或 SHA-256 校验');
      const after = await inspect();
      if (after.metadata !== before.metadata || after.hash !== before.hash)
        throw new Error('远程备份在下载期间发生变化');
      await output.sync();
    } finally {
      signal.removeEventListener('abort', stop);
      clearTimeout(idle);
      channel.stop();
    }
  }, signal);
  return true;
}
