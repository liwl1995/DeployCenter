import { desktopEnvironment } from './electron-env';
import { test, expect, _electron as electron, type ElectronApplication } from '@playwright/test';
import path from 'node:path';
import fs from 'node:fs/promises';
import ssh2 from 'ssh2';
import type { AddressInfo } from 'node:net';
import { Storage } from '../electron/storage';
import { emptyDatabase, newService } from '../src/defaults';
test.skip(process.platform !== 'win32', 'Windows 桌面及 .exe 验收仅在 Windows 运行');
let app: ElectronApplication, root: string, source: string, target: string;
async function launch() {
  const env = desktopEnvironment({
    DEPLOY_CENTER_DATA_DIR: source,
    DEPLOY_CENTER_TESTING: '1',
    DEPLOY_CENTER_SETTINGS_DIR: path.join(root, 'settings'),
  });
  return electron.launch({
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
}
test.beforeEach(async () => {
  const base = path.resolve('.test-data');
  await fs.mkdir(base, { recursive: true });
  root = await fs.mkdtemp(path.join(base, 'v120-ui-'));
  source = path.join(root, '原数据');
  target = path.join(root, '迁移 后');
  const db = emptyDatabase(),
    service = newService();
  service.id = 'storage-smoke';
  service.name = '空间管理验收';
  service.root = root;
  db.services = [service];
  db.lastService = service.id;
  const seed = new Storage(source, {
    encrypt: async () => {
      throw new Error('夹具不保存凭据');
    },
    decrypt: async () => {
      throw new Error('夹具不读取凭据');
    },
  });
  seed.saveConfig(db);
  seed.close();
  app = await launch();
  if (process.env.DEPLOY_CENTER_TEST_SCALE) {
    const page = await app.firstWindow();
    await page.waitForLoadState('domcontentloaded');
    expect(await page.evaluate(() => window.devicePixelRatio)).toBe(
      Number(process.env.DEPLOY_CENTER_TEST_SCALE),
    );
  }
  const page = await app.firstWindow();
  await page.getByRole('region', { name: '服务工作台', exact: true }).waitFor();
  await page.getByRole('button', { name: '设置', exact: true }).click();
  await page.getByRole('tab', { name: '数据与备份', exact: true }).click();
});
test.afterEach(async () => {
  await app?.close();
  if (root && root.startsWith(path.resolve('.test-data') + path.sep))
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
});
test('启动页固定选择、恢复上次页面并在菜单隐藏时回退', async () => {
  let page = await app.firstWindow();
  const preferences = () => page.evaluate(() => window.deployCenter!.desktopPreferences());
  const restart = async () => {
    await app.close();
    app = await launch();
    page = await app.firstWindow();
  };
  await page.getByRole('tab', { name: '通用', exact: true }).click();
  await page.getByRole('combobox', { name: '启动页' }).selectOption('schedules');
  await expect.poll(async () => (await preferences()).startupPage).toBe('schedules');
  await restart();
  await expect(page.getByRole('heading', { name: '发布计划', level: 1 })).toBeVisible({ timeout: 15000 });
  await page.getByRole('button', { name: '设置', exact: true }).click();
  await page.getByRole('combobox', { name: '启动页' }).selectOption('last');
  await expect.poll(async () => (await preferences()).startupPage).toBe('last');
  await page.getByRole('button', { name: '返回应用', exact: true }).click();
  await page.getByRole('button', { name: '服务器', exact: true }).click();
  await expect.poll(async () => (await preferences()).lastWorkspacePage).toBe('servers');
  await restart();
  await expect(page.getByRole('heading', { name: '服务器', level: 1 })).toBeVisible({ timeout: 15000 });
  await page.getByRole('button', { name: '发布计划', exact: true }).click();
  await expect.poll(async () => (await preferences()).lastWorkspacePage).toBe('schedules');
  await page.evaluate(() => window.deployCenter!.saveDesktopPreferences({ showReleaseSchedules: false }));
  await restart();
  await expect(page.getByRole('region', { name: '服务工作台', exact: true })).toBeVisible({ timeout: 15000 });
});

test('服务器页只列出已保存凭据，单项及全部清除跨重启生效', async () => {
  let page = await app.firstWindow();
  await page.evaluate(async () => {
    const api = window.deployCenter!;
    const { database } = await api.load();
    database.servers = ['cred-a', 'cred-b', 'cred-empty'].map((id, index) => ({
      id, name: ['验收密码', '验收私钥', '验收未保存'][index], host: '127.0.0.1', port: 2222 + index,
      user: 'fixture', auth: index === 1 ? 'key' : 'password', credentialMode: 'windows',
      alias: '', keyPath: '', note: '',
    }));
    await api.save(database);
    await api.saveCredential('cred-a', 'fixture-a');
    await api.saveCredential('cred-b', 'fixture-b');
  });
  await page.reload();
  await expect(page.getByRole('region', { name: '服务工作台', exact: true })).toBeVisible({ timeout: 15000 });
  await page.getByRole('button', { name: '服务器', exact: true }).click();
  await page.getByRole('button', { name: '管理凭据', exact: true }).click();
  let dialog = page.getByRole('dialog', { name: '管理已保存的凭据' });
  await expect(dialog.getByText('验收密码', { exact: true })).toBeVisible();
  await expect(dialog.getByText('验收未保存', { exact: true })).toHaveCount(0);
  await expect(dialog.getByText(/fixture-[ab]/)).toHaveCount(0);
  const sizeBefore = await dialog.boundingBox();
  await dialog.getByRole('button', { name: '清除 验收密码 的凭据' }).click();
  await expect(dialog.getByText(/清除「验收密码」/)).toBeVisible();
  expect(await dialog.boundingBox()).toEqual(sizeBefore);
  await dialog.getByRole('button', { name: '确认清除' }).click();
  await expect(dialog.getByText('验收密码', { exact: true })).toHaveCount(0);
  await expect(dialog.getByText('验收私钥', { exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: '全部清除' }).click();
  await dialog.getByRole('button', { name: '确认清除' }).click();
  await expect(dialog.getByText('暂无已保存的凭据。')).toBeVisible();
  await app.close();
  app = await launch();
  page = await app.firstWindow();
  await page.getByRole('button', { name: '服务器', exact: true }).click();
  await page.getByRole('button', { name: '管理凭据', exact: true }).click();
  dialog = page.getByRole('dialog', { name: '管理已保存的凭据' });
  await expect(dialog.getByText('暂无已保存的凭据。')).toBeVisible();
  expect(await page.evaluate(() => window.deployCenter!.savedCredentialIds())).toEqual([]);
});

test('保留规则分别应用并跨重启显示结果，最小窗口无横向溢出', async ({}, testInfo) => {
  let page = await app.firstWindow();
  await expect(page.getByRole('heading', { name: '存储占用与清理' })).toBeVisible();
  for (const [width, height] of [[900, 600], [1000, 650]]) {
    await app.evaluate(
      ({ BrowserWindow }, [width, height]) => BrowserWindow.getAllWindows()[0].setSize(width, height),
      [width, height],
    );
    await expect
      .poll(() =>
        page.evaluate(
          () => [document.documentElement, ...document.querySelectorAll('.retention-card')]
            .every((element) => element.scrollWidth <= element.clientWidth),
        ),
      )
      .toBe(true);
  }
  let cards = page.getByRole('region', { name: '保留规则', exact: true });
  const history = cards.locator('.retention-card').filter({ has: page.getByRole('heading', { name: '部署历史', exact: true }) });
  const artifact = cards.locator('.retention-card').filter({ has: page.getByRole('heading', { name: '产物快照（JAR）', exact: true }) });
  const sizeMode = artifact.getByRole('radio', { name: '总占用不超过' });
  await sizeMode.check();
  await expect(artifact.getByLabel('保留不同 JAR 的数量')).toBeVisible();
  await expect(artifact.getByLabel('产物占用上限（GB）')).toBeVisible();
  expect(await artifact.evaluate((card) => {
    const selected = card.querySelector('[data-selected="true"]')!;
    const label = selected.querySelector('label')!.getBoundingClientRect();
    const input = selected.querySelector('input[type=number]')!.getBoundingClientRect();
    return input.left >= label.right && input.top < label.bottom && input.bottom > label.top;
  })).toBe(true);
  await expect(artifact.getByText(/按当前设置无需清理/)).toBeVisible();
  await artifact.screenshot({ path: testInfo.outputPath('产物快照.png') });
  await artifact.getByRole('button', { name: '还原', exact: true }).click();
  await history.getByLabel('保留时间', { exact: true }).selectOption('custom');
  await history.getByLabel('自定义保留天数').fill('45');
  await history.getByRole('button', { name: '还原' }).click();
  await expect(history.getByLabel('自定义保留天数')).toHaveCount(0);
  await history.getByLabel('保留时间', { exact: true }).selectOption('30');
  const historyPreview = history.getByRole('button', { name: '预览并应用', exact: true });
  await historyPreview.click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(historyPreview).toBeFocused();
  await historyPreview.click();
  await dialog.getByRole('button', { name: '应用历史保留规则', exact: true }).click();
  await expect(history.getByText(/最近应用/)).toContainText('30 天');
  await expect(artifact.getByText(/最近应用/)).toHaveCount(0);
  await page.getByRole('radiogroup', { name: '产物保留方式' })
    .getByRole('radio', { name: '保留最近', exact: true }).check();
  await page.getByLabel('保留不同 JAR 的数量').fill('2');
  await expect(artifact.getByText(/按当前设置无需清理/)).toBeVisible();
  await artifact.getByRole('button', { name: '预览并应用', exact: true }).click();
  await expect(page.getByRole('dialog')).toContainText('将删除 0 个文件');
  await page.getByRole('button', { name: '确认应用', exact: true }).click();
  await expect
    .poll(
      async () =>
        (await page.evaluate(() => window.deployCenter!.load())).database.settings.artifactPolicy
          ?.maxCount,
    )
    .toBe(2);
  await expect(artifact.getByText(/最近应用/)).toContainText('最多 2 份');
  await app.close();
  app = await launch();
  page = await app.firstWindow();
  await page.getByRole('button', { name: '设置', exact: true }).click();
  await page.getByRole('tab', { name: '数据与备份', exact: true }).click();
  cards = page.getByRole('region', { name: '保留规则', exact: true });
  await expect(cards.getByText(/最近应用.*30 天/)).toBeVisible();
  await expect(cards.getByText(/最近应用.*最多 2 份/)).toBeVisible();
});
test('存储清理只预览并移除已完成的升级备份', async () => {
  const page = await app.firstWindow();
  const readUsage = () => page.evaluate(() => window.deployCenter!.dataUsage());
  const original = await readUsage();
  const backup = path.join(source, 'installer-backups');
  const completed = path.join(backup, 'completed-123');
  const retained = path.join(backup, '456');
  for (const directory of [completed, retained]) {
    await fs.mkdir(directory, { recursive: true });
    await fs.writeFile(path.join(directory, 'test.exe'), Buffer.alloc(1024));
  }
  const archive = await fs.readFile(path.resolve('node_modules/electron/dist/resources/default_app.asar'));
  const archiveFile = path.join(completed, 'app.asar');
  await fs.writeFile(archiveFile, archive);
  expect(await readUsage()).toMatchObject({ measuredAt: original.measuredAt, total: original.total });
  await page.getByRole('button', { name: '刷新', exact: true }).click();
  await expect.poll(async () => (await readUsage()).installerBackups).toBe(2048 + archive.length);
  await expect(page.getByText('数据目录总占用')).toBeVisible();
  await expect(page.getByText('旧版安装包构建文件', { exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: '清理', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('button', { name: '预览清理' })).toBeDisabled();
  await dialog.getByRole('radio', { name: /已完成升级的备份/ }).check();
  await dialog.getByRole('button', { name: '预览清理' }).click();
  await expect(dialog).toContainText('将删除 2 个文件');
  await expect(fs.stat(completed)).resolves.toBeDefined();
  await dialog.getByRole('button', { name: '确认清理', exact: true }).click();
  await expect(page.getByText(/已清理 2 个文件/)).toBeVisible();
  await page.getByText('占用明细', { exact: true }).click();
  await expect(page.getByText('升级安装备份', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '清理', exact: true }).click();
  await expect(dialog.getByText('暂无可清理项目')).toBeVisible();
  await expect(fs.stat(completed)).rejects.toMatchObject({ code: 'ENOENT' });
  await expect(fs.stat(archiveFile)).rejects.toMatchObject({ code: 'ENOENT' });
  await expect(fs.stat(retained)).resolves.toBeDefined();
});
test('1.2.0 从设置迁移全部数据，重启激活且默认保留旧目录', async () => {
  let page = await app.firstWindow();
  const archiveRelative = path.join('installer-backups', 'retained', 'app.asar');
  const archive = await fs.readFile(path.resolve('node_modules/electron/dist/resources/default_app.asar'));
  await fs.mkdir(path.dirname(path.join(source, archiveRelative)), { recursive: true });
  await fs.writeFile(path.join(source, archiveRelative), archive);
  const dark = Number(process.env.DEPLOY_CENTER_TEST_SCALE || 1) > 1;
  await page.getByRole('tab', { name: '通用', exact: true }).click();
  await page.getByRole('group', { name: '界面主题' }).getByRole('button', { name: dark ? '深色' : '浅色' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', dark ? 'dark' : 'light');
  await page.getByRole('tab', { name: '数据与备份', exact: true }).click();
  const directoryField = page.locator('.directory-path');
  await expect(directoryField.getByRole('textbox', { name: '当前目录' })).toHaveValue(source);
  expect(await directoryField.evaluate((field) => {
    const frame = field.getBoundingClientRect();
    const button = field.querySelector('button')!.getBoundingClientRect();
    return button.left > frame.left && button.right < frame.right &&
      Math.abs(button.top + button.height / 2 - frame.top - frame.height / 2) < 1;
  })).toBe(true);
  await page.getByRole('button', { name: '更换数据目录' }).click();
  const steps = page.getByRole('list', { name: '更换数据目录步骤' });
  await expect(steps).toBeVisible();
  const markerOffsets = await steps.locator('li > span').evaluateAll((markers) => markers.map((marker) => {
    const range = document.createRange();
    range.selectNodeContents(marker);
    const circle = marker.getBoundingClientRect();
    const number = range.getBoundingClientRect();
    return Math.max(Math.abs(number.x + number.width / 2 - circle.x - circle.width / 2),
      Math.abs(number.y + number.height / 2 - circle.y - circle.height / 2));
  }));
  expect(markerOffsets).toHaveLength(4);
  expect(Math.max(...markerOffsets)).toBeLessThan(2);
  await page.getByRole('dialog').getByRole('button', { name: '下一步', exact: true }).click();
  await page.getByLabel('选择上级目录', { exact: true }).fill(target);
  await expect(page.getByTestId('migration-final-path')).toHaveText(
    path.join(target, 'DeployCenter'),
  );
  await page.getByRole('button', { name: '检查目录' }).click();
  await expect(page.getByText('目录检查通过', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '开始迁移', exact: true }).click();
  await expect(page.getByRole('dialog').getByRole('button', { name: '重启并复核' })).toBeVisible();
  await app.close();
  app = await launch();
  page = await app.firstWindow();
  await expect(page.getByRole('region', { name: '服务工作台', exact: true })).toBeVisible({ timeout: 15000 });
  await expect(page.locator('html')).toHaveAttribute('data-theme', dark ? 'dark' : 'light');
  await expect
    .poll(async () => (await page.evaluate(() => window.deployCenter!.load())).dataDir)
    .toBe(path.join(target, 'DeployCenter'));
  const runtime = await app.evaluate(({ app }) =>
    Object.fromEntries(
      ['userData', 'sessionData', 'temp', 'crashDumps', 'logs'].map((name) => [
        name,
        app.getPath(name as 'userData'),
      ]),
    ),
  );
  for (const value of Object.values(runtime))
    expect(value.startsWith(path.join(target, 'DeployCenter') + path.sep)).toBe(true);
  expect((await page.evaluate(() => window.deployCenter!.load())).database.services[0].name).toBe(
    '空间管理验收',
  );
  expect((await fs.stat(path.join(source, 'deploy-center.sqlite'))).isFile()).toBe(true);
  expect(await fs.readFile(path.join(target, 'DeployCenter', archiveRelative))).toEqual(archive);
  await page.getByRole('button', { name: '设置', exact: true }).click();
  await page.getByRole('tab', { name: '数据与备份', exact: true }).click();
  await expect(page.getByText('原数据副本仍保留', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '保留旧目录（默认）' })).toBeVisible();
  await page.getByRole('button', { name: '保留旧目录（默认）' }).click();
  await expect
    .poll(
      async () =>
        (await page.evaluate(() => window.deployCenter!.load())).dataLocation?.previousKept,
    )
    .toBe(true);
  const retained = path.join(source, 'Control', 'operator-note.txt');
  await fs.mkdir(path.dirname(retained), { recursive: true });
  await fs.writeFile(retained, '迁移后新增的操作备注');
  const openCleanup = page.getByRole('button', { name: '查看清理范围' });
  await expect(openCleanup).toBeEnabled();
  await openCleanup.press('Enter');
  const cleanup = page.getByRole('dialog', { name: '确认删除旧数据副本' });
  const confirm = cleanup.getByRole('button', { name: '删除已核对的旧副本' });
  await expect(confirm).toBeDisabled();
  await expect(cleanup).toContainText('其余文件会留在原目录');
  await cleanup.getByRole('textbox', { name: '输入完整旧目录路径确认' }).fill(source);
  await expect(confirm).toBeEnabled();
  await confirm.press('Enter');
  await expect(page.getByText('已清理迁移清单中的文件。未核对内容保留在：' + source)).toBeVisible();
  await expect(page.getByRole('textbox', { name: '当前目录' })).toBeFocused();
  expect(await fs.readFile(retained, 'utf8')).toBe('迁移后新增的操作备注');
  await expect(fs.access(path.join(source, 'deploy-center.sqlite'))).rejects.toMatchObject({ code: 'ENOENT' });
  await expect(fs.access(path.join(source, archiveRelative))).rejects.toMatchObject({ code: 'ENOENT' });
  expect((await page.evaluate(() => window.deployCenter!.load())).dataDir).toBe(path.join(target, 'DeployCenter'));
});
test('切换已有数据在重启时拒绝变化的目标', async () => {
  const writeTarget = (name: string) => {
    const fixture = new Storage(target, {
      encrypt: async () => { throw new Error('夹具不保存凭据'); },
      decrypt: async () => { throw new Error('夹具不读取凭据'); },
    });
    try {
      const db = emptyDatabase();
      db.services = [{ ...newService(), name }];
      fixture.saveConfig(db);
    } finally {
      fixture.close();
    }
  };
  writeTarget('已有服务');
  let page = await app.firstWindow();
  await page.getByRole('button', { name: '更换数据目录' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('radio', { name: /使用已有数据目录/ }).check();
  await dialog.getByRole('button', { name: '下一步' }).click();
  await dialog.getByRole('textbox', { name: '选择已有数据目录' }).fill(target);
  await dialog.getByRole('button', { name: '检查目录' }).click();
  await expect(dialog.getByText('已识别数据目录，数据库检查通过')).toBeVisible();
  await dialog.getByRole('button', { name: '下一步' }).click();
  await expect(dialog.getByRole('table')).toBeVisible();
  await dialog.getByRole('button', { name: '确认切换' }).click();
  await expect(dialog.getByText('已确认切换，等待重启')).toBeVisible();
  await dialog.getByRole('button', { name: '稍后重启' }).click();
  expect(await page.evaluate(() => window.deployCenter!.directoryInfo(false)))
    .toMatchObject({ path: source, pendingSwitch: target });
  await app.close();
  writeTarget('重启前变更的服务');
  app = await launch();
  page = await app.firstWindow();
  await expect(page.getByText('数据目录切换失败', { exact: true })).toBeVisible();
  const loaded = await page.evaluate(() => window.deployCenter!.load());
  expect(loaded.dataDir).toBe(source);
  expect(loaded.database.services.map((service) => service.name)).toEqual(['空间管理验收']);
});
test('迁移后实际解密Windows保存凭据并认证回环SSH；导出不含凭据', async () => {
  const { private: key } = ssh2.utils.generateKeyPairSync('ed25519'),
    secret = 'dpapi-migration-fixture-only';
  let authenticated = false;
  const ssh = new ssh2.Server({ hostKeys: [key] }, (client) => {
    client.on('error', () => {});
    client.on('authentication', (ctx) => {
      if (ctx.method === 'password' && ctx.password === secret) {
        authenticated = true;
        ctx.accept();
      } else ctx.reject();
    });
    client.on('ready', () =>
      client.on('session', (accept) => {
        const session = accept();
        session.on('exec', (accept) => {
          const channel = accept();
          channel.on('error', () => {});
          channel.on('data', () => {});
          channel.on('end', () => {
            channel.write('本机隔离 SSH 连接成功\n');
            channel.exit(0);
            channel.end();
          });
        });
      }),
    );
  });
  await new Promise<void>((resolve) => ssh.listen(0, '127.0.0.1', resolve));
  try {
    let page = await app.firstWindow();
    const startup = await page.evaluate(() => window.deployCenter!.load());
    expect(startup.encryptionAvailable).toBe(true);
    // 使用真实表单写入，等待其防抖保存；不在界面背后改库而与旧自动保存竞争。
    await page.getByRole('button', { name: '返回应用', exact: true }).click();
    await page
      .getByRole('navigation', { name: '主导航' })
      .getByRole('button', { name: '服务器', exact: true })
      .click();
    await page.getByRole('button', { name: '添加服务器', exact: true }).click();
    const form = page.getByRole('dialog', { name: '服务器配置' });
    await form.getByLabel('服务器名称', { exact: true }).fill('仅回环认证夹具');
    await form.getByLabel('认证方式', { exact: true }).selectOption('password');
    await form.getByLabel('IP 地址或域名', { exact: true }).fill('127.0.0.1');
    await form
      .getByLabel('SSH 端口', { exact: true })
      .fill(String((ssh.address() as AddressInfo).port));
    await form.getByLabel('登录用户名', { exact: true }).fill('fixture');
    await form.getByLabel('凭据保存方式', { exact: true }).selectOption('windows');
    await form.getByRole('button', { name: '保存配置', exact: true }).click();
    await expect
      .poll(async () =>
        (await page.evaluate(() => window.deployCenter!.load())).database.servers.some(
          (s) => s.name === '仅回环认证夹具',
        ),
      )
      .toBe(true);
    const serverId = (await page.evaluate(() => window.deployCenter!.load())).database.servers.find(
      (s) => s.name === '仅回环认证夹具',
    )!.id;
    await page.evaluate(({ id, secret }) => window.deployCenter!.saveCredential(id, secret), {
      id: serverId,
      secret,
    });
    expect((await page.evaluate(() => window.deployCenter!.load())).savedCredentials).toContain(
      serverId,
    );
    const result = await page.evaluate(
      (path) => window.deployCenter!.migrateDirectory(path),
      target,
    );
    expect(result.state).toBe('pending');
    await app.close();
    app = await launch();
    page = await app.firstWindow();
    await page.getByRole('region', { name: '服务工作台', exact: true }).waitFor();
    const connection = page.evaluate((id) => window.deployCenter!.testConnection(id), serverId);
    await page.getByRole('button', { name: '信任并继续', exact: true }).click();
    expect(await connection).toContain('SSH 连接成功');
    expect(authenticated).toBe(true);
    const output = path.join(root, '配置导出.json');
    await app.evaluate(({ dialog }, file) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: file });
    }, output);
    expect(await page.evaluate(() => window.deployCenter!.exportConfig())).toBe(true);
    const raw = await fs.readFile(output, 'utf8');
    expect(raw).not.toContain(secret);
    expect(JSON.parse(raw).dataStorageNote).toContain('不能替代数据目录备份');
    expect(
      (await fs.readFile(path.join(target, 'DeployCenter', 'deploy-center.sqlite'))).includes(
        Buffer.from(secret),
      ),
    ).toBe(false);
  } finally {
    await new Promise<void>((resolve) => ssh.close(() => resolve()));
  }
});
