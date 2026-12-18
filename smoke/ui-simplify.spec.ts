import { desktopEnvironment } from './electron-env';
import { expectSearchPlaceholderFits, expectViewport } from './window-size';
import Sqlite from 'better-sqlite3';
import { Storage } from '../electron/storage';
import { createTask } from '../src/engine';
import { recordTask } from '../src/records';
import { test, expect, _electron as electron, type ElectronApplication } from '@playwright/test';
import fs from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { BlobWriter, ZipWriter, TextReader } from '@zip.js/zip.js';
import { emptyDatabase, newService, newTargetTemplate } from '../src/defaults';
test.skip(process.platform !== 'win32', 'Windows 桌面及 .exe 验收仅在 Windows 运行');
let app: ElectronApplication, dir: string;
const longProductionName = '正式发布环境 · Production east cluster ' + '业务组'.repeat(16);
test.beforeEach(async ({}, info) => {
  const base = path.resolve('.test-data');
  await fs.mkdir(base, { recursive: true });
  dir = await fs.mkdtemp(path.join(base, 'v120-workspace-'));
  const env = desktopEnvironment({ DEPLOY_CENTER_DATA_DIR: dir, DEPLOY_CENTER_TESTING: '1' });
  const writer = new ZipWriter(new BlobWriter(), { useWebWorkers: false });
  await writer.add('META-INF/MANIFEST.MF', new TextReader('Manifest-Version: 1.0\r\n'));
  await fs.writeFile(
    path.join(dir, 'test.jar'),
    Buffer.from(await (await writer.close()).arrayBuffer()),
  );
  const localHash = createHash('sha256')
    .update(await fs.readFile(path.join(dir, 'test.jar')))
    .digest('hex');
  const db = emptyDatabase(),
    service = newService();
  service.id = 'workspace-smoke';
  service.name = '中文空格项目';
  service.root = dir;
  service.jarDir = '.';
  service.jarName = 'test.jar';
  db.services = Array.from({ length: 6 }, (_, i) => ({
    ...service,
    id: i ? service.id + '-' + i : service.id,
    name: service.name + i,
  }));
  db.lastService = service.id;
  db.servers = [
    {
      id: 'offline',
      name: '仅配置不连接',
      auth: 'alias',
      alias: 'fixture-do-not-connect',
      host: '',
      port: 22,
      user: '',
      keyPath: '',
      note: '本测试不连接服务器',
      credentialMode: 'ask',
    },
  ];
  db.servers = Array.from({ length: 6 }, (_, i) => ({
    ...db.servers[0],
    id: i ? 'offline-' + i : 'offline',
    name: '仅配置不连接' + i,
  }));
  db.targets = Array.from({ length: 6 }, (_, i) => ({
    ...newTargetTemplate(service.id, 'offline'),
    id: 'target-' + i,
    name: '环境' + i,
    production: i === 3,
    directory: '/fixture/中文 空格目录/' + i,
    start: './test.jar start',
    currentHash: localHash,
    currentCommit: 'b'.repeat(40),
    version: 'b'.repeat(40),
    healthState: '未配置健康检查',
  }));
  db.lastTargets = [db.targets[0].id];
  if (info.title.startsWith('串行发布清单')) {
    db.targets[1].serviceId = db.services[1].id;
    db.targets[1].production = true;
  }
  if (info.title.startsWith('部署统计')) db.targets[1].serverId = db.servers[1].id;
  if (info.title.startsWith('部署历史全文搜索')) db.targets[1].serviceId = db.services[1].id;
  if (info.title.startsWith('部署目标工具栏')) {
    db.services[0].name = 'crm';
    db.services[1].name = 'campus-alarm-用于验证筛选布局保持稳定的长服务名称';
    db.targets[1].serviceId = db.services[1].id;
  }
  if (info.title.startsWith('界面收尾')) {
    db.targets[3].name = longProductionName;
    db.targets[3].icon = { name: 'Target', color: '#eab308' };
    db.targets[0].lastDeploy = new Date().toISOString();
  }
  if (info.title.startsWith('全局提醒四种状态')) {
    db.jdks = [{ name: 'JDK 21', path: path.join(dir, 'jdk-21') }];
    db.services.forEach((service, index) => {
      service.name = '示例服务 ' + (index + 1);
      service.code = 'sample-service-' + (index + 1);
      service.jdk = 'JDK 21';
    });
  }
  const store = new Storage(dir, {
    encrypt: async () => {
      throw new Error('界面夹具不写入凭据');
    },
    decrypt: async () => {
      throw new Error('界面夹具不读取凭据');
    },
  });
  // 在应用启动前写入工具夹具，避免界面自动保存覆盖外部写入的数据。
  if (info.title.startsWith('历史与构建环境单行布局')) {
    db.jdks = Array.from({ length: 6 }, (_, i) => ({
      name: 'JDK 21-' + i,
      path: path.join(dir, '中文 空格 构建环境-' + i, 'jdk-21'),
    }));
    db.services.forEach((service, i) => {
      service.jdk = db.jdks[i].name;
      service.profiles = 'production';
      service.args = '-DskipTests';
    });
    const mvn = path.join(dir, 'apache-maven-3.9.9', 'bin', 'mvn.cmd');
    await fs.mkdir(path.dirname(mvn), { recursive: true });
    await fs.writeFile(mvn, '@echo off\r\necho Apache Maven 3.9.9\r\n', 'ascii');
    db.mavens = [{ name: 'Maven 3.9', path: mvn }];
  }
  store.saveConfig(db);
  if (info.title.startsWith('串行发布清单')) {
    const task = createTask(db, db.services[0], [db.targets[0]], {}, 'existing');
    task.id = 'DC-unrelated-release-fixture';
    task.status = 'failed';
    task.targets[0].status = 'failed';
    task.note = '独立部署记录';
    store.saveTask(task);
  }
  if (info.title.startsWith('部署统计')) {
    for (let i = 0; i < 3; i++) {
      const task = createTask(db, db.services[0], db.targets.slice(0, 2), {}, 'existing');
      task.id = 'DC-stats-' + i;
      task.started = new Date(Date.now() - i * 86400_000).toISOString();
      task.status = 'partial';
      task.targets[0].status = i === 1 ? 'unverified' : 'success';
      task.targets[0].elapsed = 20;
      for (const step of task.targets[0].steps) {
        step.status = 'success';
        step.elapsed = 2;
      }
      task.targets[1].status = 'failed';
      task.targets[1].elapsed = 40;
      task.targets[1].error = '健康检查未通过';
      task.targets[1].steps.find((step) => step.key === 'health')!.status = 'failed';
      store.complete(task, false);
    }
  }
  if (info.title.startsWith('历史快照')) {
    const task = createTask(db, db.services[0], db.targets.slice(0, 2), {}, 'existing');
    task.id = 'DC-legacy-history';
    task.note = '保留快照的历史部署';
    task.status = 'success';
    task.buildLogs = [];
    for (const target of task.targets) target.status = 'success';
    task.targets[0].logs = ['旧记录保留的日志'];
    store.importDatabase(recordTask(db, task, false), true);
  }
  if (info.title.startsWith('部署历史全文搜索')) {
    const quiet = createTask(db, db.services[0], [db.targets[0], db.targets[2]], {}, 'existing');
    quiet.id = 'DC-search-quiet';
    quiet.status = 'failed';
    quiet.note = '单条命中的部署';
    store.saveTask(quiet);
    store.appendLog(quiet.id, 'x'.repeat(700) + '跨服务检索词 稀有片段\n', db.targets[0].id);
    store.appendLog(quiet.id, ('普通日志 ' + 'x'.repeat(1000) + '\n').repeat(2090), db.targets[0].id);
    store.appendLog(quiet.id, '跨服务检索词 另一环境片段\n', db.targets[2].id);
    await new Promise((resolve) => setTimeout(resolve, 10));
    const noisy = createTask(db, db.services[1], [db.targets[1]], {}, 'existing');
    noisy.id = 'DC-search-noisy';
    noisy.status = 'failed';
    noisy.note = '高频命中的部署';
    store.saveTask(noisy);
    store.appendLog(noisy.id, '跨服务检索词 高频片段\n'.repeat(220));
  }
  if (info.title.startsWith('串行发布清单恢复草稿')) {
    const [example] = db.targets;
    const rows = Array.from({ length: 60 }, (_, index) => {
      const serviceId = 'fixture-release-' + index;
      const targetId = 'fixture-target-' + index;
      db.services.push({ ...service, id: serviceId, name: '清单样例 ' + index });
      db.targets.push({ ...example, id: targetId, serviceId, name: '目标 ' + index, production: index === 0 });
      return { serviceId, targetIds: [targetId], build: 'existing' as const, overrides: {}, note: '上次编排' };
    });
    store.saveConfig(db);
    store.saveReleaseDraft({ rows: rows.map((row, index) => index === 0 ? { ...row, targetIds: [] } : row), policy: 'continue' });
    store.saveReleaseTemplates([{ id: 'fixture-template', name: '常用版本',
      composition: { rows: rows.map(({ note: _note, ...row }, index) => index === 0 ? { ...row, targetIds: [] } : row), policy: 'continue' } }]);
  }
  store.close();
  app = await electron.launch({
    executablePath:
      process.env.DEPLOY_CENTER_TEST_EXE || path.resolve('node_modules/electron/dist/electron.exe'),
    args: [
      ...(process.env.DEPLOY_CENTER_TEST_EXE ? [] : [path.resolve('.')]),
      ...(process.env.DEPLOY_CENTER_TEST_SCALE
        ? ['--force-device-scale-factor=' + process.env.DEPLOY_CENTER_TEST_SCALE]
        : []),
    ],
    env,
  });
  if (process.env.DEPLOY_CENTER_TEST_SCALE) {
    const page = await app.firstWindow();
    await page.waitForLoadState('domcontentloaded');
    expect(await page.evaluate(() => window.devicePixelRatio)).toBe(
      Number(process.env.DEPLOY_CENTER_TEST_SCALE),
    );
  }
  const page = await app.firstWindow();
  await expect(page.getByRole('region', { name: '服务工作台' })).toBeVisible();
});
test.afterEach(async () => {
  await app?.close();
  if (!dir.startsWith(path.resolve('.test-data') + path.sep)) throw new Error('越界');
  await fs.rm(dir, { recursive: true, force: true });
});

const sizes = [
  [1000, 620],
  [1280, 800],
  [1600, 900],
];
const captures = path.resolve('release/ui-simplify');
async function size(width: number, height: number) {
  await app.evaluate(
    ({ BrowserWindow }, [w, h]) => {
      const window = BrowserWindow.getAllWindows()[0];
      window.setContentSize(w, h); window.show(); window.focus();
    },
    [width, height],
  );
  const page = await app.firstWindow();
  await expectViewport(page, width, height);
  // 等待视口调整对应的布局和滚动事件落定，避免新打开的菜单被上一帧事件关闭。
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
}
async function boundaries() {
  const page = await app.firstWindow();
  const main = page.getByRole('main');
  expect(await main.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
  ).toBeLessThanOrEqual(1);
  await expect(page.locator('.service-sidebar')).toBeInViewport({ ratio: 1 });
}
async function shot(name: string) {
  const page = await app.firstWindow();
  await fs.mkdir(captures, { recursive: true });
  await page.screenshot({ path: path.join(captures, name + '.png') });
}
test('启动直接部署，三个配置页列表与详情在五种尺寸下可用', async () => {
  const page = await app.firstWindow();
  const nav = page.getByRole('navigation', { name: '主导航' });
  await expect(page.getByRole('region', { name: '服务工作台' })).toBeVisible();
  await expect(nav.getByRole('button', { name: '首页总览' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '重复上次部署' })).toHaveCount(0);
  for (const [width, height] of [[900, 600], [1000, 650], ...sizes]) {
    await size(width, height);
    for (const name of ['服务管理', '部署目标', '服务器']) {
      await page.getByRole('button', { name, exact: true }).click();
      const grid = page.locator('.entity-list');
      await expect(grid.locator('.entity-record')).toHaveCount(6);
      const first = grid.locator('.entity-record').first();
      await expect(first.locator('.entity-state svg')).toBeVisible();
      const title = (await first.locator('.entity-name').innerText()).trim();
      for (const action of ['编辑', name === '服务器' ? '测试连接' : '去部署']) {
        await expect(first.getByRole('button', { name: new RegExp('^' + action) })).toHaveAccessibleName(
          new RegExp(title),
        );
      }
      const firstRow = (await grid.locator('.entity-record').first().boundingBox())!;
      const secondRow = (await grid.locator('.entity-record').nth(1).boundingBox())!;
      expect(firstRow.x).toBe(secondRow.x);
      expect(secondRow.y).toBeGreaterThan(firstRow.y + firstRow.height);
      await expect(
        grid.locator('.entity-record').first().locator('.entity-actions button'),
      ).toHaveCount(3);

      await expect(page.locator('.entity-detail')).toHaveCount(0);
      const toolbar = page.locator('.entity-toolbar');
      const search = toolbar.getByRole('textbox');
      const add = toolbar.getByRole('button', { name: /^添加/ });
      expect((await search.boundingBox())!.y).toBeGreaterThanOrEqual(
        (await toolbar.boundingBox())!.y,
      );
      const addBox = (await add.boundingBox())!;
      const searchBox = (await search.boundingBox())!;
      expect(searchBox.width).toBeLessThanOrEqual(340);
      if (name === '服务管理' && width === 1000) {
        const path = first.locator('.entity-path');
        await expect(path).toHaveAttribute('tabindex', '0');
        await path.hover();
        await expect(page.getByRole('tooltip')).toHaveText((await path.textContent())!);
        await search.hover();
        await first.locator('.entity-name').focus();
        await page.keyboard.press('Tab');
        await expect(path).toBeFocused();
        await expect(page.getByRole('tooltip')).toHaveText((await path.textContent())!);
        await search.focus();
        await expect(page.getByRole('tooltip')).toHaveCount(0);
      }
      expect(
        Math.abs(addBox.y + addBox.height / 2 - searchBox.y - searchBox.height / 2),
      ).toBeLessThanOrEqual(3);
      await boundaries();
      await shot(name + '-' + width + 'x' + height);
      const text = name === '服务管理' ? '中文' : name === '部署目标' ? '环境' : '仅配置';
      await search.fill(text);
      const card = grid.locator('.entity-record').last();
      await card.scrollIntoViewIfNeeded();
      const main = page.getByRole('main');
      const before = await main.evaluate((el) => el.scrollTop);
      const label = await card.locator('.entity-name').getAttribute('aria-label');
      await card.locator('.entity-name').click();
      await expect(page.locator('.entity-detail')).toBeVisible();
      await expect(page.getByRole('button', { name: '返回列表', exact: true })).toBeInViewport({
        ratio: 1,
      });
      await boundaries();
      await shot(name + '-详情-' + width + 'x' + height);
      await page.getByRole('button', { name: '返回列表', exact: true }).click();
      await expect(search).toHaveValue(text);
      await expect(page.getByRole('button', { name: label!, exact: true })).toBeFocused();
      expect(Math.abs((await main.evaluate((el) => el.scrollTop)) - before)).toBeLessThanOrEqual(2);
      await search.clear();
    }
  }
});
test('部署设置的锁阈值草稿与健康检查回滚说明在最小窗口可用', async () => {
  const page = await app.firstWindow();
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const tab = (name: string) => page.getByRole('tab', { name, exact: true });
  const settings = () => page.evaluate(async () => (await window.deployCenter!.load()).database.settings);
  const original = await settings();
  await size(900, 600);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1.5));
  await expectViewport(page, 600, 400);
  await button('设置').click();
  const theme = async (label: string, value: string) => {
    await tab('通用').click();
    await page.getByRole('group', { name: '界面主题' }).getByRole('button', { name: label, exact: true }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', value);
    await tab('部署与构建').click();
    await boundaries();
  };
  await theme('浅色', 'light');
  const threshold = page.getByRole('spinbutton', { name: '陈旧锁阈值（分钟）' });
  const validation = page.getByText('请输入 1–10080 之间的整数。按 Esc 恢复原值。');
  for (const value of ['12.5', '10081', '']) {
    await threshold.fill(value);
    await threshold.press('Enter');
    await expect(threshold).toHaveAttribute('aria-invalid', 'true');
    await expect(validation).toBeVisible();
    expect((await settings()).staleLockMinutes).toBe(original.staleLockMinutes);
  }
  await page.getByRole('switch', { name: '兼容 Maven 异常非零退出码' }).click();
  await expect.poll(async () => (await settings()).allowMavenNonzero).toBe(!original.allowMavenNonzero);
  expect((await settings()).staleLockMinutes).toBe(original.staleLockMinutes);
  await expect(threshold).toHaveValue('');
  await threshold.press('Escape');
  await expect(threshold).toHaveValue(String(original.staleLockMinutes));
  await expect(validation).toBeHidden();

  await theme('深色', 'dark');
  await threshold.fill('10080');
  await threshold.press('Tab');
  await expect.poll(async () => (await settings()).staleLockMinutes).toBe(10080);
  await threshold.fill('1');
  await threshold.press('Enter');
  await expect.poll(async () => (await settings()).staleLockMinutes).toBe(1);
  await button('返回应用').click();
  await button('部署目标').click();
  await page.locator('.entity-list').getByRole('button', { name: /^编辑部署目标/ }).first().click();
  const dialog = page.getByRole('dialog', { name: '部署目标配置' });
  await dialog.getByRole('button', { name: '下一步' }).click();
  await dialog.getByRole('button', { name: '下一步' }).click();
  await dialog.getByLabel('检查方式', { exact: true }).selectOption('http');
  await expect(dialog.getByText(/有可用备份时，可在任务详情发起回滚并确认/)).toBeVisible();
  const help = dialog.getByRole('button', { name: '最长等待窗口（秒）说明' });
  const startupWait = dialog.getByRole('spinbutton', { name: '启动等待（秒）' });
  const timeout = dialog.getByRole('spinbutton', { name: '单次超时（秒）' });
  await startupWait.scrollIntoViewIfNeeded();
  await timeout.focus();
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await page.keyboard.press('Tab');
  await expect(help).toBeFocused();
  const tooltip = page.getByRole('tooltip');
  await expect(tooltip).toContainText('在任务详情手动发起并确认回滚');
  await expect(tooltip).toBeInViewport({ ratio: 1 });
  await help.press('Escape');
  await expect(tooltip).toBeHidden();
  await expect(dialog).toBeVisible();
  const positions = await dialog.evaluate((element) => {
    const panel = element.querySelector('[role="tabpanel"]:not([hidden])')!;
    const top = (node: Element) => node.getBoundingClientRect().top;
    return {
      selectors: [...panel.querySelectorAll('.form-grid > .field select')].map(top),
      timing: [...panel.querySelectorAll('.health-timing-fields input')].map(top),
    };
  });
  expect(positions.selectors).toHaveLength(2);
  expect(new Set(positions.selectors).size).toBe(1);
  expect(positions.timing).toHaveLength(4);
  expect(new Set(positions.timing).size).toBe(1);
  const timing = dialog.getByRole('region', { name: '健康检查时间轴' });
  await startupWait.fill('18');
  await expect(timing.getByText('等待 18 秒', { exact: true })).toBeVisible();
  await dialog.getByLabel('重试间隔（秒）', { exact: true }).fill('7');
  await expect(timing.getByText('未通过后等待 7 秒再试', { exact: true })).toBeVisible();
  await dialog.getByLabel('检查方式', { exact: true }).selectOption('none');
  await expect(timing).toHaveCount(0);
});

test('界面收尾统一各主页面标题、卡片间距和正式环境标记', async ({}, info) => {
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('deploy:docker-read');
    ipcMain.handle('deploy:docker-read', () => ({ kind: 'list', snapshot: {
      engine: '29.1.3', compose: '', production: true,
      resources: { containers: [], images: [], compose: [], networks: [], volumes: [] },
    } }));
  });
  const page = await app.firstWindow();
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const option = (label: string, name: string) => page.getByRole('group', { name: label, exact: true })
    .getByRole('button', { name, exact: true });
  const zoom = (factor: number) => app.evaluate(({ BrowserWindow }, value) =>
    BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(value), factor);
  for (const layout of [
    { theme: 'light', themeLabel: '浅色', density: '紧凑', width: 1000, height: 620, zoom: 1.25, body: '13px' },
    { theme: 'dark', themeLabel: '深色', density: '舒适', width: 900, height: 600, zoom: 1.5, body: '14px' },
  ]) {
    await zoom(1);
    await size(layout.width, layout.height);
    await button('设置').click();
    await option('界面主题', layout.themeLabel).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', layout.theme);
    await option('界面密度', layout.density).click();
    await zoom(layout.zoom);
    await expectViewport(page, layout.width / layout.zoom, layout.height / layout.zoom);
    await expect(page.getByRole('heading', { name: '通用', level: 1 })).toBeVisible();
    await boundaries();
    await button('返回应用').click();

    const checkbox = page.getByRole('checkbox', { name: '选择' + longProductionName });
    await expect(checkbox).toHaveAttribute('aria-description', '正式环境');
    await expect(checkbox).not.toBeChecked();
    const target = page.locator('.deployment-target').filter({ has: checkbox });
    const formal = target.getByText('正式', { exact: true });
    await formal.scrollIntoViewIfNeeded();
    await expect(formal).toBeInViewport({ ratio: 1 });
    const targetLayout = await target.evaluate((row) => {
      const identity = row.querySelector('.target-identity-name')!;
      const badge = row.querySelector('.target-identity .badge')!;
      const bounds = row.getBoundingClientRect();
      return {
        clipped: identity.scrollWidth > identity.clientWidth,
        badgeFits: badge.getBoundingClientRect().right <= bounds.right,
        padding: getComputedStyle(row.querySelector('.deployment-target-main')!).paddingLeft,
      };
    });
    expect(targetLayout).toEqual({ clipped: true, badgeFits: true, padding: '12px' });
    await expect(button('中文空格项目0')).toHaveAttribute('aria-description', '已部署');
    await expect(button('添加部署目标')).toBeInViewport({ ratio: 1 });
    await expect(button('部署')).toBeInViewport({ ratio: 1 });
    await expect(button('发布选项')).toBeInViewport({ ratio: 1 });
    const count = page.locator('.deployment-count strong');
    expect(await count.evaluate((node) => node.clientHeight)).toBeLessThanOrEqual(24);
    await boundaries();
    // 页面缩放后，Electron 截图仍覆盖完整窗口。
    const png = await app.evaluate(async ({ BrowserWindow }) =>
      (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString('base64'),
    );
    await fs.writeFile(info.outputPath('工作台-' + layout.theme + '.png'), Buffer.from(png, 'base64'));

    for (const name of ['服务管理', '部署目标', '服务器', '构建环境', '发布计划', '发布清单', '部署历史', '容器管理']) {
      const entry = button(name);
      await entry.click();
      await expect(page.getByRole('heading', { name, level: 1, exact: true })).toBeVisible();
      await expect(page.locator('.desktop-page-header svg').first()).toHaveAttribute('class', (await entry.locator('svg').getAttribute('class'))!);
      const typography = await page.evaluate(() => {
        const style = getComputedStyle(document.querySelector('#content-area h1')!);
        return { size: style.fontSize, line: style.lineHeight, weight: style.fontWeight, body: getComputedStyle(document.body).fontSize };
      });
      expect(typography).toEqual({ size: '20px', line: '28px', weight: '600', body: layout.body });
      await boundaries();
      if (name === '服务管理' || name === '服务器') {
        const primary = button(name === '服务器' ? '添加服务器' : '添加服务');
        const dark = layout.theme === 'dark';
        const foreground = dark ? 'rgb(255, 255, 255)' : 'rgb(24, 24, 27)';
        await expect(primary).toHaveCSS('color', foreground);
        await expect(primary).toHaveCSS('background-color', dark ? 'rgb(234, 88, 12)' : 'rgb(249, 115, 22)');
        if (name === '服务管理') {
          await primary.hover();
          await expect(primary).toHaveCSS('background-color', dark ? 'rgb(240, 109, 31)' : 'rgb(234, 98, 10)');
          await expect(primary).toHaveCSS('color', foreground);
        } else {
          await expect(primary).toBeInViewport({ ratio: 1 });
          await primary.click();
          const dialog = page.getByRole('dialog', { name: '服务器配置' });
          await expect(dialog).toBeVisible();
          await page.keyboard.press('Escape');
          await expect(dialog).toBeHidden();
        }
        expect(await page.locator('.entity-record').first().evaluate((row) => getComputedStyle(row).paddingLeft)).toBe('12px');
      }
    }
  }
  await button('服务管理').click();
  await page.getByRole('button', { name: /更换服务.*图标/ }).first().click();
  const iconList = page.getByRole('group', { name: '图标列表' });
  const first = iconList.getByRole('button').nth(0);
  const second = iconList.getByRole('button').nth(1);
  await first.focus();
  await page.keyboard.press('ArrowRight');
  await expect(second).toBeFocused();
  await expect(iconList.locator('[tabindex="0"]')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(iconList).toBeHidden();
});

test('服务页头长备注不会挤掉名称，完整标题可查看', async () => {
  const page = await app.firstWindow();
  const name = '长服务名称'.repeat(14);
  const description = '用于验收的长备注'.repeat(14);
  await page.evaluate(async (values) => {
    const api = window.deployCenter!;
    const { database } = await api.load();
    Object.assign(database.services[0], values);
    await api.save(database);
  }, { name, description });
  await page.reload();
  await size(1000, 650);
  const title = page.getByRole('heading', { name, level: 1, exact: true });
  await expect(title).toHaveAttribute('title', name);
  const boxes = await title.evaluate((heading) => {
    const subtitle = heading.parentElement!.querySelector('.page-header-subtitle')!;
    const action = heading.closest('header')!.querySelector('button')!;
    return { title: heading.getBoundingClientRect().width, subtitle: subtitle.getBoundingClientRect().width,
      subtitleRight: subtitle.getBoundingClientRect().right, actionLeft: action.getBoundingClientRect().left };
  });
  expect(boxes.title).toBeGreaterThan(boxes.subtitle);
  expect(boxes.subtitleRight).toBeLessThan(boxes.actionLeft);
});

test('部署目标工具栏切换长短服务名时保持稳定', async () => {
  const page = await app.firstWindow();
  await size(1000, 650);
  await page.getByRole('navigation', { name: '主导航' })
    .getByRole('button', { name: '部署目标', exact: true }).click();

  const toolbar = page.locator('.entity-toolbar');
  const service = toolbar.getByRole('combobox', { name: '筛选服务' });
  const layout = () => toolbar.evaluate((element) => {
    const rect = (selector: string) => {
      const { x, y, width, height } = element.querySelector(selector)!.getBoundingClientRect();
      return { x, y, width, height };
    };
    return {
      search: rect('.search-box'),
      label: rect('.field-label'),
      select: rect('.entity-select'),
      add: rect(':scope > button'),
    };
  });
  const initial = await layout();
  expect(initial.search.width).toBeLessThanOrEqual(280);
  expect(initial.label.height).toBeLessThan(initial.select.height);
  const center = (rect: { y: number; height: number }) => rect.y + rect.height / 2;
  expect(center(initial.search)).toBeCloseTo(center(initial.select));
  expect(center(initial.add)).toBeCloseTo(center(initial.select));

  await service.selectOption('workspace-smoke-1');
  await expect(service).toHaveValue('workspace-smoke-1');
  await expect(page.locator('.entity-record')).toHaveCount(1);
  expect(await layout()).toEqual(initial);
  expect(await service.locator('.entity-select-trigger .entity-select-label').evaluate(
    (label) => label.scrollWidth > label.clientWidth,
  )).toBe(true);

  await size(900, 600);
  const deviceScale = await page.evaluate(() => devicePixelRatio);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1.25));
  await expect.poll(() => page.evaluate(() => devicePixelRatio)).toBeCloseTo(deviceScale * 1.25);
  await page.evaluate(() => new Promise<void>((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
  }));
  const narrow = await layout();
  await service.selectOption('workspace-smoke');
  await expect(service).toHaveValue('workspace-smoke');
  expect(await layout()).toEqual(narrow);
  await expect(toolbar.getByRole('button', { name: '添加部署目标' })).toBeInViewport({ ratio: 1 });
  await expectSearchPlaceholderFits(toolbar.getByRole('textbox', { name: '搜索部署目标' }));
  await boundaries();
});

test('弹窗固定底栏、路径浏览、服务器提醒和带图标下拉', async ({}, info) => {
  const page = await app.firstWindow();
  await size(1000, 650);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const dialog = (name: string) => page.getByRole('dialog', { name, exact: true });
  await app.evaluate(({ ipcMain, dialog }, root) => {
    ipcMain.removeHandler('deploy:test-draft');
    ipcMain.handle('deploy:test-draft', () => ({ ok: true, output: '夹具详情不应显示', time: new Date().toISOString() }));
    ipcMain.removeHandler('deploy:test-connection');
    ipcMain.handle('deploy:test-connection', async () => {
      await new Promise((resolve) => setTimeout(resolve, 1000));
      throw new Error('测试夹具无法连接');
    });
    dialog.showOpenDialog = async (parentOrOptions, requested?: Electron.OpenDialogOptions) => {
      const options = requested ?? parentOrOptions as Electron.OpenDialogOptions;
      const directory = options.properties?.includes('openDirectory');
      const name = directory ? (options.defaultPath === root ? 'module' : 'jdk') : 'ssh-config';
      return { canceled: false, filePaths: [root + '\\' + name] };
    };
  }, dir);

  await button('全局搜索').click();
  const picker = dialog('全局搜索');
  const search = picker.getByRole('combobox', { name: '搜索工作区' });
  const searchBox = await search.boundingBox();
  const pickerBox = await picker.boundingBox();
  await search.fill('找不到该服务');
  await expect(picker.getByRole('status')).toContainText('没有匹配的结果');
  expect(await search.boundingBox()).toEqual(searchBox);
  expect(await picker.boundingBox()).toEqual(pickerBox);
  await page.keyboard.press('Escape');

  await button('服务器').click();
  const testConnection = page.getByRole('button', { name: /^测试连接 · / }).first();
  const serverActionsLayout = () => testConnection.evaluate((control) =>
    Array.from(control.parentElement!.children, (item) => {
      const { x, y, width, height } = item.getBoundingClientRect();
      return [x, y, width, height];
    }),
  );
  const labelOffset = (button: typeof testConnection) => button.evaluate((control) => {
    const range = document.createRange();
    range.selectNodeContents(control);
    const label = range.getBoundingClientRect();
    const button = control.getBoundingClientRect();
    return Math.abs(label.left + label.width / 2 - button.left - button.width / 2);
  });
  const beforeConnection = await serverActionsLayout();
  expect(await labelOffset(testConnection)).toBeLessThanOrEqual(1);
  await testConnection.click();
  await expect(testConnection).toHaveAttribute('aria-busy', 'true');
  expect(await serverActionsLayout()).toEqual(beforeConnection);
  expect(await labelOffset(testConnection)).toBeLessThanOrEqual(1);
  await expect(page.locator('.toast')).toContainText('测试夹具无法连接');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.getByRole('button', { name: /^编辑服务器/ }).first().click();
  const server = dialog('服务器配置');
  const serverVerify = server.getByRole('button', { name: '验证', exact: true });
  expect(await labelOffset(serverVerify)).toBeLessThanOrEqual(1);
  const serverBox = await server.boundingBox();
  await serverVerify.click();
  await expect(page.locator('.toast')).toContainText('连接验证通过');
  await expect(server.getByText('夹具详情不应显示')).toHaveCount(0);
  await server.getByRole('button', { name: '浏览… SSH 配置文件（可选）', exact: true }).click();
  await expect(server.getByLabel('SSH 配置文件（可选）', { exact: true })).toHaveValue(dir + '\\ssh-config');
  await server.getByLabel('认证方式', { exact: true }).selectOption('key');
  const port = server.getByLabel('SSH 端口', { exact: true });
  await port.fill('65536');
  await serverVerify.click();
  await expect(port).toHaveAccessibleDescription('请输入 1–65535 的整数');
  await expect(server.getByLabel('SSH 私钥路径', { exact: true })).toHaveAccessibleDescription('请选择或填写 SSH 私钥路径');
  await server.getByRole('button', { name: '保存配置' }).click();
  await expect(port).toHaveAttribute('aria-invalid', 'true');
  await server.getByLabel('认证方式', { exact: true }).selectOption('alias');
  await expect(server.locator('.field-error')).toHaveCount(0);
  await server.getByLabel('认证方式', { exact: true }).selectOption('key');
  expect(await server.boundingBox()).toEqual(serverBox);
  const serverFooter = server.locator('.modal-actions');
  const footerBox = await serverFooter.boundingBox();
  const scrolled = await server.locator('.modal-form-scroll').evaluate((element) => {
    element.scrollTop = element.scrollHeight;
    return element.scrollTop;
  });
  expect(scrolled).toBeGreaterThan(0);
  expect(await serverFooter.boundingBox()).toEqual(footerBox);
  await server.getByRole('button', { name: '取消', exact: true }).click();
  const discard = dialog('放弃本次修改？');
  await expect(discard).toHaveCSS('width', '384px');
  const discardButton = discard.getByRole('button', { name: '放弃修改' });
  await expect(discardButton).toHaveCSS('background-color', 'rgb(220, 38, 38)');
  await expect(discardButton).toHaveCSS('color', 'rgb(255, 255, 255)');
  await discardButton.hover();
  await expect(discardButton).not.toHaveCSS('background-color', 'rgb(220, 38, 38)');
  await discard.getByRole('button', { name: '继续编辑' }).click();
  await expect(server.getByLabel('认证方式', { exact: true })).toHaveValue('key');
  await expect(server.locator('.modal-form-scroll')).toHaveJSProperty('scrollTop', scrolled);
  await server.getByLabel('认证方式', { exact: true }).selectOption('alias');
  await expect(server.getByLabel('SSH 配置文件（可选）', { exact: true })).toHaveValue(dir + '\\ssh-config');
  await server.getByRole('button', { name: '关闭弹窗' }).click();
  await dialog('放弃本次修改？').getByRole('button', { name: '放弃修改' }).click();

  await button('服务管理').click();
  await button('添加服务').click();
  const newServiceDialog = dialog('服务与构建配置');
  for (const [label, placeholder] of [['产物目录', '例如 target'], ['本地 JAR 文件名', '例如 example-app.jar']]) {
    const field = newServiceDialog.getByLabel(label, { exact: true });
    await expect(field).toHaveValue('');
    await expect(field).toHaveAttribute('placeholder', placeholder);
  }
  await newServiceDialog.getByRole('button', { name: '取消', exact: true }).click();
  await page.getByRole('button', { name: /更换服务.*图标/ }).first().click();
  const iconGrid = page.getByRole('group', { name: '图标列表' });
  const customIcon = iconGrid.getByRole('button').nth(1);
  const svgClass = await customIcon.locator('svg').first().getAttribute('class');
  await customIcon.click();
  await page.keyboard.press('Escape');
  await page.locator('.entity-list').getByRole('button', { name: /^编辑服务/ }).first().click();
  const service = dialog('服务与构建配置');
  const workPath = service.getByLabel('构建工作目录', { exact: true });
  const beforePath = await workPath.boundingBox();
  await service.getByRole('button', { name: '浏览… 构建工作目录' }).click();
  await expect(workPath).toHaveValue('module');
  const pathError = service.getByRole('button', { name: '构建工作目录：未找到目录', exact: true });
  await expect(pathError).toBeVisible();
  await expect(pathError.locator('.lucide-triangle-alert')).toBeVisible();
  await page.evaluate(() => document.documentElement.classList.add('dark'));
  await expect(pathError).toHaveCSS('color', 'rgb(248, 113, 113)');
  expect(await workPath.boundingBox()).toEqual(beforePath);
  await pathError.hover();
  await expect(page.getByRole('tooltip')).toContainText(dir + '\\module');
  await workPath.fill('.');
  await workPath.press('Tab');
  await expect(pathError).toHaveCount(0);
  await service.getByRole('button', { name: '浏览… 产物目录' }).click();
  await expect(service.getByLabel('产物目录', { exact: true })).toHaveValue('module');
  const dirWarning = service.getByRole('button', { name: '产物目录：未找到目录或尚未构建', exact: true });
  const jarWarning = service.getByRole('button', { name: '本地 JAR 文件名：未找到 JAR 或尚未构建', exact: true });
  await expect(dirWarning).toBeVisible();
  await expect(jarWarning).toHaveCount(0);
  await fs.mkdir(path.join(dir, 'module'));
  await service.getByLabel('本地 JAR 文件名', { exact: true }).fill('new.jar');
  await service.getByLabel('本地 JAR 文件名', { exact: true }).press('Tab');
  await expect(jarWarning).toBeVisible();
  await expect(dirWarning).toHaveCount(0);
  await service.getByRole('button', { name: '取消', exact: true }).click();
  await dialog('放弃本次修改？').getByRole('button', { name: '放弃修改' }).click();

  await page.getByRole('navigation', { name: '主导航' }).getByRole('button', { name: '部署目标', exact: true }).click();
  const filter = page.getByRole('combobox', { name: '筛选服务' });
  await expect(filter).toHaveCSS('appearance', 'base-select');
  await expect(filter.locator('.entity-select-trigger svg')).toHaveAttribute('class', svgClass!);
  await button('添加部署目标').click();
  const target = dialog('部署目标配置');
  for (const label of ['环境名称', '远程 JAR 目录', '远程 JAR 文件名', '关联服务器']) {
    await expect(target.getByLabel(label, { exact: true })).toHaveValue('');
  }
  const choose = target.getByRole('combobox', { name: '关联服务', exact: true });
  await choose.press('Space');
  await expect.poll(() => choose.evaluate((element) => element.matches(':open'))).toBe(true);
  await expect(choose.locator('option').first().locator('svg')).toBeVisible();
  await page.screenshot({ path: info.outputPath('带图标的下拉.png') });
  await page.keyboard.press('Escape');
  await expect.poll(() => choose.evaluate((element) => element.matches(':open'))).toBe(false);
  await expect(target).toBeVisible();
  await choose.press('Space');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(choose).toHaveValue('workspace-smoke-1');

  const footer = target.locator('.modal-actions');
  const box = await footer.boundingBox();
  const next = target.getByRole('button', { name: '下一步' });
  const environment = target.getByLabel('环境名称', { exact: true });
  await next.click();
  await expect(environment).toBeFocused();
  await expect(target.locator('.field-error')).toHaveCount(4);
  await environment.fill('测试环境');
  await target.getByLabel('关联服务器', { exact: true }).selectOption({ index: 1 });
  await target.getByLabel('远程 JAR 目录', { exact: true }).fill('/opt/example');
  await target.getByLabel('远程 JAR 文件名', { exact: true }).fill('example.jar');
  await expect(target.locator('.field-error')).toHaveCount(0);
  await target.getByRole('button', { name: '下一步' }).click();
  await expect(target.getByRole('tab', { name: '运行方式' })).toHaveAttribute('aria-selected', 'true');
  const runPanel = target.getByRole('tabpanel', { name: '运行方式' });
  const jarMode = runPanel.getByRole('radio', { name: '普通 JAR', exact: true });
  const dockerMode = runPanel.getByRole('radio', { name: 'Docker JAR', exact: true });
  await expect(jarMode).toBeChecked();
  await next.click();
  await expect(runPanel.getByLabel('启动命令', { exact: true })).toBeFocused();
  await expect(dockerMode).toBeVisible();
  const timeout = runPanel.getByLabel('远程命令超时', { exact: true });
  await expect(timeout).toBeVisible();
  await expect(runPanel.getByText('部署方式', { exact: true })).toHaveCount(0);
  await expect(runPanel.getByRole('heading', { name: /启停命令|异常处理/ })).toHaveCount(0);
  for (const pair of [/^(停止命令|启动命令)$/, /^(替代重启命令|远程命令超时)$/]) {
    await expect.poll(() => runPanel.getByLabel(pair).evaluateAll((inputs) => {
      const [left, right] = inputs.map((input) => input.getBoundingClientRect());
      return !!left && !!right && left.right <= right.left && Math.abs(left.top - right.top) < 1;
    })).toBe(true);
  }
  await expect(runPanel.getByRole('button', { name: /生成.*命令/ })).toHaveCount(0);
  expect(await footer.boundingBox()).toEqual(box);
  await expect(target.getByRole('switch', { name: '替换后执行 chmod +x' })).not.toBeChecked();
  await target.getByRole('button', { name: '上一步' }).click();
  await target.getByLabel('远程 JAR 文件名', { exact: true }).fill('example app.jar');
  await target.getByRole('button', { name: '下一步' }).click();
  const stop = target.getByLabel('停止命令', { exact: true });
  await stop.fill('systemctl stop example');
  await target.getByLabel('启动命令', { exact: true }).fill('systemctl start example');
  const advanced = runPanel.getByText('高级', { exact: true });
  await advanced.click();
  await expect(timeout).toBeHidden();
  await advanced.click();
  await timeout.fill('2');
  await advanced.click();
  await next.click();
  await expect(timeout).toBeFocused();
  await timeout.fill('60');
  await expect(runPanel.getByText('已自定义 1 项', { exact: true })).toBeVisible();
  await jarMode.press('ArrowRight');
  await expect(dockerMode).toBeChecked();
  await expect(runPanel.getByText('容器', { exact: true })).toHaveCount(0);
  const containerName = runPanel.getByLabel('容器名称', { exact: true });
  await expect(containerName).toHaveAttribute('required', '');
  await containerName.fill('fixture-app');
  await expect(timeout).toHaveValue('60');
  await dockerMode.press('ArrowLeft');
  await expect(stop).toHaveValue('systemctl stop example');
  await jarMode.press('ArrowRight');
  await expect(containerName).toHaveValue('fixture-app');
  await dockerMode.press('ArrowLeft');
  expect(await footer.boundingBox()).toEqual(box);
  await target.getByRole('button', { name: '下一步' }).click();
  const method = target.getByLabel('检查方式', { exact: true });
  await method.selectOption('http');
  await next.click();
  await expect(target.getByLabel('HTTP 健康地址', { exact: true })).toBeFocused();
  await method.selectOption('none');
  await target.getByRole('button', { name: '下一步' }).click();
  await expect(target.getByRole('switch', { name: '允许创建不存在的远程目录' })).toBeChecked();
  const template = target.getByLabel('备份命名模板', { exact: true });
  await template.fill('');
  await target.getByRole('button', { name: '保存配置' }).click();
  await expect(template).toBeFocused();
  await expect(target.getByRole('tab', { name: '基本信息' })).toBeDisabled();
  for (let i = 0; i < 3; i++) await target.getByRole('button', { name: '上一步' }).click();
  await expect(environment).toHaveValue('测试环境');
  expect(await footer.boundingBox()).toEqual(box);

  await size(900, 600);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1.5));
  await expect.poll(() => page.evaluate(() => window.devicePixelRatio)).toBeCloseTo(1.5);
  await expect(target.getByRole('button', { name: '下一步' })).toBeInViewport({ ratio: 1 });
  await target.getByRole('button', { name: '取消', exact: true }).click();
  await dialog('放弃本次修改？').getByRole('button', { name: '放弃修改' }).click();
  await button('构建环境').click();
  const note = page.getByRole('main').locator('footer').getByText(/JAVA_HOME 和 PATH/);
  const noteBox = await note.boundingBox();
  await button('添加 JDK').click();
  const jdk = dialog('添加 JDK');
  await jdk.getByRole('button', { name: '浏览… JDK 安装目录' }).click();
  await expect(jdk.getByLabel('JDK 安装目录', { exact: true })).toHaveValue(dir + '\\jdk');
  await page.keyboard.press('Escape');
  await page.getByRole('tab', { name: 'Maven 管理' }).press('Enter');
  expect(await note.boundingBox()).toEqual(noteBox);
  await boundaries();
});

test('全局搜索定位实体，复制服务器与打开本机项目目录', async () => {
  const page = await app.firstWindow();
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const search = page.getByRole('dialog', { name: '全局搜索' });
  const query = search.getByRole('combobox', { name: '搜索工作区' });
  const editedRoot = path.join(dir, '中文 项目目录');
  await fs.mkdir(editedRoot);
  await app.evaluate(({ shell }) => {
    shell.openPath = async (directory) => {
      Reflect.set(globalThis, 'openedProjectDirectory', directory);
      return '';
    };
  });

  await page.keyboard.press('Control+k');
  await expect(query).toBeFocused();
  const serviceGroup = search.getByRole('button', { name: '服务', exact: true });
  await expect(serviceGroup).toHaveAttribute('aria-expanded', 'true');
  await serviceGroup.press('Enter');
  await expect(serviceGroup).toHaveAttribute('aria-expanded', 'false');
  await expect(search.getByRole('listbox', { name: '服务', exact: true })).toHaveCount(0);
  await query.press('ArrowDown');
  await expect(search.getByRole('listbox', { name: '服务器', exact: true })
    .getByRole('option', { selected: true })).toBeVisible();
  await serviceGroup.click();
  await expect(search.getByRole('listbox', { name: '服务', exact: true })).toBeVisible();
  await query.fill('环境0');
  await expect(search.getByRole('option', { name: /环境0.*中文空格项目0.*仅配置不连接0/ })).toBeVisible();
  await query.press('Enter');
  await expect(page.getByRole('heading', { name: /环境0/ })).toBeVisible();
  await expect(page.getByLabel('部署目标详情')).toBeFocused();

  await page.keyboard.press('Control+k');
  await query.fill('fixture-do-not-connect');
  await query.press('ArrowDown');
  await query.press('Enter');
  await expect(page.getByRole('heading', { name: '仅配置不连接1' })).toBeVisible();
  await button('更多服务器仅配置不连接1操作').click();
  await page.getByRole('menuitem', { name: '复制新增' }).click();
  const copy = page.getByRole('dialog', { name: '复制新增服务器' });
  await expect(copy.getByLabel('SSH 别名', { exact: true })).toHaveValue('fixture-do-not-connect');
  await expect(copy.getByLabel('服务器名称')).toHaveValue('仅配置不连接1 副本');
  await copy.getByLabel('服务器名称').fill('复制验收服务器');
  await page.keyboard.press('Control+k');
  await expect(search).toHaveCount(0);
  await copy.getByRole('button', { name: '保存配置' }).click();
  await expect(page.getByRole('heading', { name: '复制验收服务器' })).toBeVisible();
  await expect.poll(async () => page.evaluate(async () => {
    const { database, savedCredentials } = await window.deployCenter!.load();
    const server = database.servers.find((entry) => entry.name === '复制验收服务器');
    return server && {
      newId: !server.id.startsWith('offline'),
      sameAlias: server.alias === 'fixture-do-not-connect',
      original: database.servers.some((entry) => entry.id === 'offline-1' && entry.name === '仅配置不连接1'),
      used: database.targets.some((target) => target.serverId === server.id),
      credentialMode: server.credentialMode,
      saved: savedCredentials?.includes(server.id) ?? false,
    };
  })).toEqual({ newId: true, sameAlias: true, original: true, used: false, credentialMode: 'ask', saved: false });

  await button('服务管理').click();
  const serviceRow = page.locator('.entity-record').filter({ hasText: '中文空格项目0' });
  await serviceRow.getByRole('button', { name: /^编辑服务/ }).click();
  const form = page.getByRole('dialog', { name: '服务与构建配置' });
  const root = form.getByLabel('项目根目录', { exact: true });
  await root.fill(editedRoot);
  await form.getByLabel('服务标识', { exact: true }).fill('workspace-smoke');
  await form.getByRole('button', { name: '保存配置' }).click();
  await serviceRow.getByRole('button', { name: '更多服务中文空格项目0操作' }).click();
  await page.getByRole('menuitem', { name: '打开项目目录' }).click();
  await expect.poll(() => app.evaluate(() => Reflect.get(globalThis, 'openedProjectDirectory'))).toBe(editedRoot);

  await serviceRow.getByRole('button', { name: /^编辑服务/ }).click();
  await root.fill(editedRoot + '-missing');
  await root.fill(editedRoot);
  await form.getByRole('button', { name: '取消' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await serviceRow.getByRole('button', { name: /^编辑服务/ }).click();
  await root.fill(editedRoot + '-missing');
  await form.getByRole('button', { name: '保存配置' }).click();
  await expect(root).toHaveAttribute('aria-invalid', 'true');
  await root.fill(editedRoot);
  await form.getByRole('button', { name: '取消' }).click();
  await expect(form).toHaveCount(0);
  // 无效目录无法保存，模拟保存后用户在外部移动了项目目录。
  await fs.rename(editedRoot, editedRoot + '-moved');
  await serviceRow.getByRole('button', { name: '更多服务中文空格项目0操作' }).click();
  await page.getByRole('menuitem', { name: '打开项目目录' }).click();
  await expect(page.locator('.toast')).toContainText('项目根目录未配置或不存在');
});

test('历史默认优先记录，筛选弹层支持应用取消与日期嵌套弹窗', async () => {
  const page = await app.firstWindow();
  const config = (await page.evaluate(() => window.deployCenter!.load())).database;
  const sqlite = new Sqlite(path.join(dir, 'deploy-center.sqlite'));
  try {
    for (let i = 0; i < 12; i++) {
      const task = createTask(
        config,
        config.services[0],
        config.targets.slice(0, 1),
        {},
        'existing',
      );
      task.id = 'DC-layout-history-' + i;
      task.status = i % 2 ? 'failed' : 'success';
      task.targets[0].status = task.status;
      task.note = '界面验收记录 ' + i;
      sqlite
        .prepare('INSERT INTO tasks (id,json,updated,active) VALUES (?,?,?,0)')
        .run(task.id, JSON.stringify(task), Date.now() + i);
    }
  } finally {
    sqlite.close();
  }
  await page.reload();
  await page.getByRole('navigation').getByRole('button', { name: '部署历史', exact: true }).click();
  for (const [width, height] of sizes) {
    await size(width, height);
    await expect(page.getByLabel('任务类型', { exact: true })).toHaveCount(0);
    await expect(page.locator('.history-task')).toHaveCount(12);
    const first = (await page.locator('.history-task').first().boundingBox())!;
    expect(first.y).toBeLessThan(330);
    expect(first.height).toBeLessThanOrEqual(56);
    await boundaries();
    await shot('历史-' + width + 'x' + height);
    const trigger = page.getByRole('button', { name: '筛选部署历史', exact: true });
    await trigger.click();
    const modal = page.getByRole('dialog', { name: '筛选部署历史', exact: true });
    await modal.getByLabel('任务结果', { exact: true }).selectOption('failed');
    await modal.getByRole('button', { name: '取消', exact: true }).click();
    await expect(trigger).toBeFocused();
    await expect(page.locator('.history-task')).toHaveCount(12);
    await trigger.click();
    await modal.getByLabel('任务结果', { exact: true }).selectOption('failed');
    await modal.getByRole('button', { name: '自定义', exact: true }).click();
    const dates = page.getByRole('dialog', { name: '自定义日期范围', exact: true });
    await expect(dates.getByRole('group', { name: '选择部署日期' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dates).toHaveCount(0);
    await expect(modal).toBeVisible();
    await expect(modal.getByRole('button', { name: '应用', exact: true })).toBeInViewport({
      ratio: 1,
    });
    await shot('历史筛选-' + width + 'x' + height);
    await modal.getByRole('button', { name: '应用', exact: true }).click();
    await expect(page.locator('.history-task')).toHaveCount(6);
    await page.getByRole('button', { name: '移除结果：失败 / 检查未通过', exact: true }).click();
    await expect(page.locator('.history-task')).toHaveCount(12);
  }
});
test('串行发布清单复用部署控件，确认后串行执行并进入完整任务页', async () => {
  test.setTimeout(120_000);
  const page = await app.firstWindow();
  const db = (await page.evaluate(() => window.deployCenter!.load())).database;
  await page.evaluate(({ service, target }) => {
    localStorage.setItem('deploy-center-release-v1', JSON.stringify({
      state: 'done', message: '旧清单结果', failurePolicy: 'stop',
      rows: [{
        name: service.name, targets: [target.name], state: 'success',
        request: { serviceId: service.id, targetIds: [target.id], build: 'existing', overrides: {}, failurePolicy: 'stop' },
      }],
    }));
  }, { service: db.services[0], target: db.targets[0] });
  await page.reload();
  const nav = page.getByRole('navigation', { name: '主导航' });
  await nav.getByRole('button', { name: '发布清单', exact: true }).click();
  const manifest = page.getByRole('region', { name: '发布清单', exact: true });
  await expect(manifest.getByRole('status').getByText('旧清单结果')).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('deploy-center-release-v1'))).toBeNull();
  await manifest.getByRole('button', { name: '返回清单配置' }).click();
  // 让 Electron 主进程走正式 IPC 与 SQLite，只替换会实际连接服务器的工作进程。
  await app.evaluate(({ utilityProcess }) => {
    const fork = utilityProcess.fork.bind(utilityProcess);
    const jobs = new Map<string, { input: any; emit: (kind: string, payload: unknown) => void }>();
    utilityProcess.fork = ((file, ...args) => {
      if (!file.endsWith('worker.cjs')) return fork(file, ...args);
      const listeners = new Map<string, (value: unknown) => void>();
      const emit = (kind: string, payload: unknown) => listeners.get(kind)?.(payload);
      return {
        on(kind: string, listener: (value: unknown) => void) { listeners.set(kind, listener); },
        postMessage(message: any) {
          if (message.kind === 'begin') {
            jobs.set(message.value.task.service.id, { input: message.value, emit });
            const task = structuredClone(message.value.task);
            const target = task.targets[0];
            target.status = 'running';
            target.steps.find((step: any) => step.key === 'upload').status = 'running';
            emit('message', { kind: 'snapshot', task });
          }
        },
        kill() {},
      } as unknown as Electron.UtilityProcess;
    }) as typeof utilityProcess.fork;
    Object.assign(globalThis, { finishReleaseFixture: (serviceId: string, committed: boolean) => {
      const job = jobs.get(serviceId);
      if (!job) throw new Error('服务没有任务');
      const task = structuredClone(job.input.task);
      task.status = 'success';
      task.targets.forEach((item: any) => { item.status = serviceId === 'workspace-smoke' ? 'unverified' : 'success'; });
      task.elapsed = 2;
      job.emit('message', { kind: committed ? 'done' : 'snapshot', task });
    }});
  });
  await size(900, 600);
  await manifest.getByRole('button', { name: '添加服务', exact: true }).click();
  const add = page.getByRole('dialog', { name: '添加服务' });
  const pickSearch = add.getByRole('textbox', { name: '搜索待添加服务' });
  await pickSearch.fill(db.services[0].name);
  await add.getByRole('button', { name: '选中当前结果', exact: true }).click();
  await pickSearch.fill(db.services[1].name);
  await add.getByRole('checkbox', { name: db.services[1].name, exact: true }).check();
  await pickSearch.clear();
  await expect(add.getByRole('checkbox', { name: db.services[0].name, exact: true })).toBeChecked();
  await add.getByRole('button', { name: '加入清单' }).click();
  await manifest.getByRole('button', { name: '全部收起', exact: true }).click();
  await expect(manifest.getByRole('group', { name: '构建方式' })).toHaveCount(0);
  await manifest.getByRole('button', { name: '全部展开', exact: true }).click();
  await expect(manifest.getByRole('group', { name: '构建方式' })).toHaveCount(2);
  const production = manifest.getByRole('checkbox', { name: '选择' + db.targets[1].name });
  await expect(production).not.toBeChecked();
  await manifest.getByRole('checkbox', { name: '选择' + db.targets[0].name }).check();
  await production.check();
  for (const button of await manifest.getByRole('button', { name: '使用现有 JAR', exact: true }).all())
    await button.click();
  await expect(manifest.getByRole('button', { name: /查看线上日志|上移|下移/ })).toHaveCount(0);
  await manifest.getByRole('button', { name: '展开' + db.targets[0].name + '详情' }).click();
  await expect(manifest.getByRole('textbox', { name: '备份目录', exact: true })).toBeVisible();
  await manifest.getByRole('button', { name: '收起' + db.targets[0].name + '详情' }).click();
  const footer = manifest.getByLabel('发布清单操作');
  await expect(footer.getByRole('combobox', { name: '某个服务失败后' })).toBeVisible();
  await expect(footer.getByRole('button', { name: '下一步：确认' })).toBeInViewport({ ratio: 1 });
  for (const theme of ['light', 'dark']) {
    await page.getByRole('button', { name: '设置', exact: true }).click();
    await page.getByRole('tab', { name: '通用', exact: true }).click();
    await page.getByRole('group', { name: '界面主题' }).getByRole('button', { name: theme === 'light' ? '浅色' : '深色' }).click();
    await page.getByRole('button', { name: '返回应用', exact: true }).click();
    await nav.getByRole('button', { name: '发布清单', exact: true }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    const buildMode = manifest.getByRole('group', { name: '构建方式', exact: true }).first();
    const colors = await buildMode.evaluate((control) => ({
      track: getComputedStyle(control).backgroundColor,
      card: getComputedStyle(control.closest('.release-service')!).backgroundColor,
      selected: getComputedStyle(control.querySelector('span[aria-hidden]')!).backgroundColor,
    }));
    expect(colors.track).not.toBe(colors.card);
    expect(colors.track).not.toBe(colors.selected);
    const rebuild = buildMode.getByRole('button', { name: '重新构建', exact: true });
    const existing = buildMode.getByRole('button', { name: '使用现有 JAR', exact: true });
    await rebuild.press('Space');
    await expect(rebuild).toHaveAttribute('aria-pressed', 'true');
    await existing.press('Space');
    await expect(existing).toHaveAttribute('aria-pressed', 'true');
    for (const zoom of [1.25, 1.5]) {
      await app.evaluate(({ BrowserWindow }, factor) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(factor), zoom);
      await expect(footer.getByRole('button', { name: '下一步：确认' })).toBeInViewport({ ratio: 1 });
      await boundaries();
      await expect.poll(() => manifest.locator('.release-board').evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    }
  }
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1));
  await expect(production).toBeChecked();
  await footer.getByRole('button', { name: '下一步：确认' }).click();
  const start = footer.getByRole('button', { name: '开始发布' });
  await expect(start).toBeDisabled();
  await footer.getByRole('button', { name: '还有 1 项待确认' }).click();
  await expect(manifest.getByPlaceholder(db.targets[1].name, { exact: true })).toBeFocused();
  await expect(manifest.locator('.confirm-target').first()).toContainText('远程文件');
  await expect(manifest.locator('.confirm-target-details[open], .release-review details[open]')).toHaveCount(0);
  await expect(manifest.getByRole('checkbox', { name: /已核对/ })).toHaveCount(0);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1.5));
  await expect(start).toBeInViewport({ ratio: 1 });
  await expect.poll(() => manifest.locator('.release-board').evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1));
  await manifest.getByPlaceholder(db.targets[1].name, { exact: true }).fill(db.targets[1].name);
  await expect(start).toBeEnabled();
  await expect(start).toBeInViewport({ ratio: 1 });
  await start.click();
  const firstLog = manifest.getByRole('button', { name: '查看 ' + db.services[0].name + ' 执行日志' });
  const secondLog = manifest.getByRole('button', { name: '查看 ' + db.services[1].name + ' 执行日志' });
  await expect(firstLog).toBeVisible();
  await expect(firstLog.getByText(/上传与校验/)).toBeVisible();
  await expect(secondLog).toHaveCount(0);
  await firstLog.click();
  await expect(page.getByRole('heading', { name: '执行日志' })).toBeVisible();
  const finish = (id: string, committed = true) => app.evaluate((_, args) =>
    (globalThis as typeof globalThis & { finishReleaseFixture: (serviceId: string, committed: boolean) => void })
      .finishReleaseFixture(args.id, args.committed), { id, committed });
  await finish(db.services[0].id, false);
  await expect(page.getByRole('heading', { name: new RegExp(db.services[0].name) })).toBeVisible();
  await page.getByRole('button', { name: '返回发布清单' }).click();
  await expect(secondLog).toHaveCount(0);
  await finish(db.services[0].id);
  await expect(secondLog).toBeVisible();
  await finish(db.services[1].id);
  await expect(manifest.getByRole('status').getByText('全部成功')).toBeVisible();
  await boundaries();
  await footer.getByRole('button', { name: '返回清单配置' }).click();
  await expect(production).not.toBeChecked();
  await manifest.getByRole('button', { name: '清单操作' }).click();
  await page.getByRole('menuitem', { name: '清单历史' }).click();
  const archive = page.getByRole('dialog', { name: '清单历史' });
  await expect(archive.getByText(/全部成功 · 2 个服务/)).toBeVisible();
  await expect(archive.getByText(/旧清单结果/)).toBeVisible();
  await archive.getByRole('button', { name: '关闭', exact: true }).click();
  await page.reload();
  await nav.getByRole('button', { name: '发布清单', exact: true }).click();
  await expect(manifest.getByRole('status').getByText('全部成功')).toBeVisible();
  await expect(manifest.getByRole('status').getByText('1 个目标健康未验证')).toBeVisible();
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1.5));
  const openReleaseHistory = footer.getByRole('button', { name: '查看清单历史' });
  await expect(openReleaseHistory).toBeInViewport({ ratio: 1 });
  await openReleaseHistory.press('Enter');
  const tasks = page.locator('.history-task');
  await expect(tasks).toHaveCount(2);
  await expect(tasks.getByText('批量部署')).toHaveCount(2);
  await page.getByRole('button', { name: /移除清单/ }).click();
  await expect(tasks).toHaveCount(3);
  await tasks.filter({ hasText: '批量部署' }).first().getByRole('button', { name: /更多任务/ }).click();
  await page.getByRole('menuitem', { name: '筛选同清单' }).click();
  await expect(tasks).toHaveCount(2);
});

test('串行发布清单恢复草稿，长清单折叠和清空时保留模板', async () => {
  const page = await app.firstWindow();
  await size(900, 600);
  await page.getByRole('navigation', { name: '主导航' }).getByRole('button', { name: '发布清单', exact: true }).click();
  const manifest = page.getByRole('region', { name: '发布清单', exact: true });
  const restore = page.getByRole('dialog', { name: '恢复上次发布清单？' });
  await restore.getByRole('button', { name: '关闭弹窗' }).click();
  await expect(manifest.getByRole('button', { name: '添加服务' })).toBeDisabled();
  await manifest.getByRole('button', { name: '处理上次草稿' }).click();
  await restore.getByRole('button', { name: '恢复草稿' }).click();
  await expect(manifest.locator('.release-service')).toHaveCount(60);
  await expect(manifest.getByRole('checkbox', { name: '选择目标 0', exact: true })).not.toBeChecked();
  await expect(manifest.getByRole('checkbox', { name: '选择目标 1', exact: true })).toBeChecked();
  const collapseAt = performance.now();
  await manifest.getByRole('button', { name: '全部收起', exact: true }).click();
  await expect(manifest.locator('.release-targets')).toHaveCount(0);
  console.log('60 项清单全部收起（含操作等待）', Math.round(performance.now() - collapseAt), 'ms');
  await manifest.getByRole('button', { name: '清单操作' }).click();
  await page.getByRole('menuitem', { name: '清空清单' }).click();
  await page.getByRole('dialog', { name: '清空发布清单？' }).getByRole('button', { name: '清空清单' }).click();
  await expect(manifest.getByText('清单里还没有服务')).toBeVisible();
  await expect.poll(() => page.evaluate(async () => {
    const state = await window.deployCenter!.releaseWorkspace();
    return [state.draft?.rows.length ?? 0, state.templates[0].name, state.templates[0].composition.rows.length];
  })).toEqual([0, '常用版本', 60]);
});

test('历史快照进入全页详情，保留日志并可切换目标', async () => {
  const page = await app.firstWindow();
  await size(900, 600);
  await page.getByRole('navigation', { name: '主导航' }).getByRole('button', { name: '部署历史', exact: true }).click();
  const row = page.getByRole('row', { name: '查看任务：保留快照的历史部署' });
  await row.press('Enter');
  await expect(page.getByRole('heading', { name: /环境0 · 历史记录/ })).toBeVisible();
  await expect(page.getByRole('dialog', { name: '部署记录详情' })).toHaveCount(0);
  await expect(page.getByText('旧记录保留的日志', { exact: true })).toBeVisible();
  await expect(page.getByText(/完整日志未保存/)).toBeVisible();
  const exported = path.join(dir, 'history-snapshot.log');
  await app.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath });
  }, exported);
  await page.getByRole('button', { name: '导出日志', exact: true }).click();
  await expect.poll(() => fs.readFile(exported, 'utf8').catch(() => '')).toContain('旧记录保留的日志');
  await page.getByRole('button', { name: '环境1', exact: true }).click();
  await expect(page.getByRole('heading', { name: /环境1 · 历史记录/ })).toBeVisible();
  await expect(page.getByRole('button', { name: '导出日志', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: '返回部署历史' }).click();
  await expect(row).toBeFocused();
  await boundaries();
});

test('部署历史全文搜索按服务和目标限定范围，保留超出片段上限的任务', async () => {
  const page = await app.firstWindow();
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const setTheme = async (name: string, theme: string) => {
    await button('设置').click();
    await page.getByRole('group', { name: '界面主题' }).getByRole('button', { name }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await button('返回应用').click();
  };
  await setTheme('浅色', 'light');
  await size(900, 600);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1.5));
  await expectViewport(page, 600, 400);

  const search = page.getByLabel('搜索完整历史');
  const quietRow = page.getByRole('row', { name: '查看任务：单条命中的部署' });
  const noisyRow = page.getByRole('row', { name: '查看任务：高频命中的部署' });
  const rareHit = page.getByRole('button', { name: /目标日志 · 第 1 行.*稀有片段/ });
  await button('部署历史').click();
  await expectSearchPlaceholderFits(search);
  await search.fill('跨服务检索词');
  await expect(page.getByText('命中 2 个任务，222 条匹配记录，展示前 200 条。')).toBeVisible();
  await expect(quietRow).toHaveCount(1);
  await expect(noisyRow).toHaveCount(1);
  await expect(rareHit).toHaveCount(0);

  await button('筛选部署历史').press('Enter');
  const filter = page.getByRole('dialog', { name: '筛选部署历史' });
  await filter.getByLabel('服务', { exact: true }).selectOption('workspace-smoke');
  await filter.getByLabel('环境', { exact: true }).selectOption('环境0');
  await filter.getByRole('button', { name: '应用' }).press('Enter');
  await expect(page.getByText('命中 1 个任务，1 条匹配记录。')).toBeVisible();
  await expect(noisyRow).toHaveCount(0);
  await rareHit.scrollIntoViewIfNeeded();
  await expect(rareHit).toBeInViewport({ ratio: 1 });
  await boundaries();
  await rareHit.press('Enter');
  await expect(page.getByRole('heading', { name: /中文空格项目0/ })).toBeVisible();
  await expect(page.locator('.log-match')).toContainText('稀有片段');
  await button('返回部署历史').press('Enter');
  await expect(search).toHaveValue('跨服务检索词');
  await expect(quietRow).toBeFocused();
  await expect(page.getByText('命中 1 个任务，1 条匹配记录。')).toBeVisible();

  await setTheme('深色', 'dark');
  await button('中文空格项目0').click();
  await page.getByRole('tab', { name: '发布记录', exact: true }).press('Enter');
  await expectViewport(page, 600, 400);
  await search.fill('跨服务检索词');
  await expect(page.getByText('命中 1 个任务，2 条匹配记录。')).toBeVisible();
  await rareHit.scrollIntoViewIfNeeded();
  await expect(rareHit).toBeInViewport({ ratio: 1 });
  await expect(noisyRow).toHaveCount(0);
  await boundaries();
});

test('部署统计筛选、热力图和表格可交互，两种主题与高缩放下保持可用', async () => {
  test.setTimeout(120_000);
  const page = await app.firstWindow();
  const openHistory = () => page.getByRole('navigation').getByRole('button', { name: '部署历史', exact: true }).click();
  await openHistory();
  const records = page.getByRole('tab', { name: '部署记录', exact: true });
  const stats = page.getByRole('tab', { name: '统计', exact: true });
  const panel = page.getByRole('tabpanel', { name: '统计', exact: true });
  await expect(records).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('.history-task')).toHaveCount(3);
  await records.focus();
  await page.keyboard.press('ArrowRight');
  await expect(stats).toBeFocused();
  await expect(panel.getByText('50.0%', { exact: true })).toBeVisible();
  await expect(panel.getByRole('heading', { name: '耗时构成' })).toBeVisible();
  await expect(panel.getByText('3 个已部署目标', { exact: true })).toBeVisible();
  const service = panel.getByRole('combobox', { name: '筛选统计服务' });
  await expect(panel.getByRole('combobox')).toHaveCount(1);
  await expect(service).toHaveValue('all');

  const calendar = panel.locator('.deploy-stats-calendar');
  const days = calendar.locator('button[data-day]');
  await expect.poll(() => days.count()).toBeGreaterThan(90);
  const visibleDays = await days.count();
  await expect(calendar.locator('.deploy-stats-heat-legend')).toHaveCount(0);
  const lastDay = calendar.locator('button[data-day]').last();
  const popup = page.locator('.deploy-stats-day-tooltip:not([data-state="closed"])');
  await lastDay.hover();
  await expect(popup).toContainText('部署 2 次');
  await expect(popup).toContainText('失败 1');
  expect((await popup.locator(':scope > span').allTextContents()).slice(0, 5))
    .toEqual(['部署 2 次', '成功 1', '健康未验证 0', '失败 1', '回滚 0']);
  await panel.getByRole('heading', { name: /部署节奏/ }).hover();
  await expect(popup).toHaveCount(0);
  await page.keyboard.press('Tab');
  const firstDay = calendar.locator('button[data-day]').first();
  await firstDay.focus();
  await page.keyboard.press('ArrowDown');
  await expect(calendar.locator('button[data-day]').nth(1)).toBeFocused();
  await expect(popup).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(popup).toHaveCount(0);
  await panel.getByRole('button', { name: '失败次数' }).click();
  await expect(calendar).toHaveAttribute('data-metric', 'failed');
  await expect(lastDay).toHaveAttribute('data-level', '1');
  await panel.getByRole('button', { name: '按原因' }).click();
  await panel.getByRole('button', { name: '健康检查未通过', exact: true }).click();
  await expect(page.getByText('健康检查未通过 · 3 个任务 · 3 条目标记录')).toBeVisible();
  await expect(page.locator('.history-task')).toHaveCount(3);
  await page.getByRole('button', { name: '返回统计', exact: true }).click();
  await expect(panel.getByRole('button', { name: '健康检查未通过', exact: true })).toBeVisible();
  await panel.getByRole('button', { name: '近 7 天' }).click();
  const presets = panel.getByRole('group', { name: '统计日期快捷范围' });
  await expect(presets.getByRole('button', { name: '近 7 天' })).toHaveAttribute('aria-pressed', 'true');
  await expect(days).toHaveCount(visibleDays);
  await panel.getByRole('button', { name: '日期范围' }).click();
  const range = page.getByRole('dialog', { name: '自定义日期范围' });
  await expect(range).toBeVisible();
  const dateGrid = range.getByRole('group', { name: '选择部署日期' });
  const datesLayout = await dateGrid.evaluate((element) => {
    const dates = [...element.querySelectorAll('button')].slice(6, 14);
    const rows = new Set(dates.map((button) => button.getBoundingClientRect().top));
    const columns = new Set(dates.map((button) => button.getBoundingClientRect().left));
    return { rows: rows.size, columns: columns.size };
  });
  expect(datesLayout).toEqual({ rows: 2, columns: 7 });
  const startDay = dateGrid.locator('button[tabindex="0"]');
  await expect(startDay).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(range.getByRole('button', { name: '应用日期范围' })).toBeDisabled();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Enter');
  await expect(range.getByRole('button', { name: '应用日期范围' })).toBeEnabled();
  await page.keyboard.press('Escape');
  await expect(range).toHaveCount(0);
  await panel.getByRole('button', { name: '日期范围' }).click();
  await range.getByRole('button', { name: '上个月' }).click();
  const first = (await startDay.getAttribute('aria-label'))!;
  await startDay.press('Enter');
  await page.keyboard.press('ArrowLeft');
  const second = (await startDay.getAttribute('aria-label'))!;
  await page.keyboard.press('Enter');
  await range.getByRole('button', { name: '应用日期范围' }).click();
  await expect(panel.getByText([first, second].sort().join(' 至 '), { exact: true })).toBeVisible();
  await panel.getByRole('button', { name: '近 7 天' }).click();
  await expect(panel.getByText([first, second].sort().join(' 至 '), { exact: true })).toHaveCount(0);
  const table = panel.getByRole('table', { name: '按服务统计' });
  await expect(panel.getByRole('heading', { name: '平均目标耗时' })).toBeVisible();
  await table.getByRole('button', { name: '最长耗时' }).click();
  await expect(table.getByRole('columnheader', { name: '最长耗时' })).toHaveAttribute('aria-sort', 'descending');
  await table.getByRole('button', { name: '中文空格项目0', exact: true }).click();
  await expect(service).toHaveValue('workspace-smoke');
  await expect(panel.getByRole('table', { name: '按部署目标统计' })).toBeVisible();

  await records.click();
  const trigger = page.getByRole('button', { name: '筛选部署历史', exact: true });
  const filter = page.getByRole('dialog', { name: '筛选部署历史', exact: true });
  await trigger.click();
  await filter.getByLabel('环境', { exact: true }).selectOption('环境1');
  await filter.getByLabel('服务器', { exact: true }).selectOption('offline');
  await filter.getByRole('button', { name: '应用', exact: true }).click();
  await expect(page.getByRole('button', { name: '移除环境：环境1' })).toBeVisible();
  await expect(page.locator('.history-task')).toHaveCount(0);
  await stats.click();
  await expect(panel.getByText('50.0%', { exact: true })).toBeVisible();
  await expect(service).toHaveValue('workspace-smoke');
  await expect(presets.getByRole('button', { name: '近 7 天' })).toHaveAttribute('aria-pressed', 'true');
  await panel.getByRole('button', { name: '重置', exact: true }).click();

  for (const theme of ['light', 'dark']) {
    await page.getByRole('button', { name: '设置', exact: true }).click();
    await page.getByRole('tab', { name: '通用', exact: true }).click();
    await page.getByRole('group', { name: '界面主题', exact: true })
      .getByRole('button', { name: theme === 'light' ? '浅色' : '深色' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await page.getByRole('button', { name: '返回应用', exact: true }).click();
    await openHistory();
    await expect(stats).toHaveAttribute('aria-selected', 'true');
    for (const [width, height, zoom] of [[900, 600, 1], [900, 600, 1.5], [1000, 650, 1], [1000, 620, 1.25], [1280, 800, 1], [1600, 900, 1]]) {
      await app.evaluate(({ BrowserWindow }, [w, h, factor]) => {
        const win = BrowserWindow.getAllWindows()[0];
        win.setContentSize(w, h);
        win.webContents.setZoomFactor(factor);
        win.show();
      }, [width, height, zoom]);
      await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(Math.round(width / zoom));
      await boundaries();
      const custom = panel.getByRole('button', { name: '日期范围' });
      await expect(custom).toBeInViewport({ ratio: 1 });
      const cell = await firstDay.boundingBox();
      expect(Math.abs(cell!.width - cell!.height)).toBeLessThan(0.01);
      expect(await firstDay.evaluate((day) => getComputedStyle(day).borderTopLeftRadius)).toBe('3px');
      if (width === 1600) await expect(days).toHaveCount(366);
      await custom.click();
      await expect(range.getByRole('button', { name: '取消', exact: true })).toBeInViewport({ ratio: 1 });
      if (width === 1000 && height === 650 && zoom === 1) {
        await page.screenshot({
          path: path.join(captures, '统计日期范围-' + theme + '.png'),
          animations: 'disabled',
        });
      }
      await page.keyboard.press('Escape');
      await expect(custom).toBeFocused();
      // 用 Electron 截取完整窗口，避免 Playwright 在页面缩放时只截取 CSS 视口大小。
      const png = await app.evaluate(async ({ BrowserWindow }) =>
        (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString('base64'),
      );
      await fs.mkdir(captures, { recursive: true });
      await fs.writeFile(path.join(captures, `部署统计-${theme}-${width}x${height}-${zoom}.png`), Buffer.from(png, 'base64'));
    }
  }
});
test('日志优先任务页的八种状态与连续输出在三个尺寸下可用', async () => {
  test.setTimeout(120_000);
  const page = await app.firstWindow();
  const config = await page.evaluate(async () => (await window.deployCenter!.load()).database);
  const db = new Sqlite(path.join(dir, 'deploy-center.sqlite'));
  const matrix = [
    ['running', 'running', '', '取消部署'],
    ['success', 'success', '已部署成功', ''],
    ['unverified', 'unverified', '已部署，未执行健康检查。', ''],
    ['rolledback', 'rolledback', '已自动恢复旧版本', '重试失败目标'],
    ['rollback-failed', 'failed', '回滚失败', '重试失败目标'],
    ['cancelled', 'cancelled', '任务已取消', ''],
    ['dry-run', 'success', '试运行通过', '正式部署'],
    ['mixed', 'failed', '失败', '重试失败目标'],
  ] as const;
  try {
    for (const [fixture, status, banner, primary] of matrix) {
      const multi = fixture === 'mixed';
      const task = createTask(
        config,
        config.services[0],
        config.targets.slice(0, multi ? 3 : 1),
        {},
        fixture === 'success' ? 'rebuild' : 'existing',
      );
      task.status =
        status === 'running' || status === 'cancelled'
          ? status
          : multi
            ? 'partial'
            : status === 'failed' || status === 'rolledback'
              ? 'failed'
              : 'success';
      task.dryRun = fixture === 'dry-run';
      task.buildPhase = 3;
      task.elapsed = 12.4;
      task.artifact.sha256 = 'b'.repeat(64);
      task.deployedCommit = 'a'.repeat(40);
      task.buildSteps.forEach((step) => {
        step.status = step.key === 'build' && fixture !== 'success' ? 'skipped' : 'success';
      });
      task.targets.forEach((target, index) => {
        target.status = index === 1 ? 'success' : index === 2 ? 'skipped' : status;
        target.steps.forEach((step) => {
          step.status = index === 2 ? 'skipped' : 'success';
          step.elapsed = 1;
          if (status === 'running') step.status = step.key === 'upload' ? 'running' : 'pending';
          if (index === 0 && ['rolledback', 'failed'].includes(status) && step.key === 'start')
            step.status = 'failed';
          if (status === 'unverified' && step.key === 'health') step.status = 'skipped';
        });
        if (status === 'running') target.upload = { bytes: 20, total: 100, speed: 2, percent: 20 };
        if (fixture === 'rollback-failed')
          target.steps.push({ key: 'rollback', label: '恢复旧版本', status: 'failed' });
        if (fixture === 'rollback-failed')
          target.steps.filter((step) => ['health', 'containerHash', 'stability'].includes(step.key))
            .forEach((step) => { step.status = 'skipped'; });
        if (status === 'rolledback')
          target.steps.push({ key: 'rollback', label: '恢复旧版本', status: 'success' });
      });
      if (task.dryRun) {
        task.buildSteps = [{ key: 'local', label: '检查本地目录、JDK 与构建工具（不执行构建）', status: 'success', elapsed: 0.1 }];
        task.targets[0].steps = [
          { key: 'connect', label: '连接并验证服务器身份', status: 'success', elapsed: 0.5 },
          { key: 'preflight', label: '只读检查目录、权限、空间和任务锁', status: 'success', elapsed: 0.5 },
        ];
      }
      db.prepare('INSERT INTO tasks (id,json,updated,active) VALUES (?,?,?,0)').run(
        task.id,
        JSON.stringify(task),
        Date.now(),
      );
      await fs.mkdir(path.join(dir, 'logs', task.id), { recursive: true });
      await fs.writeFile(
        path.join(dir, 'logs', task.id, 'build.log'),
        '已准备现有 JAR\n文件校验通过\n',
      );
      if (fixture === 'success') {
        const buildFile = path.join(dir, 'logs', task.id, 'build.log');
        const entries = [
          { kind: 'command', text: '执行命令（本机）：mvnw.cmd clean package\n' },
          { kind: 'output', text: '[INFO] Scanning for projects...\n[WARNING] 编译器警告\n[INFO] BUILD SUCCESS\n' },
        ];
        let offset = 0;
        const contexts = entries.map(({ kind, text }) => {
          const start = offset;
          offset += Buffer.byteLength(text);
          return JSON.stringify({ kind, offset: start, end: offset, time: task.startedAt,
            stepKey: 'build', source: 'local' });
        });
        await fs.writeFile(buildFile, entries.map(({ text }) => text).join(''));
        await fs.writeFile(buildFile + '.context.jsonl', contexts.join('\n') + '\n');
      }
      await fs.writeFile(
        path.join(dir, 'logs', task.id, task.targets[0].target.id + '.log'),
        '连接已建立\n' +
          (status === 'failed' || status === 'rolledback'
            ? '错误：启动服务未通过\n'
            : '远程执行日志\n'),
      );
      if (task.dryRun) {
        const logFile = path.join(dir, 'logs', task.id, task.targets[0].target.id + '.log');
        const text = '未发现任务锁，试运行未写入远程文件\n';
        await fs.writeFile(logFile, text);
        await fs.writeFile(logFile + '.context.jsonl', JSON.stringify({
          stepKey: 'preflight', time: task.startedAt, offset: 0, end: Buffer.byteLength(text),
        }) + '\n');
      } else if (fixture === 'success' || fixture === 'rollback-failed') {
        const source = task.targets[0];
        const logFile = path.join(dir, 'logs', task.id, source.target.id + '.log');
        const records = [
          { text: '连接已建立\n', stepKey: 'connect' },
          { text: '上传完成 · 100% · 105.1 / 105.1 MB · 平均 6.4 MB/s\n', stepKey: 'upload', kind: 'upload' },
          { text: '执行命令（远端）：docker start crm\n', source: 'remote', stepKey: 'start', kind: 'command' },
          ...(fixture === 'rollback-failed'
            ? [{ text: '错误：启动服务未通过\nBind for 0.0.0.0:8848 failed\n', stepKey: 'start', kind: 'output', source: 'remote' }]
            : [
                { text: '本机健康检查第 1 次：通过\n', stepKey: 'health', source: 'local' },
                { text: '目标结果：健康检查通过。\n', stepKey: 'health' },
              ]),
        ];
        let offset = 0;
        const contexts = records.map(({ text, ...context }) => {
          const start = offset;
          offset += Buffer.byteLength(text);
          return JSON.stringify({ ...context, step: source.steps.find((step) => step.key === context.stepKey)?.label,
            time: task.startedAt, offset: start, end: offset });
        });
        await fs.writeFile(logFile, records.map((record) => record.text).join(''));
        await fs.writeFile(logFile + '.context.jsonl', contexts.join('\n') + '\n');
      }
      await page.reload();
      if (fixture === 'running') await page.getByRole('button', { name: '当前任务', exact: true }).click();
      else {
        await page.getByRole('button', { name: '部署历史', exact: true }).click();
        await page.locator('.history-task').first().click();
      }
      const taskPage = page.locator('.task-page');
      const sidebar = page.locator('.service-sidebar');
      await expect(taskPage.getByRole('heading', { level: 1 })).not.toContainText(task.id);
      await expect(taskPage.getByRole('heading', { name: '执行日志' })).toBeVisible();
      await expect(
        taskPage.getByRole('group', { name: '部署阶段' }).getByRole('button'),
      ).toHaveCount(task.dryRun ? 2 : 5);
      await expect(taskPage.getByRole('group', { name: '选择任务目标' })).toHaveCount(
        multi ? 1 : 0,
      );
      if (task.dryRun) {
        const log = taskPage.getByRole('log');
        await expect(log.getByRole('button', { name: /本机检查/ })).toBeVisible();
        await expect(log.getByRole('button', { name: /远端只读检查/ })).toBeVisible();
        await expect(log.getByText('检查服务器环境', { exact: true })).toBeVisible();
        await expect(log.locator('.log-group')).toHaveCount(0);
        await expect(log.getByText('未发现任务锁，试运行未写入远程文件', { exact: true })).toBeVisible();
        await log.getByRole('button', { name: /远端只读检查/ }).click();
        await expect(log.getByText('未发现任务锁，试运行未写入远程文件', { exact: true })).toHaveCount(0);
        await log.getByRole('button', { name: /远端只读检查/ }).click();
      }
      if (fixture === 'rollback-failed') {
        await taskPage.getByRole('heading', { level: 1 }).hover();
        const log = taskPage.getByRole('log');
        const headers = log.locator('.deploy-log-phase');
        const skipped = headers.getByRole('button', { name: /检查.*未执行/ });
        await expect(skipped).toBeVisible();
        await expect(skipped).toBeDisabled();
        await expect(skipped.locator('.deploy-log-duration')).toHaveText('—');
        const executed = headers.getByRole('button', { name: /失败.*切换/ });
        const styles = await log.evaluate((el) => {
          const buttons = Array.from(el.querySelectorAll<HTMLButtonElement>('.deploy-log-phase button'));
          const find = (name: string) => buttons.find((button) => button.textContent?.startsWith(name))!;
          return ['切换', '检查'].map((name) => {
            const style = getComputedStyle(find(name));
            return [style.gridTemplateColumns, style.minHeight, style.backgroundColor];
          });
        });
        expect(styles[1]).toEqual(styles[0]);
        await executed.focus();
        await page.keyboard.press('Enter');
        await expect(executed).toHaveAttribute('aria-expanded', 'false');
        await page.keyboard.press('Enter');
        await expect(executed).toHaveAttribute('aria-expanded', 'true');
      }
      if (fixture === 'success') {
        const log = taskPage.getByRole('log');
        await expect(log.getByRole('progressbar', { name: '最终文件上传进度' })).toHaveAttribute('value', '100');
        await expect(log.getByText('docker start crm', { exact: true })).toBeVisible();
        await expect(log.locator('.deploy-log-command span').filter({ hasText: '远端 · bash' })).toHaveCount(1);
        const leftEdges = await log.evaluate((el) => {
          const start = el.querySelector('[data-log-row="step:start"] > strong')!;
          const command = el.querySelector('.deploy-log-command')!;
          const upload = el.querySelector('.deploy-log-transfer')!;
          return [start, command, upload].map((node) => node.getBoundingClientRect().left);
        });
        expect(new Set(leftEdges).size).toBe(1);
        const passed = log.locator('[data-log-line]').filter({ hasText: '目标结果：健康检查通过。' });
        await expect(passed.getByRole('img', { name: '已完成' })).toBeVisible();
        await taskPage.getByLabel('跟随最新').uncheck();
        await log.evaluate((el) => { el.scrollTop = 0; });
        await log.getByRole('button', { name: '命令输出 · 3 行' }).click();
        await expect(log.locator('[data-maven-output] time')).toHaveCount(0);
        await expect(log.locator('[data-maven-output]')).toHaveCount(3);
        const warning = log.locator('[data-maven-output][data-level="warning"]');
        await expect(warning).toContainText('[WARNING] 编译器警告');
        const highlight = await warning.evaluate((row) => {
          const text = row.querySelector('.deploy-log-warning-text')!;
          const line = row.getBoundingClientRect();
          const fragment = text.getBoundingClientRect();
          return {
            rowBackground: getComputedStyle(row).backgroundColor,
            textBackground: getComputedStyle(text).backgroundColor,
            inset: fragment.left > line.left && fragment.right < line.right,
          };
        });
        expect(highlight.rowBackground).toBe('rgba(0, 0, 0, 0)');
        expect(highlight.textBackground).not.toBe(highlight.rowBackground);
        expect(highlight.inset).toBe(true);
        const hierarchy = await log.evaluate((el) => {
          const stage = el.querySelector('[data-log-row="phase:0"] strong')!;
          const step = el.querySelector('[data-log-row="step:build"] strong')!;
          const command = el.querySelector('[data-log-row="build:0"] .deploy-log-command')!;
          const output = el.querySelector('[data-maven-output] .log-text')!;
          const content = document.createRange();
          content.selectNodeContents(output);
          return [stage, step, command, content].map((node) => node.getBoundingClientRect().left);
        });
        expect(hierarchy[0]).toBeLessThan(hierarchy[1]);
        expect(hierarchy[1]).toBe(hierarchy[2]);
        expect(hierarchy[2]).toBeLessThan(hierarchy[3]);
      }
      if (multi)
        await expect(
          taskPage.getByRole('group', { name: '选择任务目标' }).getByRole('button'),
        ).toHaveCount(3);
      if (fixture === 'running') {
        await page.emulateMedia({ reducedMotion: 'no-preference' });
        const log = taskPage.getByRole('log');
        const step = log.locator('[data-log-row="step:upload"]');
        const phase = log.locator('[data-log-row="phase:1"]');
        const follow = taskPage.getByLabel('跟随最新');
        await follow.uncheck();
        await expect(phase.locator('.deploy-log-icon')).toHaveCount(0);
        const spinner = step.locator('.deploy-log-icon .spin');
        await expect.poll(() => spinner.evaluate((el) => el.getAnimations()[0]?.playState)).toBe('running');
        for (const row of [phase, step]) {
          const duration = row.locator('.deploy-log-duration');
          const before = await duration.textContent();
          await expect.poll(() => duration.textContent()).not.toBe(before);
        }
        await follow.check();
        await expect(taskPage.locator('.task-stage-panel')).toHaveCount(0);
        const upload = taskPage
          .getByRole('group', { name: '部署阶段' })
          .getByRole('button', { name: /上传与校验/ });
        const logBeforeHover = await taskPage.getByRole('log', { name: '任务日志' }).boundingBox();
        await upload.hover();
        const phaseDetails = taskPage.locator('.task-stage-panel');
        await expect(phaseDetails).toBeVisible();
        await expect(upload).toHaveAttribute('aria-current', 'step');
        await expect(upload.locator('.task-stage-time')).toContainText('秒');
        expect(await taskPage.getByRole('log', { name: '任务日志' }).boundingBox()).toEqual(logBeforeHover);
        const rowPositions = await phaseDetails.locator('.task-step-row').evaluateAll((rows) =>
          rows.map((row) => row.getBoundingClientRect().top),
        );
        expect(rowPositions.length).toBeGreaterThan(1);
        expect(rowPositions.every((top, index) => index === 0 || top > rowPositions[index - 1])).toBe(true);
        const columns = await phaseDetails.evaluate((panel) => ({
          states: Array.from(panel.querySelectorAll('.task-stage-detail-state'), (cell) =>
            cell.getBoundingClientRect().left,
          ),
          durations: Array.from(panel.querySelectorAll('.task-stage-detail-duration'), (cell) =>
            cell.getBoundingClientRect().right,
          ),
        }));
        expect(columns.states).toHaveLength(rowPositions.length + 1);
        expect(new Set(columns.states).size).toBe(1);
        expect(columns.durations).toHaveLength(rowPositions.length + 1);
        expect(new Set(columns.durations).size).toBe(1);
        await expect(phaseDetails).toHaveCSS('animation-duration', '0.15s');
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await expect(phaseDetails).toHaveCSS('animation-name', 'none');
        await expect(taskPage.locator('.task-stage .spin')).toHaveCSS('animation-name', 'none');
        await expect(step.locator('.deploy-log-icon .spin')).toHaveCSS('animation-name', 'none');
        await page.emulateMedia({ reducedMotion: 'no-preference' });
        const progress = taskPage.getByRole('progressbar', { name: '文件上传进度' });
        await expect(progress).toBeVisible();
        const spacing = await progress.evaluate((bar) => {
          const fields = Array.from(bar.children, (field) => field.getBoundingClientRect());
          return fields.slice(1).map((field, index) =>
            Math.abs(field.top - fields[index].top) < 1 ? field.left - fields[index].right : null,
          );
        });
        expect(spacing.length).toBeGreaterThanOrEqual(3);
        expect(spacing.filter((gap) => gap !== null).length).toBeGreaterThan(0);
        expect(spacing.every((gap) => gap === null || gap >= 4)).toBe(true);
        await expect(page.locator('.sidebar-task .spin, .task-step-row .spin')).toHaveCount(0);
        await expect(taskPage.locator('.task-stage .spin')).toHaveCount(1);
        await expect
          .poll(() => taskPage.locator('.task-stage .spin').evaluate((el) => el.getAnimations()[0]?.playState))
          .toBe('running');
        await taskPage.getByRole('heading', { level: 1 }).hover();
        await expect(phaseDetails).toHaveCount(0);
        await upload.focus();
        await expect(phaseDetails).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(phaseDetails).toHaveCount(0);
        const viewport = taskPage.getByRole('log', { name: '任务日志' });
        const elapsed = await taskPage.locator('.task-duration').textContent();
        await expect.poll(() => taskPage.locator('.task-duration').textContent()).not.toBe(elapsed);
        await expect(taskPage.getByText('任务详情', { exact: true })).toHaveCount(0);
        await expect(taskPage.locator('.terminal-upload')).toHaveCount(1);

        for (const batch of [1, 2]) {
          await app.evaluate(
            ({ BrowserWindow }, { taskId, targetId, batch }) => {
              for (let i = 0; i < 150; i++)
                BrowserWindow.getAllWindows()[0].webContents.send('deploy:event', {
                  kind: 'log',
                  taskId,
                  targetId,
                  text:
                    '持续日志 ' + batch + '-' + i + ' ' + (i === 149 ? 'X'.repeat(500) : '') + '\n',
                });
            },
            { taskId: task.id, targetId: task.targets[0].target.id, batch },
          );
          await expect(viewport).toContainText('持续日志 ' + batch + '-149');
          await expect(taskPage.getByLabel('跟随最新')).toBeChecked();
          await expect
            .poll(() => viewport.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight))
            .toBeLessThanOrEqual(2);
          await expect.poll(() => viewport.evaluate((el) => {
            const row = el.querySelector('[data-log-line]:last-child') as HTMLElement | null;
            if (!row) return false;
            const box = el.getBoundingClientRect(), last = row.getBoundingClientRect();
            return last.top >= box.top && last.bottom <= box.top + el.clientHeight;
          })).toBe(true);
        }
        await viewport.evaluate((el) => { el.scrollTop -= 200; });
        await expect(taskPage.getByLabel('跟随最新')).not.toBeChecked();
        await app.evaluate(({ BrowserWindow }, { taskId, targetId }) => {
          BrowserWindow.getAllWindows()[0].webContents.send('deploy:event', {
            kind: 'log', taskId, targetId, text: '暂停跟随后到达的日志\n',
          });
        }, { taskId: task.id, targetId: task.targets[0].target.id });
        await taskPage.getByRole('button', { name: '1 条新日志 ↓' }).click();
        await expect(taskPage.getByLabel('跟随最新')).toBeChecked();
        await expect(viewport.getByText('暂停跟随后到达的日志')).toBeInViewport();
      }
      if (fixture === 'unverified') {
        await taskPage.getByRole('button', { name: '去配置健康检查' }).click();
        await expect(page.getByRole('tab', { name: '健康检查', selected: true })).toBeVisible();
        await page.keyboard.press('Escape');
      }
      for (const [width, height] of [
        [900, 600],
        [1000, 620],
        [1280, 800],
      ]) {
        await app.evaluate(
          ({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h),
          [width, height],
        );
        const main = page.locator('.workspace > main');
        await main.evaluate((el) => {
          el.scrollTop = 0;
        });
        await expectViewport(page, width, height);
        await expect(taskPage.locator('.task-duration')).toBeInViewport({ ratio: 1 });
        if (primary)
          await expect(taskPage.getByRole('button', { name: primary, exact: true })).toBeInViewport(
            { ratio: 1 },
          );
        if (banner && fixture !== 'success' && fixture !== 'dry-run') {
          await expect(taskPage.locator('.task-result-banner')).toContainText(banner);
          await expect(taskPage.locator('.task-result-banner')).toBeInViewport({ ratio: 1 });
        }
        expect(await main.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
        expect(
          await taskPage.evaluate((el) => el.scrollWidth - el.clientWidth),
        ).toBeLessThanOrEqual(1);
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
        ).toBeLessThanOrEqual(1);
        const log = taskPage.getByRole('log', { name: '任务日志' });
        const logBounds = (await log.boundingBox())!;
        const mainBounds = (await main.boundingBox())!;
        expect(logBounds.width).toBeGreaterThan(mainBounds.width * 0.85);
        expect(logBounds.height).toBeGreaterThan(
          ['running', 'success', 'dry-run'].includes(fixture)
            ? mainBounds.height * 0.42
            : ['cancelled', 'unverified'].includes(fixture)
              ? mainBounds.height * 0.3
              : 100,
        );
        await expect(taskPage.getByRole('textbox', { name: '搜索日志' })).toHaveCount(0);
        await expect(taskPage.getByRole('button', { name: '复制完整日志' })).toHaveCount(0);
        expect(logBounds.y + logBounds.height).toBeLessThanOrEqual(mainBounds.y + mainBounds.height + 1);
        await shot(fixture + '-' + width + 'x' + height);
        if (fixture === 'running' && width === 1000) {
          await taskPage.getByRole('heading', { level: 1 }).click();
          await taskPage.getByRole('button', { name: /上传与校验/ }).hover();
          await expect(taskPage.getByRole('tooltip')).toHaveCSS('opacity', '1');
          await shot('deployment-stage-hover');
          await taskPage.getByRole('heading', { level: 1 }).hover();
        }
        if (fixture === 'success') {
          await page.evaluate(() => {
            document.documentElement.dataset.theme = 'dark';
      document.documentElement.classList.toggle('dark', true);
          });
          await shot(fixture + '-dark-' + width + 'x' + height);
          if (width === 1000) {
            await taskPage.getByRole('group', { name: '部署阶段' }).getByRole('button', { name: /上传与校验/ }).hover();
            const tooltip = taskPage.getByRole('tooltip');
            const completed = tooltip.locator('.task-step-row.task-tone-success').first();
            const textColor = await tooltip.evaluate((el) => getComputedStyle(el).color);
            await expect(completed.locator('span').first()).toHaveCSS('color', textColor);
            await expect(completed.locator('svg')).not.toHaveCSS('color', textColor);
            await shot('deployment-stage-completed');
            await taskPage.getByRole('heading', { level: 1 }).hover();
          }
          await page.evaluate(() => {
            document.documentElement.dataset.theme = 'light';
      document.documentElement.classList.toggle('dark', false);
          });
        }
        const menu = taskPage.getByRole('button', { name: '更多任务操作' });
        if (await menu.count()) {
          await menu.click();
          const bounds = await page.getByRole('menu', { name: '更多任务操作' }).boundingBox();
          expect(bounds).toBeTruthy();
          expect(bounds!.x).toBeGreaterThanOrEqual(0);
          expect(bounds!.y).toBeGreaterThanOrEqual(0);
          expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width);
          expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(height);
          await page.keyboard.press('Escape');
        }
        const footerBefore = await sidebar.boundingBox();
        await main.evaluate((el) => {
          el.scrollTop = el.scrollHeight;
        });
        expect(await sidebar.boundingBox()).toEqual(footerBefore);
        await expect(taskPage.locator('.task-page-header')).toBeInViewport({ ratio: 1 });
      }
      if (fixture === 'rollback-failed' || fixture === 'running') {
        await app.evaluate(({ BrowserWindow }) => {
          const win = BrowserWindow.getAllWindows()[0];
          win.setContentSize(900, 600);
          win.webContents.setZoomFactor(1.5);
        });
        await expectViewport(page, 600, 400);
        for (const theme of ['light', 'dark']) {
          await page.evaluate((value) => {
            document.documentElement.dataset.theme = value;
            document.documentElement.classList.toggle('dark', value === 'dark');
          }, theme);
          const header = taskPage.locator('.task-page-header');
          await expect(header.getByRole('button', { name: primary, exact: true })).toBeInViewport({ ratio: 1 });
          await expect(header.getByRole('button', { name: '更多任务操作' })).toBeInViewport({ ratio: 1 });
          const stages = taskPage.getByRole('group', { name: '部署阶段' });
          await expect(stages.getByRole('button', { name: /上传与校验/ })).toBeInViewport({ ratio: 1 });
          await expect(taskPage.locator('.task-stage-panel')).toHaveCount(0);
          if (fixture === 'rollback-failed') {
            const level = taskPage.getByLabel('日志级别');
            await level.selectOption('error');
            await expect(taskPage.getByText('连接已建立')).toHaveCount(0);
            const locate = taskPage.getByRole('button', { name: '查看失败位置' });
            await expect(locate).toBeInViewport({ ratio: 1 });
            await locate.focus();
            await page.keyboard.press('Enter');
            await expect(level).toHaveValue('all');
            await expect(taskPage.getByText('错误：启动服务未通过')).toBeVisible();
            await expect(taskPage.locator('.task-stage-panel')).toHaveCount(0);
          }
        }
        await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1));
      }
      db.prepare('DELETE FROM tasks WHERE id = ?').run(task.id);
    }
  } finally {
    db.close();
  }
});

test('关于页隐藏仓库入口并拒绝外链，可离线查看各版本更新日志', async () => {
  const page = await app.firstWindow();
  await app.evaluate(({ shell }) => {
    shell.openExternal = async (destination: string) => {
      (globalThis as unknown as { repositoryOpened?: string }).repositoryOpened = destination;
    };
  });
  await page.getByRole('button', { name: '设置', exact: true }).click();
  await page.getByRole('tab', { name: '关于', exact: true }).click();
  await expect(page.getByRole('link', { name: '查看版本与源码', exact: true })).toHaveCount(0);
  await page.evaluate(() => {
    window.open('https://example.com');
    window.open('https://github.com/liwl1995/DeployCenter/releases');
  });
  await expect
    .poll(() =>
      app.evaluate(() => (globalThis as unknown as { repositoryOpened?: string }).repositoryOpened),
    )
    .toBeUndefined();
  expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1);
  const actions = page.locator('.about-actions');
  await expect(actions.getByRole('button')).toHaveText(['教学向导', '使用说明', '关于应用', '更新日志']);
  for (const [width, height] of sizes) {
    await size(width, height);
    expect(await actions.evaluate((element) => {
      const panel = element.getBoundingClientRect();
      return [...element.querySelectorAll('button')].every((button) => {
        const bounds = button.getBoundingClientRect();
        return bounds.left >= panel.left - 1 && bounds.right <= panel.right + 1;
      });
    })).toBe(true);
  }
  await boundaries();

  await page.context().setOffline(true);
  const entry = page.getByRole('button', { name: '更新日志', exact: true });
  await expect(entry).toHaveClass(/\bprimary\b/);
  const source = await fs.readFile('docs/CHANGELOG.md', 'utf8');
  const versions = [...source.matchAll(/^## (v\d+\.\d+\.\d+)\b/gm)].map((match) => match[1]);
  const categories = [...source.matchAll(/^- \[(新增|修复|优化|调整)\] /gm)].map((match) => match[1]);
  await expect(page.locator('.update-app-version')).toHaveText('版本 ' + versions[0]);
  const modal = page.getByRole('dialog', { name: '更新日志' });
  for (const [dark, zoom] of [[false, 1], [true, 1.5]] as const) {
    await size(900, 600);
    await app.evaluate(({ BrowserWindow }, factor) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(factor), zoom);
    await page.evaluate((enabled) => document.documentElement.classList.toggle('dark', enabled), dark);
    await entry.press('Enter');
    await expect(modal.getByRole('heading', { level: 3 })).toHaveText(versions);
    expect((await modal.boundingBox())!.height).toBeLessThanOrEqual(540);
    await expect(modal.locator('.changelog-release li')).toHaveCount(categories.length);
    await expect(modal.getByRole('link')).toHaveCount(0);
    await expect(modal.locator('.changelog-category')).toHaveText(categories);
    expect(await modal.locator('.changelog-release ul').first().evaluate((list) => getComputedStyle(list).listStyleType)).toBe('none');
    expect(await modal.locator('.changelog-release').evaluateAll((releases) => releases.every((release) => release.querySelector('li')))).toBe(true);
    await modal.getByRole('region', { name: '各版本改动' }).focus();
    await page.keyboard.press('End');
    await expect(modal.getByRole('heading', { name: versions.at(-1), exact: true })).toBeInViewport();
    await expect(modal.getByRole('button', { name: '关闭', exact: true })).toBeInViewport();
    await page.keyboard.press('Escape');
    await expect(entry).toBeFocused();
  }
});

test('更新设置三种窗口下无溢出，按需下载、取消和校验，未安装版阻止安装', async () => {
  const page = await app.firstWindow();
  const installer = Buffer.concat([
    Buffer.from('MZ UI update fixture, never executed'),
    Buffer.alloc(256 * 1024, 0x61),
  ]);
  const digest = createHash('sha256').update(installer).digest('hex');
  const name = 'YOTOO-DeployCenter-99.0.0-Windows-x64-Setup.exe';
  let badRedirect = true;
  let holdDownload = true;
  const requests: string[] = [];
  const server = createServer((request, response) => {
    requests.push(request.url || '');
    if (request.url === '/latest') {
      response.setHeader('Content-Type', 'application/json');
      response.end(
        JSON.stringify({
          tag_name: 'v99.0.0',
          html_url: 'https://github.com/liwl1995/DeployCenter/releases/tag/v99.0.0',
          draft: false,
          prerelease: false,
          body: '# 测试更新说明\n\n## 本次修复\n\n- **复用已下载的安装包**\n- 支持 `Markdown`。\n\n| 功能 | 状态 |\n| --- | --- |\n| 缓存恢复 | 完成 |\n\n<script>不执行</script>\n\n仅用于原生网络验收。',
          published_at: '2026-11-13T01:00:00Z',
          assets: [
            {
              name,
              state: 'uploaded',
              size: installer.length,
              digest: 'sha256:' + digest,
              browser_download_url:
                'https://github.com/liwl1995/DeployCenter/releases/download/v99.0.0/' + name,
            },
          ],
        }),
      );
    } else if (request.url === '/redirect') {
      response.writeHead(302, {
        Location: badRedirect
          ? 'https://example.invalid/untrusted.exe'
          : 'https://release-assets.githubusercontent.com/github-production-release-asset/fixture/setup.exe',
      });
      response.end();
    } else if (request.url === '/installer') {
      response.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': installer.length,
      });
      response.flushHeaders();
      const first = setTimeout(() => response.write(installer.subarray(0, 64 * 1024)), 300);
      // 首包可能与响应头一起到达；第二段跨过进度节流窗口，确保真实观察到部分下载。
      const middle = setTimeout(
        () => response.write(installer.subarray(64 * 1024, 128 * 1024)),
        800,
      );
      // 首次下载留在部分进度，等界面检查和取消操作完成后再走完整下载。
      const timer = holdDownload ? undefined : setTimeout(() => response.end(installer.subarray(128 * 1024)), 2000);
      response.on('close', () => {
        clearTimeout(first);
        clearTimeout(middle);
        clearTimeout(timer);
      });
    } else {
      response.writeHead(404);
      response.end();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('测试服务未启动');
  await app.evaluate(({ net }, base) => {
    const original = net.request;
    (globalThis as unknown as { originalUpdateRequest: typeof net.request }).originalUpdateRequest =
      original;
    // 仅把已知测试地址映射到本机夹具；仍由真实 net.request 处理 302 和响应流。
    net.request = ((value) => {
      const options = typeof value === 'string' ? { url: value } : value;
      const url = options.url || '';
      const route =
        url === 'https://api.github.com/repos/liwl1995/DeployCenter/releases/latest'
          ? '/latest'
          : url.startsWith('https://github.com/liwl1995/DeployCenter/releases/download/v99.0.0/')
            ? '/redirect'
            : url ===
                'https://release-assets.githubusercontent.com/github-production-release-asset/fixture/setup.exe'
              ? '/installer'
              : undefined;
      if (!route) throw new Error('测试不允许未知网络请求');
      return original({ ...options, url: base + route });
    }) as typeof net.request;
  }, 'http://127.0.0.1:' + address.port);
  try {
    await page.getByRole('button', { name: '设置', exact: true }).click();
    await page.getByRole('tab', { name: '关于', exact: true }).click();
    await expect(page.getByRole('button', { name: '检查更新', exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: '快捷键', exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: '检查更新', exact: true }).click();
    await expect(page.getByText('新版本 v99.0.0', { exact: true })).toBeVisible();
    const main = page.locator('main');
    for (const [width, height] of [
      [1000, 620],
      [1280, 800],
      [1600, 900],
    ]) {
      await app.evaluate(
        ({ BrowserWindow }, bounds) =>
          BrowserWindow.getAllWindows()[0].setContentSize(bounds.width, bounds.height),
        { width, height },
      );
      await page.waitForTimeout(120);
      await boundaries();
      await expect(page.getByRole('button', { name: '下载更新', exact: true })).toBeInViewport();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      await shot(`更新设置-${width}x${height}`);
    }
    await expect(page.getByText('查看更新说明', { exact: true })).toHaveCount(0);
    await expect(page.getByText('测试更新说明')).toHaveCount(0);
    await expect(page.getByRole('button', { name: '更新日志', exact: true })).toBeVisible();
    await size(900, 600);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1.25));
    await expectViewport(page, 720, 480);
    await page.getByRole('button', { name: '下载更新', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('不受信任');
    expect(requests).not.toContain('/installer');
    badRedirect = false;
    await page.getByRole('button', { name: '重新下载', exact: true }).click();
    const progress = page.getByRole('progressbar', { name: '安装包下载进度' });
    await expect(progress).toBeVisible();
    await expect.poll(async () => Number(await progress.getAttribute('aria-valuenow'))).toBeGreaterThan(0);
    expect(Number(await progress.getAttribute('aria-valuenow'))).toBeLessThan(100);
    const fill = progress.locator('.update-progress-fill');
    const readProgress = () => progress.evaluate((track) => {
      const fill = track.querySelector('.update-progress-fill')!;
      const trackSize = track.getBoundingClientRect();
      const fillSize = fill.getBoundingClientRect();
      const styles = getComputedStyle(fill);
      return {
        height: trackSize.height,
        singleFill: track.childElementCount === 1 && fillSize.width > 0 && fillSize.width < trackSize.width,
        rounded: Number.parseFloat(styles.borderTopLeftRadius) >= trackSize.height / 2,
        color: styles.backgroundColor,
        clipping: styles.overflow,
        shine: getComputedStyle(fill, '::after').animationName,
      };
    });
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    for (const [theme, color] of [['light', 'rgb(249, 115, 22)'], ['dark', 'rgb(234, 88, 12)']]) {
      await page.evaluate((theme) => {
        document.documentElement.dataset.theme = theme;
        document.documentElement.classList.toggle('dark', theme === 'dark');
      }, theme);
      await expect.poll(readProgress).toEqual({
        height: 8, singleFill: true, rounded: true, color, clipping: 'hidden', shine: 'update-progress-shine',
      });
      await boundaries();
      const capture = await app.evaluate(async ({ BrowserWindow }) =>
        (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString('base64'));
      await fs.writeFile(path.join(captures, `更新下载-${theme}.png`), Buffer.from(capture, 'base64'));
    }
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await expect.poll(async () => (await readProgress()).shine).toBe('none');
    expect(await fill.evaluate((element) => Number.parseFloat(getComputedStyle(element).transitionDuration)))
      .toBeLessThanOrEqual(0.001);
    await expect(
      page.evaluate((path) => window.deployCenter!.migrateDirectory(path), dir + '-不能迁移'),
    ).rejects.toThrow('正在检查或下载更新');
    await page.getByRole('button', { name: '取消下载', exact: true }).press('Enter');
    await expect(page.getByText('下载已取消或连接超时，可以重新下载。')).toBeVisible();
    holdDownload = false;
    await page.getByRole('button', { name: '下载更新', exact: true }).click();
    await expect(page.getByRole('button', { name: '更新并重启', exact: true })).toBeEnabled();
    await boundaries();
    await shot('更新等待安装');
    const testExe = process.env.DEPLOY_CENTER_TEST_EXE;
    if (testExe && await fs.stat(path.join(path.dirname(testExe), 'Uninstall ' + path.basename(testExe))).then(() => true, () => false)) {
      // 只在隔离数据库添加中断任务，验证主进程阻止安装；夹具安装包绝不执行。
      const boot = await page.evaluate(() => window.deployCenter!.load());
      const db = boot.database;
      const task = createTask(db, db.services[0], [db.targets[0]], {}, 'existing');
      task.status = 'interrupted';
      const sqlite = new Sqlite(path.join(dir, 'deploy-center.sqlite'));
      try {
        sqlite
          .prepare('INSERT INTO tasks (id,json,updated,active) VALUES (?,?,?,0)')
          .run(task.id, JSON.stringify(task), Date.now());
      } finally {
        sqlite.close();
      }
      await page.getByRole('button', { name: '更新并重启', exact: true }).click();
      await expect(page.locator('.app-update-settings').getByRole('alert')).toContainText('未结束');
    } else {
      await page.getByRole('button', { name: '更新并重启', exact: true }).click();
      await expect(page.locator('.app-update-settings').getByRole('alert')).toContainText('安装版');
    }
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await main.focus();
    await page.keyboard.press('Alt+1');
    await expect(page.getByRole('tab', { name: '关于', exact: true })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    expect((await page.evaluate(() => window.deployCenter!.updateState())).stage).toBe('ready');
    expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1);
    const beforeRestart = requests.length;
    const before = await page.evaluate(() => window.deployCenter!.updateState());
    expect(before.installerPath?.startsWith(path.join(dir, 'Updates') + path.sep)).toBe(true);
    expect(await fs.readFile(before.installerPath!)).toEqual(installer);
    await app.close();
    const reopenedEnv = desktopEnvironment({ DEPLOY_CENTER_DATA_DIR: dir, DEPLOY_CENTER_TESTING: '1' });
    app = await electron.launch({
      executablePath:
        process.env.DEPLOY_CENTER_TEST_EXE ||
        path.resolve('node_modules/electron/dist/electron.exe'),
      args: process.env.DEPLOY_CENTER_TEST_EXE ? [] : [path.resolve('.')],
      env: reopenedEnv,
    });
    const reopened = await app.firstWindow();
    await reopened.getByRole('button', { name: '设置', exact: true }).click();
    await reopened.getByRole('tab', { name: '关于', exact: true }).click();
    await expect(reopened.getByRole('button', { name: '更新并重启', exact: true })).toBeVisible();
    expect(requests.length).toBe(beforeRestart);
    expect((await reopened.evaluate(() => window.deployCenter!.updateState())).installerPath).toBe(
      before.installerPath,
    );
    await app.evaluate(({ shell }) => {
      shell.showItemInFolder = (file) => {
        (globalThis as unknown as { shownUpdateFile: string }).shownUpdateFile = file;
      };
    });
    await reopened.getByRole('button', { name: '打开下载位置', exact: true }).click();
    expect(
      await app.evaluate(
        () => (globalThis as unknown as { shownUpdateFile: string }).shownUpdateFile,
      ),
    ).toBe(before.installerPath);
    await app.evaluate(({ shell }) => {
      shell.showItemInFolder = () => { throw new Error('无法访问安装包目录'); };
    });
    await reopened.getByRole('button', { name: '打开下载位置', exact: true }).click();
    const notice = reopened.locator('.toast[data-kind="error"]');
    await expect(notice).toContainText('无法打开下载位置');
    await expect(notice).toContainText('无法访问安装包目录');
    await expect(reopened.locator('.app-update-settings').getByRole('alert')).toHaveCount(0);
  } finally {
    await app.evaluate(({ net }) => {
      const original = (globalThis as unknown as { originalUpdateRequest?: typeof net.request })
        .originalUpdateRequest;
      if (original) net.request = original;
    });
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
});
test('服务构建验证在表单底部并以提醒显示结果', async () => {
  const page = await app.firstWindow();
  await app.evaluate(({ ipcMain }) => {
    let checks = 0;
    ipcMain.removeHandler('deploy:tool-info');
    ipcMain.handle('deploy:tool-info', () => ++checks === 1
      ? { available: true }
      : { available: false, reason: '找不到 Maven' });
  });
  await size(900, 600);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1.25));
  await expect.poll(() => page.evaluate(() => window.devicePixelRatio)).toBeCloseTo(1.25);
  await page.evaluate(() => {
    document.documentElement.dataset.theme = 'dark';
    document.documentElement.classList.add('dark');
  });
  await page.getByRole('tab', { name: '构建配置', exact: true }).press('Enter');
  const workspace = page.getByRole('region', { name: '服务工作台' });
  const footer = workspace.locator('.service-build-actions');
  await expect(footer.getByRole('button')).toHaveText(['取消', '验证', '保存配置']);
  await expect(page.getByRole('button', { name: '添加部署目标', exact: true })).toHaveCount(0);
  await expect(footer.getByRole('button', { name: '保存配置' })).toBeInViewport({ ratio: 1 });
  expect(await footer.evaluate((el) => {
    const before = el.getBoundingClientRect().top;
    const content = el.previousElementSibling!;
    content.scrollTop = content.scrollHeight;
    return Math.abs(el.getBoundingClientRect().top - before);
  })).toBeLessThan(1);
  const buildArgs = workspace.getByLabel('构建参数', { exact: true });
  const savedArgs = await buildArgs.inputValue();
  await buildArgs.fill('clean package -Pfixture');
  await workspace.getByRole('tab', { name: '发布记录' }).click();
  await workspace.getByRole('tab', { name: '构建配置' }).click();
  await expect(buildArgs).toHaveValue('clean package -Pfixture');
  expect(await page.evaluate(async () => (await window.deployCenter!.load()).database.services[0].args)).toBe(savedArgs);
  await page.getByRole('button', { name: '中文空格项目1', exact: true }).click();
  await workspace.getByRole('tab', { name: '构建配置' }).click();
  await expect(buildArgs).not.toHaveValue('clean package -Pfixture');
  await page.getByRole('button', { name: '中文空格项目0', exact: true }).click();
  await workspace.getByRole('tab', { name: '构建配置' }).click();
  await expect(buildArgs).toHaveValue('clean package -Pfixture');
  await footer.getByRole('button', { name: '取消' }).click();
  await page.getByRole('dialog', { name: '放弃本次修改？' }).getByRole('button', { name: '放弃修改' }).click();
  await workspace.getByRole('tab', { name: '构建配置' }).click();
  await expect(buildArgs).toHaveValue(savedArgs);
  const verify = workspace.getByRole('button', { name: '验证', exact: true });
  await verify.scrollIntoViewIfNeeded();
  await verify.press('Enter');
  const toast = page.locator('.toast');
  await expect(toast).toContainText('构建配置验证通过');
  await expect(workspace.getByText('构建配置验证通过')).toHaveCount(0);
  await expect(toast.getByRole('button')).toHaveCount(0);

  await page.getByRole('button', { name: '服务管理', exact: true }).click();
  await page.getByRole('button', { name: /^编辑服务/ }).first().click();
  await page.evaluate(() => {
    document.documentElement.dataset.theme = 'light';
    document.documentElement.classList.remove('dark');
  });
  const dialog = page.getByRole('dialog', { name: '服务与构建配置' });
  await expect(dialog.locator('.modal-actions button')).toHaveText(['取消', '验证', '保存配置']);
  const dialogVerify = dialog.getByRole('button', { name: '验证', exact: true });
  await dialogVerify.scrollIntoViewIfNeeded();
  await dialogVerify.press('Enter');
  await expect(toast.locator('.toast-title')).toHaveText('构建配置验证失败');
  await expect(toast.locator('.toast-description')).toHaveText('找不到 Maven');
  await expect(dialog.getByText('找不到 Maven', { exact: false })).toHaveCount(0);
  await expect(dialog).toBeVisible();
  const rootInput = dialog.getByLabel('项目根目录', { exact: true });
  const savedRoot = await rootInput.inputValue();
  const code = dialog.getByLabel('服务标识', { exact: true });
  await code.fill('');
  await rootInput.fill(path.join(dir, 'missing-project'));
  await rootInput.press('Tab');
  await expect(rootInput).toHaveAccessibleDescription('未找到目录');
  const save = dialog.getByRole('button', { name: '保存配置', exact: true });
  await save.click();
  await expect(code).toBeFocused();
  await expect(code).toHaveAccessibleDescription('请输入服务标识');
  await expect(dialog.locator('.field-error')).toHaveText(['请输入服务标识', '未找到目录']);
  await code.fill('workspace-smoke');
  await expect(code).not.toHaveAttribute('aria-invalid', 'true');
  await dialogVerify.click();
  await expect(rootInput).toBeFocused();
  await save.click();
  await expect(rootInput).toBeFocused();
  await expect(dialog.locator('.field-error')).toHaveText(['未找到目录']);
  await rootInput.fill(savedRoot);
  await rootInput.press('Tab');
  await expect(dialog.locator('.field-error')).toHaveCount(0);
  expect(await page.evaluate(async () => (await window.deployCenter!.load()).database.services[0].root)).toBe(savedRoot);
});

test('全局提醒四种状态在深浅主题和弹窗上可用', async () => {
  const page = await app.firstWindow();
  await size(1000, 650);
  await app.evaluate(({ ipcMain }, files) => {
    let checks = 0, scans = 0;
    ipcMain.removeHandler('deploy:tool-info');
    ipcMain.handle('deploy:tool-info', () => ++checks % 2 === 1
      ? { available: true }
      : { available: false, reason: '找不到 Maven 可执行文件，请核对安装路径。' });
    ipcMain.removeHandler('deploy:detect-mavens');
    ipcMain.handle('deploy:detect-mavens', () => {
      const index = scans++;
      return index % 2 === 0 && files[index / 2]
        ? [{ name: 'Apache Maven 3.9', path: files[index / 2] }] : [];
    });
  }, ['maven-dark', 'maven-light'].map((folder) => path.join(dir, folder, 'bin', 'mvn.cmd')));

  const toast = page.locator('.toast');
  const output = process.env.DEPLOY_CENTER_TOAST_CAPTURES;
  if (output) await fs.mkdir(output, { recursive: true });
  const capture = async (theme: string, kind: string, title: string, description?: string) => {
    await expect(toast).toHaveCount(1);
    await expect(toast).toHaveAttribute('data-kind', kind);
    await expect(toast).toHaveAttribute('role', kind === 'error' ? 'alert' : 'status');
    await expect(toast.locator('.toast-title')).toHaveText(title);
    if (description) await expect(toast.locator('.toast-description')).toHaveText(description);
    await expect(toast.getByRole('button')).toHaveCount(0);
    const geometry = await toast.evaluate((panel) => {
      const { top, left, width, height } = panel.parentElement!.getBoundingClientRect();
      const hit = document.elementFromPoint(left + width / 2, top + height / 2);
      return {
        centered: Math.abs(left + width / 2 - innerWidth / 2) < 1,
        top,
        expectedTop: Math.min(110, Math.max(56, innerHeight * 0.09)),
        width,
        passesPointer: !panel.contains(hit),
      };
    });
    expect(geometry).toMatchObject({ centered: true, passesPointer: true });
    expect(geometry.top).toBeCloseTo(geometry.expectedTop, 0);
    expect(geometry.width).toBeLessThanOrEqual(440);
    if (output) await page.screenshot({ path: path.join(output, theme + '-' + kind + '.png'), animations: 'disabled' });
  };

  for (const theme of ['dark', 'light']) {
    await page.evaluate((theme) => {
      document.documentElement.dataset.theme = theme;
      document.documentElement.classList.toggle('dark', theme === 'dark');
    }, theme);
    await page.getByRole('button', { name: '服务管理', exact: true }).click();
    await page.getByRole('button', { name: /^编辑服务/ }).first().click();
    const dialog = page.getByRole('dialog', { name: '服务与构建配置' });
    const verify = dialog.getByRole('button', { name: '验证', exact: true });
    await verify.click();
    await capture(theme, 'success', '构建配置验证通过');
    await verify.click();
    await capture(theme, 'error', '构建配置验证失败', '找不到 Maven 可执行文件，请核对安装路径。');
    await dialog.getByRole('button', { name: '取消', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(toast).toHaveAttribute('data-kind', 'error');

    await page.getByRole('button', { name: '构建环境', exact: true }).click();
    await page.getByRole('tab', { name: 'Maven 管理', exact: true }).press('Enter');
    const scanPath = async () => {
      await page.getByRole('button', { name: '更多 Maven 管理操作' }).press('Enter');
      await page.getByRole('menuitem', { name: '检测 PATH 中的 Maven' }).press('Enter');
    };
    await scanPath();
    const scan = page.getByRole('dialog', { name: 'Maven 扫描结果' });
    await expect(scan).toBeVisible();
    await scan.getByRole('button', { name: '取消' }).click();
    await expect(toast).toHaveCount(0, { timeout: 11000 });
    await scanPath();
    await capture(theme, 'warning', '系统 PATH 中未找到 Maven', '可以手动添加。');
  }

  await size(900, 600);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1.25));
  await expect.poll(() => page.evaluate(() => window.devicePixelRatio)).toBeCloseTo(1.25);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.getByRole('button', { name: '更多 Maven 管理操作' }).press('Enter');
  await page.getByRole('menuitem', { name: '检测 PATH 中的 Maven' }).press('Enter');
  await capture('light-125', 'warning', '系统 PATH 中未找到 Maven', '可以手动添加。');
  await expect(toast).toHaveCSS('animation-name', 'toast-fade-in');
  await expect(toast).toHaveCSS('transform', 'none');
  await expect(toast).toHaveCount(0, { timeout: 6000 });
  await boundaries();
});

test('历史与构建环境单行布局在三个尺寸和两种主题下紧凑可用', async () => {
  test.setTimeout(120_000);
  const page = await app.firstWindow();
  const config = (await page.evaluate(() => window.deployCenter!.load())).database;
  expect(config.jdks).toHaveLength(6);
  const mvn = config.mavens![0].path;
  expect(await page.evaluate((file) => window.deployCenter!.checkTool('maven', file), mvn)).toContain('Apache Maven 3.9.9');
  await app.evaluate(
    ({ ipcMain }, fixture) => {
      ipcMain.removeHandler('deploy:check-tool');
      ipcMain.handle('deploy:check-tool', (_event, kind, file: string) => {
        if (kind === 'maven') return 'Apache Maven 3.9.9\nJava version: 21.0.8';
        if (file.includes('环境-2'))
          throw new Error('测试夹具：JDK 路径不可用，展开可查看完整诊断。');
        return 'openjdk version "21.0.8" 2025-07-15\nOpenJDK Runtime Environment\njavac 21.0.8';
      });
      ipcMain.removeHandler('deploy:tool-info');
      ipcMain.handle('deploy:tool-info', (_event, serviceId: string) => ({
        serviceId,
        available: serviceId !== fixture.failed,
        tool: fixture.directory + '/带中文 和空格/很长的项目构建路径/mvnw.cmd',
        workDir: fixture.directory + '/构建工作目录',
        version:
          'Apache Maven 3.9.9\nMaven home: fixture\nJava version: 21.0.8\n此输出仅用于界面验收，不执行真实构建。',
        javaVersion: 'openjdk version "21.0.8"',
        reason: serviceId === fixture.failed ? '测试夹具：找不到 Maven，请检查工具路径。' : '',
      }));
    },
    { directory: dir, failed: config.services[2].id },
  );
  const sqlite = new Sqlite(path.join(dir, 'deploy-center.sqlite'));
  try {
    for (let i = 0; i < 18; i++) {
      const task = createTask(
        config,
        config.services[0],
        config.targets.slice(0, i === 0 ? 3 : 1),
        {},
        'existing',
      );
      task.id = 'DC-compact-' + i;
      task.started = new Date(Date.now() - i * 2 * 3600_000).toISOString();
      task.note =
        i === 0
          ? '调整查询条件并优化列表加载速度，长备注在单行省略，悬停查看完整内容。'
          : '优化告警查询';
      task.status = i % 5 === 2 ? 'cancelled' : i % 5 === 3 ? 'failed' : 'success';
      task.dryRun = i % 6 === 0 && i !== 0;
      task.operation = i === 4 ? 'rollback' : 'deploy';
      task.elapsed = 66 + i;
      task.buildPhase = 3;
      task.deployedCommit = 'a'.repeat(40);
      task.artifact.sha256 = 'b'.repeat(64);
      task.targets.forEach((target) => {
        target.status =
          task.status === 'failed'
            ? 'rolledback'
            : task.status === 'cancelled'
              ? 'cancelled'
              : i % 5 === 1
                ? 'unverified'
                : 'success';
        target.elapsed = 32;
      });
      sqlite
        .prepare('INSERT INTO tasks (id,json,updated,active) VALUES (?,?,?,0)')
        .run(task.id, JSON.stringify(task), Date.now() - i * 1000);
    }
  } finally {
    sqlite.close();
  }
  await page.reload();
  const nav = page.getByRole('navigation');
  for (const theme of ['light', 'dark']) {
    await page.evaluate((theme) => {
      document.documentElement.dataset.theme = theme;
      document.documentElement.classList.toggle('dark', theme === 'dark');
    }, theme);
    for (const [width, height] of sizes) {
      await size(width, height);
      await nav.getByRole('button', { name: '部署历史', exact: true }).click();
      await expect(page.locator('.history-task')).toHaveCount(18);
      await expect(page.locator('.history-table thead th')).toHaveCount(width <= 1150 ? 6 : 7);
      const tableRight = (await page.locator('.history-table').boundingBox())!;
      const lastCell = (await page
        .locator('.history-task')
        .first()
        .locator('td')
        .last()
        .boundingBox())!;
      expect(Math.abs(lastCell.x + lastCell.width - tableRight.x - tableRight.width)).toBeLessThan(
        3,
      );
      const heights = await page
        .locator('.history-task')
        .evaluateAll((rows) => rows.map((row) => row.getBoundingClientRect().height));
      expect(heights.every((height) => height >= 32 && height <= 56), heights.join(', ')).toBe(true);
      expect(
        await page.locator('main').evaluate((main) => main.scrollWidth <= main.clientWidth),
      ).toBe(true);
      await boundaries();
      await shot(`单行历史-${theme}-${width}x${height}`);
      const first = page.locator('.history-task').first();
      await first.getByRole('button', { name: '展开目标', exact: true }).click();
      await expect(page.locator('.history-target-line')).toHaveCount(3);
      expect(
        await page.locator('main').evaluate((main) => main.scrollWidth <= main.clientWidth),
      ).toBe(true);
      await first.getByRole('button', { name: /更多任务/ }).click();
      const menu = page.getByRole('menu');
      await expect(menu.getByRole('menuitem', { name: '复制 JAR 指纹' })).toBeVisible();
      const bounds = (await menu.boundingBox())!;
      expect(bounds.x).toBeGreaterThanOrEqual(0);
      expect(bounds.y + bounds.height).toBeLessThanOrEqual(height);
      await page.keyboard.press('Escape');
      await first.getByRole('button', { name: '收起目标', exact: true }).click();
      await first.focus();
      await page.keyboard.press('Enter');
      await expect(page.getByRole('heading', { name: '执行日志', exact: true })).toBeVisible();
      await page.getByRole('button', { name: '返回部署历史', exact: true }).click();
      await nav.getByRole('button', { name: '构建环境', exact: true }).click();
      const jdk = page.getByRole('table', { name: '本机 JDK 列表', exact: true });
      await expect(jdk.getByText('Java 21.0.8', { exact: true })).toHaveCount(5);
      await expect(page.locator('.jdk-table .compact-detail-row')).toHaveCount(0);
      const toolHeights = await jdk
        .locator('.compact-data-row')
        .evaluateAll((rows) => rows.map((row) => row.getBoundingClientRect().height));
      expect(toolHeights.every((height) => height >= 32 && height <= 56), toolHeights.join(', ')).toBe(true);
      await boundaries();
      await shot(`单行JDK-${theme}-${width}x${height}`);
      const jdkRow = jdk.getByRole('row', { name: 'JDK JDK 21-0', exact: true });
      await jdkRow.getByRole('button', { name: /更多 JDK 操作/ }).press('Enter');
      await expect(page.getByRole('menuitem', { name: '打开安装目录' })).toBeVisible();
      await page.getByRole('menuitem', { name: '检测版本' }).press('Enter');
      await expect(jdkRow.getByText('Java 21.0.8', { exact: true })).toBeVisible();
      await expect(jdk.locator('.compact-detail-row')).toHaveCount(0);
      const mavenTab = page.getByRole('tab', { name: 'Maven 管理', exact: true });
      await mavenTab.press('Enter');
      const maven = page.getByRole('table', { name: '本机 Maven 列表', exact: true });
      const mavenRow = maven.getByRole('row', { name: 'Maven Maven 3.9', exact: true });
      await expect(mavenRow).toBeVisible();
      await mavenRow.getByRole('button', { name: /更多 Maven 操作/ }).press('Enter');
      await page.getByRole('menuitem', { name: '检测版本' }).press('Enter');
      await expect(mavenRow.getByText('Maven 3.9.9', { exact: true })).toBeVisible();
      await expect(page.getByText('管理本机 JDK，查看各服务的构建工具检测结果。')).toHaveCount(0);
      expect(
        await page.locator('main').evaluate((main) => main.scrollWidth <= main.clientWidth),
      ).toBe(true);
      await boundaries();
      await shot(`单行Maven-${theme}-${width}x${height}`);
      await nav.getByRole('button', { name: '部署历史', exact: true }).click();
    }
  }
  await size(900, 600);
  await nav.getByRole('button', { name: '构建环境', exact: true }).click();
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1.25));
  await expect.poll(() => page.evaluate(() => window.devicePixelRatio)).toBeCloseTo(1.25);
  await page.getByRole('tab', { name: 'Maven 管理', exact: true }).press('Enter');
  await expect(page.getByRole('table', { name: '本机 Maven 列表' })).toBeVisible();
  await expect(page.getByLabel('检测使用的 JDK')).toHaveCount(0);
  const scanned = path.join(dir, 'maven-path', 'bin', 'mvn.cmd');
  await fs.mkdir(path.dirname(scanned), { recursive: true });
  await fs.copyFile(mvn, scanned);
  await app.evaluate(({ ipcMain }, file) => {
    ipcMain.removeHandler('deploy:detect-mavens');
    ipcMain.handle('deploy:detect-mavens', () => [{ name: '新增 PATH Maven', path: file }]);
  }, scanned);
  await page.getByRole('button', { name: '更多 Maven 管理操作' }).press('Enter');
  await page.getByRole('menuitem', { name: '检测 PATH 中的 Maven' }).press('Enter');
  const toast = page.locator('.toast');
  const scan = page.getByRole('dialog', { name: 'Maven 扫描结果' });
  await scan.getByRole('checkbox').check();
  await scan.getByRole('button', { name: '收录所选' }).click();
  await expect(toast.locator('.toast-title')).toHaveText('已添加 1 个 Maven');
  await expect(page.getByRole('tabpanel', { name: 'Maven 管理' }).getByText('PATH 检测完成')).toHaveCount(0);
  await expect(toast).toHaveCount(0, { timeout: 6000 });
  await boundaries();
});

test('进入设置通用页不扫描数据，数据页首次打开时只统计一次', async () => {
  const page = await app.firstWindow();
  await app.evaluate(({ ipcMain }, dataPath) => {
    const calls: Array<[string, unknown?]> = [];
    (globalThis as typeof globalThis & { dataSettingsCalls?: typeof calls }).dataSettingsCalls = calls;
    ipcMain.removeHandler('deploy:data-usage');
    ipcMain.handle('deploy:data-usage', () => {
      calls.push(['usage']);
      return {
        database: 2048, logs: 0, artifacts: 0, temporary: 0, backups: 0, other: 0,
        total: 2048, fileCount: 1, legacy: { pending: false, bytes: 0, successBytes: 0, warnings: [] },
      };
    });
    ipcMain.removeHandler('deploy:data-directory');
    ipcMain.handle('deploy:data-directory', (_event, includeUsage) => {
      calls.push(['directory', includeUsage]);
      return { path: dataPath, bytes: 0, files: 0 };
    });
  }, dir);
  const calls = () => app.evaluate(() =>
    (globalThis as typeof globalThis & { dataSettingsCalls?: Array<[string, unknown?]> }).dataSettingsCalls,
  );
  const settings = page.getByRole('button', { name: '设置', exact: true });
  const general = page.getByRole('tab', { name: '通用', exact: true });
  const data = page.getByRole('tab', { name: '数据与备份', exact: true });
  await settings.click();
  await expect(general).toHaveAttribute('aria-selected', 'true');
  expect(await calls()).toEqual([]);
  await data.click();
  await expect(page.locator('.storage-overview-total strong')).toHaveText('2.0 KB');
  expect(await calls()).toEqual([['usage'], ['directory', false]]);

  const location = page.getByRole('region', { name: '数据位置', exact: true });
  const maintenance = location.getByRole('group', { name: '检查与维护' });
  const checkDirectory = maintenance.getByRole('button', { name: '检查数据目录', exact: true });
  for (const [width, height, zoom] of [[1000, 650, 1], [900, 600, 1.25]]) {
    await size(width, height);
    await app.evaluate(({ BrowserWindow }, factor) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(factor), zoom);
    await expectViewport(page, Math.round(width / zoom), Math.round(height / zoom));
    await expect(checkDirectory).toBeEnabled();
    const spacing = await location.evaluate((section) => {
      const pathBox = section.querySelector('.directory-path')!.getBoundingClientRect();
      const [check, compact] = Array.from(section.querySelectorAll('.directory-maintenance button'),
        (button) => button.getBoundingClientRect());
      return {
        separation: check.top - pathBox.bottom,
        sameRow: Math.abs(check.top - compact.top) < 1,
        rightAligned: Math.abs(compact.right - pathBox.right) < 1,
        gap: compact.left - check.right,
      };
    });
    expect(spacing).toMatchObject({ sameRow: true, rightAligned: true });
    expect(spacing.separation).toBeGreaterThanOrEqual(12);
    expect(spacing.gap).toBeGreaterThanOrEqual(4);
    await boundaries();
  }
  await checkDirectory.click();
  await expect(maintenance.getByRole('status')).toContainText('数据库检查通过');
  await general.click();
  await data.click();
  await expect(page.locator('.storage-overview-total strong')).toHaveText('2.0 KB');
  expect(await calls()).toHaveLength(2);
  await general.click();
  await page.getByRole('button', { name: '返回应用', exact: true }).click();
  await settings.click();
  await expect(general).toHaveAttribute('aria-selected', 'true');
  expect(await calls()).toHaveLength(2);
});

test('设置外观支持两种主题、跟随系统和重新启动后的偏好恢复', async () => {
  test.setTimeout(120_000);
  const page = await app.firstWindow();
  const settings = page.getByRole('button', { name: '设置', exact: true });
  await settings.click();
  await page.getByRole('tab', { name: '通用', exact: true }).click();
  const themeOptions = page.getByRole('group', { name: '界面主题', exact: true });
  const colors: Record<string, string> = {};
  for (const theme of ['light', 'dark']) {
    await themeOptions.getByRole('button', { name: theme === 'light' ? '浅色' : '深色' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await expect.poll(async () => (await page.evaluate(() => window.deployCenter!.load())).database.settings.theme).toBe(theme);
    colors[theme] = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    for (const [width, height] of sizes) {
      await size(width, height);
      await expect(settings).toBeInViewport({ ratio: 1 });
      await expect(themeOptions).toBeInViewport({ ratio: 1 });
      await boundaries();
      await shot('外观-' + theme + '-' + width + 'x' + height);
    }
  }
  expect(colors.light).not.toBe(colors.dark);
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await settings.click();
  await page.getByRole('tab', { name: '通用', exact: true }).click();
  await themeOptions.getByRole('button', { name: '跟随系统' }).click();
  await expect.poll(() => page.evaluate(async () =>
    (await window.deployCenter!.load()).database.settings.theme)).toBe('system');
  try {
    for (const theme of ['light', 'dark'] as const) {
      // Electron 通过原生主题事件更新界面，页面媒体查询只用于浏览器预览。
      await app.evaluate(({ nativeTheme }, value) => { nativeTheme.themeSource = value; }, theme);
      await expect.poll(() => page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe(colors[theme]);
    }
  } finally {
    await app.evaluate(({ nativeTheme }) => { nativeTheme.themeSource = 'system'; });
  }
});

test('正式包包含独立更新助手，无效参数在就绪前被拒绝且不启动安装', async () => {
  test.skip(!process.env.DEPLOY_CENTER_TEST_EXE, '独立助手资源位置只在正式包验收');
  const resourceDir = await app.evaluate(() => process.resourcesPath);
  const helper = path.join(resourceDir, 'update-handoff.exe');
  expect(await fs.readFile(helper)).toEqual(await fs.readFile('dist-electron/update-helper.exe'));
  const { spawn } = await import('node:child_process');
  const result = await new Promise<{ code: number | null; output: string }>((resolve, reject) => {
    const child = spawn(helper, ['invalid'], {
      detached: true,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error('独立更新助手未正常退出'));
    }, 10000);
    child.stdout.on('data', (data) => {
      output += String(data);
    });
    child.stderr.on('data', () => {});
    child.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once('exit', (code) => {
      clearTimeout(timer);
      resolve({ code, output });
    });
  });
  expect(result.code).toBe(1);
  expect(result.output).not.toContain('UPDATE_READY');
});


test('文本复制写入原生剪贴板并可直接粘贴，失败不会下载；目标编辑文案一致', async () => {
  const page=await app.firstWindow();
  const value='YOTOO 中文复制夹具\n完整提交 123456789abcdef';
  await app.evaluate(async ({clipboard,ClipboardItem,BrowserWindow})=>{
    const backup=[];
    for(const item of await clipboard.read()){
      const data:Record<string,any>={};
      for(const type of item.types)data[type]=await item.getType(type);
      backup.push(new ClipboardItem(data));
    }
    (globalThis as any).__clipboardBackup=backup;
    (globalThis as any).__copyDownloads=0;
    BrowserWindow.getAllWindows()[0].webContents.session.on('will-download',()=>{(globalThis as any).__copyDownloads++;});
  });
  let owned=value;
  try {
    await page.evaluate(value=>window.deployCenter!.copyText(value),value);
    expect(await app.evaluate(({clipboard})=>clipboard.readText())).toBe(value);
    await page.evaluate(async()=>{
      for(const bad of [42,null,'bad\0text']){
        let rejected=false;try{await window.deployCenter!.copyText(bad as string);}catch{rejected=true;}
        if(!rejected)throw new Error('无效剪贴板参数未拒绝');
      }
    });
    await page.getByRole('button',{name:'复制Git 提交',exact:true}).first().click();
    owned='b'.repeat(40);
    await expect.poll(()=>app.evaluate(({clipboard})=>clipboard.readText())).toBe(owned);
    await expect(page.getByRole('status').filter({hasText:'已复制'})).toBeVisible();
    await page.getByRole('button',{name:'服务管理',exact:true}).click();
    const search=page.locator('.entity-toolbar').getByRole('textbox');
    await search.focus();await page.keyboard.press('Control+V');await expect(search).toHaveValue(owned);
    await page.getByRole('navigation').getByRole('button',{name:'部署目标',exact:true}).click();
    await expect(page.locator('.entity-list').getByRole('button',{name: /^编辑部署目标/})).toHaveCount(6);
    await expect(page.getByRole('button',{name:'编辑目标',exact:true})).toHaveCount(0);
    expect(await app.evaluate(()=>(globalThis as any).__copyDownloads)).toBe(0);
  }finally{
    await app.evaluate(async ({clipboard},owned)=>{
      const backup=(globalThis as any).__clipboardBackup;
      if(await clipboard.readText()===owned){if(backup.length)await clipboard.write(backup);else clipboard.clear();}
      delete (globalThis as any).__clipboardBackup;
    },owned);
  }
});
