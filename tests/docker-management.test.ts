import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import { dockerCommand, dockerExec, dockerReadSchema, dockerRunArgs, dockerWriteSchema } from '../electron/docker-command';
import { DockerManagement } from '../electron/docker-management';
import { SshOutputLimitError, type Transport } from '../electron/ssh';
import { seed } from '../src/model';
import type { DockerRun, DockerSnapshot } from '../src/docker-management';
import { dockerRunFormSchema } from '../src/docker-run-validation';

const config: DockerRun = {
  name: 'preview', image: 'nginx:alpine', network: 'bridge', restart: 'unless-stopped',
  ports: [{ address: '::1', host: 8080, container: 80, protocol: 'tcp' }],
  env: [{ key: 'TOKEN', value: 'some secret' }],
  mounts: [{ type: 'bind', source: '/srv/files,2026', target: '/data', readonly: true }],
  args: ['printf', "it's $HOME"], cpu: 1.5, memory: 128,
};

describe('容器管理命令', () => {
  it('运行容器的前端与 IPC 校验都定位到重复项和挂载来源', () => {
    const invalid = {
      ...config,
      ports: [...config.ports, { ...config.ports[0], container: 81 }],
      env: [...config.env, { key: config.env[0].key, value: 'other' }],
      mounts: [...config.mounts, { ...config.mounts[0], source: 'relative' }],
    };
    const form = dockerRunFormSchema.safeParse(invalid);
    const ipc = dockerWriteSchema.safeParse({ kind: 'run', config: invalid });
    const paths = [['env', 1, 'key'], ['mounts', 1, 'target'], ['ports', 1, 'host'], ['mounts', 1, 'source']];
    expect(form.error?.issues.map((issue) => issue.path)).toEqual(paths);
    expect(ipc.error?.issues.map((issue) => issue.path)).toEqual(paths.map((entry) => ['config', ...entry]));
    for (const address of ['', '127.0.0.1', '::ffff:192.0.2.1', 'fe80::1%eth0']) {
      const valid = { ...config, ports: [{ ...config.ports[0], address }] };
      expect(dockerRunFormSchema.safeParse(valid).success).toBe(true);
      expect(dockerWriteSchema.safeParse({ kind: 'run', config: valid }).success).toBe(true);
    }
  });

  it('转义结构化参数，环境变量值仅通过标准输入传递', () => {
    const args = dockerRunArgs(config, 'sha256:abc');
    expect(args).toContain('[::1]:8080:80/tcp');
    expect(args).toContain('type=bind,"source=/srv/files,2026",target=/data,readonly');
    expect(args.slice(-5)).toEqual(['/dev/stdin', '--', 'sha256:abc', 'printf', "it's $HOME"]);
    expect(dockerCommand(args)).toContain("'it'\\''s $HOME'");
    expect(dockerCommand(args)).not.toContain(config.env[0].value);
    expect(dockerWriteSchema.safeParse({ kind: 'run', config }).success).toBe(true);
    expect(dockerWriteSchema.safeParse({ kind: 'run', config: {
      ...config, env: [{ key: 'TOKEN', value: 'first\nSECOND=unexpected' }],
    } }).success).toBe(false);
    expect(dockerWriteSchema.safeParse({ kind: 'run', config: { ...config, mounts: [...config.mounts, ...config.mounts] } }).success).toBe(false);
  });

  it('复查部署关联容器，拒绝从容器页或清理任务删除', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'deploy-docker-'));
    try {
      const db = seed();
      const target = db.targets.find((item) => item.mode === 'docker')!;
      const server = db.servers.find((item) => item.id === target.serverId)!;
      const protectedId = 'd'.repeat(64);
      const normalId = 'e'.repeat(64);
      const inspect = (id: string, name: string) =>
        JSON.stringify({ Id: id, Name: '/' + name, Image: 'sha256:abc', State: { Status: 'exited' } });
      const exec = vi.fn(async (command: string) => {
        if (command.startsWith("docker 'container' 'start'")) {
          return { code: 1, stdout: '', stderr: 'port is already allocated; password=fixture-private' };
        }
        const stdout = command.startsWith("docker 'version'") ? '27.5.1'
          : command === 'docker compose version --short' ? '2.32.4'
          : command === 'docker compose ls --all --format json' ? '[]'
          : command.startsWith("docker 'container' 'ls'") ? protectedId + '\n' + normalId
          : command.startsWith("docker 'container' 'inspect'") ? inspect(protectedId, target.container) + '\n' + inspect(normalId, 'independent')
          : command.startsWith("docker 'container' 'logs'") ? 'value: example-password' : '';
        return { code: 0, stdout, stderr: '' };
      });
      const transport = { connect: vi.fn(), exec, close: vi.fn() } as unknown as Transport;
      const manager = new DockerManagement(dir, async () => ({ transport, credential: 'example-password' }), async () => undefined, () => undefined);
      const result = await manager.read(db, server, '', { kind: 'list' });
      expect(result.kind === 'list' && result.snapshot.resources.containers[0]).toMatchObject({ protected: '由部署目标管理', removable: false });
      await expect(manager.read(db, server, '', { kind: 'logs', id: protectedId })).resolves.toEqual({ kind: 'text', text: 'value: ••••••' });
      manager.start(db, server, '', { kind: 'cleanup', entries: [{ tab: 'containers', id: normalId }, { tab: 'containers', id: protectedId }] }, server.name);
      await vi.waitFor(() => expect(manager.listJobs()[0].status).toBe('failed'));
      expect(exec.mock.calls.some(([command]) => command.includes(" 'rm' "))).toBe(false);
      expect(manager.listJobs()[0].lines.join(' ')).toContain('由部署目标管理');
      expect(manager.listJobs()[0].lines).toContain('未执行 · 容器 · independent');
      manager.start(db, server, '', { kind: 'container', action: 'rm', id: normalId }, server.name);
      await vi.waitFor(() => expect(manager.listJobs()[0].status).toBe('done'));
      expect(exec).toHaveBeenCalledWith("docker 'container' 'rm' '--' '" + normalId + "'", expect.any(Object));
      manager.start(db, server, '', { kind: 'container', action: 'start', id: normalId }, server.name);
      await vi.waitFor(() => expect(manager.listJobs()[0].status).toBe('failed'));
      expect(manager.listJobs()[0].lines.at(-1)).toBe('Docker 操作失败：服务器端口已被占用');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('读取 Docker 失败时只显示匹配到的安全诊断', async () => {
    const exec = vi.fn().mockResolvedValue({
      code: 1, stdout: '', stderr: 'permission denied while connecting to Docker API. token=fixture-private',
    });
    const transport = { exec } as unknown as Transport;
    await expect(dockerExec(transport, ['version'])).rejects.toThrow(
      /^Docker 操作失败，请核对资源状态和服务器权限。当前 SSH 用户没有所需的服务器或 Docker 权限$/,
    );
  });

  it('优先推送选中页签，慢查询和失败隔离在各自清单', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'deploy-docker-inventory-'));
    const db = seed();
    const image = 'sha256:' + 'b'.repeat(64);
    let releaseNetwork!: () => void;
    const gate = new Promise<void>((resolve) => { releaseNetwork = resolve; });
    let concurrent = 0, peak = 0;
    const exec = vi.fn(async (command: string) => {
      peak = Math.max(peak, ++concurrent);
      try {
        if (command.startsWith("docker 'network' 'ls'")) {
          await gate;
          return { code: 1, stdout: '', stderr: 'permission denied' };
        }
        const stdout = command.startsWith("docker 'version'") ? '29.0.0'
          : command.startsWith("docker 'image' 'ls'") ? JSON.stringify({ ID: image, Repository: 'nginx', Tag: 'latest', Size: '12MB' }) : '';
        return { code: 0, stdout, stderr: '' };
      } finally { concurrent--; }
    });
    const transport = { connect: vi.fn(), exec, close: vi.fn() } as unknown as Transport;
    const manager = new DockerManagement(dir, async () => ({ transport }), async () => undefined, () => undefined);
    const seen: DockerSnapshot[] = [];
    const result = manager.read(db, db.servers[0], '', { kind: 'list', requestId: randomUUID(), priority: 'images' }, (snapshot) => seen.push(snapshot));
    try {
      await vi.waitFor(() => expect(seen.at(-1)?.inventory?.images?.state).toBe('ready'));
      expect(seen.at(-1)?.inventory?.networks?.state).toBe('pending');
      expect(seen.at(-1)?.resources.images[0]?.name).toBe('nginx:latest');
      releaseNetwork();
      await expect(result).resolves.toMatchObject({ snapshot: {
        inventory: { images: { state: 'ready' }, networks: { state: 'error' }, containers: { state: 'ready' } },
        resources: { images: [expect.objectContaining({ name: 'nginx:latest' })] },
      } });
      expect(peak).toBeLessThanOrEqual(3);
      exec.mockClear();
      await manager.read(db, db.servers[0], '', { kind: 'list', requestId: randomUUID(), tabs: ['images'] }, () => {});
      expect(exec.mock.calls.map(([command]) => command)).not.toContainEqual(expect.stringContaining("'network' 'ls'"));
      expect(exec.mock.calls.map(([command]) => command)).not.toContainEqual(expect.stringContaining("'volume' 'ls'"));
    } finally {
      releaseNetwork();
      await result.catch(() => {});
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('容器引用读取失败时仍展示镜像，删除资格必须重新核对', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'deploy-docker-inventory-'));
    const db = seed();
    const image = 'sha256:' + 'b'.repeat(64);
    const exec = vi.fn(async (command: string) => {
      if (command.startsWith("docker 'container' 'ls'")) return { code: 1, stdout: '', stderr: 'permission denied' };
      const stdout = command.startsWith("docker 'image' 'ls'") ? JSON.stringify({ ID: image, Repository: 'nginx', Tag: 'latest', Size: '12MB' }) : '';
      return { code: 0, stdout, stderr: '' };
    });
    const transport = { connect: vi.fn(), exec, close: vi.fn() } as unknown as Transport;
    const manager = new DockerManagement(dir, async () => ({ transport }), async () => undefined, () => undefined);
    try {
      await expect(manager.read(db, db.servers[0], '', { kind: 'list', requestId: randomUUID() }, () => {})).resolves.toMatchObject({
        snapshot: { inventory: { containers: { state: 'error' }, images: { state: 'unverified' } },
          resources: { images: [expect.objectContaining({ state: '待确认', removable: false })] } },
      });
      await expect(manager.read(db, db.servers[0], '', { kind: 'list' })).rejects.toThrow('权限');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('区分网络和数据卷详情读取失败与资源在读取期间被删除', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'deploy-docker-inspect-'));
    const db = seed();
    const activeNetwork = 'a'.repeat(64), removedNetwork = 'b'.repeat(64);
    let failed = true;
    const exec = vi.fn(async (command: string) => {
      const network = command.startsWith("docker 'network'");
      if (command.includes("'inspect'")) {
        if (failed) return { code: 1, stdout: '', stderr: 'permission denied' };
        return {
          code: 1,
          stdout: JSON.stringify(network
            ? { id: activeNetwork, config: [{ Subnet: '192.0.2.0/24' }] }
            : { name: 'present', date: '2026-12-13T00:00:00Z' }),
          stderr: 'Error response from daemon: ' + (network
            ? 'network ' + removedNetwork + ' not found' : 'get removed: no such volume'),
        };
      }
      const stdout = command.startsWith("docker 'version'") ? '29.0.0' : network
        ? [activeNetwork, removedNetwork].map((ID) => JSON.stringify({ ID, Name: ID.slice(0, 12), Driver: 'bridge' })).join('\n')
        : command.startsWith("docker 'volume'")
          ? ['present', 'removed'].map((Name) => JSON.stringify({ Name, Driver: 'local' })).join('\n') : '';
      return { code: 0, stdout, stderr: '' };
    });
    const transport = { connect: vi.fn(), exec, close: vi.fn() } as unknown as Transport;
    const manager = new DockerManagement(dir, async () => ({ transport }), async () => undefined, () => undefined);
    const refresh = () => manager.read(db, db.servers[0], '', {
      kind: 'list', requestId: randomUUID(), tabs: ['containers', 'networks', 'volumes'],
    }, () => {});
    try {
      await expect(refresh()).resolves.toMatchObject({ snapshot: { inventory: {
        containers: { state: 'ready' },
        networks: { state: 'error', reason: expect.stringContaining('权限') },
        volumes: { state: 'error', reason: expect.stringContaining('权限') },
      } } });
      failed = false;
      await expect(refresh()).resolves.toMatchObject({ snapshot: {
        inventory: { networks: { state: 'ready' }, volumes: { state: 'ready' } },
        resources: { networks: [{ id: activeNetwork, columns: ['192.0.2.0/24', '0'] }],
          volumes: [{ id: 'present', createdAt: '2026-12-13T00:00:00Z' }] },
      } });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it.each(['untag', 'last-tag', 'retagged', 'last-unused', 'last-used', 'tagged-cleanup', 'dangling-cleanup', 'candidate-retagged'] as const)(
    '镜像删除再次核对目标与标签，批量清理保留带标签镜像（%s）', async (scenario) => {
      const db = seed();
      db.targets = [];
      const server = db.servers[0];
      const id = 'sha256:' + 'a'.repeat(64);
      const otherId = 'sha256:' + 'b'.repeat(64);
      const target = 'demo:old';
      const remaining = 'demo:keep';
      const containerId = 'c'.repeat(64);
      const dangling = scenario === 'candidate-retagged' || scenario === 'dangling-cleanup';
      const oneTag = scenario === 'last-unused' || scenario === 'last-used';
      const removes = scenario === 'untag' || scenario === 'last-unused' || scenario === 'dangling-cleanup';
      const exec = vi.fn(async (command: string) => {
        let stdout = '';
        if (command.startsWith("docker 'image' 'ls'")) {
          stdout = (dangling ? ['<none>'] : oneTag ? ['old'] : ['old', 'keep']).map((Tag) =>
            JSON.stringify({ ID: id, Repository: dangling ? '<none>' : 'demo', Tag, Size: '1 MB' })).join('\n');
        }
        if (command.startsWith("docker 'container' 'ls'") && !dangling && scenario !== 'last-unused') stdout = containerId;
        if (command.startsWith("docker 'container' 'inspect'")) {
          stdout = JSON.stringify({ Id: containerId, Name: '/fixture', Image: id, State: { Status: 'running' } });
        }
        if (command.startsWith("docker 'image' 'inspect'")) stdout = JSON.stringify({
          id: scenario === 'retagged' ? otherId : id,
          tags: scenario === 'untag' ? [target, remaining] : scenario === 'dangling-cleanup' ? null : [target],
        });
        return { code: 0, stdout, stderr: '' };
      });
      const transport = { exec, connect: vi.fn(), close: vi.fn() } as unknown as Transport;
      const manager = new DockerManagement(tmpdir(), async () => ({ transport }), async () => undefined, () => undefined);
      const list = await manager.read(db, server, '', { kind: 'list' });
      if (!dangling && !oneTag) expect(list).toMatchObject({ snapshot: { resources: { images: [
        { id: target, imageTagCount: 2, removable: false }, { id: remaining, imageTagCount: 2, removable: false },
      ] } } });
      if (scenario === 'tagged-cleanup' || dangling) {
        manager.start(db, server, '', { kind: 'cleanup', entries: [{ tab: 'images', id: dangling ? id : target }] }, server.name);
      } else manager.start(db, server, '', { kind: 'image', id: target, imageId: id, action: oneTag ? 'rm' : 'untag' }, '');
      await vi.waitFor(() => expect(manager.listJobs()[0].status).toBe(removes ? 'done' : 'failed'));
      const writes = exec.mock.calls.filter(([command]) => command.startsWith("docker 'image' 'rm'"));
      if (removes) expect(writes.map(([command]) => command)).toEqual([dockerCommand(['image', 'rm', '--no-prune', '--', dangling ? id : target])]);
      else expect(writes).toHaveLength(0);
    },
  );

  it.each(['complete', 'stream-stall', 'no-confirmation'])('数据卷备份持续传输可超过十分钟（%s）', async (outcome) => {
    const dir = await mkdtemp(path.join(tmpdir(), 'deploy-docker-transfer-'));
    const destination = path.join(dir, 'archive.tar.gz');
    const db = seed();
    db.targets = [];
    const input = new PassThrough();
    const output = new PassThrough();
    const error = new PassThrough();
    let complete!: (code: number) => void;
    const done = new Promise<number>((resolve) => { complete = resolve; });
    const stop = vi.fn(() => {
      input.destroy();
      output.destroy();
      error.destroy();
      complete(-1);
    });
    const exec = vi.fn(async (command: string) => ({
      code: 0, stderr: '',
      stdout: command.startsWith("docker 'image' 'ls'") ? JSON.stringify({
        Repository: 'busybox', Tag: '1.37', ID: 'sha256:' + 'a'.repeat(64), Size: '1 MB',
      }) : command.startsWith("docker 'volume' 'ls'") ? JSON.stringify({ Name: 'archive', Driver: 'local', Scope: 'local' }) : '',
    }));
    const channel = vi.fn(async () => ({ input, output, error, done, stop }));
    const transport = { exec, channel, connect: vi.fn(), close: vi.fn() } as unknown as Transport;
    const manager = new DockerManagement(dir, async () => ({ transport }), async () => destination, () => undefined);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      manager.start(db, db.servers[0], '', { kind: 'volume', id: 'archive', action: 'backup' }, '');
      await vi.waitFor(() => expect(channel).toHaveBeenCalledTimes(1));
      output.write('first');
      await vi.waitFor(() => expect(manager.listJobs()[0].volumeTransfer?.bytes).toBe(5));
      await vi.advanceTimersByTimeAsync(9 * 60_000);
      output.write('second');
      await vi.waitFor(() => expect(manager.listJobs()[0].volumeTransfer?.bytes).toBe(11));
      await vi.advanceTimersByTimeAsync(9 * 60_000);
      expect(manager.listJobs()[0].status).toBe('running');
      expect(stop).not.toHaveBeenCalled();
      if (outcome === 'no-confirmation') {
        output.end();
        await vi.waitFor(() => expect(manager.listJobs()[0].volumeTransfer?.awaitingConfirmation).toBe(true));
        await expect(readFile(destination)).rejects.toMatchObject({ code: 'ENOENT' });
      }
      if (outcome !== 'complete') {
        await vi.advanceTimersByTimeAsync(60_000);
        await vi.waitFor(() => expect(manager.listJobs()[0].status).toBe('unknown'));
        expect(manager.listJobs()[0].lines.at(-2)).toContain('连续 10 分钟无传输进展');
        await expect(readFile(destination)).rejects.toMatchObject({ code: 'ENOENT' });
      } else {
        output.end();
        complete(0);
        await vi.waitFor(() => expect(manager.listJobs()[0].status).toBe('done'));
        expect(await readFile(destination, 'utf8')).toBe('firstsecond');
      }
    } finally {
      vi.useRealTimers();
      stop();
      await vi.waitFor(() => expect(manager.busy()).toBe(false));
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('容器日志按远端输出顺序保留同时间戳及无时间戳行，限制查询范围', async () => {
    const db = seed();
    const id = 'b'.repeat(64);
    const time = '2026-12-02T01:02:03.000000000Z';
    const lines = [time + ' zebra', '  at fixture.start', '', time + ' alpha fixture-credential', ''];
    const exec = vi.fn().mockResolvedValue({ code: 0, stdout: lines.join('\n'), stderr: 'SSH 连接附带信息' });
    const transport = { connect: vi.fn(), exec, close: vi.fn() } as unknown as Transport;
    const manager = new DockerManagement(tmpdir(), async () => ({ transport, credential: 'fixture-credential' }), async () => undefined, () => undefined);
    const request = dockerReadSchema.parse({ kind: 'logs', since: '1h', id });
    await expect(manager.read(db, db.servers[0], '', request)).resolves.toEqual({
      kind: 'text', text: lines.join('\n').replace('fixture-credential', '••••••'),
    });
    expect(exec).toHaveBeenCalledWith(dockerCommand(['container', 'logs', '--timestamps', '--tail', '300', '--since', '1h', '--', id]) + ' 2>&1', expect.any(Object));
    expect(dockerReadSchema.safeParse({ kind: 'logs', since: '5m', id }).success).toBe(false);
  });

  it('自定义日志时段先按时间查询，再保留该时段最后 300 行', async () => {
    const db = seed();
    const id = 'b'.repeat(64);
    const range = { from: '2026-12-02T01:00:00.000Z', to: '2026-12-02T02:00:00.000Z' };
    const lines = Array.from({ length: 301 }, (_, index) => '日志 ' + index);
    const exec = vi.fn().mockResolvedValue({ code: 0, stdout: lines.join('\r\n') + '\r\n', stderr: '' });
    const transport = { exec, connect: vi.fn(), close: vi.fn() } as unknown as Transport;
    const manager = new DockerManagement(tmpdir(), async () => ({ transport }), async () => undefined, () => undefined);
    const request = dockerReadSchema.parse({ kind: 'logs', id, range });
    await expect(manager.read(db, db.servers[0], '', request)).resolves.toEqual({
      kind: 'text', text: lines.slice(1).join('\r\n') + '\r\n', limited: true,
    });
    expect(exec).toHaveBeenCalledWith(dockerCommand(['container', 'logs', '--timestamps', '--since', range.from, '--until', range.to, '--', id]) + ' 2>&1', expect.any(Object));
    exec.mockResolvedValueOnce({ code: 0, stdout: lines.slice(1).join('\n'), stderr: '' });
    await expect(manager.read(db, db.servers[0], '', request)).resolves.toEqual({ kind: 'text', text: lines.slice(1).join('\n') });
    exec.mockRejectedValueOnce(new SshOutputLimitError());
    await expect(manager.read(db, db.servers[0], '', request)).rejects.toThrow('请缩短时间范围后重试');
    expect(dockerReadSchema.safeParse({ kind: 'logs', id, range, since: '1h' }).success).toBe(false);
    expect(dockerReadSchema.safeParse({ kind: 'logs', id, range: { from: range.to, to: range.from } }).success).toBe(false);
    expect(dockerReadSchema.safeParse({ kind: 'logs', id, range: { ...range, from: '2026-12-02T01:00:00.000' } }).success).toBe(false);
  });

  it('容器日志按页面及服务器复用连接，凭据或主机信任变化后重新连接', async () => {
    const db = seed();
    const server = { ...db.servers[0], auth: 'password' as const };
    const viewId = randomUUID();
    const request = { kind: 'logs', id: 'b'.repeat(64), viewId } as const;
    const transports: { connect: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn> }[] = [];
    let identity = 'pin-1:credential-1';
    const connect = vi.fn(async () => {
      const transport = { connect: vi.fn(), close: vi.fn(), exec: vi.fn().mockResolvedValue({ code: 0, stdout: 'ready', stderr: '' }) };
      transports.push(transport);
      return { transport: transport as unknown as Transport };
    });
    const manager = new DockerManagement(tmpdir(), connect, async () => undefined, () => undefined, () => identity);
    try {
      await Promise.all([manager.read(db, server, '', request), manager.read(db, server, '', { ...request, since: '15m' })]);
      expect(connect).toHaveBeenCalledTimes(1);
      expect(transports[0].connect).toHaveBeenCalledTimes(1);
      manager.closeLogConnection(randomUUID());
      expect(transports[0].close).not.toHaveBeenCalled();
      identity = 'pin-2:credential-1';
      await manager.read(db, server, '', request);
      expect(connect).toHaveBeenCalledTimes(2);
      expect(transports[0].close).toHaveBeenCalledTimes(1);
      await manager.read(db, { ...server, port: server.port + 1 }, '', request);
      expect(connect).toHaveBeenCalledTimes(3);
      expect(transports[1].close).toHaveBeenCalledTimes(1);
      manager.closeLogConnection(viewId);
      expect(transports[2].close).toHaveBeenCalledTimes(1);
    } finally {
      manager.closeLogConnection();
    }
  });

  it('容器日志断线只重新连接一次，空闲连接到期后关闭', async () => {
    const db = seed();
    const server = { ...db.servers[0], auth: 'password' as const };
    const request = { kind: 'logs', id: 'b'.repeat(64), viewId: randomUUID() } as const;
    const close = vi.fn();
    const exec = vi.fn()
      .mockResolvedValueOnce({ code: 0, stdout: 'initial', stderr: '' })
      .mockResolvedValueOnce({ code: 255, stdout: '', stderr: '' })
      .mockResolvedValue({ code: 0, stdout: 'recovered', stderr: '' });
    const connect = vi.fn(async () => ({ transport: { connect: vi.fn(), exec, close } as unknown as Transport }));
    const manager = new DockerManagement(tmpdir(), connect, async () => undefined, () => undefined);
    vi.useFakeTimers();
    try {
      await manager.read(db, server, '', request);
      await expect(manager.read(db, server, '', request)).resolves.toEqual({ kind: 'text', text: 'recovered' });
      expect(connect).toHaveBeenCalledTimes(2);
      expect(close).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(30_001);
      expect(close).toHaveBeenCalledTimes(2);
    } finally {
      manager.closeLogConnection();
      vi.useRealTimers();
    }
  });

  it('日志页在凭据读取期间关闭时，不再发起 SSH 握手', async () => {
    const db = seed();
    const server = { ...db.servers[0], auth: 'key' as const };
    const viewId = randomUUID();
    const transport = { connect: vi.fn(), close: vi.fn() };
    let resolve!: (session: { transport: Transport }) => void;
    const connect = vi.fn(() => new Promise<{ transport: Transport }>((done) => { resolve = done; }));
    const manager = new DockerManagement(tmpdir(), connect, async () => undefined, () => undefined);
    const reading = manager.read(db, server, '', { kind: 'logs', id: 'b'.repeat(64), viewId });
    await vi.waitFor(() => expect(connect).toHaveBeenCalledOnce());
    manager.closeLogConnection(viewId);
    resolve({ transport: transport as unknown as Transport });
    await expect(reading).rejects.toThrow();
    expect(transport.connect).not.toHaveBeenCalled();
    expect(transport.close).toHaveBeenCalledOnce();
  });

  it('只读刷新只在 inspect 确认可见容器消失时重新列举一次，写操作终止预检', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'deploy-docker-race-'));
    const db = seed();
    db.targets = [];
    const server = db.servers[0];
    const gone = 'a'.repeat(64), current = 'b'.repeat(64);
    const currentDetails = JSON.stringify({ Id: current, Name: '/still-running', Image: 'sha256:fixture' });
    let lists = 0;
    let failure = 'Error: No such object: ' + gone;
    const exec = vi.fn(async (command: string) => {
      if (command.startsWith("docker 'container' 'ls'")) {
        return { code: 0, stdout: ++lists === 1 ? gone + '\n' + current : current, stderr: '' };
      }
      if (command.startsWith("docker 'container' 'inspect'")) {
        const missing = command.endsWith("'" + gone + "' '" + current + "'");
        return { code: missing ? 1 : 0, stdout: currentDetails, stderr: missing ? failure : '' };
      }
      return { code: 0, stdout: '', stderr: '' };
    });
    const transport = { connect: vi.fn(), exec, close: vi.fn() } as unknown as Transport;
    const manager = new DockerManagement(dir, async () => ({ transport }), async () => undefined, () => undefined);
    try {
      const result = await manager.read(db, server, '', { kind: 'list' });
      expect(result.kind === 'list' && result.snapshot.resources.containers.map((row) => row.id)).toEqual([current]);
      expect(lists).toBe(2);
      lists = 0;
      manager.start(db, server, '', { kind: 'network-create', name: 'fixture' }, '');
      await vi.waitFor(() => expect(manager.listJobs()[0].status).toBe('failed'));
      expect(manager.listJobs()[0].lines.at(-1)).toContain('容器列表在读取期间已变化');
      expect(lists).toBe(1);
      expect(exec.mock.calls.some(([command]) => command.startsWith("docker 'network' 'create'"))).toBe(false);
      lists = 0;
      failure += '\npermission denied';
      await expect(manager.read(db, server, '', { kind: 'list' })).rejects.toThrow('没有所需的服务器或 Docker 权限');
      expect(lists).toBe(1);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it.each(['{broken', '{"server":[],"unrelated":[{"name":"project","files":null}]}'])(
    'Compose 登记损坏时只读降级，保留文件并阻止写入（%s）', async (invalid) => {
      const dir = await mkdtemp(path.join(tmpdir(), 'deploy-docker-registration-'));
      const db = seed();
      db.targets = [];
      const server = db.servers[0];
      const exec = vi.fn(async (command: string) => ({
        code: 0, stderr: '',
        stdout: command === 'docker compose version --short' ? '2.32.4'
          : command === 'docker compose ls --all --format json' ? '[{"Name":"remote-project","ConfigFiles":"/srv/compose.yaml"}]' : '',
      }));
      const transport = { connect: vi.fn(), exec, close: vi.fn() } as unknown as Transport;
      const manager = new DockerManagement(dir, async () => ({ transport }), async () => undefined, () => undefined);
      try {
        const registrationDir = path.join(dir, 'docker-management');
        await mkdir(registrationDir);
        const file = path.join(registrationDir, 'compose.json');
        await writeFile(file, invalid);
        const result = await manager.read(db, server, '', { kind: 'list' });
        expect(result).toMatchObject({ kind: 'list', snapshot: {
          registrationWarning: expect.stringContaining('容器管理暂时只读'),
          resources: { compose: [expect.objectContaining({ name: 'remote-project' })] },
        } });
        exec.mockClear();
        manager.start(db, server, '', { kind: 'network-create', name: 'fixture' }, '');
        await vi.waitFor(() => expect(manager.listJobs()[0].status).toBe('failed'));
        expect(exec).not.toHaveBeenCalled();
        expect(await readFile(file, 'utf8')).toBe(invalid);
        await expect(manager.restoreComposeRegistration()).rejects.toThrow('未找到可用');
        await writeFile(file + '.backup', '{}');
        await expect(manager.read(db, server, '', { kind: 'list' })).resolves.toMatchObject({ snapshot: { registrationCanRestore: true } });
        const preserved = await manager.restoreComposeRegistration();
        expect(await readFile(path.join(registrationDir, preserved), 'utf8')).toBe(invalid);
        expect(await readFile(file, 'utf8')).toBe('{}');
        await expect(manager.restoreComposeRegistration()).rejects.toThrow('可正常读取');
        await expect(manager.read(db, server, '', { kind: 'list' })).resolves.toMatchObject({
          kind: 'list', snapshot: { resources: { compose: [expect.objectContaining({ name: 'remote-project' })] } },
        });
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
  );

  it('服务器连接变更时保留 Compose 登记，并拦截与远端同名不同路径的项目', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'deploy-docker-rebind-'));
    const db = seed();
    db.targets = [];
    const server = db.servers[0];
    let discovered = '[]';
    const exec = vi.fn(async (command: string) => ({ code: 0, stderr: '',
      stdout: command === 'docker compose version --short' ? '2.32.4'
        : command === 'docker compose ls --all --format json' ? discovered : '',
    }));
    const transport = { connect: vi.fn(), exec, close: vi.fn() } as unknown as Transport;
    const manager = new DockerManagement(dir, async () => ({ transport }), async () => undefined, () => undefined);
    try {
      const registrationDir = path.join(dir, 'docker-management');
      const file = path.join(registrationDir, 'compose.json');
      const project = { name: 'fixture', files: ['/srv/old/compose.yaml'] };
      const legacy = JSON.stringify({ [JSON.stringify([server.id, 'old-host', 2222, 'old-user', 'password'])]: [project] });
      await mkdir(registrationDir);
      await writeFile(file, legacy);
      const result = await manager.read(db, server, '', { kind: 'list' });
      expect(result).toMatchObject({ kind: 'list', snapshot: { registrationRebind: { projects: [project] }, resources: { compose: [] } } });
      if (result.kind !== 'list' || !result.snapshot.registrationRebind) throw new Error('应发现旧登记');
      const command = { kind: 'compose-rebind' as const, revision: result.snapshot.registrationRebind.revision };
      expect(() => manager.start(db, server, '', command, '')).toThrow('确认内容不匹配');
      discovered = '[{"Name":"fixture","ConfigFiles":"/srv/new/compose.yaml"}]';
      const job = manager.start(db, server, '', command, server.name);
      await vi.waitFor(() => expect(manager.listJobs().find((entry) => entry.id === job.id)?.status).toBe('failed'));
      await expect(manager.read(db, server, '', { kind: 'list' })).resolves.toMatchObject({
        snapshot: { registrationRebindWarning: expect.stringContaining('不同配置文件') },
      });
      expect(await readFile(file, 'utf8')).toBe(legacy);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('只读预览仅接受重新发现的 Compose 文件及其顺序', async () => {
    const db = seed();
    const exec = vi.fn(async (command: string) => ({
      code: 0, stderr: '',
      stdout: command === 'docker compose version --short' ? '2.32.4'
        : command === 'docker compose ls --all --format json' ? '[{"Name":"demo","ConfigFiles":"/srv/base.yml,/srv/override.yml"}]'
        : command.includes('cat --') ? 'services: {app: {}}' : '',
    }));
    const transport = { connect: vi.fn(), exec, close: vi.fn() } as unknown as Transport;
    const manager = new DockerManagement(tmpdir(), async () => ({ transport }), async () => undefined, () => undefined);
    await expect(manager.read(db, db.servers[0], '', { kind: 'compose-file', id: 'demo', index: 1, file: '/srv/override.yml' }))
      .resolves.toEqual({ kind: 'text', text: 'services: {app: {}}' });
    expect(exec).toHaveBeenCalledWith("test ! -L '/srv/override.yml' && test -f '/srv/override.yml' && cat -- '/srv/override.yml'",
      { maxOutput: 256 * 1024 });
    exec.mockClear();
    await expect(manager.read(db, db.servers[0], '', { kind: 'compose-file', id: 'demo', index: 0, file: '/srv/override.yml' }))
      .rejects.toThrow('清单已变化');
    expect(exec.mock.calls.some(([command]) => command.includes('cat --'))).toBe(false);
  });

  it.each([[1, 'failed', '失败'], [255, 'unknown', '结果待核实']] as const)(
    '清理第 2 项返回 %i 时，记录成功、失败边界和余项', async (code, status, outcome) => {
      const db = seed();
      db.targets = [];
      const ids = ['a', 'b', 'c'].map((letter) => letter.repeat(64));
      const exec = vi.fn(async (command: string) => {
        if (command.startsWith("docker 'container' 'rm'") && command.includes(ids[1]))
          return { code, stdout: '', stderr: '' };
        const stdout = command.startsWith("docker 'container' 'ls'") ? ids.join('\n')
          : command.startsWith("docker 'container' 'inspect'") ? ids.map((id, index) =>
            JSON.stringify({ Id: id, Name: '/fixture-' + index, Image: 'sha256:fixture', State: { Status: 'exited' } })).join('\n') : '';
        return { code: 0, stdout, stderr: '' };
      });
      const transport = { connect: vi.fn(), exec, close: vi.fn() } as unknown as Transport;
      const manager = new DockerManagement(tmpdir(), async () => ({ transport }), async () => undefined, () => undefined);
      manager.start(db, db.servers[0], '', { kind: 'cleanup', entries: ids.map((id) => ({ id, tab: 'containers' })) }, db.servers[0].name);
      await vi.waitFor(() => expect(manager.listJobs()[0].status).toBe(status));
      expect(manager.listJobs()[0].lines).toEqual(expect.arrayContaining([
        '已移除 · 容器 · fixture-0', expect.stringContaining(outcome + ' · 容器 · fixture-1'), '未执行 · 容器 · fixture-2',
      ]));
      expect(exec.mock.calls.filter(([command]) => command.startsWith("docker 'container' 'rm'"))).toHaveLength(2);
    },
  );

  it.each([[1, 'pull'], [255, 'pull'], [1, 'push']] as const)(
    '在退出前展示镜像层进度并区分 Docker 失败和 SSH 中断（%i，%s）', async (code, action) => {
    const dir = await mkdtemp(path.join(tmpdir(), 'deploy-docker-stream-'));
    const input = new PassThrough();
    const output = new PassThrough();
    const error = new PassThrough();
    let exit!: (value: number) => void;
    const done = new Promise<number>((resolve) => { exit = resolve; });
    const credential = '123456789abc';
    const channel = vi.fn().mockResolvedValue({ input, output, error, done, stop: vi.fn() });
    const transport = { channel, connect: vi.fn(), close: vi.fn(), exec: vi.fn(async (command: string) => ({
      code: 0, stderr: '',
      stdout: command.startsWith("docker 'version'") ? '27.5.1' : command.startsWith("docker 'image' 'ls'")
        ? JSON.stringify({ ID: 'sha256:fixture', Repository: 'nginx', Tag: 'alpine', Size: '4 MB' }) : '',
    })) } as unknown as Transport;
    const db = seed();
    db.targets = [];
    const manager = new DockerManagement(dir, async () => ({ transport, credential }), async () => undefined, () => undefined);
    try {
      manager.start(db, db.servers[0], '', action === 'pull'
        ? { kind: 'image-pull', name: 'nginx:alpine', platform: '' }
        : { kind: 'image', action: 'push', id: 'nginx:alpine' }, '');
      await vi.waitFor(() => expect(input.writableEnded).toBe(true));
      output.write(Buffer.from('fedcba987654: ' + (action === 'pull' ? 'Downloading' : 'Pushing') + ' [==>] 2'));
      output.write(Buffer.from('MB/10MB\r'));
      output.write(Buffer.from(credential.slice(0, 5)));
      output.write(Buffer.from(credential.slice(5) + ': Pull complete\n'));
      await vi.waitFor(() => expect(manager.listJobs()[0].lines).toContain(
        '镜像层 fedcba987654 · ' + (action === 'pull' ? '下载中' : '推送中') + ' 2MB/10MB',
      ));
      expect(manager.listJobs()[0]).toMatchObject({ status: 'running', canCancel: false });
      exit(code);
      output.end();
      error.end('manifest unknown: registry-token-hidden');
      await vi.waitFor(() => expect(manager.busy()).toBe(false));
      const job = manager.listJobs()[0];
      expect(job.status).toBe(code === 255 ? 'unknown' : 'failed');
      expect(job.lines.join('\n')).toContain(code === 255 ? '请刷新列表及远端状态后决定下一步' : '找不到镜像、标签或对应的平台');
      expect(job.lines.join('\n')).not.toMatch(/123456789abc|registry-token-hidden/);
      expect(channel).toHaveBeenCalledTimes(1);
    } finally {
      exit(code);
      output.end();
      error.end();
      await rm(dir, { recursive: true, force: true });
    }
  });
});
