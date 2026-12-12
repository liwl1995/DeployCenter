import { useCallback, useEffect, useRef, useState } from 'react';
import { dockerJobLimit, type DockerJob } from './docker-management';
import type { DesktopAPI } from './platform';
import { dockerError } from './DockerDialogs';

/** 订阅任务快照。初次加载和低频兜底不会覆盖更新的推送。 */
export function useDockerJobs(api: DesktopAPI, onFinished: (job: DockerJob) => void) {
  const [jobs, setJobs] = useState<DockerJob[]>([]);
  const [error, setError] = useState<string>();
  const current = useRef<DockerJob[]>([]);
  const updates = useRef<Map<string, DockerJob> | undefined>(undefined);
  const finished = useRef(onFinished);
  finished.current = onFinished;
  const apply = useCallback((items: DockerJob[], event = false) => {
    const before = new Map(current.current.map((job) => [job.id, job]));
    const next = items.sort((left, right) => right.started - left.started).slice(0, dockerJobLimit);
    current.current = next;
    setJobs(next);
    setError('');
    for (const job of items) {
      const old = before.get(job.id);
      if (job.status !== 'running' && (old?.status === 'running' || (!old && event))) finished.current(job);
    }
  }, []);
  const recordStarted = useCallback((job: DockerJob) => {
    if (current.current.some(({ id }) => id === job.id)) return;
    updates.current?.set(job.id, job);
    apply([job, ...current.current], true);
  }, [apply]);

  useEffect(() => {
    let alive = true;
    const stop = api.onEvent((event) => {
      if (event.kind !== 'docker-job') return;
      updates.current?.set(event.job.id, event.job);
      apply([event.job, ...current.current.filter(({ id }) => id !== event.job.id)], true);
    });
    const sync = async () => {
      if (updates.current) return;
      const live = new Map<string, DockerJob>();
      updates.current = live;
      try {
        const items = await api.dockerJobs();
        if (alive) apply([...live.values(), ...items.filter(({ id }) => !live.has(id))]);
      } catch (reason) {
        if (alive) setError(dockerError(reason));
      } finally {
        if (updates.current === live) updates.current = undefined;
      }
    };
    void sync();
    const timer = setInterval(() => { void sync(); }, 45_000);
    window.addEventListener('focus', sync);
    return () => {
      alive = false;
      updates.current = undefined;
      stop();
      clearInterval(timer);
      window.removeEventListener('focus', sync);
    };
  }, [api, apply]);
  return { jobs, error, recordStarted };
}
