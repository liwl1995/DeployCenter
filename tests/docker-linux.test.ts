// @vitest-environment node
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { Server as SshServer, utils, type Connection } from 'ssh2';
import { expect, it, vi } from 'vitest';
import { DockerManagement } from '../electron/docker-management';
import { createTransport } from '../electron/ssh';
import type { DockerRun, DockerWrite } from '../src/docker-management';
import { importDockerEnvFile } from '../src/docker-run-validation';
import { seed, shellQuote as q } from '../src/model';

const distro = process.env.DEPLOY_CENTER_TEST_WSL;
function remote(command: string) {
  const commandVar = 'DEPLOY_CENTER_DOCKER_TEST_COMMAND';
  return spawn('wsl.exe', ['-d', distro!, '--exec', '/bin/sh', '-c', 'exec /bin/sh -c "$(printf %s "$DEPLOY_CENTER_DOCKER_TEST_COMMAND" | base64 -d)"'], {
    windowsHide: true,
    // 避免 Windows 命令行再次解析远端的引号和多行脚本，保留 stdin 用于原始数据。
    env: { ...process.env, [commandVar]: Buffer.from(command).toString('base64'), WSLENV: [process.env.WSLENV, commandVar + '/u'].filter(Boolean).join(':') },
  });
}
function linux(command: string, action: string) {
  return new Promise<string>((resolve, reject) => {
    const child = remote(command);
    let text = '', error = '';
    child.stdout.on('data', (chunk) => { text += chunk.toString(); });
    child.stderr.on('data', (chunk) => { error += chunk.toString(); });
    child.stdin.end();
    child.on('error', reject);
    child.on('close', (code) => code ? reject(new Error(action + '失败：' + error.trim())) : resolve(text.trim()));
  });
}

it.skipIf(process.platform !== 'win32' || !distro)(
  '通过回环 SSH 管理隔离的真实 Docker 容器、网络、数据卷与 Compose',
  async () => {
    const prefix = 'dc-test-' + randomUUID().slice(0, 8);
    const root = '/tmp/' + prefix;
    const source = prefix + '-source', target = prefix + '-target', container = prefix + '-container';
    const project = prefix + '-compose';
    await linux('docker image inspect busybox:1.37 && mkdir -- ' + q(root), '准备隔离 WSL 目录');
    await mkdir(path.resolve('.test-data'), { recursive: true });
    const local = await mkdtemp(path.resolve('.test-data/docker-ssh-'));
    const archive = path.join(local, 'fixture-volume.tar.gz');
    const clients = new Set<Connection>();
    let stderr = '';
    const gateway = new SshServer({ hostKeys: [utils.generateKeyPairSync('ed25519').private] }, (client) => {
      clients.add(client);
      client.on('error', () => {});
      client.on('close', () => clients.delete(client));
      client.on('authentication', (context) => {
        if (context.method === 'password' && context.password === 'docker-fixture') context.accept();
        else context.reject();
      });
      client.on('ready', () => client.on('session', (accept) => {
        accept().on('exec', (allow, _reject, event) => {
          const stream = allow();
          const child = remote(event.command);
          stream.on('error', () => {});
          child.stdin.on('error', () => {});
          stream.on('data', (data: Buffer) => child.stdin.write(data));
          stream.on('end', () => child.stdin.end());
          stream.on('close', () => child.kill());
          child.stdout.pipe(stream, { end: false });
          child.stderr.pipe(stream.stderr, { end: false });
          child.stderr.on('data', (chunk: Buffer) => { stderr = (stderr + chunk.toString()).slice(-1200); });
          child.on('close', (code) => { stream.exit(code ?? 255); stream.end(); });
        });
      }));
    });
    try {
      await new Promise<void>((resolve) => gateway.listen(0, '127.0.0.1', resolve));
      const db = seed();
      const server = { ...db.servers[0], id: prefix, name: prefix, host: '127.0.0.1', port: (gateway.address() as AddressInfo).port, auth: 'password' as const };
      db.servers = [server];
      db.targets = [];
      const manager = new DockerManagement(local, async (_server, credential, signal) => ({
        credential, transport: createTransport(server, { credential, signal, pins: {}, trust: async () => true }),
      }), async () => archive, () => undefined);
      const read = async () => {
        stderr = '';
        const result = await manager.read(db, server, 'docker-fixture', { kind: 'list' }).catch((error: Error) => {
          throw new Error(error.message + '\n' + stderr.trim(), { cause: error });
        });
        if (result.kind !== 'list') throw new Error('应返回资源列表');
        return result.snapshot;
      };
      const operation = async (command: DockerWrite, confirmation = '') => {
        stderr = '';
        const job = manager.start(db, server, 'docker-fixture', command, confirmation);
        await vi.waitFor(() => expect(manager.busy()).toBe(false), { timeout: 60_000, interval: 400 });
        const outcome = manager.listJobs().find((entry) => entry.id === job.id)!;
        expect(outcome.status, outcome.title + ' · ' + outcome.lines.join(' / ') + '\n' + stderr.trim()).toBe('done');
      };
      await operation({ kind: 'network-create', name: prefix });
      await operation({ kind: 'volume-create', name: source });
      await operation({ kind: 'volume-create', name: target });
      const config: DockerRun = {
        name: container, image: 'busybox:1.37', network: prefix, restart: 'no', ports: [],
        env: importDockerEnvFile(new TextEncoder().encode('FIXTURE_VALUE=fixture-value\r\nFIXTURE_RAW= two=parts ').buffer, []),
        mounts: [{ type: 'volume', source, target: '/test', readonly: false }],
        args: ['sh', '-c', 'printf "%s" fixture-value > /test/value; echo fixture-value; sleep 0.1; echo fixture-stderr >&2; exec sleep 120'],
      };
      await operation({ kind: 'run', config });
      const containerEnv = JSON.parse(await linux('docker inspect --format ' + q('{{json .Config.Env}}') + ' -- ' + q(container), '核对环境变量'));
      expect(containerEnv).toEqual(expect.arrayContaining(['FIXTURE_VALUE=fixture-value', 'FIXTURE_RAW= two=parts ']));
      const snapshot = await read();
      const row = snapshot.resources.containers.find((entry) => entry.name === container)!;
      expect(row).toMatchObject({ running: true, protected: undefined, startedAt: expect.any(String), exitCode: 0 });
      expect(snapshot.resources.volumes.find((entry) => entry.name === source)).toMatchObject({
        createdAt: expect.any(String), members: [row.id], removable: false, columns: ['使用中', 'local'],
        lists: [{ label: '引用容器', values: [container] }],
      });
      expect(snapshot.resources.volumes.find((entry) => entry.name === target)).toMatchObject({
        members: [], removable: true, columns: ['未使用', 'local'],
      });
      const storage = await manager.read(db, server, 'docker-fixture', { kind: 'storage' });
      expect(storage).toMatchObject({ kind: 'storage', rows: expect.arrayContaining([expect.objectContaining({ name: 'Local Volumes' })]) });
      const logs = await manager.read(db, server, 'docker-fixture', { kind: 'logs', id: row.id, since: '15m' });
      expect(logs.kind === 'text' && logs.text).toContain('fixture-value');
      expect(logs.kind === 'text' && logs.text).toMatch(/fixture-value[\s\S]*fixture-stderr/);
      const startedAt = Date.parse(row.startedAt!);
      const range = { from: new Date(startedAt - 1000).toISOString(), to: new Date(startedAt + 60_000).toISOString() };
      const historical = await manager.read(db, server, 'docker-fixture', { kind: 'logs', id: row.id, range });
      expect(historical.kind === 'text' && historical.text).toMatch(/fixture-value[\s\S]*fixture-stderr/);
      await operation({ kind: 'container', id: row.id, action: 'stop' });
      await operation({ kind: 'container', id: row.id, action: 'rm' });
      await operation({ kind: 'volume', id: source, action: 'backup' });
      await operation({ kind: 'volume', id: target, action: 'restore' }, target);
      expect(await linux('docker run --rm --network none --mount ' + q('type=volume,source=' + target + ',target=/test,readonly') +
        ' busybox:1.37 cat /test/value', '核对恢复内容')).toBe('fixture-value');

      const yaml = 'services:\n  app:\n    image: busybox:1.37\n    network_mode: none\n    command: ["sleep", "60"]\n';
      await operation({ kind: 'compose-register', name: project, directory: root, yaml });
      const configRead = await manager.read(db, server, 'docker-fixture', { kind: 'compose-config', id: project });
      await expect(manager.read(db, server, 'docker-fixture', { kind: 'compose-services', id: project }))
        .resolves.toEqual({ kind: 'services', names: ['app'] });
      expect(configRead).toMatchObject({ kind: 'config', yaml });
      if (configRead.kind !== 'config') throw new Error('应返回 Compose 配置');
      await operation({ kind: 'compose', id: project, action: 'save', yaml: yaml.replace('60', '90'), revision: configRead.revision });
      await operation({ kind: 'compose', id: project, action: 'up' });
      expect(manager.listJobs()[0].lines.some((line) => /已创建|已启动|运行中/.test(line))).toBe(true);
      expect((await read()).resources.compose.find((entry) => entry.id === project)?.state).toBe('运行中');
      await operation({ kind: 'compose', id: project, action: 'rm' }, project);
      expect((await read()).resources.compose.find((entry) => entry.id === project)?.state).toBe('未创建');
    } finally {
      for (const client of clients) client.end();
      gateway.close();
      try {
        await linux('docker compose -f ' + q(root + '/compose.yaml') + ' -p ' + q(project) +
          ' down >/dev/null 2>&1 || true; docker rm -f ' + q(container) + ' >/dev/null 2>&1 || true; docker network rm ' + q(prefix) +
          ' >/dev/null 2>&1 || true; docker volume rm ' + q(source) + ' ' + q(target) + ' >/dev/null 2>&1 || true; rm -rf -- ' + q(root), '清理隔离资源');
      } finally {
        await rm(local, { recursive: true, force: true });
      }
    }
  },
  240_000,
);
