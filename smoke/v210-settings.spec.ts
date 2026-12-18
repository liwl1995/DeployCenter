import { test, expect, _electron as electron } from '@playwright/test';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { build } from 'esbuild';

test.skip(process.platform !== 'win32', '托盘和显示缩放需在 Windows 验收');

const settingsGroups = {
  通用: ['外观', '窗口与启动', '侧栏', '日志与通知'],
  部署与构建: ['部署默认行为', '构建兼容性'],
  数据与备份: ['存储占用与清理', '磁盘提醒', '数据位置', '保留规则', '配置备份'],
  关于: ['版本与安装'],
};

for (const scale of [1, 1.25, 1.5]) {
  test(`设置在 ${scale * 100}% 显示缩放下可用`, async () => {
    const root = path.resolve('.test-data');
    await fs.mkdir(root, { recursive: true });
    const data = await fs.mkdtemp(path.join(root, 'v210-settings-'));
    const exe = process.env.DEPLOY_CENTER_TEST_EXE;
    const start = () => electron.launch({
      executablePath: exe || path.resolve('node_modules/electron/dist/electron.exe'),
      args: [...(exe ? [] : [path.resolve('.')]), `--force-device-scale-factor=${scale}`],
      env: { ...process.env, DEPLOY_CENTER_TESTING: '1', DEPLOY_CENTER_DATA_DIR: data },
    });
    let app = await start();
    try {
      let page = await app.firstWindow();
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      await expect.poll(() => page.evaluate(() => window.devicePixelRatio)).toBeCloseTo(scale);
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({
        x: 16, y: 20, width: 900, height: 600,
      }));
      const optionalMenus = ['发布计划', '发布清单', '容器管理'];
      const sidebarMenu = (name: string) =>
        page.locator('.sidebar-global').getByRole('button', { name, exact: true });
      const menuSwitch = (name: string) => page.getByRole('switch', { name, exact: true });
      for (const name of optionalMenus) await expect(sidebarMenu(name)).toBeVisible();
      await page.getByRole('button', { name: '设置', exact: true }).click();
      await expect(page.getByRole('tab')).toHaveText(['通用', '部署与构建', '数据与备份', '关于']);
      await expect(page.getByRole('switch', { name: '记住窗口大小和位置' })).toBeChecked();
      await expect(page.getByRole('switch', { name: '任务日志默认跟随最新' })).toBeChecked();
      const captures = process.env.DEPLOY_CENTER_TEST_CAPTURES;
      if (captures) await fs.mkdir(captures, { recursive: true });
      const option = (label: string, name: string) =>
        page.getByRole('group', { name: label, exact: true }).getByRole('button', { name, exact: true });
      for (const theme of ['light', 'dark']) {
        await page.getByRole('tab', { name: '关于', exact: true }).click();
        const indicatorFrames = await page.getByRole('tab', { name: '通用', exact: true }).evaluate(async (tab) => {
          const panel = document.getElementById(tab.getAttribute('aria-controls')!)!;
          (tab as HTMLButtonElement).click();
          const frames: { aligned: boolean; moving: boolean }[][] = [];
          // 等待渲染帧，捕捉切页时闪过的起点，不能只测过渡结束后的坐标。
          for (let frame = 0; frame < 5; frame++) {
            await new Promise(requestAnimationFrame);
            frames.push([...panel.querySelectorAll('[role="group"]')].flatMap((control) => {
              const selected = control.querySelector('[aria-pressed="true"]');
              const thumb = control.querySelector(':scope > span[aria-hidden="true"]');
              if (!selected) return [];
              if (!thumb) return [{ aligned: getComputedStyle(selected).backgroundColor !== 'rgba(0, 0, 0, 0)', moving: false }];
              const a = selected.getBoundingClientRect();
              const b = thumb.getBoundingClientRect();
              return [{
                aligned: Math.max(Math.abs(a.left - b.left), Math.abs(a.top - b.top),
                  Math.abs(a.width - b.width), Math.abs(a.height - b.height)) <= 1,
                moving: thumb.getAnimations().some((animation) => animation.playState === 'running'),
              }];
            }));
          }
          return frames;
        });
        expect(indicatorFrames.at(-1)).toHaveLength(3);
        expect(indicatorFrames.flat()).not.toContainEqual(expect.objectContaining({ aligned: false }));
        expect(indicatorFrames.flat()).not.toContainEqual(expect.objectContaining({ moving: true }));
        const themeOption = option('界面主题', theme === 'light' ? '浅色' : '深色');
        const slides = await themeOption.evaluate(async (button) => {
          (button as HTMLButtonElement).click();
          await new Promise(requestAnimationFrame);
          await new Promise(requestAnimationFrame);
          const thumb = button.parentElement?.querySelector(':scope > span[aria-hidden="true"]');
          return thumb?.getAnimations().some((motion) => motion.playState === 'running');
        });
        expect(slides).toBe(true);
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
        const labelStyles = await page.evaluate(() => {
          const labels = document.querySelectorAll('.appearance-preferences .field-label, .switch-row strong');
          return [...labels].slice(0, 4).map((label) => {
            const { color, fontFamily, fontSize, fontWeight } = getComputedStyle(label);
            return { color, fontFamily, fontSize, fontWeight };
          });
        });
        expect(labelStyles).toHaveLength(4);
        expect(labelStyles.slice(0, 3)).toEqual(Array(3).fill(labelStyles[3]));
        for (const [name, groups] of Object.entries(settingsGroups)) {
          const entry = page.getByRole('tab', { name, exact: true });
          await entry.click();
          const content = page.getByRole('tabpanel', { name, exact: true });
          await expect(content.getByRole('heading', { level: 2 })).toHaveText(groups);
          for (const title of groups) {
            const group = content.getByRole('region', { name: title, exact: true });
            await expect(group.locator('.settings-panel')).toHaveCSS('border-radius', '10px');
            expect(await group.evaluate((element) => {
              const heading = element.querySelector('h2')!.getBoundingClientRect();
              const panel = element.querySelector('.settings-panel')!.getBoundingClientRect();
              return heading.bottom <= panel.top && heading.left >= panel.left;
            })).toBe(true);
          }
          await expect(page.locator('.desktop-page-header svg').first()).toHaveAttribute('class', (await entry.locator('svg').getAttribute('class'))!);
          if (name === '通用') await expect(content.getByRole('combobox', { name: '启动页' })).toHaveValue('deploy');
          expect(await page.locator('main').evaluate((main) => main.scrollWidth - main.clientWidth)).toBeLessThanOrEqual(1);
          if (name === '数据与备份') {
            const alert = content.getByRole('switch', { name: '数据目录所在磁盘空间不足时提醒' });
            if (!await alert.isChecked()) await alert.click();
            const threshold = content.getByLabel('剩余空间阈值（GB）');
            await expect(threshold).toBeVisible();
            expect(await threshold.evaluate((field) => {
              const input = field.getBoundingClientRect();
              const unit = field.nextElementSibling!.getBoundingClientRect();
              return unit.top >= input.top && unit.bottom <= input.bottom && unit.right <= input.right;
            })).toBe(true);
            await alert.click();
            await content.getByRole('button', { name: '导出配置' }).click();
            const dialog = page.getByRole('dialog', { name: '导出配置' });
            const layout = () => dialog.evaluate((el) => {
              const box = el.getBoundingClientRect();
              return [box.height, el.querySelector('footer')!.getBoundingClientRect().top, el.scrollWidth - el.clientWidth];
            });
            await expect(dialog).toBeVisible();
            await page.waitForTimeout(200);
            const initial = await layout();
            expect(initial[2]).toBe(0);
            const clear = dialog.getByRole('button', { name: '取消全选' });
            if (await clear.count()) await clear.click();
            expect(await layout()).toEqual(initial);
            await dialog.getByRole('button', { name: '取消', exact: true }).click();
            const directory = content.getByRole('textbox', { name: '当前目录', exact: true });
            expect(await directory.evaluate((input) => {
              const panel = input.closest('.settings-panel')!.getBoundingClientRect();
              const frame = input.closest('.directory-path')!;
              const button = frame.querySelector('button')!.getBoundingClientRect();
              const rect = frame.getBoundingClientRect();
              return rect.width >= panel.width - 40 && button.right < rect.right;
            })).toBe(true);
          }
          if (name === '关于') {
            await expect(page.getByText('定期检查更新', { exact: true })).toHaveCount(0);
            await expect(page.getByRole('switch', { name: '启动时检查更新' })).toHaveCount(0);
            await expect(page.getByRole('button', { name: '检查更新', exact: true })).toBeVisible();
            await expect(content.locator('.about-actions').getByRole('button')).toHaveText(['教学向导', '使用说明', '关于应用', '更新日志']);
          }
          if (captures)
            await page.screenshot({ path: path.join(captures, `settings-${name}-${scale}-${theme}.png`) });
        }
      }
      await page.getByRole('tab', { name: '通用', exact: true }).click();
      for (const name of optionalMenus) await expect(menuSwitch(name)).toBeChecked();
      const reset = page.getByRole('button', { name: '恢复默认大小', exact: true });
      const remember = page.getByRole('switch', { name: '记住窗口大小和位置' });
      await expect(reset).toBeVisible();
      expect(await reset.evaluate((button) => {
        const label = button.closest('.switch-row')!.querySelector('strong')!.getBoundingClientRect();
        const action = button.getBoundingClientRect();
        return action.left > label.right && action.top < label.bottom && action.bottom > label.top;
      })).toBe(true);
      const defaultSize = await app.evaluate(({ BrowserWindow, screen }) => {
        const { width, height } = screen.getDisplayMatching(BrowserWindow.getAllWindows()[0].getBounds()).workArea;
        return { width: Math.max(900, Math.min(1000, width)), height: Math.max(600, Math.min(650, height)) };
      });
      await reset.press('Enter');
      await expect.poll(async () => {
        const bounds = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getBounds());
        return Math.max(Math.abs(bounds.width - defaultSize.width), Math.abs(bounds.height - defaultSize.height));
      }).toBeLessThanOrEqual(scale === 1 ? 0 : 2);
      await expect(reset).toHaveCount(0);
      await expect(remember).toBeFocused();
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(900, 600));
      await expect(reset).toBeVisible();
      if (scale !== 1) return;
      const help = page.getByRole('button', { name: '按最近部署排序说明', exact: true });
      await help.focus();
      await expect(page.getByRole('tooltip')).toContainText('手动调整顺序后自动关闭');
      await page.keyboard.press('Escape');
      await expect(page.getByRole('tooltip')).toHaveCount(0);
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].maximize());
      await reset.click();
      await expect(reset).toHaveCount(0);
      await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isMaximized())).toBe(false);
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(900, 600));
      await option('界面缩放', '125%').click();
      await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.getZoomFactor())).toBeCloseTo(1.25);
      await page.getByRole('tab', { name: '数据与备份', exact: true }).click();
      await expect(page.getByRole('radiogroup', { name: '产物保留方式' })
        .getByRole('radio', { name: '总占用不超过', exact: true })).toBeVisible();
      expect(await page.locator('main').evaluate((main) => main.scrollWidth - main.clientWidth)).toBeLessThanOrEqual(1);
      await page.getByRole('tab', { name: '通用', exact: true }).click();
      await page.getByRole('tab', { name: '数据与备份', exact: true }).click();
      const count = page.getByLabel('保留不同 JAR 的数量');
      await count.fill('9');
      await page.getByRole('tab', { name: '通用', exact: true }).click();
      await page.getByRole('button', { name: '返回应用', exact: true }).click();
      await page.getByRole('button', { name: '继续编辑' }).click();
      await page.getByRole('tab', { name: '数据与备份', exact: true }).click();
      await expect(count).toHaveValue('9');
      await page.getByRole('button', { name: '返回应用', exact: true }).click();
      await page.getByRole('button', { name: '放弃修改', exact: true }).click();
      await page.getByRole('button', { name: '设置', exact: true }).click();
      await page.getByRole('tab', { name: '通用', exact: true }).click();
      for (const name of optionalMenus) {
        await menuSwitch(name).press('Space');
        await expect(menuSwitch(name)).not.toBeChecked();
      }
      await page.getByRole('switch', { name: '任务日志默认跟随最新' }).click();
      await expect(page.getByRole('switch', { name: '任务日志默认跟随最新' })).not.toBeChecked();
      await page.getByRole('switch', { name: '关闭时最小化到托盘' }).click();
      await expect(page.getByRole('switch', { name: '关闭时最小化到托盘' })).toBeChecked();
      await page.getByRole('switch', { name: '通知提示音' }).click();
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
      await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isVisible())).toBe(false);
      await app.close();
      app = await start();
      page = await app.firstWindow();
      await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getBounds().height)).toBe(600);
      for (const name of optionalMenus) await expect(sidebarMenu(name)).toHaveCount(0);
      for (const name of ['部署目标', '服务器', '构建环境', '部署历史'])
        await expect(sidebarMenu(name)).toBeVisible();
      await page.getByRole('button', { name: '设置', exact: true }).click();
      await expect(page.getByRole('switch', { name: '通知提示音' })).not.toBeChecked();
      await expect(page.getByRole('switch', { name: '开机启动' })).toBeDisabled();
      await expect(option('界面缩放', '125%')).toHaveAttribute('aria-pressed', 'true');
      await expect(page.getByRole('switch', { name: '任务日志默认跟随最新' })).not.toBeChecked();
      await expect(page.getByRole('switch', { name: '关闭时最小化到托盘' })).toBeChecked();
      await expect(menuSwitch('发布清单')).not.toBeChecked();
      await menuSwitch('发布清单').click();
      await expect(menuSwitch('发布清单')).toBeChecked();
      await page.getByRole('button', { name: '返回应用', exact: true }).click();
      await expect(sidebarMenu('发布清单')).toBeVisible();
      await expect(sidebarMenu('发布计划')).toHaveCount(0);
      await expect(sidebarMenu('容器管理')).toHaveCount(0);
      await page.getByRole('button', { name: '设置', exact: true }).click();
      await page.getByRole('tab', { name: '关于', exact: true }).click();
      await expect(page.getByRole('button', { name: '检查更新' })).toBeVisible();
    } finally {
      await app.close().catch(() => {});
    }
  });
}

test('托盘实际窗口可切换任务与服务，操作按钮和 Esc 可用', async () => {
  const root = path.resolve('.test-data');
  await fs.mkdir(root, { recursive: true });
  const data = await fs.mkdtemp(path.join(root, 'v210-tray-'));
  const entry = path.resolve('dist-electron', `v210-tray-${randomUUID()}.cjs`);
  await build({
    stdin: {
      contents: `
        import {app, Tray, screen} from 'electron';
        import {createTrayPanel} from './electron/tray-panel';
        app.setPath('userData', ${JSON.stringify(data)});
        app.whenReady().then(() => {
          let tray;
          const on = Tray.prototype.on;
          Tray.prototype.on = function(name, handler) {
            if (name === 'right-click') tray = this;
            return on.call(this, name, handler);
          };
          const state = { dark: true, closeToTray: false, task: {id:'task',name:'测试部署',progress:60},
            schedule:{name:'下一项',at:Date.now()+60000},services:[{id:'crm',name:'CRM'}] };
          const panel = createTrayPanel(${JSON.stringify(path.resolve('assets/icon.ico'))}, () => state, (action, id) => {
            if (action === 'toggle') state.closeToTray = !state.closeToTray;
            globalThis.trayAction = [action, id];
          });
          Tray.prototype.on = on;
          app.on('window-all-closed', () => {});
          app.on('before-quit', () => panel.close());
          globalThis.openTray = (edge) => {
            const area = screen.getPrimaryDisplay().workArea;
            tray.emit('right-click', {}, {x:area.x+area.width-20,y:edge==='top'?area.y-20:area.y+area.height,width:20,height:20});
          };
        });`,
      resolveDir: process.cwd(),
    },
    platform: 'node',
    bundle: true,
    external: ['electron'],
    format: 'cjs',
    outfile: entry,
  });
  const app = await electron.launch({
    executablePath: path.resolve('node_modules/electron/dist/electron.exe'),
    args: [entry],
  });
  try {
    const open = (edge: string) => app.evaluate(async ({ app }, position) => {
      await app.whenReady();
      (globalThis as unknown as { openTray(edge: string): void }).openTray(position);
    }, edge);
    await open('bottom');
    const page = await app.firstWindow();
    const heading = page.getByRole('heading', { name: 'YOTOO 部署中心', level: 1 });
    await expect(heading).toHaveCSS('font-size', '15px');
    await expect(heading).toHaveCSS('line-height', '22px');
    await expect(page.getByText('当前任务 · 60%')).toBeVisible();
    await expect(page.getByText('下一项', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: '服务', exact: true }).click();
    await page.getByRole('switch', { name: '关闭到托盘' }).click();
    await expect(page.getByRole('switch', { name: '关闭到托盘' })).toBeChecked();
    if (process.env.DEPLOY_CENTER_TEST_CAPTURES) {
      await page.screenshot({ path: path.join(process.env.DEPLOY_CENTER_TEST_CAPTURES, '托盘服务.png') });
    }
    await page.getByRole('button', { name: 'CRM', exact: true }).click();
    expect(await app.evaluate(() =>
      (globalThis as unknown as { trayAction: string[] }).trayAction)).toEqual(['service', 'crm']);
    await open('top');
    expect(await app.evaluate(({ BrowserWindow, screen }) =>
      BrowserWindow.getAllWindows()[0].getBounds().y >= screen.getPrimaryDisplay().workArea.y)).toBe(true);
    await page.keyboard.press('Escape');
    await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible())).toBe(false);
  } finally {
    await app.close();
    await fs.unlink(entry);
  }
});
