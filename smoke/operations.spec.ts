import { expect, test, _electron as electron, type ElectronApplication } from '@playwright/test';
import fs from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import ssh2 from 'ssh2';
import { emptyDatabase, newService, newTargetTemplate } from '../src/defaults';
import { Storage } from '../electron/storage';
import { expectViewport } from './window-size';

test.skip(process.platform !== 'win32', '在 Windows Electron 中验收运维及全屏日志');

test('运维状态、生产重启确认、完成后翻阅与固定目标日志', async () => {
  test.setTimeout(45_000);
  const root = path.resolve('.test-data');
  await fs.mkdir(root, { recursive: true });
  const data = await fs.mkdtemp(path.join(root, 'ops-e2e-'));
  const password = 'only-for-isolated-ops-e2e';
  const requests: string[] = [];
  let handshakes = 0;
  let javaPid = 24;
  const clients = new Set<ssh2.Connection>();
  const ssh = new ssh2.Server({ hostKeys: [ssh2.utils.generateKeyPairSync('ed25519').private] }, (client) => {
    clients.add(client);
    client.on('close', () => clients.delete(client));
    client.on('error', () => {});
    client.on('authentication', (request) =>
      request.method === 'password' && request.password === password ? (handshakes++, request.accept()) : request.reject());
    client.on('ready', () => client.on('session', (accept) => {
      accept().on('exec', (open, reject, info) => {
        if (!['bash -s', 'sh -s'].includes(info.command) && !info.command.startsWith('docker ')) { reject(); return; }
        const stream = open();
        let input = '';
        stream.on('data', (value: Buffer) => input += value.toString());
        stream.on('end', () => {
          requests.push(input);
          if (input.includes("TARGET_DIR='/opt/isolated'")) {
            stream.write('cpu\t12.5\nmemory\t1024\t2048\ndisk\t2048\t4096\t/opt\nload\t0.1\t0.2\t0.3\nuptime\t300\n');
            stream.exit(0); stream.end(); return;
          }
          if (info.command.includes("'inspect'")) {
            stream.write(JSON.stringify({ id: 'a'.repeat(64), running: true, ports: { '8080/tcp': [{ HostIp: '127.0.0.1', HostPort: '8800' }] } }));
            stream.exit(0); stream.end(); return;
          }
          if (info.command.includes("'exec'") && input.includes('TARGET_JAR=')) {
            stream.write(`exact\t${javaPid}\nlive\t${javaPid}\nfacts\t120\t5.5\t16384\nversion\t21.0.5\nheap\t512m\nport\ttcp\t*:8080\n`);
            stream.exit(0); stream.end(); return;
          }
          if (input.trimEnd().endsWith('status_result')) {
            stream.write('running\t0\t\t\t0\thealthy\t2026-01-01T00:00:00Z\n');
            stream.exit(0); stream.end(); return;
          }
          if (input.includes("--request GET") && input.includes("'http://localhost:8080/health'")) {
            stream.write('204'); stream.exit(0); stream.end(); return;
          }
          const owner = input.match(/MARKER='([^']+)'/)?.[1];
          if (!owner || !input.includes("ACTION='restart'")) { stream.exit(1); stream.end(); return; }
          stream.write('回环运维输出 ' + password + '\n');
          stream.write(Array.from({ length: 180 }, (_, index) => '验收日志行 ' + index).join('\n') + '\n');
          setTimeout(() => {
            javaPid = 41;
            stream.write(owner + '\tsuccess\t容器运行稳定\n');
            stream.exit(0); stream.end();
          }, 350);
        });
      });
    }));
  });
  let app: ElectronApplication | undefined;
  try {
    await new Promise<void>((resolve) => ssh.listen(0, '127.0.0.1', resolve));
    const store = new Storage(data, { encrypt: async (text) => Buffer.from(text), decrypt: async (bytes) => bytes.toString() });
    try {
      const service = { ...newService(), id: 'ops-service', name: '验收服务', code: 'ops-service', root: data };
      const target = { ...newTargetTemplate(service.id, 'ops-server'), id: 'ops-target', name: '正式运维目标', production: true,
        directory: '/opt/isolated', mode: 'docker' as const, container: 'fixture', containerJar: '/app/fixture.jar' };
      target.health = { ...target.health, type: 'http', value: 'http://localhost:8080/health', location: 'remote' };
      store.saveConfig({
        ...emptyDatabase(), services: [service], targets: [target, { ...target, id: 'other', name: '第二目标', directory: '/opt/other' }],
        lastService: service.id,
        servers: [{ id: 'ops-server', name: '回环服务器', auth: 'password', host: '127.0.0.1', user: 'fixture',
          port: (ssh.address() as AddressInfo).port, alias: '', keyPath: '', note: '', credentialMode: 'ask' }],
      });
    } finally { store.close(); }
    const exe = process.env.DEPLOY_CENTER_TEST_EXE;
    app = await electron.launch({
      executablePath: exe || path.resolve('node_modules/electron/dist/electron.exe'),
      args: exe ? [] : [path.resolve('.')],
      env: { ...process.env, DEPLOY_CENTER_TESTING: '1', DEPLOY_CENTER_DATA_DIR: data },
    });
    const page = await app.firstWindow();
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    await app.evaluate(({ BrowserWindow, nativeTheme }) => {
      nativeTheme.themeSource = 'dark';
      BrowserWindow.getAllWindows()[0].setContentSize(1000, 650);
    });
    await expectViewport(page, 1000, 650);
    await expect(page.locator('html')).toHaveClass(/\bdark\b/);
    await page.getByRole('tab', { name: '运维', exact: true }).click();
    await button('刷新状态').click();
    await page.getByRole('dialog', { name: '连接服务器检查运行状态' }).locator('input[type=password]').fill(password);
    await button('连接').click();
    await button('信任并继续').click();
    await expect(page.getByText('运行中', { exact: true })).toBeVisible();
    await expect(page.locator('.operation-health')).toHaveText('通过 · HTTP 204');
    await expect(page.getByRole('heading', { name: '最近运维操作' })).toBeInViewport();
    await expect(button('服务器资源')).toHaveAttribute('aria-expanded', 'false');
    await expect(button('Java 进程')).toHaveAttribute('aria-expanded', 'false');
    await button('服务器资源').click();
    await expect(page.getByText('12.5%', { exact: true })).toBeVisible();
    await expect(page.getByText('挂载点 /opt', { exact: true })).toBeVisible();
    await button('Java 进程').click();
    await expect(button('服务器资源')).toHaveAttribute('aria-expanded', 'false');
    await expect(page.getByText('12.5%', { exact: true })).toHaveCount(0);
    await expect(page.getByText('21.0.5', { exact: true })).toBeVisible();
    await expect(page.getByText('127.0.0.1:8800 → 8080/tcp', { exact: true })).toBeVisible();
    await expect(page.getByText('*:8080/tcp', { exact: true })).toBeVisible();
    expect(handshakes).toBe(2);
    const resourceReads = () => requests.filter((input) => input.includes("TARGET_DIR='/opt/isolated'")).length;
    const readsBeforeSwitch = resourceReads();
    await button('服务器资源').press('Enter');
    await expect(button('Java 进程')).toHaveAttribute('aria-expanded', 'false');
    await expect(page.getByText('21.0.5', { exact: true })).toHaveCount(0);
    await expect(page.getByText('12.5%', { exact: true })).toBeVisible();
    expect(resourceReads()).toBe(readsBeforeSwitch);
    await button('刷新服务器资源').click();
    await expect(button('刷新服务器资源')).toBeEnabled();
    expect(resourceReads()).toBe(readsBeforeSwitch + 1);
    expect(handshakes).toBe(2);
    await button('服务器资源').click();
    await expect(button('服务器资源')).toHaveAttribute('aria-expanded', 'false');
    await button('Java 进程').click();
    await expect(page.getByText('24', { exact: true })).toBeVisible();
    await expect(button('启动')).toBeDisabled();
    await expect(button('停止')).toHaveCSS('background-color', 'rgb(220, 38, 38)');
    await button('停止').click();
    await expect(button('确认停止')).toBeDisabled();
    await expect(button('确认停止')).toHaveCSS('background-color', 'rgb(220, 38, 38)');
    await button('取消').click();
    await button('重启').click();
    await expect(page.getByRole('dialog')).toContainText('docker stop --time 30');
    await expect(button('确认重启')).toBeDisabled();
    await page.getByLabel('输入目标名称确认 · 正式运维目标').fill('正式运维目标');
    await page.getByLabel('登录密码', { exact: true }).fill(password);
    await button('确认重启').click();
    await expect(page.getByText('容器运行稳定', { exact: true })).toBeVisible();
    expect(handshakes).toBe(3);
    expect(requests.filter((input) => input.includes("ACTION='restart'"))).toHaveLength(1);
    await button('返回运维').click();
    await expect(button('Java 进程')).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByText('24', { exact: true })).toHaveCount(0);
    await expect(page.getByText('41', { exact: true })).toBeVisible();
    await expect(page.getByRole('columnheader', { name: '时间' })).toHaveCSS('text-align', 'start');
    await button('运维日志').click();
    const log = page.getByRole('log', { name: '运维执行日志' });
    await expect(log.getByText('验收日志行 179', { exact: true })).toBeInViewport();
    await log.hover();
    await page.mouse.wheel(0, -10000);
    const firstOutput = log.getByText(/回环运维输出/);
    await expect(firstOutput).toBeInViewport();
    await expect(firstOutput).not.toContainText(password);
    await page.getByRole('textbox', { name: '搜索日志' }).fill('验收日志行 126');
    await button('下一处').press('Enter');
    await expect(log.getByText('验收日志行 126', { exact: true })).toBeInViewport();
    await button('返回运维').click();
    await expect(page.getByText('21.0.5', { exact: true })).toBeVisible();
    await button('查看线上日志').click();
    await expect(page.getByRole('region', { name: '线上应用日志' })).toBeVisible();
    await expect(button('连接')).toBeVisible();
    await expect(page.getByRole('combobox', { name: '日志目标' })).toHaveCount(0);
    await expect(page.getByRole('combobox', { name: '运维目标' })).toHaveCount(0);
    expect(await page.locator('main').evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
    await button('返回运维').click();
    await expect(page.getByRole('combobox', { name: '运维目标' })).toHaveValue('ops-target');
    await expect(button('Java 进程')).toHaveAttribute('aria-expanded', 'true');
    await button('Java 进程').click();
    await app.evaluate(({ BrowserWindow, nativeTheme }) => {
      const window = BrowserWindow.getAllWindows()[0];
      window.setContentSize(900, 600);
      window.webContents.setZoomFactor(1.5);
      nativeTheme.themeSource = 'light';
    });
    await expectViewport(page, 600, 400);
    await expect(page.locator('html')).not.toHaveClass(/\bdark\b/);
    await expect(button('查看线上日志')).toBeVisible();
    expect(await page.locator('main').evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
    await button('运维日志').press('Enter');
    await log.scrollIntoViewIfNeeded();
    await expect(log.getByText('验收日志行 179', { exact: true })).toBeInViewport();
    await button('返回运维').click();
    await button('部署目标').click();
    await expect(page.locator('.entity-list').getByText('运行中', { exact: true })).toBeVisible();
  } finally {
    await app?.close().catch(() => {});
    for (const client of clients) client.end();
    ssh.close();
    if (path.dirname(data) === root) await fs.rm(data, { recursive: true, force: true });
  }
});
