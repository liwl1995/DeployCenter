import { test, expect, _electron as electron } from '@playwright/test';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import ssh2 from 'ssh2';
import { seed } from '../src/model';
import type { DockerSnapshot, DockerWrite } from '../src/docker-management';
import { expectViewport } from './window-size';

test.skip(process.platform !== 'win32', '桌面验收在 Windows 运行');

test('容器管理仅保存验证成功的 SSH 密码，重新进入自动连接', async () => {
  test.setTimeout(60_000);
  await mkdir(path.resolve('.test-data'), { recursive: true });
  const dir = await mkdtemp(path.resolve('.test-data/docker-password-'));
  const password = 'isolated-docker-ssh-fixture';
  const clients = new Set<ssh2.Connection>();
  const ssh = new ssh2.Server({ hostKeys: [ssh2.utils.generateKeyPairSync('ed25519').private] }, (client) => {
    clients.add(client);
    client.on('error', () => {});
    client.on('close', () => clients.delete(client));
    client.on('authentication', (request) => request.method === 'password' && request.password === password ? request.accept() : request.reject());
    client.on('ready', () => client.on('session', (accept) => accept().on('exec', (open, _reject, info) => {
      const stream = open();
      stream.on('error', () => {});
      const output = info.command.startsWith("docker 'version'") ? '29.1.3\n'
        : info.command === 'docker compose version --short' ? '2.40.3+ds1-0ubuntu1~24.04.1\n'
        : info.command === 'docker compose ls --all --format json' ? '[]\n' : '';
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
    db.servers = [server];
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
    await supply(password);
    await expect(page.getByText('Docker 可用')).toBeVisible();
    expect(await saved()).toBe(true);
    await expect(button('输入 SSH 凭据')).toHaveCount(0);
    await page.reload();
    await enter();
    await expect(page.getByText('Docker 可用')).toBeVisible();
    await expect(button('输入 SSH 凭据')).toHaveCount(0);
    await expect.poll(() => page.locator('.docker-server').evaluate((row) => {
      const select = row.querySelector('select')!.getBoundingClientRect();
      const action = row.querySelector('.docker-server-actions button')!.getBoundingClientRect();
      return Math.abs((select.top + select.bottom) - (action.top + action.bottom));
    })).toBeLessThanOrEqual(2);
  } finally {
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
  const env = { ...process.env, DEPLOY_CENTER_DATA_DIR: dir, DEPLOY_CENTER_TESTING: '1' };
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await electron.launch({
    executablePath: path.resolve('node_modules/electron/dist/electron.exe'),
    args: [path.resolve('.')], env: env as Record<string, string>,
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
        }],
        images: [{
          id: 'nginx:alpine', name: 'nginx:alpine', state: '使用中', columns: ['28 MB', 'sha256:fixture'],
          facts: [['镜像 ID', imageId]], lists: [{ label: '引用容器', values: [containerName] }],
        }],
        compose: [
          { id: 'all-running', name: 'all-running', state: '运行中', tone: 'good', columns: ['3', '3'], facts: [], containerCounts: { running: 3, total: 3 } },
          { id: 'part-running', name: 'part-running', state: '部分运行', tone: 'warn', columns: ['3', '3'], facts: [], containerCounts: { running: 2, total: 3 } },
        ],
        networks: [{ id: 'bridge', name: 'bridge', state: 'bridge', columns: ['local', '0'], facts: [] }], volumes: [],
      },
    };
    await app.evaluate(({ ipcMain }, fixture) => {
      let job: { id: string; server: string; title: string; status: string; started: number; canCancel: boolean; lines: string[] } | undefined;
      ipcMain.removeHandler('deploy:docker-read');
      ipcMain.removeHandler('deploy:resolve-alias');
      ipcMain.handle('deploy:resolve-alias', () => ({ host: '192.0.2.25', user: 'test', port: 22 }));
      ipcMain.handle('deploy:docker-read', (_event, _server, _secret, request) => {
        if (request.kind === 'logs') return { kind: 'text', text: '2026-12-02T01:02:03.000000000Z An isolated log line with enough text to check the console width.' };
        return { kind: 'list', snapshot: fixture };
      });
      ipcMain.removeHandler('deploy:docker-start');
      ipcMain.handle('deploy:docker-start', (_event, _server, _secret, request: DockerWrite, confirmation) => {
        if (request.kind !== 'run' || request.config.name !== 'preview-fixture' || confirmation !== 'Docker 验收服务器')
          throw new Error('断言容器配置与正式服务器确认');
        job = { id: 'job', server: 'Docker 验收服务器', title: '运行容器 · preview-fixture',
          status: 'done', started: Date.now(), canCancel: false,
          lines: ['资源核对通过，操作已执行，远端状态已返回。', '操作完成'] };
        return job;
      });
      ipcMain.removeHandler('deploy:docker-jobs');
      ipcMain.handle('deploy:docker-jobs', () => job ? [job] : []);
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
        const identity = record.querySelector('.docker-identity-text > strong')!;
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
    await expect(page.getByText('Docker 可用')).toBeVisible();
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1000, 650));
    await expectViewport(page, 1000, 650);
    await checkRowLayout();
    await page.screenshot({ path: info.outputPath('container-management.png') });
    await button('展开 ' + containerName + ' 详情').press('Enter');
    await expect(page.getByText('由部署目标管理')).toBeVisible();
    await expect(button('收起 ' + containerName + ' 详情')).toBeFocused();
    const detail = page.locator('.docker-detail:visible');
    await expect(detail.locator('.docker-detail-tags li')).toHaveCount(ports.length);
    await expect(detail.getByText(mount, { exact: true })).toBeVisible();
    await expect(detail.getByText(containerId, { exact: true })).toBeHidden();
    await expect(detail.getByText('aaaaaaaaaaaa', { exact: true })).toBeVisible();
    const idDisclosure = button('查看完整容器 ID');
    await expect(idDisclosure).toHaveText('...');
    await idDisclosure.click();
    await expect(detail.getByText(containerId, { exact: true })).toBeVisible();
    await button('收起完整容器 ID').click();
    await expect(detail.getByText(containerId, { exact: true })).toBeHidden();
    await expect.poll(() => detail.evaluate((row) => {
      const panel = row.querySelector('td > div')!.getBoundingClientRect();
      const previous = row.previousElementSibling!.getBoundingClientRect();
      return Math.max(Math.abs(panel.top - previous.bottom), Math.abs(panel.left - previous.left), Math.abs(panel.right - previous.right));
    })).toBeLessThanOrEqual(1);
    await page.screenshot({ path: info.outputPath('container-details.png') });
    const more = button(containerName + ' 的更多操作');
    await expect(button('查看日志 · ' + containerName)).toHaveCount(0);
    await more.click();
    await expect(page.getByRole('menuitem', { name: '停止', exact: true })).toBeDisabled();
    await page.getByRole('menuitem', { name: '查看日志', exact: true }).click();
    await expect(page.getByRole('heading', { name: '容器日志 · ' + containerName })).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByText(/An isolated log line/)).toBeVisible();
    await expect.poll(() => page.locator('.docker-container-logs').evaluate((console) => {
      const viewport = console.querySelector('.log-viewport')!;
      return viewport.clientWidth / console.clientWidth;
    })).toBeGreaterThan(0.95);
    await page.screenshot({ path: info.outputPath('container-logs.png') });
    await button('返回列表').click();
    await expect(detail).toBeVisible();
    await expect(more).toBeFocused();
    await tab('容器').press('ArrowRight');
    await expect(tab('镜像')).toBeFocused();
    const imageTable = page.getByRole('table', { name: '镜像列表' });
    await expect(imageTable.getByText('bbbbbbbbbbbb…', { exact: true })).toBeVisible();
    await expect(button('运行容器 · nginx:alpine')).toHaveCount(0);
    await button('展开 nginx:alpine 详情').click();
    await expect(detail.getByText(containerName, { exact: true })).toBeVisible();
    await button('查看完整镜像 ID').press('Enter');
    await expect(detail.getByText(imageId, { exact: true })).toBeVisible();
    await tab('Compose 项目').click();
    const composeTable = page.getByRole('table', { name: 'Compose 项目列表' });
    await expect(composeTable.locator('.docker-state-good .docker-state-count')).toHaveText('3/3');
    await expect(composeTable.locator('.docker-state-warn .docker-state-count')).toHaveText('2/3');
    await expect(button('服务与日志 · all-running')).toHaveCount(0);
    await tab('镜像').click();
    const topLayout = () => page.evaluate(() => ['.docker-server', '.docker-tabs'].map((selector) => {
      const { x, y, width, height } = document.querySelector(selector)!.getBoundingClientRect();
      return [x, y, width, height];
    }));
    const beforeTools = await topLayout();
    await button('导入镜像包').click();
    await expect(tab('镜像工具')).toHaveAttribute('aria-selected', 'true');
    await expect.poll(topLayout).toEqual(beforeTools);
    await expect(page.getByRole('region', { name: '导入到服务器' }).getByRole('combobox', { name: '服务器', exact: true })).toHaveValue(db.servers[0].id);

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
      if (theme === 'dark') {
        await button('展开侧栏').click();
        await expect(page.locator('.service-sidebar')).toHaveAttribute('data-collapsed', 'false');
        await checkRowLayout();
        await button('展开 ' + containerName + ' 详情').press('Enter');
        await expect(detail.locator('.docker-detail-tags li')).toHaveCount(ports.length);
        await button('收起 ' + containerName + ' 详情').press('Enter');
      }
      await expect(button('运行容器')).toBeInViewport({ ratio: 1 });
      await button('运行容器').press('Enter');
      const form = page.getByRole('dialog', { name: '运行容器' });
      await form.getByLabel('容器名称', { exact: true }).fill('preview-fixture');
      await form.getByRole('button', { name: '添加变量' }).click();
      await form.getByLabel('变量名', { exact: true }).fill('TOKEN');
      await form.getByLabel('变量值', { exact: true }).fill('fixture-only');
      const next = form.getByRole('button', { name: '预览配置' });
      await expect(next).toBeInViewport({ ratio: 1 });
      await next.click();
      const confirm = page.getByRole('dialog', { name: '确认运行容器' });
      await expect(confirm).not.toContainText('fixture-only');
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
  } finally {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  }
});
