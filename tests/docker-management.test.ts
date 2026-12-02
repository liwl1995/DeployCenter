import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { dockerCommand, dockerRunArgs, dockerWriteSchema } from '../electron/docker-command';
import { DockerManagement } from '../electron/docker-management';
import type { Transport } from '../electron/ssh';
import { seed } from '../src/model';
import type { DockerRun } from '../src/docker-management';

const config: DockerRun = {
  name: 'preview', image: 'nginx:alpine', network: 'bridge', restart: 'unless-stopped',
  ports: [{ address: '::1', host: 8080, container: 80, protocol: 'tcp' }],
  env: [{ key: 'TOKEN', value: 'some secret' }],
  mounts: [{ type: 'bind', source: '/srv/files,2026', target: '/data', readonly: true }],
  args: ['printf', "it's $HOME"], cpu: 1.5, memory: 128,
};

describe('容器管理命令', () => {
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
      manager.start(db, server, '', { kind: 'container', action: 'rm', id: normalId }, server.name);
      await vi.waitFor(() => expect(manager.listJobs()[0].status).toBe('done'));
      expect(exec).toHaveBeenCalledWith("docker 'container' 'rm' '--' '" + normalId + "'", expect.any(Object));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
