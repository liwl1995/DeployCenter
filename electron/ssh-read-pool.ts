import { createHmac, randomBytes } from 'node:crypto';
import type { Server } from '../src/model';
import { dockerLogServerKey } from '../src/docker-management';
import type { Transport } from './ssh';

export type ReadTransport = Pick<Transport, 'connect' | 'exec' | 'close'>;
export type ReadConnector = (server: Server, supplied: string, signal?: AbortSignal) =>
  Promise<{ transport: ReadTransport; credential?: string }>;

type Session = {
  server: Server;
  identity: string;
  context: string;
  transport: Transport;
  abort: AbortController;
  ready: Promise<void>;
  established: boolean;
  leases: number;
  channels: number;
  waiters: Set<() => boolean>;
  idle?: ReturnType<typeof setTimeout>;
};

function abortable<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    void work.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

// 直接将空位交给队首，避免新请求抢占或唤醒整条队列。
function releaseChannel(session: Session) {
  for (const grant of session.waiters) {
    session.waiters.delete(grant);
    if (grant()) return;
  }
  session.channels--;
}

function reserveChannel(session: Session, limit: number, signal: AbortSignal) {
  signal.throwIfAborted();
  if (session.channels < limit) {
    session.channels++;
    return Promise.resolve();
  }
  return new Promise<void>((resolve, reject) => {
    const abort = () => {
      session.waiters.delete(grant);
      reject(signal.reason);
    };
    const grant = () => {
      signal.removeEventListener('abort', abort);
      if (signal.aborted) { reject(signal.reason); return false; }
      resolve();
      return true;
    };
    session.waiters.add(grant);
    signal.addEventListener('abort', abort, { once: true });
  });
}

/** 只暴露只读调用方需要的接口，释放单个请求不关闭其他正在使用的 SSH 通道。 */
export class SshReadPool {
  private readonly salt = randomBytes(32);
  private readonly sessions = new Map<string, Session>();
  constructor(private readonly idleMs = 60_000, private readonly channelLimit = 4) {}

  acquire(server: Server, context: string, credential: string, factory: (signal: AbortSignal) => Transport,
    signal?: AbortSignal): ReadTransport {
    signal?.throwIfAborted();
    const identity = dockerLogServerKey(server);
    for (const [key, existing] of this.sessions)
      if (existing.identity === identity && existing.context !== context) this.disconnect(key, existing);
    const key = createHmac('sha256', this.salt).update(JSON.stringify([identity, context, credential])).digest('hex');
    let session = this.sessions.get(key);
    if (session?.established && session.transport.isConnected?.() === false) {
      this.disconnect(key, session);
      session = undefined;
    }
    if (!session) {
      // 限制后台保留的会话数，繁忙时直接使用本次请求独立的连接。
      if (this.sessions.size >= 8) {
        const idle = [...this.sessions].find(([, item]) => !item.leases && !item.channels);
        if (idle) this.disconnect(...idle);
        else return factory(signal ?? new AbortController().signal);
      }
      const abort = new AbortController();
      const transport = factory(abort.signal);
      const entry: Session = {
        server, identity, context, transport, abort, established: false, channels: 0, leases: 0, waiters: new Set(),
        ready: Promise.resolve().then(() => transport.connect()).then(() => { entry.established = true; })
          .catch((error) => { this.disconnect(key, entry); throw error; }),
      };
      void entry.ready.catch(() => {});
      this.sessions.set(key, entry);
      session = entry;
    }
    const current = session;
    clearTimeout(current.idle);
    current.leases++;
    const released = new AbortController();
    const request = AbortSignal.any([released.signal, current.abort.signal, ...(signal ? [signal] : [])]);
    const close = () => {
      if (released.signal.aborted) return;
      released.abort();
      current.leases--;
      signal?.removeEventListener('abort', close);
      if (!current.leases && !current.established) this.disconnect(key, current);
      else this.markIdle(key, current);
    };
    signal?.addEventListener('abort', close, { once: true });
    const connect = () => abortable(current.ready, request);
    return {
      connect,
      close,
      exec: async (command, options) => {
        const deadline = new AbortController();
        const ms = options?.timeout || 30000;
        const end = Date.now() + ms;
        const timer = setTimeout(() => deadline.abort(new Error('SSH 请求超时，请稍后重试')), ms);
        const execution = AbortSignal.any([request, deadline.signal, ...(options?.signal ? [options.signal] : [])]);
        let reserved = false;
        try {
          await abortable(current.ready, execution);
          await reserveChannel(current, this.channelLimit, execution);
          reserved = true;
          execution.throwIfAborted();
          const timeout = end - Date.now();
          if (timeout <= 0) throw new Error('SSH 排队超时，请稍后重试');
          const result = await abortable(current.transport.exec(command, { ...options, timeout, signal: execution }), execution);
          execution.throwIfAborted();
          return result;
        } catch (error) {
          if (current.transport.isConnected?.() === false) this.disconnect(key, current);
          throw error;
        } finally {
          clearTimeout(timer);
          if (reserved) releaseChannel(current);
          this.markIdle(key, current);
        }
      },
    };
  }

  reconcile(servers: Server[]) {
    const identities = new Set(servers.map(dockerLogServerKey));
    for (const [key, session] of this.sessions)
      if (!identities.has(session.identity)) this.disconnect(key, session);
  }
  invalidate(match: (server: Server, hostKey?: string) => boolean) {
    for (const [key, session] of this.sessions)
      if (match(session.server, session.transport.presentedHostKey?.())) this.disconnect(key, session);
  }
  private markIdle(key: string, session: Session) {
    if (session.leases || session.channels || this.sessions.get(key) !== session) return;
    clearTimeout(session.idle);
    session.idle = setTimeout(() => this.disconnect(key, session), this.idleMs);
    session.idle.unref();
  }
  private disconnect(key: string, session: Session) {
    if (this.sessions.get(key) !== session) return;
    this.sessions.delete(key);
    clearTimeout(session.idle);
    session.abort.abort();
    session.transport.close();
  }
}
