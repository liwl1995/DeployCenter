import { randomUUID } from 'node:crypto';
import { open, rename, rm } from 'node:fs/promises';
import path from 'node:path';

export async function saveLogFile(
  file: string,
  write: (output: Awaited<ReturnType<typeof open>>) => Promise<void>,
  signal?: AbortSignal,
) {
  const pending = path.join(path.dirname(file), '.yotoo-log-' + randomUUID() + '.part');
  const output = await open(pending, 'wx');
  try {
    try {
      await write(output);
    } finally {
      await output.close();
    }
    signal?.throwIfAborted();
    await rename(pending, file);
  } finally {
    await rm(pending, { force: true }).catch(() => {});
  }
}

export async function exportDockerLoadedLogs(
  name: unknown,
  content: unknown,
  chooseFile: (name: string) => Promise<string | undefined>,
): Promise<boolean> {
  if (typeof content !== 'string' || !content) throw new Error('当前没有可导出的容器日志。');
  const limit = 8 * 1024 * 1024;
  if (content.length > limit || Buffer.byteLength(content) > limit) throw new Error('已加载的容器日志超过 8 MB，请缩短时间范围后重试。');
  const suffix = typeof name === 'string' ? name.slice(0, 80).replace(/[^a-zA-Z0-9_.-]/g, '_').replace(/\.+$/, '') : '';
  const file = await chooseFile(`容器日志${suffix ? '-' + suffix : ''}.log`);
  if (!file) return false;
  await saveLogFile(file, (output) => output.writeFile(content, 'utf8'));
  return true;
}
