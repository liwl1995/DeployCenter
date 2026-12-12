import { desktopEnvironment } from './electron-env';
import { expect, test, _electron as electron, type ElectronApplication } from '@playwright/test';
import ssh2 from 'ssh2';
import { execFile } from 'node:child_process';
import type { AddressInfo } from 'node:net';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { emptyDatabase, newService, newTargetTemplate } from '../src/defaults';
import { Storage } from '../electron/storage';
import { expectSearchPlaceholderFits, expectViewport } from './window-size';

const distro = process.env.DEPLOY_CENTER_IMAGE_TEST_WSL;
test.skip(process.platform !== 'win32' || !distro, '需指定本机 WSL 发行版来执行真实只读日志命令');

test('服务工作台与目标详情共享日志界面，通过回环 SSH 跟随、搜索、下载', async ({}, info) => {
  test.setTimeout(120_000);
  const base = path.resolve('.test-data');
  await mkdir(base, { recursive: true });
  const dir = await mkdtemp(path.join(base, 'online-e2e-'));
  const fixture = path.join(dir, "app's log.log");
  const destination = path.join(dir, '原始应用日志.log');
  const loadedDestination = path.join(dir, '已加载应用日志.log');
  const secret = 'fixture-secret-online-only';
  const line = '[ERROR] sync-orders ' + secret;
  const coloredLine = '\x1b[31m' + line + '\x1b[0m';
  const longLine = '线上长行 ' + 'x'.repeat(350);
  const text = '启动完毕\r\n' + coloredLine + '\r\n请求已返回\r\n' + longLine + '\r\n';
  await writeFile(fixture, text);
  // 回环 SSH 交付服务器原文，测试中的 WSL 调用也须保留 ANSI 控制码。
  const wsl = (args: string[]) => new Promise<{ code: number; stdout: string; stderr: string }>((resolve, reject) => {
    execFile('wsl.exe', ['-d', distro!, '--exec', ...args], {
      encoding: 'utf8', env: { ...process.env, WSL_UTF8: '1' }, timeout: 25_000, windowsHide: true,
    }, (error, stdout, stderr) => {
      if (error && typeof error.code !== 'number') reject(error);
      else resolve({ code: Number(error?.code ?? 0), stdout, stderr });
    });
  });
  const wslFile = await wsl(['wslpath', '-a', '-u', fixture]);
  expect(wslFile.code).toBe(0);
  const file = wslFile.stdout.trim();
  const key = ssh2.utils.generateKeyPairSync('ed25519').private;
  const commands: string[] = [];
  let sendLine: ((text: string) => void) | undefined;
  const server = new ssh2.Server({ hostKeys: [key] }, (client) => {
    client.on('error', () => {});
    client.on('authentication', (ctx) =>
      ctx.method === 'password' && ctx.password === secret ? ctx.accept() : ctx.reject(),
    );
    client.on('ready', () =>
      client.on('session', (accept) => {
        const session = accept();
        session.on('exec', (accept, _reject, info) => {
          const command = info.command;
          commands.push(command);
          const stream = accept();
          stream.on('error', () => {});
          stream.on('data', () => {});
          stream.on('end', () => {
            if (command.startsWith('LC_ALL=C tail -n 200 -F -- ')) {
              sendLine = (value) => {
                stream.write(value);
              };
              stream.write(text);
              return;
            }
            if (!/^(LC_ALL=C (stat -Lc |bash -c )|test -f )/.test(command)) {
              stream.exit(126);
              stream.end();
              return;
            }
            void wsl(['bash', '-c', command])
              .then((result) => {
                stream.write(result.stdout);
                stream.stderr.write(
                  result.stderr
                    .split(/\r?\n/)
                    .filter((row) => !row.startsWith('wsl:'))
                    .join('\n'),
                );
                stream.exit(result.code);
                stream.end();
              })
              .catch(() => {
                stream.exit(1);
                stream.end();
              });
          });
        });
      }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const env = desktopEnvironment({
    DEPLOY_CENTER_DATA_DIR: path.join(dir, 'data'),
    DEPLOY_CENTER_TESTING: '1',
  });
  let app: ElectronApplication | undefined;
  try {
    const db = emptyDatabase();
    const service = {
      ...newService(),
      id: 'log-service',
      code: 'log-service',
      name: '日志验收服务',
      root: dir,
    };
    const target = {
      ...newTargetTemplate(service.id, 'log-server'),
      id: 'log-target',
      name: '正式日志目标',
      appLogPath: file,
      directory: '/opt/fixture',
      production: true,
      start: 'true',
    };
    db.services = [service];
    db.targets = [
      target,
      { ...target, id: 'unconfigured-log', name: '待配置目标', appLogPath: '' },
    ];
    db.servers = [
      {
        id: 'log-server',
        name: '回环夹具',
        host: '127.0.0.1',
        port: (server.address() as AddressInfo).port,
        user: 'fixture',
        auth: 'password',
        alias: '',
        keyPath: '',
        note: '',
        credentialMode: 'ask',
      },
    ];
    db.lastService = service.id;
    db.history = [];
    db.settings.theme = 'dark';
    await mkdir(env.DEPLOY_CENTER_DATA_DIR, { recursive: true });
    const storage = new Storage(env.DEPLOY_CENTER_DATA_DIR, {
      encrypt: async () => { throw new Error('验收不保存凭据'); },
      decrypt: async () => { throw new Error('验收不读取已保存凭据'); },
    });
    try {
      storage.saveConfig(db);
    } finally {
      storage.close();
    }
    app = await electron.launch({
      executablePath:
        process.env.DEPLOY_CENTER_TEST_EXE || path.resolve('node_modules/electron/dist/electron.exe'),
      args: process.env.DEPLOY_CENTER_TEST_EXE ? [] : [path.resolve('.')],
      env,
    });
    const page = await app.firstWindow();
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    await expect(page.getByRole('tablist', { name: '服务工作台' }).getByRole('tab')).toHaveText([
      '部署目标', '发布记录', '构建配置', '运维',
    ]);
    await button('查看线上日志 · 正式日志目标').click();
    await expect(page.getByText('正式环境 · 只读', { exact: true })).toBeVisible();
    const source = page.locator('.online-log-source');
    await expect(source).toContainText(/回环夹具 · 127\.0\.0\.1/);
    await source.hover();
    await expect(page.getByRole('tooltip')).toBeHidden();
    await expect(source).toHaveJSProperty('tabIndex', -1);
    await expect(button('连接')).toHaveCSS('background-color', 'rgb(234, 88, 12)');
    await expect(button('连接')).toHaveCSS('color', 'rgb(255, 255, 255)');
    const pauseSize = await button('暂停').boundingBox();
    const connectionSize = await button('连接').boundingBox();
    expect(pauseSize!.x + pauseSize!.width).toBeLessThan(connectionSize!.x);
    await button('连接').click();
    await page.getByLabel('登录密码', { exact: true }).fill(secret);
    await page
      .getByRole('dialog', { name: '连接日志' })
      .getByRole('button', { name: '连接', exact: true })
      .click();
    await button('信任并继续').click();
    const rawLine = page.getByText(line, { exact: true });
    await expect(rawLine).toBeVisible();
    await source.hover();
    await expect(button('断开')).toHaveCSS('background-color', 'rgb(220, 38, 38)');
    await expect(button('断开')).toHaveCSS('color', 'rgb(255, 255, 255)');
    const disconnectSize = await button('断开').boundingBox();
    expect(disconnectSize!.width).toBeCloseTo(connectionSize!.width);
    expect(disconnectSize!.height).toBeCloseTo(connectionSize!.height);
    await page.evaluate(() => window.deployCenter!.saveDesktopPreferences({ wrapLogs: true }));
    const viewport = page.getByRole('log', { name: '应用日志内容' });
    await expect(viewport).toHaveAttribute('data-wrap', 'true');
    await expect.poll(() => viewport.getByText(longLine).evaluate((row) => row.getBoundingClientRect().height)).toBeGreaterThan(28);
    const filter = page.getByRole('textbox', { name: '过滤已加载日志' });
    const level = page.getByRole('combobox', { name: '应用日志级别' });
    await button('暂停').click();
    await expect(button('继续')).toBeVisible();
    await filter.fill('实时');
    await level.selectOption('error');
    sendLine!('实时普通输出\n[ERROR] 实时新输出\n[ERROR] 另一条输出\n');
    const newOutput = page.getByText('[ERROR] 实时新输出', { exact: true });
    await expect(button('1 条新日志 ↓')).toBeVisible();
    await expect(newOutput).toHaveCount(0);
    await button('1 条新日志 ↓').click();
    await expect(newOutput).toBeVisible();
    await expect(button('暂停')).toBeVisible();
    await expect(filter).toHaveValue('实时');
    await expect(level).toHaveValue('error');
    await button('暂停').click();
    await button('继续').click();
    await filter.fill('sync-orders');
    await expect(rawLine).toBeVisible();
    await expect(page.getByText('启动完毕', { exact: true })).toHaveCount(0);
    await filter.clear();
    await level.selectOption('all');
    sendLine!(Array.from({ length: 100 }, (_, index) => `滚动验收 ${index}\n`).join(''));
    const lastLog = viewport.getByText('滚动验收 99', { exact: true });
    await expect(lastLog).toBeInViewport();
    await viewport.hover();
    await page.mouse.wheel(0, -5000);
    await expect(lastLog).not.toBeInViewport();
    await expect(button('继续')).toBeVisible();
    await button('回到最新 ↓').click();
    await expect(lastLog).toBeInViewport();
    await expect(button('暂停')).toBeVisible();

    for (const [width, height] of [
      [1000, 620],
      [1280, 800],
      [1600, 900],
    ]) {
      await app.evaluate(
        ({ BrowserWindow }, size) =>
          BrowserWindow.getAllWindows()[0].setContentSize(size[0], size[1]),
        [width, height],
      );
      await expectViewport(page, width, height);
      const workspace = page.locator('.online-log-workspace');
      expect(await workspace.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      const log = (await page.getByRole('log', { name: '应用日志内容' }).boundingBox())!;
      const workspaceBox = (await workspace.boundingBox())!;
      expect(log.height / workspaceBox.height).toBeGreaterThan(0.75);
      expect(log.y + log.height).toBeLessThanOrEqual(height);
      await page.screenshot({ path: info.outputPath('线上日志-' + width + '.png') });
    }

    await button('服务器历史').click();
    await page.getByRole('textbox', { name: '服务器历史搜索' }).fill('sync-orders');
    await button('搜索').click();
    await expect(page.getByText('1 条命中 · 范围内未截断')).toBeVisible();
    await page.getByText('范围内第 2 行').click();
    await expect(page.locator('.online-log-results pre')).toContainText(line);
    await expect(page.locator('.online-log-results pre')).not.toContainText('\x1b');
    await expect(page.locator('.online-log-results pre')).toContainText('请求已返回');
    await expect(page.locator('.online-log-results pre')).toHaveCSS('white-space', 'pre-wrap');
    await app.evaluate(({ dialog }, file) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: file });
    }, loadedDestination);
    const more = button('更多日志操作');
    await more.click();
    await page.getByRole('menuitem', { name: '下载已加载日志' }).click();
    await page.getByRole('dialog', { name: '下载已加载日志' })
      .getByRole('button', { name: '选择保存位置' }).click();
    const toast = page.locator('.toast[data-kind="success"]');
    await expect(toast).toContainText('已保存已加载日志');
    expect(await readFile(loadedDestination, 'utf8')).toContain(coloredLine);
    const logWorkspace = page.getByRole('region', { name: '线上应用日志' });
    await expect(logWorkspace.getByText('已保存已加载日志')).toHaveCount(0);
    await more.focus();
    await page.keyboard.press('ArrowDown');
    await expect(page.getByRole('menuitem', { name: '下载已加载日志' })).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(page.getByRole('menuitem', { name: '下载完整日志' })).toBeFocused();
    await page.keyboard.press('Enter');
    const download = page.getByRole('dialog', { name: '下载完整日志' });
    await expect(download.getByText('服务器日志大小', { exact: false })).toBeVisible();
    await expect(download.getByText('按服务器原文保存，内容未脱敏。')).toBeVisible();
    const save = download.getByRole('button', { name: '选择保存位置' });
    await app.evaluate(({ dialog }, file) => {
      let attempts = 0;
      dialog.showSaveDialog = async () => ++attempts === 1
        ? { canceled: true, filePath: '' }
        : { canceled: false, filePath: file };
    }, destination);
    await save.click();
    await expect(logWorkspace.getByText('下载未完成，可重新获取大小后下载。')).toBeVisible();
    await more.click();
    await page.getByRole('menuitem', { name: '下载完整日志' }).click();
    await save.click();
    await expect(toast).toContainText('完整日志已保存');
    await expect(logWorkspace.getByText('完整日志已保存')).toHaveCount(0);
    expect(await readFile(destination, 'utf8')).toBe(text);
    expect(
      commands.filter((command) => command.startsWith('LC_ALL=C tail -n 200 -F')),
    ).toHaveLength(1);
    expect(commands.join('\n')).not.toMatch(/\b(?:mkdir|systemctl|docker restart)\b/);

    await expect(page.getByRole('combobox', { name: '日志目标' })).toHaveCount(0);
    await button('返回运维').click();
    await page.getByRole('combobox', { name: '运维目标' }).selectOption('unconfigured-log');
    await button('查看线上日志').click();
    await expect(button('配置日志路径')).toBeVisible();
    await button('配置日志路径').click();
    await expect(
      page.getByRole('textbox', { name: '应用日志绝对路径', exact: true }),
    ).toBeVisible();
    await page.keyboard.press('Escape');
    await button('部署目标').click();
    await expect(button('线上日志')).toHaveCount(0);
    await button('查看部署目标正式日志目标详情').click();
    await button('线上日志').click();
    await expect(page.getByRole('region', { name: '线上应用日志' })).toBeVisible();
    await more.click();
    await expect(page.getByRole('menuitem', { name: '断开' })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('region', { name: '线上应用日志' })).toBeVisible();
    await expect(more).toBeFocused();
    await more.click();
    await page.getByRole('menuitem', { name: '连接管理' }).click();
    const connections = page.getByRole('dialog', { name: '日志连接管理' });
    await expect(connections.getByRole('button', { name: '断开', exact: true })).toHaveCSS('background-color', 'rgb(220, 38, 38)');
    await page.keyboard.press('Escape');
    await button('断开').click();
    await expect(button('连接')).toBeEnabled();
    await expect(page.getByText('已断开', { exact: true })).toBeVisible();
    await expect(page.getByText('已停止跟随', { exact: true })).toHaveCount(0);
    await expect(button('暂停')).toBeDisabled();
    await expect(lastLog).toBeInViewport();

    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].setContentSize(1000, 620),
    );
    await expectViewport(page, 1000, 620);
    await page.evaluate(async () => {
      const api = window.deployCenter!;
      const { database } = await api.load();
      await api.save({ ...database, settings: { ...database.settings, theme: 'light' } });
      await api.saveDesktopPreferences({ zoom: 125 });
    });
    await page.reload();
    await button('查看线上日志 · 正式日志目标').click();
    await expect.poll(() => page.evaluate(() => innerWidth)).toBeLessThan(820);
    await expect(button('连接')).toHaveCSS('background-color', 'rgb(249, 115, 22)');
    const compact = page.locator('.online-log-workspace');
    expect(await compact.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    const connect = (await button('连接').boundingBox())!;
    expect(connect.x + connect.width).toBeLessThan(await page.evaluate(() => innerWidth));
    const logBody = (await page.locator('.online-log-empty').boundingBox())!;
    expect(logBody.height / (await compact.boundingBox())!.height).toBeGreaterThan(0.7);
    const preview = await app.evaluate(async ({ BrowserWindow }) =>
      (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString('base64'),
    );
    await writeFile(info.outputPath('线上日志-浅色-125.png'), Buffer.from(preview, 'base64'));
    await app.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0];
      window.setContentSize(900, 600);
      window.webContents.setZoomFactor(1.5);
    });
    await expectViewport(page, 600, 400);
    const expand = button('展开侧栏');
    if (await expand.count()) await expand.click();
    await expectSearchPlaceholderFits(page.getByRole('textbox', { name: '过滤已加载日志' }));
    await button('服务器历史').click();
    await page.getByRole('checkbox', { name: '正则' }).check();
    await expectSearchPlaceholderFits(page.getByRole('textbox', { name: '服务器历史搜索' }));
  } finally {
    await app?.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (path.dirname(dir) === base && path.basename(dir).startsWith('online-e2e-'))
      await rm(dir, { recursive: true, force: true });
  }
});
