import { useCallback, useEffect, useState } from 'react';
import type { ImageJob, ImageLogChunk } from './images';
import { LogAccumulator, type LogLine } from './log-model';
import type { DesktopAPI } from './platform';

export const imageErrorMessage = (error: unknown) =>
  (error instanceof Error ? error.message : String(error))
    .replace(/^Error invoking remote method '[^']+': (?:Error:\s*)?/, '');

export function useImageJobs(api: DesktopAPI) {
  const [jobs, setJobs] = useState<ImageJob[]>();
  const [directory, setDirectory] = useState<string>();
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const record = useCallback((job: ImageJob, started = false) => {
    setJobs((previous) => {
      // 启动响应可能晚于任务事件，保留已收到的进度和结果。
      if (started && previous?.some((item) => item.id === job.id)) return previous;
      return [job, ...(previous || []).filter((item) => item.id !== job.id)].sort((a, b) => b.started - a.started);
    });
  }, []);
  useEffect(() => {
    let active = true;
    const live = new Map<string, ImageJob>();
    setError('');
    const stop = api.onEvent((event) => {
      if (event.kind !== 'image-job') return;
      live.set(event.job.id, event.job);
      record(event.job);
    });
    void api.listImageJobs().then((response) => {
      if (!active) return;
      setDirectory(response.directory);
      setJobs([...live.values(), ...response.jobs.filter((job) => !live.has(job.id))]
        .sort((a, b) => b.started - a.started));
    }).catch((reason) => {
      if (active) setError(imageErrorMessage(reason));
    });
    return () => { active = false; stop(); };
  }, [api, attempt, record]);
  return { jobs, directory, error, record, reload: () => setAttempt((previous) => previous + 1) };
}

export type ImageJobHistory = ReturnType<typeof useImageJobs>;

export function useImageLogs(api: DesktopAPI, id: string) {
  const [entries, setEntries] = useState<LogLine[]>([]);
  const [error, setError] = useState('');
  useEffect(() => {
    const accumulator = new LogAccumulator();
    let loading = true,
      alive = true;
    let pending: ImageLogChunk[] = [];
    const append = (chunks: ImageLogChunk[]) => {
      for (const { text, offset, ...context } of chunks)
        accumulator.append(id, text, offset, context);
      setEntries([...accumulator.entries]);
    };
    const stop = api.onEvent((event) => {
      if (event.kind !== 'image-log' || event.id !== id) return;
      if (loading) pending.push(...event.chunks);
      else append(event.chunks);
    });
    void api
      .readImageLogs(id)
      .catch((error) => {
        if (alive) setError('读取日志失败：' + imageErrorMessage(error));
        return [];
      })
      .then((chunks) => {
        if (!alive) return;
        loading = false;
        append([...chunks, ...pending].sort((a, b) => a.offset - b.offset));
        pending = [];
      });
    return () => {
      alive = false;
      stop();
    };
  }, [api, id]);
  return { entries, error };
}

export function useImageTime(running: boolean) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(timer);
  }, [running]);
  return now;
}
