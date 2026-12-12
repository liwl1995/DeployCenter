// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';
import { Server, utils } from 'ssh2';
import { createHash } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { createTransport } from '../electron/ssh';
import { SshReadPool } from '../electron/ssh-read-pool';
import { seed } from '../src/model';
import fs from 'node:fs/promises';
import path from 'node:path';
const { private: hostKey } = utils.generateKeyPairSync('ed25519');
async function fixture(
  run: (port: number, uploaded: Map<string, Buffer>, counts: { auth: number; held: number; closed: number }) => Promise<void>,
) {
  const uploaded = new Map<string, Buffer>(),
    counts = { auth: 0, held: 0, closed: 0 };
  const server = new Server({ hostKeys: [hostKey] }, (client) => {
    client.on('error', () => {});
    client.on('authentication', (ctx) => {
      counts.auth++;
      if (ctx.method === 'password' && ctx.password === 'fixture-only') ctx.accept();
      else ctx.reject();
    });
    client.on('ready', () =>
      client.on('session', (accept) => {
        const session = accept();
        session.on('exec', (accept, _reject, info) => {
          const stream = accept();
          stream.on('error', () => {});
          if (info.command === 'fixture held read') {
            counts.held++;
            session.on('close', () => { counts.closed++; });
            return;
          }
          stream.write(info.command === 'fixture exit 7' ? 'failure' : 'loopback SSH output');
          stream.exit(info.command === 'fixture exit 7' ? 7 : 0);
          stream.end();
        });
        session.on('sftp', (accept) => {
          const sftp = accept(),
            handles = new Map<string, string>();
          sftp.on('OPEN', (id, file) => {
            const handle = Buffer.from(String(id));
            handles.set(handle.toString(), file);
            uploaded.set(file, Buffer.alloc(0));
            sftp.handle(id, handle);
          });
          sftp.on('WRITE', (id, handle, offset, data) => {
            const name = handles.get(handle.toString())!,
              previous = uploaded.get(name)!;
            const out = Buffer.alloc(Math.max(previous.length, offset + data.length));
            previous.copy(out);
            data.copy(out, offset);
            uploaded.set(name, out);
            sftp.status(id, 0);
          });
          sftp.on('CLOSE', (id, handle) => {
            handles.delete(handle.toString());
            sftp.status(id, 0);
          });
        });
      }),
    );
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  try {
    await run((server.address() as AddressInfo).port, uploaded, counts);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}
function config(port: number) {
  return {
    ...seed().servers[0],
    auth: 'password' as const,
    host: '127.0.0.1',
    port,
    user: 'fixture',
  };
}
describe('回环地址上的临时 SSH2 测试服务器（真实 SSH/SFTP 协议）', () => {
  it('首次指纹确认后密码认证、命令退出码及 SFTP 上传进度', async () =>
    fixture(async (port, files) => {
      const t = createTransport(config(port), {
        credential: 'fixture-only',
        pins: {},
        trust: async (request) => request.fingerprint.startsWith('SHA256:'),
      });
      const base = path.resolve('.test-data');
      await fs.mkdir(base, { recursive: true });
      const file = path.join(base, 'ssh-upload-' + Date.now() + '.jar');
      await fs.writeFile(file, Buffer.alloc(200000, 65));
      try {
        await t.connect();
        expect((await t.exec('fixture output')).stdout).toBe('loopback SSH output');
        expect((await t.exec('fixture exit 7')).code).toBe(7);
        let bytes = 0;
        await t.upload(file, "/tmp/中文 space'file.uploading", (n) => (bytes = n));
        expect(bytes).toBe(200000);
        expect(files.get("/tmp/中文 space'file.uploading")?.length).toBe(200000);
      } finally {
        t.close();
        await fs.unlink(file);
      }
    }));
  it('拒绝首次主机指纹时不发送认证信息', async () =>
    fixture(async (port, _files, counts) => {
      const t = createTransport(config(port), {
        credential: 'fixture-only',
        pins: {},
        trust: async () => false,
      });
      try {
        await expect(t.connect()).rejects.toThrow();
        expect(counts.auth).toBe(0);
      } finally {
        t.close();
      }
    }));
  it('指纹变化等待确认，拒绝时不发送认证信息', async () =>
    fixture(async (port, _files, counts) => {
      let prompts = 0;
      const t = createTransport(config(port), {
        credential: 'fixture-only',
        pins: { ['127.0.0.1:' + port]: { key: 'wrong-host-key', fingerprint: 'wrong' } },
        trust: async () => {
          prompts++;
          return false;
        },
      });
      try {
        await expect(t.connect()).rejects.toThrow();
        expect(prompts).toBe(1);
        expect(counts.auth).toBe(0);
      } finally {
        t.close();
      }
    }));
  it('变更指纹握手暂停直到明确接受，之后才认证并更新本次连接的指纹', async () =>
    fixture(async (port, _files, counts) => {
      let answer!: (yes: boolean) => void;
      let prompted!: () => void;
      const prompt = new Promise<void>((resolve) => {
        prompted = resolve;
      });
      const pins = { ['127.0.0.1:' + port]: { key: 'old-key', fingerprint: 'old' } };
      const livePins = { ...pins };
      const t = createTransport(config(port), {
        credential: 'fixture-only',
        pins,
        currentPin: (endpoint) => livePins[endpoint],
        trust: async (request, key) => {
          expect(request.changed).toBe(true);
          prompted();
          return new Promise<boolean>((resolve) => {
            answer = (accepted) => {
              if (accepted) livePins[request.endpoint] = { key, fingerprint: request.fingerprint };
              resolve(accepted);
            };
          });
        },
      });
      try {
        const connected = t.connect();
        await prompt;
        expect(counts.auth).toBe(0);
        expect(pins['127.0.0.1:' + port].key).toBe('old-key');
        answer(true);
        await connected;
        expect(counts.auth).toBeGreaterThan(0);
        expect(pins['127.0.0.1:' + port].key).not.toBe('old-key');
        expect((await t.exec('fixture output')).code).toBe(0);
      } finally {
        t.close();
      }
    }));
  it('实时信任已替换时，旧快照和过期的确认均不放行认证', async () =>
    fixture(async (port, _files, counts) => {
      const key = utils.parseKey(hostKey);
      if (key instanceof Error || Array.isArray(key)) throw new Error('无法解析测试主机密钥');
      const endpoint = '127.0.0.1:' + port;
      const trust = vi.fn(async () => true);
      const t = createTransport(config(port), {
        credential: 'fixture-only',
        pins: { [endpoint]: { key: key.getPublicSSH().toString('base64'), fingerprint: 'old' } },
        currentPin: () => ({ key: 'replacement-key', fingerprint: 'replacement' }),
        trust,
      });
      try {
        await expect(t.connect()).rejects.toThrow();
        expect(trust).toHaveBeenCalledWith(expect.objectContaining({ changed: true, previousFingerprint: 'replacement' }), expect.any(String));
        expect(counts.auth).toBe(0);
      } finally { t.close(); }
    }));
  it('取消执行中的只读查询释放通道，等待中的查询复用原连接', async () =>
    fixture(async (port, _files, counts) => {
      const pool = new SshReadPool(60_000, 1);
      const server = config(port);
      const factory = (signal: AbortSignal) => createTransport(server, { signal, credential: 'fixture-only',
        pins: {}, trust: async () => true });
      const abort = new AbortController();
      const first = pool.acquire(server, '', 'fixture-only', factory, abort.signal);
      const second = pool.acquire(server, '', 'fixture-only', factory);
      try {
        const firstResult = expect(first.exec('fixture held read')).rejects.toMatchObject({ name: 'AbortError' });
        await vi.waitFor(() => expect(counts.held).toBe(1));
        const before = counts.auth;
        const next = second.exec('fixture output');
        abort.abort();
        await firstResult;
        await expect(next).resolves.toMatchObject({ code: 0, stdout: 'loopback SSH output' });
        await vi.waitFor(() => expect(counts.closed).toBe(1));
        expect(counts.auth).toBe(before);
      } finally { pool.invalidate(() => true); }
    }));
  it('错误密码与网络错误分开提示', async () =>
    fixture(async (port) => {
      const t = createTransport(config(port), {
        credential: 'bad',
        pins: {},
        trust: async () => true,
      });
      try {
        await expect(t.connect()).rejects.toThrow('认证失败');
      } finally {
        t.close();
      }
      expect(createHash('sha256').update(hostKey).digest('hex')).toHaveLength(64);
    }));
});
