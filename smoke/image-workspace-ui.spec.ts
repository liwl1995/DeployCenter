import { desktopEnvironment } from './electron-env';
import { test, expect, _electron as electron } from '@playwright/test';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { imageMavenStep, type ImageJob } from '../src/images';
import { expectViewport } from './window-size';

test.skip(process.platform !== 'win32', '桌面控制与 Windows 安装版验收仅在 Windows 运行');

test('镜像紧凑列表、返回位置、输入控件与固定操作栏', async ({}, info) => {
  test.setTimeout(90_000);
  const base = path.resolve('.test-data');
  await mkdir(base, { recursive: true });
  const dir = await mkdtemp(path.join(base, 'image-ui-'));
  const env = desktopEnvironment({ DEPLOY_CENTER_DATA_DIR: dir, DEPLOY_CENTER_TESTING: '1' });
  const app = await electron.launch({
    executablePath:
      process.env.DEPLOY_CENTER_TEST_EXE || path.resolve('node_modules/electron/dist/electron.exe'),
    args: process.env.DEPLOY_CENTER_TEST_EXE ? [] : [path.resolve('.')],
    env,
  });
  try {
    const page = await app.firstWindow();
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const openImageTools = async () => {
      await page.locator('.service-sidebar').getByRole('button', { name: '容器管理', exact: true }).click();
      const entry = page.getByRole('tab', { name: '镜像工具', exact: true });
      if (await entry.isVisible()) await entry.click();
    };
    await button('服务管理').click();
    await button('添加服务').click();
    await page.getByLabel('服务名称', { exact: true }).fill('镜像界面验收服务');
    await page.getByLabel('服务标识', { exact: true }).fill('image-fixture');
    await page.getByLabel('项目根目录', { exact: true }).fill(dir);
    await page.getByLabel('产物目录', { exact: true }).fill('target');
    await page.getByLabel('本地 JAR 文件名', { exact: true }).fill('fixture.jar');
    await button('保存配置').click();
    await button('服务器').click();
    await button('添加服务器').click();
    await page.getByLabel('服务器名称', { exact: true }).fill('界面验收服务器');
    await page.getByLabel('认证方式', { exact: true }).selectOption('password');
    await page.getByLabel('IP 地址或域名', { exact: true }).fill('127.0.0.1');
    await page.getByLabel('登录用户名', { exact: true }).fill('fixture');
    await button('保存配置').click();
    await button('镜像界面验收服务').click();
    await page.getByRole('banner').getByRole('button', { name: '添加部署目标' }).click();
    const targetTabs = page.getByRole('tablist', { name: '部署目标配置' });
    await targetTabs.getByRole('tab', { name: '基本信息' }).focus();
    await page.keyboard.press('ArrowRight');
    await expect(targetTabs.getByRole('tab', { name: '运行方式' })).toBeDisabled();
    await expect(targetTabs.getByRole('tab', { name: '基本信息' })).toBeFocused();
    await expect(targetTabs.locator('[tabindex="0"]')).toHaveCount(1);
    await expect(page.getByRole('tabpanel', { name: '基本信息' })).toBeVisible();
    await page.keyboard.press('Escape');

    await app.evaluate(({ ipcMain }) => {
      let attempts = 0;
      ipcMain.removeHandler('deploy:image-distributions');
      ipcMain.handle('deploy:image-distributions', () => {
        if (++attempts === 1) throw new Error('模拟 WSL 读取失败');
        return ['Ubuntu-24.04'];
      });
      ipcMain.removeHandler('deploy:image-list');
      ipcMain.handle('deploy:image-list', () => {
        throw new Error('测试镜像读取失败');
      });
      ipcMain.removeHandler('deploy:image-logs');
      ipcMain.handle('deploy:image-logs', () => [
        { offset: 0, text: '镜像日志测试\n', time: Date.now(), step: '上传镜像包' },
      ]);
      ipcMain.removeHandler('deploy:choose');
      ipcMain.handle('deploy:choose', (_event, kind) => ({
        'image-archive': 'C:\\fixtures\\image.tar',
        dockerfile: 'C:\\fixtures\\Dockerfile',
        directory: 'C:\\fixtures',
      } as Record<string, string>)[kind] || '');
    });
    await openImageTools();
    const tabs = page.getByRole('tablist', { name: '镜像工具' });
    const tab = (name: string) => tabs.getByRole('tab', { name, exact: true });
    await expect(page.getByText('模拟 WSL 读取失败')).toBeVisible();
    await button('重新查找发行版').press('Enter');
    await expect(page.getByLabel('WSL 发行版', { exact: true })).toHaveValue('Ubuntu-24.04');
    await expect(page.getByRole('textbox', { name: 'Dockerfile' })).toHaveAttribute('readonly', '');
    await expect(page.getByRole('textbox', { name: '构建目录' })).toHaveAttribute('readonly', '');
    await expect(button('选择本地 JAR')).toBeVisible();
    await expect(page.getByText('尚未选择 JAR', { exact: true })).toBeVisible();
    for (const label of ['Dockerfile', '构建目录', '镜像名', '版本标签'])
      await expect(page.getByRole('textbox', { name: label, exact: true })).toHaveValue('');
    await expect(button('构建并导出')).toBeDisabled();
    const imageName = page.getByRole('textbox', { name: '镜像名', exact: true });
    const discard = page.getByRole('dialog', { name: '放弃本次修改？' });
    await imageName.fill('draft-image');
    await tab('镜像包').click();
    await expect(discard).toHaveCount(0);
    await tab('导入到服务器').click();
    await expect(discard).toHaveCount(0);
    await tab('构建镜像包').click();
    await expect(imageName).toHaveValue('draft-image');
    const backToDocker = page.locator('.image-tool-header').getByRole('button', { name: '容器管理', exact: true });
    await backToDocker.click();
    await discard.getByRole('button', { name: '继续编辑' }).click();
    await expect(imageName).toHaveValue('draft-image');
    await backToDocker.click();
    await discard.getByRole('button', { name: '放弃修改' }).click();
    await page.getByRole('tab', { name: '镜像工具', exact: true }).click();
    await expect(imageName).toHaveValue('');
    await imageName.fill('sidebar-draft');
    await page.locator('.service-sidebar').getByRole('button', { name: '服务器', exact: true }).click();
    await discard.getByRole('button', { name: '继续编辑' }).click();
    await expect(imageName).toHaveValue('sidebar-draft');
    await imageName.clear();
    const footer = page.getByRole('group', { name: '镜像构建操作' });
    const view = page.locator('.image-content:visible').first();
    for (const [width, height] of [
      [900, 600],
      [1000, 620],
      [1280, 800],
    ]) {
      await app.evaluate(
        ({ BrowserWindow }, size) =>
          BrowserWindow.getAllWindows()[0].setContentSize(size[0], size[1]),
        [width, height],
      );
      await expectViewport(page, width, height);
      await expect(page.locator('.service-sidebar')).toHaveAttribute('data-collapsed', width === 900 ? 'true' : 'false');
      const footerBefore = (await footer.boundingBox())!;
      await view.evaluate((el) => {
        el.scrollTop = el.scrollHeight;
      });
      expect(await footer.boundingBox()).toEqual(footerBefore);
      expect(footerBefore.y + footerBefore.height).toBeGreaterThan(height - 4);
      expect(await view.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      expect(
        (await page.getByLabel('WSL 发行版', { exact: true }).boundingBox())!.width,
      ).toBeLessThan((await view.boundingBox())!.width * 0.6);
    }
    await view.evaluate((el) => { el.scrollTop = 0; });
    const buildContext = page.locator('.image-build-context');
    const wslLayout = await buildContext.boundingBox();
    await expect(page.getByLabel('服务', { exact: true })).toHaveCSS('width', '176px');
    await button('Windows Docker').click();
    await expect(page.getByLabel('WSL 发行版', { exact: true })).toBeHidden();
    expect(await buildContext.boundingBox()).toEqual(wslLayout);
    await button('WSL').click();
    await expect(page.getByLabel('WSL 发行版', { exact: true })).toBeVisible();
    expect(await buildContext.boundingBox()).toEqual(wslLayout);
    await tab('导入到服务器').click();
    await expect(button('选择镜像包')).toBeVisible();
    await button('选择镜像包').click();
    await expect(page.getByRole('textbox', { name: '镜像包' })).toHaveAttribute('readonly', '');
    await expect(page.getByRole('textbox', { name: '镜像包' })).toHaveValue('C:\\fixtures\\image.tar');
    const importFooter = page.getByRole('group', { name: '镜像导入操作' });
    for (const name of ['镜像包信息', '导入前检查', '导入镜像'])
      await expect(importFooter.getByRole('button', { name, exact: true })).toBeVisible();
    await tab('镜像包').click();
    await expect(page.getByText('测试镜像读取失败')).toBeVisible();
    await expect(page.getByText('正在读取镜像任务…')).toHaveCount(0);

    const start = Date.now();
    const id = (n: number) => '2d74fc8e-92de-47ec-be1a-' + String(n).padStart(12, '0');
    const jobs: ImageJob[] = Array.from({ length: 32 }, (_, index) => ({
      id: id(index),
      name: '完成记录 ' + index,
      kind: 'build',
      status: 'failed',
      started: start - 2000 - index * 6000,
      finished: start - index * 6000,
      stages: [],
    }));
    jobs.unshift({
      id: id(99),
      name: '正在导入夹具',
      kind: 'import',
      status: 'running',
      started: start,
      stages: [
        { name: '检查', status: 'success' },
        { name: '上传镜像包', status: 'running', started: start },
      ],
      upload: { bytes: 2, size: 4, speed: 1 },
    });
    await app.evaluate(({ ipcMain }, value) => {
      ipcMain.removeHandler('deploy:image-list');
      ipcMain.handle('deploy:image-list', () => ({ directory: 'data/images', jobs: value }));
    }, jobs);
    await button('重新读取').click();
    const table = page.getByRole('table', { name: '镜像包列表' });
    const filter = page.getByRole('group', { name: '镜像任务状态筛选' });
    await expect(filter.getByRole('button', { name: '执行中' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(table.getByRole('columnheader').first()).toHaveText('状态');
    await expect(table.locator('tr[data-image-job]')).toHaveCount(1);
    await table.getByRole('row', { name: /正在导入夹具/ }).press('Enter');
    await page.getByLabel('日志级别').selectOption('error');
    await expect(page.getByRole('progressbar', { name: '文件上传进度' })).toHaveAttribute(
      'aria-valuenow',
      '50',
    );
    await button('镜像工具').click();
    await filter.getByRole('button', { name: '已结束' }).click();
    const jobSearch = page.getByRole('searchbox', { name: '搜索镜像任务' });
    await jobSearch.fill('记录 29');
    await expect(table.locator('tr[data-image-job]')).toHaveCount(1);
    await expect(table.getByRole('row', { name: '查看镜像任务：完成记录 29' })).toBeVisible();
    await jobSearch.fill('不存在的任务');
    await expect(page.getByText('没有匹配的镜像任务')).toBeVisible();
    await jobSearch.clear();
    await expect(table.locator('tr[data-image-job]')).toHaveCount(32);
    const row = table.getByRole('row', { name: '查看镜像任务：完成记录 29' });
    await row.scrollIntoViewIfNeeded();
    const scroll = await view.evaluate((el) => el.scrollTop);
    expect(scroll).toBeGreaterThan(0);
    await row.click();
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].setContentSize(900, 600),
    );
    await expectViewport(page, 900, 600);
    await expect(
      page.locator('.image-workspace > header').getByText('构建失败', { exact: true }),
    ).toBeVisible();
    await expect(page.locator('.image-workspace .task-duration')).toBeHidden();
    await button('镜像工具').click();
    await expect(row).toBeFocused();
    expect(await view.evaluate((el) => el.scrollTop)).toBe(scroll);
    await page.screenshot({ path: info.outputPath('镜像包表格.png') });

    const build: ImageJob = {
      ...jobs[1],
      status: 'success',
      archive: {
        name: '验收镜像.tar',
        path: path.join(dir, '验收镜像.tar'),
        size: 4,
        hash: 'a'.repeat(64),
        reference: 'fixture:latest',
        platform: 'linux/amd64',
        imageId: 'sha256:' + 'b'.repeat(64),
      },
    };
    await app.evaluate(({ BrowserWindow, ipcMain }, { build, running }) => {
      let job: ImageJob | undefined;
      let checks = 0;
      let starts = 0;
      let cancelRequests = 0;
      const handle = (channel: string, listener: Parameters<typeof ipcMain.handle>[1]) => {
        ipcMain.removeHandler(channel);
        ipcMain.handle(channel, listener);
      };
      handle('deploy:image-list', () => ({ directory: 'data/images', jobs: job ? [job, build] : [build] }));
      handle('deploy:image-check-import', () => ({
        token: 'test-confirmation-' + (checks + 1),
        archive: build.archive,
        server: '界面验收服务器',
        remoteDirectory: '/fixture/.deploy-center/image-imports',
        uploadFile: '/fixture/.deploy-center/image-imports/task/image.tar',
        free: 4_000_000,
        alreadyPresent: ++checks === 1,
      }));
      handle('deploy:image-start-import', (_event, token) => {
        if (token !== 'test-confirmation-' + checks) throw new Error('应提交本次检查的凭据');
        if (++starts === 1) throw new Error('检查已过期，请重新执行导入前检查');
        return (job = running);
      });
      handle('deploy:image-cancel-upload', (_event, id) => {
        if (!job || job.id !== id) throw new Error('任务编号不匹配');
        if (++cancelRequests === 1) throw new Error('验收取消失败提示');
        job = { ...job, status: 'cancelled', finished: Date.now() };
        BrowserWindow.getAllWindows()[0].webContents.send('deploy:event', { kind: 'image-job', job });
      });
    }, { build, running: jobs[0] });
    await button('服务管理').click();
    await openImageTools();
    await expect(button('构建并导出')).toBeVisible();
    await tab('镜像包').click();
    await filter.getByRole('button', { name: '已结束' }).click();
    await button('导入到服务器').click();
    await button('导入镜像').click();
    const confirm = page.getByRole('dialog', { name: '确认导入镜像' });
    await expect(confirm.getByText('服务器已有相同镜像，本次仅核验。')).toBeVisible();
    await expect(confirm.getByText('上传路径', { exact: true })).toHaveCount(0);
    await expect(button('确认核验')).toBeEnabled();
    await button('返回').click();
    await tab('镜像包').click();
    await button('导入到服务器').click();
    await button('导入镜像').click();
    await expect(confirm.getByText('上传路径', { exact: true })).toBeVisible();
    await expect(confirm.getByText(/上传阶段可取消/)).toBeVisible();
    await button('确认导入').click();
    await expect(confirm.getByRole('alert')).toContainText('检查已过期');
    await expect(button('确认导入')).toBeDisabled();
    await confirm.getByRole('button', { name: '重新检查服务器' }).click();
    await expect(button('确认导入')).toBeEnabled();
    await button('确认导入').click();
    const progress = page.getByRole('dialog', { name: '导入镜像' });
    await expect(progress.getByRole('button', { name: '取消上传' })).toBeEnabled();
    await page.keyboard.press('Escape');
    await expect(progress).toBeHidden();

    const quickOpen = button('查看导入任务');
    await expect(quickOpen).toBeVisible();
    await tab('镜像包').click();
    await filter.getByRole('button', { name: '执行中' }).click();
    const cancelInList = table.getByRole('button', { name: '取消上传' });
    await cancelInList.press('Enter');
    await expect(page.getByRole('alert')).toHaveText('验收取消失败提示');

    for (const [label, theme] of [['浅色', 'light'], ['深色', 'dark']]) {
      await button('设置').click();
      await page.getByRole('group', { name: '界面主题' }).getByRole('button', { name: label }).click();
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      await button('返回应用').click();
      await openImageTools();
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1.5));
      await expectViewport(page, 600, 400);
      await quickOpen.press('Enter');
      await expect(button('镜像工具')).toBeFocused();
      await expect(button('取消上传')).toBeInViewport({ ratio: 1 });
      if (theme === 'light') {
        await button('镜像工具').press('Enter');
        await expect(table.getByRole('row', { name: /正在导入夹具/ })).toBeFocused();
      }
    }
    const taskEntry = button('任务记录');
    await expect(taskEntry).toHaveAccessibleDescription('有任务执行中');
    await taskEntry.press('Enter');
    const history = page.getByRole('dialog', { name: '任务记录', exact: true });
    await history.getByRole('combobox', { name: '类型' }).selectOption('import');
    await history.getByRole('button', { name: '查看详情' }).press('Enter');
    await expect(history).toBeHidden();
    await expect(tabs).toHaveCount(0);
    const importDetail = page.locator('.image-workspace');
    await expect(importDetail.getByRole('progressbar', { name: '文件上传进度' })).toHaveAttribute('aria-valuenow', '50');
    await expect(importDetail.getByRole('button', { name: '取消上传' })).toBeInViewport({ ratio: 1 });
    await importDetail.getByRole('button', { name: '取消上传' }).press('Enter');
    await expect(importDetail.getByRole('status').filter({ hasText: '已取消' })).toBeVisible();
    await importDetail.getByRole('button', { name: '返回任务记录', exact: true }).click();
    await expect(history.getByRole('combobox', { name: '类型' })).toHaveValue('import');
    await expect(history.getByRole('button', { name: '查看详情' })).toBeFocused();
    await history.getByRole('button', { name: '关闭', exact: true }).click();
    await expect(page.getByText('已取消', { exact: true })).toBeVisible();
    await expect(button('取消上传')).toHaveCount(0);
    await app.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0];
      window.webContents.setZoomFactor(1);
      window.setContentSize(1000, 650);
    });
    await expectViewport(page, 1000, 650);
    await app.evaluate(({ BrowserWindow, ipcMain }, { fixture, mavenStep }) => {
      const now = Date.now();
      const stages: ImageJob['stages'] = [
        { name: '构建与校验 JAR', status: 'success', started: now - 6000, finished: now - 2000, steps: [
          { key: mavenStep, label: 'Maven 打包', status: 'success', startedAt: now - 6000, endedAt: now - 2000 },
        ] },
        { name: '构建镜像', status: 'failed', started: now - 2000, finished: now, steps: [
          { key: 'image-build', label: '构建本地镜像', status: 'failed', startedAt: now - 2000, endedAt: now },
        ] },
        { name: '导出与校验', status: 'pending' },
      ];
      ipcMain.removeHandler('deploy:image-logs');
      ipcMain.handle('deploy:image-logs', () => {
        let offset = 0;
        return [
          { text: "& 'mvn.cmd' 'clean' '-Dmessage=hello world'\n", command: 'fixture-maven-replay',
            kind: 'command', source: 'local', stepKey: mavenStep, step: stages[0].name },
          { text: '[INFO] BUILD SUCCESS\n', kind: 'output', stepKey: mavenStep, step: stages[0].name },
          { text: 'docker build --progress=plain .\n', kind: 'command', source: 'local', stepKey: 'image-build', step: stages[1].name },
          { text: 'failed to solve: Dockerfile missing\n', kind: 'output', stepKey: 'image-build', step: stages[1].name },
          { text: '[ERROR] 模拟构建失败\n', stepKey: 'image-build', step: stages[1].name },
        ].map((line) => {
          const chunk = { ...line, offset, time: now };
          offset += Buffer.byteLength(line.text);
          return chunk;
        });
      });
      ipcMain.removeHandler('deploy:copy-text');
      ipcMain.handle('deploy:copy-text', (_event, value: string) => {
        Reflect.set(globalThis, 'copiedImageCommand', value);
      });
      ipcMain.removeHandler('deploy:image-start-build');
      ipcMain.handle('deploy:image-start-build', () => {
        const running: ImageJob = {
          ...fixture, name: '快速失败构建', status: 'running', started: now - 6000, finished: undefined, stages,
        };
        const failed: ImageJob = { ...running, status: 'failed', finished: now, message: '模拟构建失败' };
        BrowserWindow.getAllWindows()[0].webContents.send('deploy:event', { kind: 'image-job', job: failed });
        return running;
      });
    }, { fixture: jobs[1], mavenStep: imageMavenStep });
    await button('镜像工具').press('Enter');
    await tab('构建镜像包').click();
    await button('浏览… Dockerfile').click();
    await button('浏览… 构建目录').click();
    await page.getByLabel('镜像名', { exact: true }).fill('example-app');
    await page.getByLabel('版本标签', { exact: true }).fill('1.0.0');
    await expect(button('构建并导出')).toBeDisabled();
    await button('重新构建').click();
    await button('构建并导出').click();
    const failedBuild = table.getByRole('row', { name: '查看镜像任务：快速失败构建' });
    const failedHeading = page.getByRole('heading', { level: 1, name: /快速失败构建 · 镜像构建/ });
    await expect(failedHeading).toBeVisible();
    await expect(table).toBeHidden();
    await expect(page.getByRole('alert').getByText('模拟构建失败', { exact: true })).toBeVisible();
    const stages = page.getByRole('group', { name: '构建阶段' });
    await expect(stages.getByRole('button')).toHaveCount(3);
    const inspection = stages.getByRole('button', { name: '构建镜像 · 失败' });
    await failedHeading.hover();
    await inspection.hover();
    await expect(stages.getByRole('tooltip')).toContainText('构建本地镜像');
    await failedHeading.hover();
    await expect(stages.getByRole('tooltip')).toHaveCount(0);
    await expect(stages.getByRole('button', { name: '导出与校验 · 未执行' })).toBeVisible();
    const log = page.getByRole('log');
    await expect(log.locator('.deploy-log-phase[data-log-row]')).toHaveCount(3);
    await expect(log.getByText('failed to solve: Dockerfile missing', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: '查看失败日志' }).click();
    await expect(log.locator('.log-match')).toContainText('模拟构建失败');
    const mavenOutput = log.getByRole('button', { name: '命令输出 · 1 行' });
    await mavenOutput.click();
    const mavenLine = log.getByText('[INFO] BUILD SUCCESS', { exact: true });
    await expect(mavenLine).toBeVisible();
    await expect(mavenLine.locator('..').locator('time')).toHaveCount(0);
    await expect(log.getByRole('button', { name: '复制命令' })).toHaveCount(2);
    const mavenCommand = log.locator('.deploy-log-command').filter({ hasText: '本机 · PowerShell' });
    await expect(mavenCommand.getByText("& 'mvn.cmd' 'clean' '-Dmessage=hello world'", { exact: true })).toBeVisible();
    await mavenCommand.getByRole('button', { name: '复制命令' }).click();
    await expect.poll(() => app!.evaluate(() => Reflect.get(globalThis, 'copiedImageCommand'))).toBe('fixture-maven-replay');
    const heights = await log.evaluate((element) => {
      const card = element.closest('.task-log-card')!;
      return { log: element.clientHeight, toolbar: card.clientHeight - element.clientHeight };
    });
    expect(heights.log).toBeGreaterThan(240);
    expect(heights.toolbar).toBeLessThan(80);
    await log.evaluate((element) => { element.scrollTop = 0; });
    await expect(log.locator('.deploy-log-sticky')).toHaveCount(0);
    await page.screenshot({ path: info.outputPath('镜像构建失败日志.png') });
    await button('镜像工具').click();
    await expect(failedBuild).toBeFocused();
    await expect(failedBuild.getByText('失败', { exact: true })).toBeVisible();

    await app.evaluate(({ BrowserWindow }, fixture) => {
      BrowserWindow.getAllWindows()[0].webContents.send('deploy:event', {
        kind: 'image-job',
        job: { ...fixture, status: 'running', finished: undefined },
      });
    }, { ...jobs[2], name: '耗时验收构建', started: Date.now() - (123 * 3600 + 48 * 60) * 1000 });
    await jobSearch.fill('耗时验收构建');
    const runningBuild = table.getByRole('row', { name: '查看镜像任务：耗时验收构建' });
    const duration = runningBuild.getByRole('cell', { name: '123 小时 48 分' });
    await expect(button('查看构建任务')).toHaveCount(0);
    for (const [width, height, zoom] of [[1000, 650, 1], [900, 600, 1.5]]) {
      await app.evaluate(({ BrowserWindow }, [width, height, zoom]) => {
        const window = BrowserWindow.getAllWindows()[0];
        window.setContentSize(width, height);
        window.webContents.setZoomFactor(zoom);
      }, [width, height, zoom]);
      await expectViewport(page, Math.round(width / zoom), Math.round(height / zoom));
      await expect(duration).toBeVisible();
      await expect.poll(() => duration.evaluate((cell) => {
        const row = cell.closest('tr')!;
        const action = row.querySelector<HTMLButtonElement>('button')!.getBoundingClientRect();
        const area = row.closest('.image-content')!.getBoundingClientRect();
        const text = document.createRange();
        text.selectNodeContents(cell);
        return text.getBoundingClientRect().width <= cell.clientWidth - 12 && action.right <= area.right;
      })).toBe(true);
    }
    await runningBuild.click();
    await expect(page.getByRole('heading', { name: '耗时验收构建 · 镜像构建' })).toBeVisible();
    await button('镜像工具').click();
    await expect(jobSearch).toHaveValue('耗时验收构建');
    await expect(runningBuild).toBeFocused();

    await app.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0];
      window.webContents.setZoomFactor(1);
      window.setContentSize(1000, 650);
    });
    await expectViewport(page, 1000, 650);
    const containerBreadcrumb = page.locator('.image-tool-header').getByRole('button', { name: '容器管理', exact: true });
    const arrow = containerBreadcrumb.locator('svg');
    const toolsArrow = (await arrow.boundingBox())!;
    const toolsLabel = page.locator('.image-tool-header').getByText('镜像工具', { exact: true });
    const toolsLabelBounds = (await toolsLabel.boundingBox())!;
    await runningBuild.press('Enter');
    await expect.poll(() => arrow.boundingBox()).toEqual(toolsArrow);
    await expect.poll(() => toolsLabel.boundingBox()).toEqual(toolsLabelBounds);
    await expect(button('返回镜像包')).toHaveCount(0);
    const archive = {
      ...build.archive!,
      path: path.join(dir, ...Array(4).fill('project-with-a-long-output-directory'), 'fixture-image.tar'),
    };
    const completed: ImageJob = {
      ...jobs[2], name: '耗时验收构建', status: 'success', finished: Date.now(), archive,
      stages: ['构建与校验 JAR', '构建镜像', '导出与校验']
        .map((name) => ({ name, status: 'success' as const, started: start, finished: start + 1000 })),
    };
    await app.evaluate(({ BrowserWindow }, job) => {
      BrowserWindow.getAllWindows()[0].webContents.send('deploy:event', { kind: 'image-job', job });
    }, completed);
    const result = button('镜像包信息');
    await expect(result).toBeVisible();
    const layout = await result.evaluate((element) => {
      const card = element.closest('.task-log-card')!;
      return {
        footer: element.closest('.image-result')!.getBoundingClientRect().height,
        log: card.querySelector('[role="log"]')!.getBoundingClientRect().height,
      };
    });
    expect(layout.footer).toBeLessThan(48);
    expect(layout.log).toBeGreaterThan(layout.footer * 7);
    await expect(page.getByText(archive.path, { exact: true })).toHaveCount(0);
    await result.click();
    const details = page.getByRole('dialog', { name: '镜像包信息' });
    await expect(details.getByText(archive.path, { exact: true })).toBeVisible();
    await expect(details.getByText(archive.hash, { exact: true })).toBeVisible();
    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('deploy:image-open-directory');
      ipcMain.handle('deploy:image-open-directory', (_event, source: { buildId: string }) => {
        Reflect.set(globalThis, 'openedImagePackage', source.buildId);
      });
    });
    await details.getByRole('button', { name: '打开所在目录' }).click();
    await expect.poll(() => app.evaluate(() => Reflect.get(globalThis, 'openedImagePackage'))).toBe(completed.id);
    await page.keyboard.press('Escape');
    await expect(result).toBeFocused();
  } finally {
    await app.close();
    if (path.dirname(dir) === base && path.basename(dir).startsWith('image-ui-'))
      await rm(dir, { recursive: true, force: true });
  }
});
