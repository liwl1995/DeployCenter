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
  waiters: Set<() => void>;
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
        const execution = options?.signal ? AbortSignal.any([request, options.signal]) : request;
        await abortable(current.ready, execution);
        while (current.channels >= this.channelLimit) {
          let wake!: () => void;
          const available = new Promise<void>((resolve) => { wake = resolve; });
          current.waiters.add(wake);
          try { await abortable(available, execution); }
          finally { current.waiters.delete(wake); }
        }
        execution.throwIfAborted();
        current.channels++;
        try {
          const result = await current.transport.exec(command, { ...options, signal: execution });
          execution.throwIfAborted();
          return result;
        } catch (error) {
          if (current.transport.isConnected?.() === false) this.disconnect(key, current);
          throw error;
        } finally {
          current.channels--;
          for (const notify of current.waiters) notify();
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
