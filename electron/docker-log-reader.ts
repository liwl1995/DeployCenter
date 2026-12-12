import { createHash } from 'node:crypto';
import type { Server } from '../src/model';
import { dockerLogLineLimit, dockerLogServerKey, type DockerLogRead, type DockerReadResult } from '../src/docker-management';
import { DockerConnectionError, dockerExec } from './docker-command';
import { SshOutputLimitError, type Transport } from './ssh';

export type DockerConnector = (server: Server, credential: string, signal?: AbortSignal) => Promise<{ transport: Transport; credential?: string }>;
type LogConnection = {
  viewId: string;
  containerId: string;
  serverKey: string;
  identity: string;
  abort: AbortController;
  ready: ReturnType<DockerConnector>;
  transport?: Transport;
  established?: boolean;
  idle?: ReturnType<typeof setTimeout>;
  reads: number;
};

export class DockerLogReader {
  private logConnection?: LogConnection;
  constructor(private readonly connect: DockerConnector,
    private readonly logIdentity: (server: Server, supplied: string) => string) {}

  closeLogConnection(viewId?: string) {
    const connection = this.logConnection;
    if (!connection || (viewId && connection.viewId !== viewId)) return;
    this.logConnection = undefined;
    clearTimeout(connection.idle);
    connection.abort.abort();
    connection.transport?.close();
  }

  reconcileLogConnection(servers: Server[]) {
    const connection = this.logConnection;
    if (connection && !servers.some((server) => dockerLogServerKey(server) === connection.serverKey)) this.closeLogConnection();
  }

  async readText(session: Awaited<ReturnType<DockerConnector>>, request: DockerLogRead): Promise<DockerReadResult> {
    const args = ['container', 'logs', '--timestamps'];
    // Docker 的 --tail 可能先取容器最新日志，再按时间过滤，导致较早时段漏读。
    if (request.range) args.push('--since', request.range.from, '--until', request.range.to);
    else args.push('--tail', String(dockerLogLineLimit));
    if (request.since) args.push('--since', request.since);
    // 远端合并 Docker 的两个输出流，保留同一时间戳和无时间戳行的原始顺序。
    let stdout: string;
    try {
      ({ stdout } = await dockerExec(session.transport, [...args, '--', request.id],
        { message: '无法读取容器日志，请检查容器状态和日志驱动', mergeStderr: true }));
    } catch (reason) {
      if (reason instanceof SshOutputLimitError) throw new Error('容器日志超过读取上限，请缩短时间范围后重试。');
      throw reason;
    }
    let limited = false;
    if (request.range) {
      let boundary = stdout.endsWith('\n') ? stdout.length - 1 : stdout.length;
      for (let line = 0; line < dockerLogLineLimit && boundary >= 0; line++) {
        boundary = boundary > 0 ? stdout.lastIndexOf('\n', boundary - 1) : -1;
      }
      limited = boundary >= 0;
      stdout = stdout.slice(boundary + 1);
    }
    const text = session.credential ? stdout.split(session.credential).join('••••••') : stdout;
    return { kind: 'text', text, ...(limited && { limited }) };
  }

  async readWithConnection(server: Server, supplied: string, request: DockerLogRead & { viewId: string }, retry = true): Promise<DockerReadResult> {
    const serverKey = dockerLogServerKey(server);
    const identity = createHash('sha256').update(JSON.stringify([this.logIdentity(server, supplied), supplied])).digest('hex');
    let connection = this.logConnection;
    if (!connection || connection.viewId !== request.viewId || connection.containerId !== request.id || connection.identity !== identity ||
      connection.serverKey !== serverKey || (connection.established && connection.transport?.isConnected?.() === false)) {
      this.closeLogConnection();
      const abort = new AbortController();
      const next: LogConnection = {
        serverKey, viewId: request.viewId, containerId: request.id, identity, abort, reads: 0,
        ready: Promise.resolve().then(async () => {
          abort.signal.throwIfAborted();
          const session = await this.connect(server, supplied, abort.signal);
          if (abort.signal.aborted) {
            session.transport.close();
            abort.signal.throwIfAborted();
          }
          next.transport = session.transport;
          await session.transport.connect();
          abort.signal.throwIfAborted();
          next.established = true;
          return session;
        }),
      };
      this.logConnection = connection = next;
    }
    clearTimeout(connection.idle);
    connection.reads++;
    let ready = false;
    try {
      const session = await connection.ready;
      connection.abort.signal.throwIfAborted();
      ready = true;
      const result = await this.readText(session, request);
      connection.abort.signal.throwIfAborted();
      return result;
    } catch (error) {
      if (this.logConnection !== connection) throw error;
      const interrupted = error instanceof DockerConnectionError || connection.transport?.isConnected?.() === false;
      if (!ready || interrupted) this.closeLogConnection();
      if (retry && ready && interrupted) return this.readWithConnection(server, supplied, request, false);
      throw error;
    } finally {
      connection.reads--;
      if (this.logConnection === connection && !connection.reads) {
        connection.idle = setTimeout(() => { if (this.logConnection === connection) this.closeLogConnection(); }, 30_000);
        connection.idle.unref();
      }
    }
  }
}
