import type { DockerJob } from '../src/docker-management';
import { dockerJobLimit } from '../src/docker-management';
import { MemoryCredentials } from './native-capabilities';

export type DockerRunningJob = DockerJob & { abort: AbortController; cleanupReported?: boolean; report?: () => void };
export type DockerJobHistory = {
  listDockerJobs(): DockerJob[];
  saveDockerJob(job: DockerJob): void;
};

export class DockerJobRecordError extends Error {}

export function appendJobLine(job: DockerJob, text: string, time = Date.now()) {
  const times = job.lineTimes ??= job.lines.map(() => null);
  job.lines.push(text);
  times.push(time);
}

export class DockerJobJournal {
  private readonly jobs: DockerJob[];
  constructor(private readonly history?: DockerJobHistory, private readonly onJob?: (job: DockerJob) => void) {
    this.jobs = (history?.listDockerJobs() || []).map((job) => {
      if (job.status !== 'running') return job;
      const recovered: DockerJob = { ...this.jobSnapshot(job), status: 'unknown', canCancel: false };
      appendJobLine(recovered, '应用退出前未确认执行结果，请刷新列表并核实远端状态。');
      try { history?.saveDockerJob(recovered); }
      catch { appendJobLine(recovered, '本地任务记录暂时无法更新。'); }
      return recovered;
    });
  }
  private jobSnapshot({ id, server, serverId, refreshTabs, title, target, status, started, finished, lines, lineTimes, canCancel, volumeTransfer }: DockerJob): DockerJob {
    return { id, server, serverId, refreshTabs, title, target, status, started, finished, lines: [...lines], canCancel,
      ...(lineTimes && { lineTimes: [...lineTimes] }),
      ...(volumeTransfer && { volumeTransfer }) };
  }
  redactJob(job: DockerJob, credentials: Record<string, string>) {
    const record = this.jobSnapshot(job);
    const mask = new MemoryCredentials(credentials);
    try {
      record.server = mask.redact(record.server).slice(0, 256);
      record.title = mask.redact(record.title).slice(0, 512);
      if (record.target) record.target = mask.redact(record.target).slice(0, 512);
      record.lines = record.lines.map((line) => mask.redact(line).slice(0, 4096));
      return record;
    } finally {
      mask.clear();
    }
  }
  saveJob(job: DockerJob, credentials: Record<string, string>) {
    if (!this.history) return;
    try {
      this.history.saveDockerJob(this.redactJob(job, credentials));
    } catch {
      throw new DockerJobRecordError('无法写入本地容器任务记录，请检查数据目录。');
    }
  }
  emitJob(job: DockerJob, credentials: Record<string, string>) {
    try { this.onJob?.(this.redactJob(job, credentials)); }
    catch { /* 关闭窗口期间无法发送事件时，仍完成任务并保存结果。 */ }
  }
  get publishing() { return !!this.onJob; }
  list() { return this.jobs.map((job) => this.jobSnapshot(job)); }
  add(job: DockerRunningJob) {
    this.jobs.unshift(job);
    this.jobs.splice(dockerJobLimit);
  }
}
