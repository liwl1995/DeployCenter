import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { open, rename, rm } from 'node:fs/promises';
import { Transform } from 'node:stream';
import { finished, pipeline } from 'node:stream/promises';
import { stripVTControlCharacters } from 'node:util';
import { z } from 'zod';
import type { DockerVolumeTransfer } from '../src/docker-management';
import type { Transport } from './ssh';
import { dockerCommand, dockerExec } from './docker-command';
import { dockerFailureReason, dockerProgressLine } from './docker-output';
import { appendJobLine, type DockerRunningJob } from './docker-job-journal';
import { LogLineBuffer } from './log-redactor';
import { MemoryCredentials } from './native-capabilities';

export class DockerExit extends Error {}

const writeTimeout = 10 * 60_000;
const connectionFailure = '远端连接中断或命令超时';
function writeFailure(reason?: string) {
  return new DockerExit(reason ? 'Docker 操作失败：' + reason : 'Docker 返回失败，请刷新列表核实已执行的步骤及服务器权限');
}
export async function runWrite(transport: Transport, args: string[], input?: string) {
  const response = await transport.exec(dockerCommand(args), { input, timeout: writeTimeout, maxOutput: 4 * 1024 * 1024 });
  if (response.code < 0 || response.code === 255) throw new Error(connectionFailure);
  if (response.code) throw writeFailure(dockerFailureReason(response.stderr) || dockerFailureReason(response.stdout));
}

export async function runStreamingWrite(transport: Transport, args: string[], job: DockerRunningJob, credential: string) {
  const channel = await transport.channel(dockerCommand(args));
  const secrets = new MemoryCredentials({ active: credential });
  const reasons: (string | undefined)[] = [];
  let timedOut = false;
  let inputFailed = false;
  const append = (message: string) => {
    if (job.lines.at(-1) === message) return;
    // 保留任务开头和最近的进度，避免长任务把 IPC 快照撑得过大。
    if (job.lines.length >= 200) {
      job.lines.splice(2, 1);
      job.lineTimes?.splice(2, 1);
    }
    appendJobLine(job, message);
    job.report?.();
  };
  const readers = [channel.output, channel.error].map((stream, index) => {
    const buffer = new LogLineBuffer();
    let overflow = false;
    const consume = (chunk: string) => {
      for (const raw of chunk.split(/[\r\n]+/)) {
        const line = stripVTControlCharacters(raw).trim();
        if (!line) continue;
        reasons[index] = dockerFailureReason(line) || reasons[index];
        const progress = dockerProgressLine(secrets.redact(line));
        if (progress) append(progress);
      }
    };
    const onData = (data: Buffer) => {
      if (overflow) return;
      try {
        // 进度可能用回车刷新，逐行缓冲也能保护跨 SSH 分片的凭据。
        const chunk = data.includes(13) ? Buffer.from(data) : data;
        if (chunk !== data) {
          for (let i = 0; i < chunk.length; i++) if (chunk[i] === 13) chunk[i] = 10;
        }
        consume(buffer.write(chunk));
      } catch {
        overflow = true;
        append('部分远端输出超过单行限制，任务继续执行');
      }
    };
    stream.on('data', onData);
    const drained = finished(stream, { writable: false, cleanup: true });
    return {
      drained,
      flush: () => { if (!overflow) consume(buffer.end()); },
      close: () => stream.off('data', onData),
    };
  });
  const timer = setTimeout(() => { timedOut = true; channel.stop(); }, writeTimeout);
  const onInputError = () => { inputFailed = true; channel.stop(); };
  channel.input.on('error', onInputError);
  try {
    channel.input.end();
    const [result, ...drained] = await Promise.allSettled([channel.done, ...readers.map((reader) => reader.drained)]);
    for (const reader of readers) reader.flush();
    if (timedOut || inputFailed || result.status === 'rejected' || drained.some((entry) => entry.status === 'rejected') ||
        result.value < 0 || result.value === 255) throw new Error(connectionFailure);
    if (result.value) throw writeFailure(reasons[1] || reasons[0]);
  } finally {
    clearTimeout(timer);
    channel.input.off('error', onInputError);
    for (const reader of readers) reader.close();
    secrets.clear();
  }
}

export async function verifyLocalVolume(transport: Transport, name: string, label: string, value: string) {
  const { stdout } = await dockerExec(transport, ['volume', 'inspect', '--format', '{{json .}}', '--', name],
    { message: '无法复核数据卷属性' });
  const spec = z.object({ Name: z.string(), Driver: z.string(), Scope: z.string(),
    Labels: z.record(z.string(), z.string()).nullable(), Options: z.record(z.string(), z.string()).nullable() })
    .parse(JSON.parse(stdout));
  if (spec.Name !== name || spec.Driver !== 'local' || spec.Scope !== 'local' || Object.keys(spec.Options || {}).length ||
      spec.Labels?.[label] !== value) throw new DockerExit('仅支持普通本地数据卷，或数据卷的归属已变化。');
}

type TransferFile = { input: string } | { output: string };

export async function transfer(transport: Transport, args: string[], file: TransferFile, report?: (progress: DockerVolumeTransfer) => void,
  verify?: () => Promise<void>) {
  const output = 'output' in file ? file.output : undefined;
  const input = 'input' in file ? await open(file.input, 'r').catch(() => { throw new DockerExit('无法打开本机备份文件。'); }) : undefined;
  try {
    const info = await input?.stat();
    if (info && (!info.isFile() || !info.size)) throw new DockerExit('请选择非空的本机备份文件。');
    const total = info?.size;
    const sizeChanged = '本机备份文件大小在恢复过程中发生变化，请核实目标卷状态。';
    const kind = input ? 'restore' : 'backup';
    let bytes = 0;
    report?.({ kind, bytes, total });
    const channel = await transport.channel(dockerCommand(args));
    channel.error.resume();
    const abort = new AbortController();
    const temporary = output ? output + '.' + randomUUID() + '.partial' : undefined;
    let stalled = false;
    const timer = setTimeout(() => {
      stalled = true;
      abort.abort();
      channel.stop();
    }, 10 * 60_000);
    const meter = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        const next = bytes + chunk.length;
        if (total !== undefined && next > total) return callback(new Error(sizeChanged));
        bytes = next;
        if (report) {
          // 数据卷按无进展时间判定超时，持续传输时重新计时。
          timer.refresh();
          report({ kind, bytes, total });
        }
        callback(null, chunk);
      },
    });
    const options = { signal: abort.signal };
    let transferBytes: Promise<void> | undefined;
    try {
      if (temporary) {
        channel.input.end();
        transferBytes = pipeline(channel.output, meter, createWriteStream(temporary, { flags: 'wx' }), options);
      } else {
        channel.output.resume();
        transferBytes = pipeline(input!.createReadStream({ autoClose: false }), meter, channel.input, options);
      }
      const [code] = await Promise.all([channel.done, transferBytes.then(() => {
        if (input && bytes !== total) throw new Error(sizeChanged);
        report?.({ kind, bytes, total, awaitingConfirmation: true });
      })]);
      clearTimeout(timer);
      if (code) throw new Error(input ? '恢复没有完成，请核实数据卷状态。恢复要求目标卷为空。' : '远端导出没有完成。');
      await verify?.();
      if (temporary) await rename(temporary, output!);
    } catch (reason) {
      if (stalled && report) throw new Error(input
        ? '连续 10 分钟无传输进展或远端完成响应，恢复已中断，目标卷可能已部分写入。'
        : '连续 10 分钟无传输进展或远端完成响应，备份已中断。');
      throw reason;
    } finally {
      clearTimeout(timer);
      abort.abort();
      channel.stop();
      await transferBytes?.catch(() => {});
      if (temporary) await rm(temporary, { force: true });
    }
  } finally {
    await input?.close();
  }
}
