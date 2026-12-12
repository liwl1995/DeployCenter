import { expect, type Locator, type Page } from '@playwright/test';

/** 系统装饰和像素取整会让高 DPI 视口与请求的逻辑尺寸相差少量像素。 */
export async function expectViewport(page: Page, width: number, height: number) {
  const tolerance = Number(process.env.DEPLOY_CENTER_TEST_SCALE || 1) > 1 ? 2 : 0;
  await expect
    .poll(async () => {
      const size = await page.evaluate(() => [innerWidth, innerHeight]);
      return Math.max(Math.abs(size[0] - width), Math.abs(size[1] - height));
    })
    .toBeLessThanOrEqual(tolerance);
}

/** 按输入框实际字体和内边距衡量占位文案，搜索框额外预留原生清除按钮。 */
export async function expectSearchPlaceholderFits(search: Locator) {
  await expect(search).toBeInViewport({ ratio: 1 });
  await expect.poll(() => search.evaluate(async (element: HTMLInputElement) => {
    await document.fonts.ready;
    const style = getComputedStyle(element);
    const canvas = document.createElement('canvas').getContext('2d')!;
    canvas.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    const available = element.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
      - (element.type === 'search' ? 16 : 0);
    return available - canvas.measureText(element.placeholder).width;
  })).toBeGreaterThanOrEqual(0);
}
