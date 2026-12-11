import { test, expect, _electron as electron } from '@playwright/test';
import fs from 'node:fs/promises';
import path from 'node:path';

test.skip(process.platform !== 'win32', '在 Windows 的 Electron 中核对开发版窗口标记');

test('开发版角标在侧栏展开和收起时可见，品牌栏与正式版布局一致', async () => {
  const root = path.resolve('.test-data');
  await fs.mkdir(root, { recursive: true });
  const dir = await fs.mkdtemp(path.join(root, 'development-window-'));
  const exe = process.env.DEPLOY_CENTER_TEST_EXE;
  try {
    const app = await electron.launch({
      executablePath: exe || path.resolve('node_modules/electron/dist/electron.exe'),
      args: exe ? [] : [path.resolve('.')],
      env: { ...process.env, DEPLOY_CENTER_TESTING: '1', DEPLOY_CENTER_DATA_DIR: dir },
    });
    try {
      const page = await app.firstWindow();
      await expect(page.locator('.desktop-shell')).toBeVisible();
      const badge = page.locator('.sidebar-development');
      if (exe) {
        await expect(badge).toHaveCount(0);
        return;
      }
      expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getTitle()))
        .toBe('开发版 · YOTOO 部署中心');
      await app.evaluate(({ BrowserWindow }) => {
        const window = BrowserWindow.getAllWindows()[0];
        window.setSize(900, 600);
        window.webContents.setZoomFactor(1.25);
      });
      const sidebarElement = page.locator('.service-sidebar');
      await expect(sidebarElement).toHaveAttribute('data-collapsed', 'true');
      await expect(badge).toBeInViewport({ ratio: 1 });
      await page.getByRole('button', { name: '展开侧栏' }).press('Enter');
      await expect(sidebarElement).toHaveAttribute('data-collapsed', 'false');
      await expect(badge).toBeInViewport({ ratio: 1 });
      const brand = sidebarElement.locator('.sidebar-brand');
      await expect(brand.getByRole('link')).toHaveAccessibleDescription('开发版');
      await badge.hover();
      await expect(page.getByRole('tooltip')).toHaveText('开发版');
      await page.mouse.move(240, 65);
      await expect(page.getByRole('tooltip')).toHaveCount(0);

      const readLayout = () => sidebarElement.evaluate(async (element) => {
        await document.fonts.ready;
        const brand = element.querySelector('.sidebar-brand')!;
        const name = brand.querySelector('strong')!;
        const nav = element.querySelector('nav')!;
        return {
          pixelRatio: window.devicePixelRatio,
          font: getComputedStyle(name).font,
          name: name.getBoundingClientRect().toJSON(),
          icon: brand.querySelector('.sidebar-brand-mark')!.getBoundingClientRect().toJSON(),
          toggle: brand.querySelector('button')!.getBoundingClientRect().toJSON(),
          navOffset: nav.getBoundingClientRect().top - brand.getBoundingClientRect().bottom,
        };
      });
      const developmentLayout = await readLayout();
      expect(developmentLayout.navOffset).toBeCloseTo(0);
      const boot = await page.evaluate(() => window.deployCenter!.load());
      await app.evaluate(({ ipcMain }, boot) => {
        ipcMain.removeHandler('deploy:load');
        ipcMain.handle('deploy:load', () => ({ ...boot, development: false }));
      }, boot);
      await page.reload();
      await expect(page.locator('.desktop-shell')).toBeVisible();
      await expect(badge).toHaveCount(0);
      await expect(sidebarElement).toHaveAttribute('data-collapsed', 'false');
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1.25));
      await expect.poll(readLayout).toEqual(developmentLayout);
    } finally {
      await app.close();
    }
  } finally {
    if (path.dirname(dir) === root) await fs.rm(dir, { recursive: true, force: true });
  }
});
