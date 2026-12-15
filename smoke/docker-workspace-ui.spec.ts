import { desktopEnvironment } from './electron-env';
import { test, expect, _electron as electron } from '@playwright/test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import ssh2 from 'ssh2';
import { seed } from '../src/model';
import type { DockerJob, DockerSnapshot, DockerWrite } from '../src/docker-management';
import type { ImageJob } from '../src/images';
import { expectSearchPlaceholderFits, expectViewport } from './window-size';

test.skip(process.platform !== 'win32', '桌面验收在 Windows 运行');

test('容器管理仅保存验证成功的 SSH 密码，重新进入自动连接', async () => {
  test.setTimeout(60_000);
  await mkdir(path.resolve('.test-data'), { recursive: true });
  const dir = await mkdtemp(path.resolve('.test-data/docker-password-'));
  const password = 'isolated-docker-ssh-fixture';
  const logContainerId = 'd'.repeat(64);
  const networkId = 'b'.repeat(64);
  const clients = new Set<ssh2.Connection>();
  let authenticated = 0;
  let logReads = 0;
  let networkGate: Promise<void> | undefined;
  let releaseNetwork: (() => void) | undefined;
  let failNetworks = false;
  let imageReads = 0;
  const ssh = new ssh2.Server({ hostKeys: [ssh2.utils.generateKeyPairSync('ed25519').private] }, (client) => {
    clients.add(client);
    client.on('error', () => {});
    client.on('close', () => clients.delete(client));
    client.on('authentication', (request) => {
      if (request.method !== 'password' || request.password !== password) return request.reject();
      authenticated++;
      request.accept();
    });
    client.on('ready', () => client.on('session', (accept) => accept().on('exec', async (open, _reject, info) => {
      const stream = open();
      stream.on('error', () => {});
      if (info.command.startsWith("docker 'container' 'logs'")) logReads++;
      if (info.command.startsWith("docker 'image' 'ls'")) imageReads++;
      if (info.command.startsWith("docker 'network' 'ls'")) {
        await networkGate;
        if (failNetworks) {
          stream.stderr.write('permission denied');
          stream.exit(1);
          stream.end();
          return;
        }
      }
      const output = info.command.startsWith("docker 'version'") ? '29.1.3\n'
        : info.command === 'docker compose version --short' ? '2.40.3+ds1-0ubuntu1~24.04.1\n'
        : info.command === 'docker compose ls --all --format json' ? '[]\n'
        : info.command.startsWith("docker 'container' 'ls'") ? logContainerId
        : info.command.startsWith("docker 'container' 'inspect'") ? JSON.stringify({ Id: logContainerId, Name: '/log-fixture', Image: 'sha256:test' })
        : info.command.startsWith("docker 'network' 'ls'") ? JSON.stringify({ ID: networkId, Name: 'bridge-fixture', Driver: 'bridge', Scope: 'local' })
        : info.command.startsWith("docker 'network' 'inspect'") ? JSON.stringify({ id: networkId, config: [{ Subnet: '192.0.2.0/24' }] })
        : info.command.startsWith("docker 'container' 'logs'") ? '2026-12-02T01:02:03.000000000Z 回环日志' : '';
      stream.write(output);
      stream.exit(0);
      stream.end();
    })));
  });
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
    await new Promise<void>((resolve, reject) => { ssh.once('error', reject); ssh.listen(0, '127.0.0.1', resolve); });
    app = await electron.launch({ executablePath: path.resolve('node_modules/electron/dist/electron.exe'), args: [path.resolve('.')],
      env: { ...process.env, DEPLOY_CENTER_DATA_DIR: dir, DEPLOY_CENTER_TESTING: '1' } });
    const page = await app.firstWindow();
    const db = seed();
    const server = { ...db.servers[0], host: '127.0.0.1', user: 'fixture', alias: '', port: (ssh.address() as AddressInfo).port,
      auth: 'password' as const, credentialMode: 'windows' as const };
    db.servers = [server, { ...server, id: 'docker-switch-fixture', name: '切换验收服务器', credentialMode: 'ask' }];
    db.targets = [];
    await page.evaluate((config) => window.deployCenter!.save(config), db);
    await page.reload();
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const enter = async () => {
      await button('容器管理').click();
      await page.getByRole('combobox', { name: '选择服务器' }).selectOption(server.id);
    };
    const supply = async (value: string) => {
      await button('输入 SSH 凭据').click();
      await page.getByLabel('SSH 登录密码', { exact: true }).fill(value);
      await button('连接').click();
    };
    const saved = () => page.evaluate(async (id) => (await window.deployCenter!.load()).savedCredentials.includes(id), server.id);
    await enter();
    await supply('incorrect-fixture');
    await button('信任并继续').click();
    await expect(page.getByText(/认证失败/)).toBeVisible();
    expect(await saved()).toBe(false);
    networkGate = new Promise<void>((resolve) => { releaseNetwork = resolve; });
    await supply(password);
    await expect(button('展开 log-fixture 详情')).toBeVisible();
    await page.getByRole('tab', { name: '网络', exact: true }).click();
    await expect(page.getByRole('table', { name: '网络列表' })).toHaveCount(1);
    await expect(page.getByText('正在读取当前清单…', { exact: true })).toBeVisible();
    releaseNetwork?.();
    networkGate = undefined;
    await expect(button('展开 bridge-fixture 详情')).toBeVisible();
    await expect(page.getByRole('cell', { name: '192.0.2.0/24', exact: true })).toBeVisible();
    await expect.poll(saved).toBe(true);
    failNetworks = true;
    await button('刷新').click();
    await expect(page.getByRole('alert')).toContainText('正在显示上次读取的清单');
    await expect(button('展开 bridge-fixture 详情')).toBeVisible();
    await expect(button('创建网络')).toBeDisabled();
    await page.getByRole('tab', { name: '容器', exact: true }).click();
    await expect(button('展开 log-fixture 详情')).toBeVisible();
    failNetworks = false;
    await expect(button('输入 SSH 凭据')).toHaveCount(0);
    networkGate = new Promise<void>((resolve) => { releaseNetwork = resolve; });
    await button('刷新').click();
    await expect(button('刷新')).toHaveAttribute('aria-busy', 'true');
    await page.getByRole('combobox', { name: '选择服务器' }).selectOption('docker-switch-fixture');
    await expect(button('输入 SSH 凭据')).toBeVisible();
    releaseNetwork?.();
    networkGate = undefined;
    await expect(button('展开 log-fixture 详情')).toHaveCount(0);
    // 切换服务器丢弃旧清单，空闲的只读 SSH 会话仍可复用，页面重载时统一释放。
    expect(clients.size).toBe(1);
    await page.reload();
    await expect.poll(() => clients.size).toBe(0);
    await enter();
    await expect(page.locator('.docker-server-status')).toBeVisible();
    await expect(button('输入 SSH 凭据')).toHaveCount(0);
    await expect.poll(() => page.locator('.docker-header').evaluate((row) => {
      const select = row.querySelector('select')!.getBoundingClientRect();
      const action = row.querySelector('.docker-jobs-button')!.getBoundingClientRect();
      return Math.abs((select.top + select.bottom) - (action.top + action.bottom));
    })).toBeLessThanOrEqual(2);
    const registrationDir = path.join(dir, 'docker-management');
    await mkdir(registrationDir);
    const registrationFile = path.join(registrationDir, 'compose.json');
    await writeFile(registrationFile, '{broken');
    await page.getByRole('tab', { name: '网络', exact: true }).click();
    await button('刷新').click();
    await expect(page.getByRole('alert')).toContainText('容器管理暂时只读');
    await expect(page.getByRole('table', { name: '网络列表' })).toBeVisible();
    await expect(button('创建网络')).toBeDisabled();
    await expect(page.getByRole('alert')).toContainText('未找到可用备份');
    await writeFile(registrationFile + '.backup', '{}');
    await button('刷新').click();
    await button('恢复 Compose 登记').click();
    const recovery = page.getByRole('dialog', { name: '恢复 Compose 登记' });
    await expect(recovery.getByText(/损坏的原文件会留在数据目录/)).toBeVisible();
    await recovery.getByRole('button', { name: '从备份恢复' }).press('Enter');
    await expect(page.locator('.toast')).toContainText('已恢复 Compose 登记');
    expect(await readFile(registrationFile, 'utf8')).toBe('{}');
    await expect(page.getByRole('alert')).toHaveCount(0);
    await expect(button('创建网络')).toBeEnabled();
    const beforeLogs = authenticated;
    await page.getByRole('tab', { name: '容器', exact: true }).click();
    await button('展开 log-fixture 详情').click();
    await button('查看日志').click();
    await expect(page.getByText('回环日志', { exact: true })).toBeVisible();
    await page.getByRole('combobox', { name: '时间范围' }).selectOption('15m');
    await expect(page.getByText('回环日志', { exact: true })).toBeVisible();
    const beforeAutoRefresh = logReads;
    const autoRefresh = page.getByRole('checkbox', { name: '自动刷新' });
    await autoRefresh.check();
    await expect.poll(() => logReads).toBeGreaterThanOrEqual(beforeAutoRefresh + 2);
    await autoRefresh.uncheck();
    expect(authenticated).toBe(beforeLogs + 1);
    for (const client of clients) client.end();
    await expect.poll(() => clients.size).toBe(0);
    await button('刷新').click();
    await expect.poll(() => authenticated).toBe(beforeLogs + 2);
    await expect(page.getByText('回环日志', { exact: true })).toBeVisible();
    await button('返回列表').click();
    await expect.poll(() => clients.size).toBe(0);
    await page.getByRole('tab', { name: '网络', exact: true }).click();
    await expect(button('创建网络')).toBeEnabled();
    const beforeJobImages = imageReads;
    await button('创建网络').click();
    await page.getByLabel('网络名称', { exact: true }).fill('history-fixture');
    await button('下一步').click();
    await button('确认执行').click();
    const networkJob = page.getByRole('dialog', { name: '创建网络 · history-fixture' });
    await expect(networkJob.getByRole('status').filter({ hasText: '已完成' })).toBeVisible();
    const completed = networkJob.locator('[data-log-line]').filter({ hasText: '操作完成' }).locator('time');
    await expect(completed).toHaveText(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
    const completedTime = await completed.textContent();
    await expect.poll(() => networkJob.locator('.log-viewport').evaluate((log) => {
      const content = log.closest('.modal-content')!.getBoundingClientRect();
      const viewport = log.getBoundingClientRect();
      return viewport.height / content.height > 0.65 && content.bottom - viewport.bottom <= 20;
    })).toBe(true);
    // 写操作自身仍完整核对。结束后的页面重读只读取网络及容器引用。
    await expect.poll(() => page.getByRole('button', { name: '刷新', exact: true }).getAttribute('aria-busy')).toBe('false');
    expect(imageReads - beforeJobImages).toBe(1);
    await app.close();
    app = await electron.launch({ executablePath: path.resolve('node_modules/electron/dist/electron.exe'), args: [path.resolve('.')],
      env: { ...process.env, DEPLOY_CENTER_DATA_DIR: dir, DEPLOY_CENTER_TESTING: '1' } });
    const reopened = await app.firstWindow();
    await reopened.getByRole('button', { name: '容器管理', exact: true }).click();
    await reopened.getByRole('button', { name: '任务记录', exact: true }).click();
    const history = reopened.getByRole('dialog', { name: '任务记录', exact: true });
    await expect(history.getByText('创建网络 · history-fixture', { exact: true })).toBeVisible();
    await history.getByRole('button', { name: '查看详情' }).click();
    const detail = reopened.getByRole('dialog', { name: '创建网络 · history-fixture' });
    await expect(detail.getByText('操作完成', { exact: true })).toBeVisible();
    await expect(detail.locator('[data-log-line]').filter({ hasText: '操作完成' }).locator('time')).toHaveText(completedTime!);
  } finally {
    releaseNetwork?.();
    await app?.close();
    for (const client of clients) client.end();
    ssh.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('容器管理保留布局与焦点，镜像导入继承服务器，正式操作需要确认', async ({}, info) => {
  test.setTimeout(90_000);
  await mkdir(path.resolve('.test-data'), { recursive: true });
  const dir = await mkdtemp(path.resolve('.test-data/docker-ui-'));
  const env = desktopEnvironment({ DEPLOY_CENTER_DATA_DIR: dir, DEPLOY_CENTER_TESTING: '1' });
  const app = await electron.launch({
    executablePath: path.resolve('node_modules/electron/dist/electron.exe'),
    args: [path.resolve('.')], env,
  });
  try {
    const page = await app.firstWindow();
    const db = seed();
    db.servers = [{ ...db.servers[0], auth: 'alias', alias: 'fixture-only', name: 'Docker 验收服务器' }];
    db.targets = [];
    await page.evaluate((config) => window.deployCenter!.save(config), db);
    const containerName = 'dify-test-nginx-edge-proxy-long-name-container-list-fixture-1';
    const imageName = 'registry.example.invalid/deployment/integration/dify-edge/nginx:2026.12-alpine';
    const ports = ['0.0.0.0:9444 → 443/tcp', ':::9444 → 443/tcp', '0.0.0.0:9989 → 80/tcp', ':::9989 → 80/tcp', '0.0.0.0:8080 → 8080/tcp'];
    const portBindings = ports.join('、');
    const containerId = 'a'.repeat(64);
    const imageId = 'sha256:' + 'b'.repeat(64);
    const mount = '/srv/目录、带符号/very-long-workspace/test/container/files';
    const snapshot: DockerSnapshot = {
      engine: '29.1.3', compose: '2.40.3', production: true,
      resources: {
        containers: [{
          id: containerId, name: containerName, subtitle: imageName, state: '运行中', tone: 'good',
          running: true, protected: '由部署目标管理', columns: ['部署目标', portBindings],
          facts: [['容器 ID', containerId], ['端口映射', portBindings]], ports,
          mounts: [{ source: mount, destination: '/app/data', type: 'bind', readonly: true }, { source: 'example_volume', destination: '/app/logs', type: 'volume', readonly: false }],
        }, ...Array.from({ length: 18 }, (_, index) => ({
          id: 'container-' + index, name: 'fixture-container-' + index, state: '已停止', columns: ['独立容器', '—'] as [string, string], facts: [],
        }))],
        images: [{
          id: 'nginx:alpine', name: 'nginx:alpine', state: '使用中', columns: ['28 MB', 'sha256:fixture'],
          imageTagCount: 2, facts: [['镜像 ID', imageId]], lists: [{ label: '引用容器', values: [containerName] }],
        }, {
          id: 'nginx:keep', name: 'nginx:keep', state: '使用中', columns: ['28 MB', 'sha256:fixture'],
          imageTagCount: 2, facts: [['镜像 ID', imageId]], lists: [{ label: '引用容器', values: [containerName] }],
        }, {
          id: 'fixture-cache:keep', name: 'fixture-cache:keep', state: '未使用', removable: true, columns: ['1 MB', ''], facts: [['镜像 ID', 'sha256:' + 'd'.repeat(64)]],
        }, {
          id: 'sha256:' + 'e'.repeat(64), name: 'sha256:' + 'e'.repeat(12), state: '未使用', removable: true, columns: ['1 MB', ''],
          facts: [['镜像 ID', 'sha256:' + 'e'.repeat(64)]],
        }],
        compose: [
          { id: 'all-running', name: 'all-running', state: '运行中', tone: 'good', columns: ['3', '3'], facts: [], containerCounts: { running: 3, total: 3 } },
          { id: 'part-running', name: 'part-running', state: '部分运行', tone: 'warn', columns: ['3', '3'], facts: [],
            configFiles: ['/srv/compose.yaml', '/srv/override.yaml'], members: ['container-0'], containerCounts: { running: 2, total: 3 } },
        ],
        networks: [
          { id: 'bridge', name: 'bridge', state: 'bridge', columns: ['172.29.0.0/24', '0'], protected: '系统默认网络', facts: [] },
          { id: 'fixture-net', name: 'fixture-net', state: 'bridge', columns: ['192.168.128.0/24', '1'],
            members: ['container-1'], facts: [['子网', '192.168.128.0/24']] },
        ],
        volumes: [
          { id: 'data', name: 'data', state: 'local', columns: ['未使用', 'local'], protected: '由 Compose 项目管理', facts: [],
            composeVolume: { project: 'fixture-stack', backupBlock: '请先停止所有引用此卷的 Compose 容器。' } },
          { id: 'c'.repeat(64), name: 'c'.repeat(64), state: 'local', columns: ['未使用', 'local'], removable: true, facts: [] },
          { id: 'volume-used', name: 'volume-used', state: 'local', columns: ['使用中', 'local'], members: ['container-1'],
            lists: [{ label: '引用容器', values: ['fixture-container-1'] }], facts: [] },
        ],
      },
    };
    await app.evaluate(({ ipcMain }, fixture) => {
      ipcMain.removeHandler('deploy:copy-text');
      const copies = ['a'.repeat(64), 'b'.repeat(64), 'c'.repeat(64)];
      ipcMain.handle('deploy:copy-text', (_event, value) => {
        if (value !== copies.shift()) throw new Error('复制内容应为没有前缀的完整 ID');
      });
      let job: DockerJob | undefined;
      let imageLists = 0;
      let samples = 0;
      let automaticReads = 0;
      let retriedConfig = false;
      const records: DockerJob[] = [
        { id: 'recent-done', server: 'Docker 验收服务器', title: '拉取验收镜像', status: 'done', started: 1, canCancel: false, lines: [] },
        { id: 'recent-volume', server: 'Docker 验收服务器', title: '恢复验收数据卷', status: 'done', started: 2, canCancel: false, lines: ['旧版日志'],
          volumeTransfer: { kind: 'restore', bytes: 2 * 1024 * 1024, total: 2 * 1024 * 1024 } },
        { id: 'recent-unknown', server: 'Docker 验收服务器', title: '验收应用配置', target: 'fixture-stack', status: 'unknown', started: 1, canCancel: false, lines: [] },
        { id: 'other-unknown', server: '已移除的验收服务器', title: '另一台服务器的任务', status: 'unknown', started: 1, canCancel: false, lines: [] },
      ];
      ipcMain.removeHandler('deploy:docker-read');
      ipcMain.removeHandler('deploy:resolve-alias');
      ipcMain.handle('deploy:resolve-alias', () => ({ host: '192.0.2.25', user: 'test', port: 22 }));
      ipcMain.handle('deploy:docker-read', (_event, _server, _secret, request) => {
        if (request.kind === 'monitor') {
          samples++;
          if (samples === 3) throw new Error('模拟资源采样失败');
          return { kind: 'monitor', sampledAt: 1000 * samples, listCurrent: true, rows: [
            { id: fixture.resources.containers[0].id, name: fixture.resources.containers[0].name, cpu: 2.5,
              state: 'running', memory: { used: 1024, total: 2048 }, network: { received: 1024 * samples, sent: 2048 * samples } },
            { id: 'd'.repeat(64), name: '另一容器', cpu: 18.1, state: 'running', memory: { used: 512, total: 2048 } },
            ...(samples === 1 ? [{ id: 'e'.repeat(64), name: '外部停止容器', state: 'exited' }] : []),
          ] };
        }
        if (request.kind === 'logs' && request.range) {
          if (request.since || request.range.from !== new Date('2026-12-02T09:00').toISOString() ||
            request.range.to !== new Date('2026-12-02T10:00').toISOString()) throw new Error('自定义时段应按本机时间转换为 UTC');
          return { kind: 'text', text: '2026-12-02T01:02:04.000000000Z Historical fixture' };
        }
        if (request.kind === 'logs' && request.since === '24h') {
          automaticReads++;
          if (automaticReads === 2) throw new Error('模拟连接中断');
          return { kind: 'text', text: automaticReads === 1 ? 'Last successful read' : 'Recovered log' };
        }
        if (request.kind === 'logs' && request.since === '1h') return {
          kind: 'text',
          text: Array.from({ length: 80 }, (_, index) => `[WARN] 验收容器日志 ${index}`).join('\n'),
        };
        if (request.kind === 'logs') return { kind: 'text', text: request.since === '15m'
          ? '2026-12-02T01:02:04.000000000Z \x1b[32mFiltered\x1b[0m fixture'
          : '2026-12-02T01:02:03.000000000Z 2026-12-02 09:02:03.123 INFO An isolated log line with enough text to check the console width.\n  at fixture.source\n2026-12-02T01:02:03.000000000Z A same-time fixture' };
        if (request.kind === 'compose-config') {
          if (!retriedConfig) { retriedConfig = true; throw new Error('模拟读取配置失败'); }
          return { kind: 'config', yaml: 'services: {}', revision: 'fixture-revision' };
        }
        if (request.kind === 'compose-file') return { kind: 'text', text: request.index === 1 && request.file === '/srv/override.yaml'
          ? 'services: {override: {}}' : 'services: {base: {}}' };
        if (request.kind === 'compose-services') return { kind: 'services', names: ['api'] };
        if (request.kind === 'storage') return { kind: 'storage', rows: [{ name: 'Local Volumes', total: '1', active: '0', size: '1 MB', reclaimable: '1 MB' }] };
        return { kind: 'list', snapshot: fixture };
      });
      ipcMain.removeHandler('deploy:docker-start');
      ipcMain.handle('deploy:docker-start', (_event, _server, _secret, request: DockerWrite, confirmation) => {
        if (request.kind !== 'run' || request.config.name !== 'preview-fixture' || request.config.ports[0]?.address !== '' || confirmation !== 'Docker 验收服务器')
          throw new Error('断言容器配置与正式服务器确认');
        if (request.config.env.find((entry) => entry.key === 'ENV_FILE_ONLY')?.value !== 'edited-imported-value')
          throw new Error('提交的配置应使用导入后编辑的变量值');
        job = { id: 'job', server: 'Docker 验收服务器', title: '运行容器 · preview-fixture',
          status: 'done', started: Date.now(), canCancel: false,
          lines: ['资源核对通过，操作已执行，远端状态已返回。', '操作完成'] };
        return job;
      });
      ipcMain.removeHandler('deploy:docker-jobs');
      ipcMain.handle('deploy:docker-jobs', () => job ? [job, ...records] : records);
      ipcMain.removeHandler('deploy:image-list');
      ipcMain.handle('deploy:image-list', () => {
        if (++imageLists === 1) throw new Error('模拟镜像任务读取失败');
        const jobs: ImageJob[] = [
          { id: 'recent-unknown', name: '验收本机构建', kind: 'build', status: 'interrupted', started: 2, finished: 3,
            stages: [{ name: '构建阶段夹具', status: 'failed' }] },
          { id: 'import-fixture', name: '验收镜像导入', kind: 'import', status: 'success', started: 1, finished: 2,
            stages: [], server: 'Docker 验收服务器', remoteImageId: 'sha256:' + 'b'.repeat(64) },
        ];
        return { jobs, directory: 'data/images' };
      });
      ipcMain.removeHandler('deploy:image-logs');
      ipcMain.handle('deploy:image-logs', () => [{ offset: 0, text: '验收镜像任务日志\n', time: Date.now(), step: '构建阶段夹具' }]);
    }, snapshot);
    await page.reload();
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const tab = (name: string) => page.getByRole('tablist', { name: '容器管理', exact: true }).getByRole('tab', { name, exact: true });
    const chooseServer = async () => {
      const picker = page.getByRole('combobox', { name: '选择服务器', exact: true });
      await expect(picker).toHaveValue('');
      await expect(page.getByText('请先选择服务器。')).toBeVisible();
      await expect(page.getByRole('table', { name: '容器列表' })).toHaveCount(0);
      await expect(picker.locator('option')).toHaveText(['请选择服务器', '192.0.2.25']);
      await picker.selectOption(db.servers[0].id);
    };
    const checkRowLayout = async () => {
      const row = page.locator('.docker-record').first();
      await expect(row).toBeVisible();
      await expect.poll(() => row.evaluate((record) => {
        const scroll = record.closest('.docker-table-wrap')!;
        const identity = record.querySelector('.docker-identity-line > strong')!;
        const image = record.querySelector('.docker-identity-text > small')!;
        const actions = record.querySelector('.docker-actions')!;
        const bounds = scroll.getBoundingClientRect();
        return {
          compact: record.getBoundingClientRect().height <= 56,
          nameClipped: identity.scrollWidth > identity.clientWidth,
          imageClipped: image.scrollWidth > image.clientWidth,
          rowFits: scroll.scrollWidth <= scroll.clientWidth + 1 && actions.getBoundingClientRect().right <= bounds.right + 1,
        };
      })).toEqual({ compact: true, nameClipped: true, imageClipped: true, rowFits: true });
      await expect(button(containerName + ' 的更多操作')).toBeInViewport({ ratio: 1 });
    };
    const checkToolbarAlignment = async (allControls = false) => {
      const selector = 'input[type="search"], select' + (allControls ? ', .docker-updated, .docker-group-option, button' : '');
      await expect.poll(() => page.locator('.docker-toolbar').evaluate((toolbar, query) => {
        const centers = [...toolbar.querySelectorAll(query)].map((control) => {
          const { top, bottom } = control.getBoundingClientRect();
          return (top + bottom) / 2;
        });
        return Math.max(...centers) - Math.min(...centers);
      }, selector)).toBeLessThanOrEqual(1);
    };
    // 首次进入的首帧就应展示容器管理外壳及选服入口。
    const firstFrame = await button('容器管理').evaluate(async (entry) => {
      (entry as HTMLButtonElement).click();
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      return {
        title: document.querySelector('#content-area h1')?.textContent,
        server: !!document.querySelector('#content-area select[aria-label="选择服务器"]'),
      };
    });
    expect(firstFrame).toEqual({ title: '容器管理', server: true });
    await expect(button('镜像工具')).toHaveCount(0);
    await chooseServer();
    await expect(page.getByText('Docker 29.1.3', { exact: true })).toBeVisible();
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1000, 650));
    await expectViewport(page, 1000, 650);
    await checkRowLayout();
    await button('资源监控').click();
    const monitor = page.getByRole('table', { name: '容器资源用量' });
    await expect(monitor.locator('tbody tr').first()).toContainText('另一容器');
    await expect(monitor.getByRole('row', { name: /外部停止容器/ })).toContainText('已停止');
    await button('内存').click();
    await expect(monitor.locator('tbody tr').first()).toContainText(containerName);
    await expect(monitor.getByText('等待下一次采样', { exact: true })).toBeVisible();
    await button('刷新容器资源').click();
    await expect(monitor.getByText('估算 1 KB/s / 2 KB/s', { exact: true })).toBeVisible();
    await expect(monitor.getByRole('row', { name: /外部停止容器/ })).toHaveCount(0);
    await button('刷新容器资源').click();
    await expect(page.getByRole('alert')).toContainText('正在显示上次成功采样');
    await expect(monitor.getByText('估算 1 KB/s / 2 KB/s', { exact: true })).toBeVisible();
    await expect(page.getByRole('checkbox', { name: '自动刷新' })).not.toBeChecked();
    await button('返回容器列表').click();
    await expect(monitor).toHaveCount(0);
    await button('任务记录').click();
    const jobList = page.getByRole('dialog', { name: '任务记录', exact: true });
    const jobServer = jobList.getByRole('combobox', { name: '服务器', exact: true });
    const jobResult = jobList.getByRole('combobox', { name: '执行结果', exact: true });
    const jobKind = jobList.getByRole('combobox', { name: '类型', exact: true });
    const jobSearch = jobList.getByRole('searchbox', { name: '搜索任务' });
    await expectSearchPlaceholderFits(jobSearch);
    await expect(jobList.getByText('另一台服务器的任务', { exact: true })).toBeVisible();
    await expect(jobList.getByRole('alert')).toContainText('模拟镜像任务读取失败');
    await jobList.getByRole('button', { name: '重新读取镜像任务' }).click();
    await expect(jobList.getByText('验收镜像导入', { exact: true })).toBeVisible();
    await jobKind.selectOption('build');
    await jobResult.selectOption('interrupted');
    await jobSearch.fill('本机构建');
    const buildTask = jobList.getByRole('button', { name: '查看详情', exact: true });
    await expect(buildTask).toHaveCount(1);
    await buildTask.press('Enter');
    await expect(jobList).toBeHidden();
    await expect(page.getByRole('tablist', { name: '镜像工具' })).toHaveCount(0);
    await expect(page.getByRole('heading', { level: 1, name: /验收本机构建 · 镜像构建/ })).toBeVisible();
    const buildDetail = page.locator('.image-workspace');
    await expect(buildDetail.getByRole('group', { name: '构建阶段' })
      .getByRole('button', { name: '构建阶段夹具 · 构建中断' })).toBeVisible();
    await expect(buildDetail.getByText('验收镜像任务日志', { exact: true })).toBeVisible();
    await buildDetail.getByRole('button', { name: '返回任务记录' }).press('Enter');
    await expect(buildTask).toBeFocused();
    await expect(jobKind).toHaveValue('build');
    await expect(jobResult).toHaveValue('interrupted');
    await expect(jobSearch).toHaveValue('本机构建');
    await jobList.getByRole('button', { name: '清空筛选' }).click();
    await jobServer.selectOption('Docker 验收服务器');
    await jobResult.selectOption('unknown');
    await jobSearch.fill(' FIXTURE-STACK ');
    await expect(jobList.getByRole('status')).toContainText('匹配 1 条任务');
    const viewJob = jobList.getByRole('button', { name: '查看详情', exact: true });
    await expect(viewJob).toHaveCount(1);
    await viewJob.click();
    const backToJobs = button('返回任务记录');
    await expect(backToJobs).toBeFocused();
    await backToJobs.click();
    await expect(viewJob).toBeFocused();
    await expect(jobServer).toHaveValue('Docker 验收服务器');
    await expect(jobResult).toHaveValue('unknown');
    await expect(jobSearch).toHaveValue(' FIXTURE-STACK ');
    await jobResult.selectOption('cancelled');
    await expect(jobList.getByText('没有符合筛选条件的任务。')).toBeVisible();
    await jobList.getByRole('button', { name: '清空筛选' }).click();
    await expect(jobSearch).toBeFocused();
    await expect(viewJob).toHaveCount(6);
    await jobSearch.fill('恢复验收数据卷');
    await viewJob.press('Enter');
    const volumeTransfer = page.getByRole('dialog', { name: '恢复验收数据卷' });
    await expect(volumeTransfer.getByText('2.0 MB / 2.0 MB', { exact: true })).toBeVisible();
    await expect(volumeTransfer.locator('[data-log-line]').filter({ hasText: '旧版日志' }).locator('time')).toHaveText('—');
    await expect(volumeTransfer.getByRole('progressbar')).toHaveCount(0);
    await backToJobs.press('Enter');
    await jobList.getByRole('button', { name: '清空筛选' }).click();
    await jobList.getByRole('button', { name: '关闭', exact: true }).click();
    const tableScroll = page.locator('.docker-table-wrap');
    await tableScroll.evaluate((scroll) => { scroll.scrollTop = 300; });
    await expect.poll(() => tableScroll.evaluate((scroll) =>
      Math.abs(scroll.querySelector('thead th')!.getBoundingClientRect().top - scroll.getBoundingClientRect().top))).toBeLessThanOrEqual(1);
    await expect(page.getByRole('searchbox', { name: '搜索容器' })).toBeInViewport({ ratio: 1 });
    await tableScroll.evaluate((scroll) => { scroll.scrollTop = 0; });
    await page.screenshot({ path: info.outputPath('container-management.png') });
    const tableWidth = () => page.getByRole('table', { name: '容器列表' }).evaluate((table) => table.getBoundingClientRect().width);
    const widthBeforeDetails = await tableWidth();
    const more = button(containerName + ' 的更多操作');
    await more.click();
    await expect(page.getByRole('menuitem', { name: '停止', exact: true })).toBeDisabled();
    await page.keyboard.press('Escape');
    await button('展开 ' + containerName + ' 详情').press('Enter');
    await expect(page.getByText('由部署目标管理')).toBeVisible();
    await expect(button('关闭资源详情')).toBeFocused();
    expect(await tableWidth()).toEqual(widthBeforeDetails);
    await button('展开 fixture-container-0 详情').click();
    await expect(page.getByRole('complementary', { name: 'fixture-container-0' })).toBeVisible();
    await button('展开 ' + containerName + ' 详情').click();
    const drawer = page.getByRole('complementary', { name: containerName });
    await expect(drawer.getByRole('button', { name: '停止', exact: true })).toHaveClass(/\bstop-action\b/);
    await expect(drawer.locator('.docker-detail-tags li')).toHaveCount(4);
    await button('查看全部 5 项').click();
    await expect(drawer.locator('.docker-detail-tags li')).toHaveCount(ports.length);
    await expect(drawer.getByText(mount, { exact: true })).toBeVisible();
    await expect(drawer.getByText(containerId, { exact: true })).toBeHidden();
    await expect(drawer.getByText('aaaaaaaaaaaa…', { exact: true })).toBeVisible();
    await button('复制容器 ID').click();
    await expect(page.locator('.toast')).toContainText('已复制');
    await expect(drawer.getByText(containerId, { exact: true })).toHaveCount(0);
    await expect(page.locator('.toast')).toHaveCount(0);
    await page.screenshot({ path: info.outputPath('container-details.png') });
    await expect(button('查看日志 · ' + containerName)).toHaveCount(0);
    await drawer.getByRole('button', { name: '查看日志', exact: true }).click();
    await expect(page.getByRole('heading', { name: '容器日志 · ' + containerName })).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    const containerLog = page.getByRole('log', { name: '容器日志内容' });
    await expect(containerLog.getByText(/^2026-12-02 09:02:03\.123 INFO An isolated log line/)).toBeVisible();
    await expect(containerLog.locator('[data-log-line] time, [data-log-line] .log-level')).toHaveCount(0);
    const range = page.getByRole('combobox', { name: '时间范围' });
    await expect(range).toHaveValue('');
    const logLevel = page.getByRole('combobox', { name: '日志级别' });
    const follow = page.getByRole('checkbox', { name: '跟随最新' });
    await expect(button('复制已加载日志')).toHaveCount(0);
    await expect.poll(() => logLevel.evaluate((select) => {
      const control = select.nextElementSibling?.getBoundingClientRect();
      const level = select.getBoundingClientRect();
      return !!control && control.left > level.right && control.top >= level.top && control.bottom <= level.bottom;
    })).toBe(true);
    await range.selectOption('1h');
    await follow.check();
    await logLevel.selectOption('warning');
    const search = page.getByRole('textbox', { name: '搜索日志' });
    await search.fill('验收容器日志');
    const viewport = page.getByRole('log', { name: '容器日志内容' });
    const last = viewport.getByText('[WARN] 验收容器日志 79', { exact: true });
    await expect(last).toBeInViewport();
    await viewport.hover();
    await page.mouse.wheel(0, -5000);
    const jump = button('回到最新 ↓');
    await expect(jump).toBeVisible();
    await expect(follow).not.toBeChecked();
    await expect(jump).toHaveCSS('position', 'absolute');
    await page.screenshot({ path: info.outputPath('container-logs-jump.png') });
    await jump.click();
    await expect(last).toBeInViewport();
    await expect(follow).toBeChecked();
    await expect(jump).toHaveCount(0);
    await expect(logLevel).toHaveValue('warning');
    await expect(search).toHaveValue('验收容器日志');
    await range.selectOption('15m');
    await expect(page.getByText('Filtered fixture', { exact: true })).toBeVisible();
    await expect(page.getByText(/An isolated log line/)).toHaveCount(0);
    const exportFile = path.join(dir, 'docker-export-fixture.log');
    await app.evaluate(({ dialog }, file) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: file });
    }, exportFile);
    await logLevel.selectOption('error');
    await expect(page.getByText('Filtered fixture', { exact: true })).toHaveCount(0);
    await button('导出已加载日志').press('Enter');
    await expect(page.locator('.toast')).toContainText('已导出容器日志');
    expect(await readFile(exportFile, 'utf8')).toBe('2026-12-02T01:02:04.000000000Z \x1b[32mFiltered\x1b[0m fixture');
    await logLevel.selectOption('all');
    await range.selectOption('custom');
    const customRange = page.getByRole('form', { name: '自定义日志时间' });
    const start = customRange.getByLabel('开始时间');
    const end = customRange.getByLabel('结束时间');
    await start.fill('2026-12-02T09:00');
    await end.fill('2026-12-02T08:00');
    await customRange.getByRole('button', { name: '查询' }).click();
    await expect(page.getByRole('alert')).toContainText('开始时间须早于结束时间');
    await expect(button('导出已加载日志')).toBeDisabled();
    await end.fill('2026-12-02T10:00');
    await customRange.getByRole('button', { name: '查询' }).press('Enter');
    await expect(page.getByText('Historical fixture', { exact: true })).toBeVisible();
    await expect(page.getByRole('checkbox', { name: '自动刷新' })).toHaveCount(0);
    await range.selectOption('24h');
    await expect(page.getByText('Last successful read', { exact: true })).toBeVisible();
    await page.getByRole('checkbox', { name: '自动刷新' }).check();
    await expect(page.getByRole('alert')).toContainText('自动刷新已暂停');
    await expect(page.getByText('Last successful read', { exact: true })).toBeVisible();
    await button('刷新').click();
    await expect(page.getByText('Recovered log', { exact: true })).toBeVisible();
    await page.getByRole('checkbox', { name: '自动刷新' }).uncheck();
    await range.selectOption('');
    await expect(page.getByText(/An isolated log line/)).toBeVisible();
    await expect.poll(() => page.locator('.docker-container-logs').evaluate((console) => {
      const viewport = console.querySelector('.log-viewport')!;
      return viewport.clientWidth / console.clientWidth;
    })).toBeGreaterThan(0.95);
    await page.screenshot({ path: info.outputPath('container-logs.png') });
    await button('返回列表').click();
    await expect(drawer).toBeVisible();
    await expect(drawer.getByRole('button', { name: '查看日志', exact: true })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(drawer).toBeHidden();
    await expect(button('展开 ' + containerName + ' 详情')).toBeFocused();
    await tab('容器').press('ArrowRight');
    await expect(tab('镜像')).toBeFocused();
    const imageTable = page.getByRole('table', { name: '镜像列表' });
    await expect(imageTable.getByText('bbbbbbbbbbbb…', { exact: true })).toHaveCount(2);
    await expect(button('运行容器 · nginx:alpine')).toHaveCount(0);
    await button('展开 nginx:alpine 详情').click();
    const detail = page.getByRole('complementary', { name: 'nginx:alpine' });
    await expect(detail.getByText(containerName, { exact: true })).toBeVisible();
    await expect(detail.getByText('镜像 ID', { exact: true })).toBeVisible();
    await expect(detail.getByText('bbbbbbbbbbbb…', { exact: true })).toBeVisible();
    await expect(detail.getByText(imageId.slice(7), { exact: true })).toHaveCount(0);
    await detail.getByRole('button', { name: '运行容器', exact: true }).click();
    const imageRunForm = page.getByRole('dialog', { name: '运行容器', exact: true });
    await expect(imageRunForm.getByRole('combobox', { name: '镜像' })).toHaveValue('nginx:alpine');
    await imageRunForm.getByRole('button', { name: '取消' }).click();
    await detail.getByRole('button', { name: '更多操作' }).press('Enter');
    await page.getByRole('menuitem', { name: '移除标签' }).click();
    const removeTag = page.getByRole('dialog', { name: '移除标签' });
    await expect(removeTag.getByText('nginx:alpine', { exact: true })).toBeVisible();
    await expect(removeTag.getByText(/后续按此标签启动或部署时/)).toBeVisible();
    await expect(removeTag.getByRole('button', { name: '确认执行' })).toBeDisabled();
    await removeTag.getByRole('button', { name: '取消', exact: true }).click();
    const idField = detail.locator('.docker-detail-id');
    const idBounds = await idField.boundingBox();
    await button('复制镜像 ID').click();
    await expect(page.locator('.toast')).toContainText('已复制');
    await expect(detail.getByText('已复制', { exact: true })).toHaveCount(0);
    expect(await idField.boundingBox()).toEqual(idBounds);
    await tab('Compose 项目').click();
    await expectSearchPlaceholderFits(page.locator('.docker-toolbar').getByRole('searchbox'));
    await checkToolbarAlignment(true);
    await page.screenshot({ path: info.outputPath('compose-search-toolbar.png') });
    const composeTable = page.getByRole('table', { name: 'Compose 项目列表' });
    await expect(composeTable.locator('.docker-state-good .docker-state-count')).toHaveText('3/3');
    await expect(composeTable.locator('.docker-state-warn .docker-state-count')).toHaveText('2/3');
    const composeYaml = 'services: {app: {image: nginx}}';
    await button('导入 Compose').click();
    const importForm = page.getByRole('dialog', { name: '导入 Compose', exact: true });
    await importForm.getByLabel('项目名称', { exact: true }).fill('fixture-compose');
    await importForm.getByLabel('服务器项目目录', { exact: true }).fill('/srv/fixture-compose');
    await importForm.getByLabel('选择本机 YAML', { exact: true }).setInputFiles({
      name: 'compose.yaml', mimeType: 'text/yaml', buffer: Buffer.from(composeYaml),
    });
    await expect(importForm.getByLabel('compose.yaml', { exact: true })).toHaveValue(composeYaml);
    await importForm.getByRole('button', { name: '下一步' }).click();
    const importReview = page.getByRole('dialog', { name: '确认导入 Compose' });
    await importReview.getByLabel('输入 Docker 验收服务器 确认', { exact: true }).fill('Docker 验收服务器');
    await importReview.getByRole('button', { name: '返回编辑' }).click();
    await expect(importForm.getByLabel('项目名称', { exact: true })).toHaveValue('fixture-compose');
    await expect(importForm.getByLabel('服务器项目目录', { exact: true })).toHaveValue('/srv/fixture-compose');
    await expect(importForm.getByLabel('compose.yaml', { exact: true })).toHaveValue(composeYaml);
    await importForm.getByRole('button', { name: '下一步' }).click();
    await expect(importReview.getByRole('button', { name: '确认执行' })).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(importForm).toBeVisible();
    await importForm.getByRole('button', { name: '取消' }).click();
    const discardDraft = page.getByRole('dialog', { name: '放弃本次修改？' });
    await discardDraft.getByRole('button', { name: '继续编辑' }).click();
    await expect(importForm.getByLabel('compose.yaml', { exact: true })).toHaveValue(composeYaml);
    await importForm.getByRole('button', { name: '取消' }).click();
    await discardDraft.getByRole('button', { name: '放弃修改' }).click();
    await button('展开 all-running 详情').click();
    await button('查看配置').click();
    const editableConfig = page.getByRole('dialog', { name: 'Compose 配置 · all-running' });
    await expect(editableConfig.getByRole('alert')).toContainText('模拟读取配置失败');
    await expect(editableConfig.getByRole('button', { name: '应用配置', exact: true })).toBeDisabled();
    await editableConfig.getByRole('button', { name: '重试读取' }).click();
    await editableConfig.getByRole('textbox', { name: '配置文件' }).fill(composeYaml);
    await expect(editableConfig.getByRole('button', { name: '应用配置', exact: true })).toBeDisabled();
    await expect(editableConfig.getByRole('button', { name: '保存配置', exact: true })).toBeEnabled();
    await editableConfig.getByRole('button', { name: '保存配置', exact: true }).click();
    const composeReview = page.getByRole('dialog', { name: '确认保存 Compose 配置' });
    const diff = composeReview.getByRole('list', { name: '配置差异' });
    await expect(diff.locator('[data-kind="removed"] code')).toHaveText('services: {}');
    await expect(diff.locator('[data-kind="added"] code')).toHaveText(composeYaml);
    await expect(composeReview.getByRole('button', { name: '确认执行' })).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(editableConfig.getByRole('textbox', { name: '配置文件' })).toHaveValue(composeYaml);
    await expect(editableConfig.getByRole('button', { name: '保存配置', exact: true })).toBeEnabled();
    await page.keyboard.press('Escape');
    await discardDraft.getByRole('button', { name: '放弃修改' }).click();
    await button('展开 part-running 详情').click();
    await expect.poll(() => page.locator('.docker-drawer-actions').evaluate((footer) => {
      const top = [...footer.querySelectorAll('button')].map((button) => button.getBoundingClientRect().top);
      return Math.max(...top) - Math.min(...top);
    })).toBeLessThanOrEqual(1);
    await expect(page.getByText('api · 未创建', { exact: true })).toBeVisible();
    await expect(button('停止项目')).toHaveCSS('background-color', 'rgb(220, 38, 38)');
    await button('停止项目').click();
    await expect(page.getByRole('dialog', { name: '停止项目' }).getByRole('button', { name: '确认执行' }))
      .toHaveCSS('background-color', 'rgb(220, 38, 38)');
    await page.keyboard.press('Escape');
    await button('服务与日志').click();
    const memberActions = page.getByRole('dialog', { name: '服务与日志 · part-running' });
    await expect(memberActions.getByRole('button', { name: '启动', exact: true })).toBeEnabled();
    await expect(memberActions.getByRole('button', { name: '停止', exact: true })).toBeDisabled();
    await expect(memberActions.getByRole('button', { name: '停止', exact: true })).toHaveClass(/\bstop-action\b/);
    await expect(memberActions.getByRole('button', { name: '重启', exact: true })).toBeDisabled();
    expect(await memberActions.locator('[data-docker-lifecycle]').evaluateAll((buttons) =>
      new Set(buttons.map((element) => getComputedStyle(element).backgroundColor)).size)).toBe(3);
    expect(await memberActions.locator('[data-docker-lifecycle]').evaluateAll((buttons) =>
      buttons.map((element) => getComputedStyle(element).color))).toEqual(Array(3).fill('rgb(255, 255, 255)'));
    await memberActions.getByRole('button', { name: '日志', exact: true }).press('Enter');
    await expect(page.getByRole('heading', { name: '容器日志 · fixture-container-0' })).toBeVisible();
    await button('返回列表').press('Enter');
    await expect(memberActions.getByRole('button', { name: '日志', exact: true })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(button('应用配置')).toHaveCount(0);
    await button('查看配置').click();
    const composeConfig = page.getByRole('dialog', { name: 'Compose 配置 · part-running' });
    await expect(composeConfig.getByText('/srv/override.yaml')).toBeVisible();
    await composeConfig.getByRole('button', { name: '/srv/override.yaml', exact: true }).press('Enter');
    await expect(composeConfig.getByLabel('只读配置内容')).toContainText('services: {override: {}}');
    await composeConfig.getByRole('button', { name: '/srv/compose.yaml', exact: true }).click();
    await expect(composeConfig.getByLabel('只读配置内容')).toContainText('services: {base: {}}');
    await composeConfig.getByRole('button', { name: '应用配置', exact: true }).click();
    await expect(page.getByRole('dialog', { name: '应用配置' }).getByRole('button', { name: '确认执行' })).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(composeConfig).toBeVisible();
    await composeConfig.getByRole('button', { name: '关闭', exact: true }).last().click();
    await button('关闭资源详情').click();
    await tab('网络').click();
    await expect.poll(() => button('展开 bridge 详情').locator('.docker-identity-line').evaluate((line) => {
      const name = line.querySelector('strong')!.getBoundingClientRect();
      const badge = line.querySelector('small')!.getBoundingClientRect();
      return Math.abs((name.top + name.bottom) - (badge.top + badge.bottom));
    })).toBeLessThanOrEqual(2);
    await button('展开 bridge 详情').click();
    const bridgeDrawer = page.getByRole('complementary', { name: 'bridge' });
    await expect(bridgeDrawer.getByRole('button', { name: '连接容器' })).toBeDisabled();
    await expect(bridgeDrawer.getByRole('button', { name: '连接容器' })).toHaveAccessibleDescription('系统默认网络');
    await button('展开 fixture-net 详情').press('Enter');
    const networkDrawer = page.getByRole('complementary', { name: 'fixture-net' });
    await expect(networkDrawer.getByRole('button', { name: '断开容器' })).toHaveCSS('background-color', 'rgb(220, 38, 38)');
    await networkDrawer.getByRole('button', { name: '断开容器' }).click();
    const disconnect = page.getByRole('dialog', { name: '断开容器' });
    await expect(disconnect.getByRole('combobox', { name: '容器' }).locator('option').last()).toHaveText('fixture-container-1');
    await disconnect.getByRole('button', { name: '下一步' }).click();
    const disconnectReview = page.getByRole('dialog', { name: '确认断开容器' });
    await expect(disconnectReview.getByText('网络 · fixture-net')).toBeVisible();
    await expect(disconnectReview.getByRole('button', { name: '确认执行' })).toBeDisabled();
    await expect(disconnectReview.getByRole('button', { name: '确认执行' })).toHaveCSS('background-color', 'rgb(220, 38, 38)');
    await page.keyboard.press('Escape');
    await tab('数据卷').click();
    const volumeFilter = page.getByRole('combobox', { name: '筛选状态' });
    await expect(volumeFilter.locator('option')).toHaveText(['全部', '有引用', '无引用', '受保护']);
    await volumeFilter.selectOption('有引用');
    await expect(page.getByRole('button', { name: '展开 volume-used 详情' })).toBeVisible();
    await expect(page.getByRole('button', { name: '展开 data 详情' })).toHaveCount(0);
    await volumeFilter.selectOption('无引用');
    await expect(page.getByRole('button', { name: '展开 volume-used 详情' })).toHaveCount(0);
    await expect(page.getByText('Compose 管理', { exact: true })).toBeVisible();
    await button('展开 data 详情').click();
    const composeVolumeDrawer = page.getByRole('complementary', { name: 'data' });
    await expect(composeVolumeDrawer).toBeVisible();
    await expect(composeVolumeDrawer.getByRole('button', { name: '备份到本机' })).toBeDisabled();
    await expect(composeVolumeDrawer.getByText('请先停止所有引用此卷的 Compose 容器。')).toBeVisible();
    await button('关闭资源详情').click();
    await button('展开 cccccccccccc… 详情').click();
    const volumeDrawer = page.getByRole('complementary', { name: 'cccccccccccc…' });
    await expect(volumeDrawer.getByRole('button', { name: '备份到本机' })).toBeDisabled();
    await expect(volumeDrawer.getByText('请先在镜像页拉取 busybox:1.37。')).toBeVisible();
    await volumeDrawer.getByRole('button', { name: '复制卷名' }).click();
    await expect(page.locator('.toast')).toContainText('已复制');
    await expect(volumeDrawer.getByText('c'.repeat(64), { exact: true })).toHaveCount(0);
    await button('关闭资源详情').click();
    await button('存储与清理').click();
    await expect(page.getByRole('rowheader', { name: '本地数据卷' })).toBeVisible();
    await expect(page.getByText('有 2 个无引用数据卷。此处的批量清理不包含数据卷。')).toBeVisible();
    const cleanup = page.getByRole('dialog', { name: '存储与清理' });
    const taggedImage = cleanup.getByRole('checkbox', { name: 'fixture-cache:keep', exact: true });
    const untaggedImage = cleanup.getByRole('checkbox', { name: 'e'.repeat(64), exact: true });
    await expect(taggedImage).toHaveCount(0);
    await expect(cleanup.getByText(/批量清理中的镜像仅包括未被容器引用的无标签镜像/)).toBeVisible();
    await untaggedImage.check();
    await cleanup.getByRole('button', { name: '核对所选' }).click();
    const cleanupReview = page.getByRole('dialog', { name: '确认清理资源' });
    await expect(cleanupReview.getByText('无标签镜像', { exact: true })).toBeVisible();
    await expect(cleanupReview.getByText('fixture-cache:keep', { exact: true })).toHaveCount(0);
    await cleanupReview.getByRole('button', { name: '返回清理选择' }).press('Enter');
    await expect(untaggedImage).toBeChecked();
    await button('查看数据卷').click();
    await expect(button('服务与日志 · all-running')).toHaveCount(0);
    await tab('镜像').click();
    await expect(detail).toBeVisible();
    await button('关闭资源详情').click();
    const topLayout = () => page.evaluate(() => ['.docker-header', '.service-workspace-tabs'].map((selector) => {
      const element = [...document.querySelectorAll(selector)].find((node) => node.getClientRects().length)!;
      const { x, y, width, height } = element.getBoundingClientRect();
      return [x, y, width, height];
    }));
    const beforeTools = await topLayout();
    await button('导入镜像包').click();
    await expect(page.getByRole('tablist', { name: '容器管理' })).toHaveCount(0);
    await expect(page.getByRole('tab', { name: '导入到服务器', exact: true })).toHaveAttribute('aria-selected', 'true');
    await expect.poll(topLayout).toEqual(beforeTools);
    await expect(page.getByRole('combobox', { name: '选择服务器', exact: true })).toHaveCount(0);
    await expect(page.getByRole('region', { name: '导入到服务器' }).getByRole('combobox', { name: '服务器', exact: true })).toHaveValue(db.servers[0].id);
    await page.locator('.image-tool-header').getByRole('button', { name: '容器管理', exact: true }).click();
    await expect(tab('镜像')).toHaveAttribute('aria-selected', 'true');

    for (const [label, theme] of [['浅色', 'light'], ['深色', 'dark']]) {
      await button('设置').click();
      await page.getByRole('group', { name: '界面主题' }).getByRole('button', { name: label, exact: true }).click();
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      await button('返回应用').click();
      await button('容器管理').click();
      await chooseServer();
      await app.evaluate(({ BrowserWindow }) => {
        const window = BrowserWindow.getAllWindows()[0];
        window.setContentSize(900, 600);
        window.webContents.setZoomFactor(1.5);
      });
      await expectViewport(page, 600, 400);
      await checkRowLayout();
      await expectSearchPlaceholderFits(page.locator('.docker-toolbar').getByRole('searchbox'));
      await checkToolbarAlignment();
      if (theme === 'dark') {
        await button('展开侧栏').click();
        await expect(page.locator('.service-sidebar')).toHaveAttribute('data-collapsed', 'false');
        await checkRowLayout();
        await expect(page.getByRole('combobox', { name: '选择服务器' })).toBeInViewport({ ratio: 1 });
        await expect.poll(() => page.locator('.docker-header').evaluate((header) => {
          const select = header.querySelector('select')!.getBoundingClientRect();
          const actions = header.querySelector('.docker-jobs-button')!.getBoundingClientRect();
          return select.width >= 100 && select.right < actions.left;
        })).toBe(true);
      }
      await button('展开 ' + containerName + ' 详情').press('Enter');
      if (theme === 'dark') await expect(drawer.locator('.docker-detail-tags li')).toHaveCount(4);
      await drawer.getByRole('button', { name: '查看日志', exact: true }).press('Enter');
      await expect(button('导出已加载日志')).toBeEnabled();
      await expect(button('导出已加载日志')).toBeInViewport({ ratio: 1 });
      await page.getByRole('combobox', { name: '时间范围' }).selectOption('custom');
      const dates = page.getByRole('form', { name: '自定义日志时间' });
      await expect(dates.getByLabel('开始时间')).toBeInViewport({ ratio: 1 });
      await expect(dates.getByLabel('结束时间')).toBeInViewport({ ratio: 1 });
      await expect(dates.getByRole('button', { name: '查询' })).toBeInViewport({ ratio: 1 });
      await button('返回列表').press('Enter');
      await expect(drawer.getByRole('button', { name: '查看日志', exact: true })).toBeFocused();
      await page.keyboard.press('Escape');
      for (const [pageTitle, resource, action] of [
        ['镜像', 'nginx:alpine', '运行容器'],
        ['Compose 项目', 'part-running', '查看配置'],
        ['网络', 'fixture-net', '断开容器'],
        ['数据卷', 'cccccccccccc…', '备份到本机'],
      ]) {
        await tab(pageTitle).click();
        await expectSearchPlaceholderFits(page.locator('.docker-toolbar').getByRole('searchbox'));
        await checkToolbarAlignment();
        const resourceTable = page.getByRole('table', { name: pageTitle + '列表' });
        await expect.poll(() => resourceTable.evaluate((table) => {
          const scroll = table.closest('.docker-table-wrap')!;
          const lastCell = table.querySelector('tr > th:last-child')!;
          return table.scrollWidth <= scroll.clientWidth + 1 &&
            lastCell.getBoundingClientRect().right <= scroll.getBoundingClientRect().right + 1;
        })).toBe(true);
        if (pageTitle === '网络') await expect.poll(() => resourceTable.getByText('192.168.128.0/24', { exact: true })
          .evaluate((cell) => cell.scrollWidth <= cell.clientWidth)).toBe(true);
        const rowButton = button('展开 ' + resource + ' 详情');
        await rowButton.press('Enter');
        const resourceDrawer = page.getByRole('complementary', { name: resource, exact: true });
        await expect(resourceDrawer.getByRole('button', { name: action, exact: true })).toBeInViewport({ ratio: 1 });
        await expect(resourceDrawer.getByRole('button', { name: '更多操作', exact: true })).toBeInViewport({ ratio: 1 });
        if (pageTitle === 'Compose 项目') {
          await resourceDrawer.getByRole('button', { name: '查看配置', exact: true }).press('Enter');
          await composeConfig.getByRole('button', { name: '/srv/override.yaml', exact: true }).press('Enter');
          await expect(composeConfig.getByLabel('只读配置内容')).toContainText('services: {override: {}}');
          await expect(composeConfig.getByRole('button', { name: '关闭', exact: true }).last()).toBeInViewport({ ratio: 1 });
          await page.keyboard.press('Escape');
        }
        await page.keyboard.press('Escape');
        await expect(rowButton).toBeFocused();
      }
      await tab('Compose 项目').click();
      await button('展开 all-running 详情').press('Enter');
      const composeEditDrawer = page.getByRole('complementary', { name: 'all-running', exact: true });
      await expect(composeEditDrawer.getByRole('button', { name: '关闭资源详情' })).toBeFocused();
      await composeEditDrawer.getByRole('button', { name: '查看配置', exact: true }).click();
      await editableConfig.getByRole('textbox', { name: '配置文件' }).fill(composeYaml);
      await editableConfig.getByRole('button', { name: '保存配置', exact: true }).press('Enter');
      await expect(composeReview.getByRole('list', { name: '配置差异' })).toBeVisible();
      await expect(composeReview.getByRole('button', { name: '返回编辑' })).toBeInViewport({ ratio: 1 });
      await composeReview.getByRole('button', { name: '返回编辑' }).press('Enter');
      await expect(editableConfig.getByRole('textbox', { name: '配置文件' })).toHaveValue(composeYaml);
      await page.keyboard.press('Escape');
      await discardDraft.getByRole('button', { name: '放弃修改' }).click();
      await tab('容器').click();
      await expect(button('运行容器')).toBeInViewport({ ratio: 1 });
      await button('运行容器').press('Enter');
      const form = page.getByRole('dialog', { name: '运行容器' });
      await form.getByLabel('容器名称', { exact: true }).fill('preview-fixture');
      if (theme === 'dark') {
        await form.getByRole('button', { name: '添加端口' }).click();
        await expect(form.getByLabel('监听地址', { exact: true })).toHaveValue('127.0.0.1');
        await form.getByLabel('监听地址', { exact: true }).clear();
        await form.getByLabel('服务器端口', { exact: true }).fill('8080');
        await form.getByLabel('容器端口', { exact: true }).fill('80');
        await expect(form.getByText(/通常会将端口开放到服务器的所有网络接口/)).toBeVisible();
      }
      await form.getByRole('button', { name: '添加变量' }).click();
      await form.getByLabel('变量名', { exact: true }).fill('TOKEN');
      await form.getByLabel('变量值', { exact: true }).fill('fixture-only');
      const next = form.getByRole('button', { name: '预览配置' });
      const envValues = form.getByLabel('变量值', { exact: true });
      await expect(envValues.first()).toHaveAttribute('type', 'password');
      await form.getByRole('button', { name: '显示变量值' }).click();
      await expect(envValues.first()).toHaveAttribute('type', 'text');
      if (theme === 'dark') {
        await form.getByRole('button', { name: '添加变量' }).click();
        await form.getByLabel('变量名', { exact: true }).nth(1).fill('TOKEN');
        await form.getByRole('button', { name: '显示变量值' }).click();
        await expect(envValues.first()).toHaveAttribute('type', 'password');
        await expect(envValues.nth(1)).toHaveAttribute('type', 'text');
        await form.getByRole('button', { name: '添加端口' }).click();
        await form.getByLabel('监听地址', { exact: true }).nth(1).clear();
        const repeatedPort = form.getByLabel('服务器端口', { exact: true }).nth(1);
        await repeatedPort.fill('8080');
        await form.getByLabel('容器端口', { exact: true }).nth(1).fill('81');
        await form.getByRole('button', { name: '添加挂载' }).click();
        await form.getByLabel('服务器目录', { exact: true }).fill('relative');
        await form.getByLabel('容器路径', { exact: true }).fill('/data');
        await next.click();
        await expect(repeatedPort).toBeFocused();
        await expect(repeatedPort).toHaveAccessibleDescription('服务器端口映射重复');
        await expect(form.getByLabel('变量名', { exact: true }).nth(1)).toHaveAccessibleDescription('环境变量名称重复');
        await expect(form.getByLabel('服务器目录', { exact: true })).toHaveAccessibleDescription('请输入服务器绝对路径');
        await repeatedPort.fill('8081');
        await expect(repeatedPort).not.toHaveAttribute('aria-invalid', 'true');
        await form.getByRole('button', { name: '移除变量 2' }).click();
        await expect(envValues.first()).toHaveAttribute('type', 'password');
        await form.getByRole('button', { name: '移除挂载 1' }).click();
        await expect(form.getByRole('alert')).toHaveCount(0);
        await form.getByRole('button', { name: '显示变量值' }).click();
      }
      const importEnv = form.getByRole('button', { name: '导入变量文件', exact: true });
      await importEnv.scrollIntoViewIfNeeded();
      await expect(importEnv).toBeInViewport({ ratio: 1 });
      const chooseEnvFile = async (text: string) => {
        const [chooser] = await Promise.all([page.waitForEvent('filechooser'), importEnv.press('Enter')]);
        await chooser.setFiles({ name: '.env', mimeType: 'text/plain', buffer: Buffer.from(text) });
      };
      await chooseEnvFile('ENV_FILE_ONLY=\u6d4b\u8bd5=\u503c\r\nTOKEN=conflict');
      await expect(form.getByRole('alert')).toContainText('第 2 行的变量名重复');
      await expect(envValues).toHaveCount(1);
      await chooseEnvFile('# env\r\nENV_FILE_ONLY=\u6d4b\u8bd5=\u503c');
      await expect(form.getByRole('status')).toContainText('已导入 1 个环境变量');
      await expect(form.getByLabel('变量名', { exact: true }).nth(1)).toHaveValue('ENV_FILE_ONLY');
      await expect(envValues.first()).toHaveValue('fixture-only');
      await expect(envValues.nth(1)).toHaveAttribute('type', 'password');
      await form.getByRole('button', { name: '显示变量值' }).nth(1).click();
      await expect(envValues.nth(1)).toHaveValue('测试=值');
      await envValues.nth(1).fill('edited-imported-value');
      await expect(next).toBeInViewport({ ratio: 1 });
      await next.click();
      const confirm = page.getByRole('dialog', { name: '确认运行容器' });
      await expect(confirm).not.toContainText('fixture-only');
      await expect(confirm).not.toContainText('edited-imported-value');
      await expect(confirm.getByText(/ENV_FILE_ONLY=••••••/)).toBeVisible();
      if (theme === 'dark') {
        await expect(confirm.getByText('Docker 默认 · 8080 → 80/tcp、Docker 默认 · 8081 → 81/tcp', { exact: true })).toBeVisible();
        await expect(confirm.getByText(/通常会将端口开放到服务器的所有网络接口/)).toBeVisible();
      }
      const execute = confirm.getByRole('button', { name: '创建并运行' });
      await expect(execute).toBeDisabled();
      await confirm.getByLabel('输入 Docker 验收服务器 确认', { exact: true }).fill('Docker 验收服务器');
      await expect(execute).toBeEnabled();
      if (theme === 'light') await page.keyboard.press('Escape');
      else {
        await execute.click();
        const task = page.getByRole('dialog', { name: '运行容器 · preview-fixture' });
        await expect(task).toContainText('已完成');
        const checkTaskLogLayout = async () => {
          await expect.poll(() => task.evaluate((dialog) => {
            const body = dialog.querySelector('.docker-log-body')!.getBoundingClientRect();
            const viewport = dialog.querySelector('.log-viewport')!.getBoundingClientRect();
            return {
              fillsWidth: Math.abs(body.width - viewport.width) <= 1,
              fitsHeight: viewport.bottom <= body.bottom + 1,
            };
          })).toEqual({ fillsWidth: true, fitsHeight: true });
          await expect(task.getByText('操作完成', { exact: true })).toBeInViewport();
          await expect(task.getByRole('button', { name: '关闭', exact: true })).toBeInViewport();
        };
        await checkTaskLogLayout();
        await app.evaluate(({ BrowserWindow }) => {
          const window = BrowserWindow.getAllWindows()[0];
          window.webContents.setZoomFactor(1);
          window.setContentSize(1000, 650);
        });
        await expectViewport(page, 1000, 650);
        await checkTaskLogLayout();
        await page.screenshot({ path: info.outputPath('container-task-log.png') });
      }
    }
    await page.keyboard.press('Escape');
    await app.evaluate(({ ipcMain }, fixture) => {
      fixture.registrationRebind = { revision: 'd'.repeat(64), projects: [{ name: 'fixture-stack', files: ['/srv/compose.yaml'] }] };
      fixture.resources.images.push({ id: 'busybox:1.37', name: 'busybox:1.37', state: '未使用', columns: ['—', '—'],
        facts: [['镜像 ID', 'sha256:' + 'e'.repeat(64)]] });
      fixture.resources.volumes[0].composeVolume = { project: 'fixture-stack' };
      ipcMain.removeHandler('deploy:docker-read');
      ipcMain.handle('deploy:docker-read', () => ({ kind: 'list', snapshot: fixture }));
    }, snapshot);
    await button('刷新').click();
    await button('沿用 Compose 登记').click();
    const rebind = page.getByRole('dialog', { name: '沿用 Compose 登记' });
    await expect(rebind.getByText('/srv/compose.yaml')).toBeVisible();
    await expect(rebind.getByRole('button', { name: '确认执行' })).toBeDisabled();
    await rebind.getByLabel('输入 Docker 验收服务器 确认').fill('Docker 验收服务器');
    await expect(rebind.getByRole('button', { name: '确认执行' })).toBeEnabled();
    await page.keyboard.press('Escape');
    await tab('数据卷').click();
    await button('展开 data 详情').click();
    await expect(composeVolumeDrawer.getByRole('button', { name: '备份到本机' })).toBeEnabled();
    await composeVolumeDrawer.getByRole('button', { name: '更多操作' }).click();
    await page.getByRole('menuitem', { name: '恢复到新数据卷' }).click();
    const restoreForm = page.getByRole('dialog', { name: '恢复到新数据卷', exact: true });
    await restoreForm.getByLabel('新数据卷名称').fill('data-restored');
    await restoreForm.getByRole('button', { name: '下一步' }).click();
    const restoreReview = page.getByRole('dialog', { name: '确认恢复到新数据卷' });
    await expect(restoreReview.getByLabel('输入 data-restored 确认')).toBeVisible();
    await restoreReview.getByRole('button', { name: '返回编辑' }).click();
    await expect(restoreForm.getByLabel('新数据卷名称')).toHaveValue('data-restored');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    const setRestoreProgress = async (finishedSending: boolean) => app.evaluate(({ BrowserWindow, ipcMain }, sent) => {
      const window = BrowserWindow.getAllWindows()[0];
      window.setContentSize(900, 600);
      window.webContents.setZoomFactor(1.5);
      const job: DockerJob = {
        id: 'restore-progress', server: 'Docker 验收服务器', title: '恢复发送夹具', status: 'running', started: 1,
        canCancel: false, lines: [],
        volumeTransfer: { kind: 'restore', bytes: (sent ? 2 : 1) * 1024 * 1024, total: 2 * 1024 * 1024, awaitingConfirmation: sent },
      };
      ipcMain.removeHandler('deploy:docker-jobs');
      ipcMain.handle('deploy:docker-jobs', () => [job]);
      window.webContents.send('deploy:event', { kind: 'docker-job', job });
    }, finishedSending);
    await setRestoreProgress(false);
    await expectViewport(page, 600, 400);
    await button('任务记录').press('Enter');
    await jobSearch.fill('恢复发送夹具');
    await jobList.getByRole('button', { name: '查看详情' }).press('Enter');
    const liveRestore = page.getByRole('dialog', { name: '恢复发送夹具' });
    const progress = liveRestore.getByRole('progressbar', { name: '发送备份进度' });
    await expect(progress).toBeInViewport({ ratio: 1 });
    await expect(progress).toHaveAttribute('value', String(1024 * 1024));
    await setRestoreProgress(true);
    await expect(liveRestore.getByText('传输结束，等待服务器确认')).toBeVisible();
    await expect(liveRestore.getByRole('button', { name: '后台执行' })).toBeInViewport({ ratio: 1 });
  } finally {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  }
});
