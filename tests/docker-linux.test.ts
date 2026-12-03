// @vitest-environment node
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Server as SshServer, utils, type Connection } from 'ssh2';
import { expect, it, vi } from 'vitest';
import { DockerManagement } from '../electron/docker-management';
import { checkImageImport } from '../electron/image-import';
import { ImageJobs } from '../electron/images';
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
  '通过回环 SSH 管理真实 Docker 资源并导入镜像包',
  async () => {
    const prefix = 'dc-test-' + randomUUID().slice(0, 8);
    const root = '/tmp/' + prefix;
    const source = prefix + '-source', target = prefix + '-target', container = prefix + '-container';
    const project = prefix + '-compose';
    const composeVolume = project + '_store', restoredVolume = prefix + '-restored';
    const imageRef = prefix + ':import-fixture';
    const volumeHelperTag = prefix + ':busybox-alias';
    const importId = randomUUID();
    const remoteDirectory = root + '/.deploy-center/image-imports';
    const uploadPath = remoteDirectory + '/' + importId + '/image.tar';
    await linux('docker image inspect busybox:1.37 && mkdir -- ' + q(root), '准备隔离 WSL 目录');
    await mkdir(path.resolve('.test-data'), { recursive: true });
    const local = await mkdtemp(path.resolve('.test-data/docker-ssh-'));
    const archive = path.join(local, 'fixture-volume.tar.gz');
    let pickedArchive = archive;
    const imageFile = path.join(local, 'fixture-image.tar');
    let imageBytes = 0;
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
        const session = accept();
        session.on('exec', (allow, _reject, event) => {
          const stream = allow();
          const child = remote('export HOME=' + q(root) + '\n' + event.command);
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
        session.on('sftp', (allow) => {
          const sftp = allow();
          const handle = Buffer.from('fixture-image');
          let bytes: Buffer | undefined;
          let written = 0;
          sftp.on('OPEN', (id, file) => {
            if (file !== uploadPath || !imageBytes || bytes) return sftp.status(id, 4);
            bytes = Buffer.alloc(imageBytes);
            sftp.handle(id, handle);
          });
          sftp.on('WRITE', (id, file, offset, data) => {
            if (!bytes || !file.equals(handle) || offset !== written || data.length + offset > bytes.length) return sftp.status(id, 4);
            data.copy(bytes, offset);
            written += data.length;
            sftp.status(id, 0);
          });
          sftp.on('CLOSE', (id, file) => {
            if (!bytes || !file.equals(handle) || written !== bytes.length) return sftp.status(id, 4);
            // 仅写入本次任务的隔离路径，SHA-256 检查和 docker load 仍走实际应用逻辑。
            const child = remote('umask 077; set -C; cat > ' + q(uploadPath));
            child.stdout.resume();
            child.stderr.resume();
            child.stdin.on('error', () => {});
            child.on('close', (code) => sftp.status(id, code === 0 ? 0 : 4));
            child.stdin.end(bytes);
          });
        });
      }));
    });
    try {
      await new Promise<void>((resolve) => gateway.listen(0, '127.0.0.1', resolve));
      const db = seed();
      const server = { ...db.servers[0], id: prefix, name: prefix, host: '127.0.0.1', port: (gateway.address() as AddressInfo).port, auth: 'password' as const };
      db.servers = [server];
      db.targets = [];
      const manager = new DockerManagement(local, async (entry, credential, signal) => ({
        credential, transport: createTransport(entry, { credential, signal, pins: {}, trust: async () => true }),
      }), async () => pickedArchive, () => undefined);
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
        return outcome;
      };
      const buildContext = root + '/image';
      await linux('mkdir -- ' + q(buildContext) + '\nprintf %s ' + q(prefix) + ' > ' + q(buildContext + '/marker') +
        '\nprintf %s ' + q('FROM scratch\nCOPY marker /fixture\n') + ' > ' + q(buildContext + '/Dockerfile') +
        '\nBUILDX_NO_DEFAULT_ATTESTATIONS=1 docker build --tag ' + q(imageRef) + ' ' + q(buildContext), '构建隔离的单平台测试镜像');
      const exporter = remote('docker image save ' + q(imageRef));
      exporter.stdin.end();
      exporter.stderr.resume();
      await Promise.all([
        pipeline(exporter.stdout, createWriteStream(imageFile, { flags: 'wx' })),
        new Promise<void>((resolve, reject) => {
          exporter.on('error', reject);
          exporter.on('close', (code) => code === 0 ? resolve() : reject(new Error('测试镜像导出失败')));
        }),
      ]);
      imageBytes = (await stat(imageFile)).size;
      await linux('docker image rm ' + q(imageRef), '移除源标签以验证实际导入');
      let imported: ReturnType<ImageJobs['import']> | undefined;
      const imageJobs = new ImageJobs(local, { job: (job) => { imported = structuredClone(job); }, log: () => {} });
      const connect = async () => ({
        transport: createTransport(server, { credential: 'docker-fixture', pins: {}, trust: async () => true }),
      });
      const imageArchive = await imageJobs.archive({ file: imageFile });
      const { transport } = await connect();
      try {
        await transport.connect();
        const check = await checkImageImport(transport, server.name, imageArchive);
        expect(check).toMatchObject({ alreadyPresent: false, remoteDirectory });
        await linux('test ! -e ' + q(remoteDirectory), '确认预检保持只读');
        imageJobs.import(importId, { file: imageFile }, server.name, connect, { ...check, uploadFile: uploadPath });
        await vi.waitFor(() => expect(imageJobs.busy()).toBe(false), { timeout: 60_000, interval: 400 });
        expect(imported?.status, imported?.message).toBe('success');
        expect(imported?.stages.map((stage) => stage.status)).toEqual(Array(6).fill('success'));
        const loadedId = await linux('docker image inspect --format ' + q('{{.Id}}') + ' ' + q(imageRef), '核验已导入镜像');
        expect(loadedId).toBe(imported?.remoteImageId);
        await linux('test ! -e ' + q(path.posix.dirname(uploadPath)), '核对远端临时包和任务目录已清理');
      } finally {
        transport.close();
      }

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
      await linux('docker image tag busybox:1.37 ' + q(volumeHelperTag), '为运行中的镜像添加验收标签');
      const helperId = await linux('docker image inspect --format ' + q('{{.Id}}') + ' busybox:1.37', '读取镜像 ID');
      await operation({ kind: 'image', action: 'untag', id: volumeHelperTag, imageId: helperId });
      expect(await linux('docker image inspect --format ' + q('{{.Id}}') + ' busybox:1.37', '验证保留原镜像标签')).toBe(helperId);
      expect(await linux('docker inspect --format ' + q('{{.State.Running}}') + ' ' + q(container), '验证容器仍在运行')).toBe('true');
      await linux('! docker image inspect ' + q(volumeHelperTag) + ' >/dev/null 2>&1', '验证仅移除指定标签');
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
      await linux('docker exec ' + q(container) + ' dd if=/dev/urandom of=/test/blob bs=1048576 count=2', '生成数据卷备份夹具');
      const originalHash = await linux('docker exec ' + q(container) + ' sha256sum /test/blob', '校验源数据卷');
      await operation({ kind: 'container', id: row.id, action: 'stop' });
      await operation({ kind: 'container', id: row.id, action: 'rm' });
      const backup = await operation({ kind: 'volume', id: source, action: 'backup' });
      const size = (await stat(archive)).size;
      expect(size).toBeGreaterThan(2 * 1024 * 1024);
      expect(backup.volumeTransfer).toMatchObject({ kind: 'backup', bytes: size });
      const restore = await operation({ kind: 'volume', id: target, action: 'restore' }, target);
      expect(restore.volumeTransfer).toMatchObject({ kind: 'restore', bytes: size, total: size });
      expect(await linux('docker run --rm --network none --mount ' + q('type=volume,source=' + target + ',target=/test,readonly') +
        ' busybox:1.37 cat /test/value', '核对恢复内容')).toBe('fixture-value');
      expect(await linux('docker run --rm --network none --mount ' + q('type=volume,source=' + target + ',target=/test,readonly') +
        ' busybox:1.37 sha256sum /test/blob', '核对恢复文件哈希')).toBe(originalHash);

      const yaml = 'services:\n  app:\n    image: busybox:1.37\n    network_mode: none\n    command: ["sleep", "600"]\n    volumes: ["store:/fixture"]\nvolumes:\n  store: {}\n';
      await operation({ kind: 'compose-register', name: project, directory: root, yaml });
      const registry = path.join(local, 'docker-management', 'compose.json');
      const validRegistry = await readFile(registry + '.backup', 'utf8');
      await writeFile(registry, '{damaged');
      const preservedRegistry = await manager.restoreComposeRegistration();
      expect(await readFile(path.join(path.dirname(registry), preservedRegistry), 'utf8')).toBe('{damaged');
      expect(await readFile(registry, 'utf8')).toBe(validRegistry);
      server.user += '-rebound';
      const pending = await read();
      expect(pending.resources.compose.some((entry) => entry.id === project)).toBe(false);
      expect(pending.registrationRebind?.projects).toEqual([{ name: project, files: [root + '/compose.yaml'] }]);
      await operation({ kind: 'compose-rebind', revision: pending.registrationRebind!.revision }, server.name);
      expect(await readFile(registry, 'utf8')).not.toBe(validRegistry);
      expect((await read()).registrationRebind).toBeUndefined();
      const configRead = await manager.read(db, server, 'docker-fixture', { kind: 'compose-config', id: project });
      await expect(manager.read(db, server, 'docker-fixture', { kind: 'compose-file', id: project, index: 0, file: root + '/compose.yaml' }))
        .resolves.toEqual({ kind: 'text', text: yaml });
      await expect(manager.read(db, server, 'docker-fixture', { kind: 'compose-services', id: project }))
        .resolves.toEqual({ kind: 'services', names: ['app'] });
      expect(configRead).toMatchObject({ kind: 'config', yaml });
      if (configRead.kind !== 'config') throw new Error('应返回 Compose 配置');
      await operation({ kind: 'compose', id: project, action: 'save', yaml: yaml.replace('600', '900'), revision: configRead.revision });
      await operation({ kind: 'compose', id: project, action: 'up' });
      expect(manager.listJobs()[0].lines.some((line) => /已创建|已启动|运行中/.test(line))).toBe(true);
      let inventory = await read();
      expect(inventory.resources.compose.find((entry) => entry.id === project)?.state).toBe('运行中');
      expect(inventory.resources.volumes.find((entry) => entry.id === composeVolume)?.composeVolume?.backupBlock).toBeTruthy();
      const blocked = manager.start(db, server, 'docker-fixture', { kind: 'volume', id: composeVolume, action: 'backup-compose' }, composeVolume);
      await vi.waitFor(() => expect(manager.listJobs().find((job) => job.id === blocked.id)?.status).toBe('failed'), { timeout: 20_000 });
      const app = q(project + '-app-1');
      await linux('docker exec ' + app + ' sh -c ' + q('echo compose-marker > /fixture/value'), '写入 Compose 卷测试数据');
      await operation({ kind: 'compose', id: project, action: 'stop' });
      inventory = await read();
      expect(inventory.resources.volumes.find((entry) => entry.id === composeVolume)?.composeVolume).toEqual({ project });
      pickedArchive = path.join(local, 'compose-volume.tar.gz');
      const composeBackup = await operation({ kind: 'volume', id: composeVolume, action: 'backup-compose' }, composeVolume);
      const copy = await operation({ kind: 'volume', id: composeVolume, action: 'restore-copy', name: restoredVolume }, restoredVolume);
      expect(copy.volumeTransfer?.bytes).toBe(composeBackup.volumeTransfer?.bytes);
      for (const volume of [composeVolume, restoredVolume]) {
        expect(await linux('docker run --rm --network none --mount ' + q('type=volume,source=' + volume + ',target=/test,readonly') +
          ' busybox:1.37 cat /test/value', '核对 Compose 卷备份前后内容')).toBe('compose-marker');
      }
      await operation({ kind: 'compose', id: project, action: 'rm' }, project);
      expect((await read()).resources.compose.find((entry) => entry.id === project)?.state).toBe('未创建');

    } finally {
      for (const client of clients) client.end();
      gateway.close();
      try {
        await linux('docker compose -f ' + q(root + '/compose.yaml') + ' -p ' + q(project) +
          ' down >/dev/null 2>&1 || true; docker image rm ' + q(imageRef) + ' >/dev/null 2>&1 || true; docker image rm ' + q(volumeHelperTag) +
          ' >/dev/null 2>&1 || true; docker rm -f ' + q(container) + ' >/dev/null 2>&1 || true; docker network rm ' + q(prefix) +
          ' >/dev/null 2>&1 || true; docker volume rm ' + [source, target, composeVolume, restoredVolume].map(q).join(' ') +
          ' >/dev/null 2>&1 || true; rm -rf -- ' + q(root), '清理隔离资源');
      } finally {
        await rm(local, { recursive: true, force: true });
      }
    }
  },
  300_000,
);
