import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DataSettings, LegacyArtifactReview } from '../src/DataSettings';
import type { DesktopAPI } from '../src/platform';
import type { CleanupPlan, DataUsage } from '../src/features';
const usage: DataUsage = {
  database: 1024,
  logs: 2048,
  artifacts: 1048576,
  temporary: 1024,
  backups: 4096,
  other: 0,
  total: 1056768,
  cleanupEstimates: {
    artifacts: { bytes: 524288, files: 1 },
    temporary: { bytes: 0, files: 0, directories: 0 },
    'old-builds': { bytes: 0, files: 0 },
  },
  legacy: {
    pending: true,
    bytes: 1048576,
    successBytes: 524288,
    warnings: ['元数据缺失的文件已保留'],
  },
};
const plan: CleanupPlan = {
  token: 'fixture',
  kind: 'artifacts',
  files: 1,
  bytes: 524288,
  tasks: ['DC-old'],
  protected: 2,
  warnings: [],
};
const api = () =>
  ({
    dataUsage: vi.fn().mockResolvedValue(usage),
    previewCleanup: vi.fn().mockResolvedValue(plan),
    estimateArtifactRetention: vi.fn().mockResolvedValue({ bytes: 0, files: 0, protected: 2, totalFiles: 3, totalBytes: 1024 }),
    applyCleanup: vi.fn().mockResolvedValue({ files: 1, bytes: 524288, warnings: [] }),
  }) as unknown as DesktopAPI;
afterEach(cleanup);
it('分类展示数据占用，手动清理先显示释放空间、影响和受保护任务；取消不执行', async () => {
  const client = api(),
    user = userEvent.setup();
  render(<DataSettings api={client} onPolicy={() => {}} section="usage" />);
  expect(await screen.findByText('数据目录总占用')).toBeTruthy();
  expect(client.dataUsage).toHaveBeenCalledWith({ refresh: false });
  expect(screen.getByText('应用与缓存')).toBeTruthy();
  await user.click(screen.getByText('占用明细'));
  expect(screen.getByText('数据库').closest('details')?.open).toBe(true);
  expect(screen.getByText('部署 JAR 快照')).toBeTruthy();
  expect(screen.queryByText('其他文件')).toBeNull();
  expect(screen.queryByText('旧版安装包构建文件')).toBeNull();
  const start = async () => {
    await user.click(screen.getByRole('button', { name: '清理' }));
    expect(client.dataUsage).toHaveBeenCalledWith({ includeCleanup: true });
    const picker = screen.getByRole('dialog', { name: '选择清理类型' });
    expect(within(picker).getByRole('button', { name: '预览清理' }).hasAttribute('disabled')).toBe(true);
    expect(within(picker).queryByRole('radio', { name: /任务临时文件/ })).toBeNull();
    await user.click(within(picker).getByRole('radio', { name: /部署 JAR 快照/ }));
    await user.click(within(picker).getByRole('button', { name: '预览清理' }));
  };
  await start();
  const dialog = screen.getByRole('dialog');
  expect(dialog.textContent).toContain('512.0 KB');
  expect(dialog.textContent).toContain('DC-old');
  expect(dialog.textContent).toContain('重新构建');
  expect(dialog.textContent).toContain('不会删除');
  expect(client.applyCleanup).not.toHaveBeenCalled();
  await user.click(within(dialog).getByRole('button', { name: '返回选择' }));
  expect((within(screen.getByRole('dialog')).getByRole('radio', { name: /部署 JAR 快照/ }) as HTMLInputElement).checked).toBe(true);
  await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '取消' }));
  expect(screen.queryByRole('dialog')).toBeNull();
  await start();
  await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '确认清理' }));
  await waitFor(() => expect(client.applyCleanup).toHaveBeenCalledWith('fixture', true));
});
it('有占用但无可清理对象时，只展示占用和一条空状态', async () => {
  const client = api();
  const user = userEvent.setup();
  vi.mocked(client.dataUsage).mockResolvedValue({
    ...usage,
    legacy: { ...usage.legacy, pending: false },
    cleanupEstimates: { artifacts: { bytes: 0, files: 0 } },
  });
  render(<DataSettings api={client} onPolicy={() => {}} section="usage" />);
  expect(await screen.findByText('部署与日志')).toBeTruthy();
  await user.click(screen.getByRole('button', { name: '清理' }));
  const picker = screen.getByRole('dialog');
  expect(within(picker).getByText('暂无可清理项目')).toBeTruthy();
  expect(within(picker).getByRole('button', { name: '预览清理' }).hasAttribute('disabled')).toBe(true);
});
it('策略选择不直接改配置；预览确认后才保存，保留天数可配置', async () => {
  const client = api(),
    onPolicy = vi.fn(),
    user = userEvent.setup();
  const policy = { mode: 'count' as const, maxCount: 3, maxGB: 1, failedDays: 10 };
  vi.mocked(client.previewCleanup).mockResolvedValue({ ...plan, kind: 'policy', policy });
  vi.mocked(client.applyCleanup).mockResolvedValue({ bytes: 0, files: 0, warnings: [], policy });
  render(<DataSettings api={client} onPolicy={onPolicy} />);
  const choices = within(screen.getByRole('radiogroup', { name: '产物保留方式' }));
  expect(choices.getByLabelText('产物占用上限（GB）')).toBeTruthy();
  expect(choices.getByLabelText('保留不同 JAR 的数量')).toBeTruthy();
  await user.click(choices.getByRole('radio', { name: '总占用不超过' }));
  expect(screen.getByLabelText('产物占用上限（GB）')).toBeTruthy();
  const keepCount = choices.getByRole('radio', { name: '保留最近' }) as HTMLInputElement;
  await user.click(keepCount);
  expect(keepCount.checked).toBe(true);
  await user.clear(screen.getByLabelText('保留不同 JAR 的数量'));
  await user.type(screen.getByLabelText('保留不同 JAR 的数量'), '3');
  await user.clear(screen.getByLabelText('失败、取消或中断'));
  await user.type(screen.getByLabelText('失败、取消或中断'), '10');
  expect(await screen.findByText(/已登记 3 份快照.*2 份受保护/)).toBeTruthy();
  expect(onPolicy).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: '预览并应用' }));
  expect(client.previewCleanup).toHaveBeenCalledWith('policy', policy);
  expect(onPolicy).not.toHaveBeenCalled();
  await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '确认应用' }));
  await waitFor(() => expect(onPolicy).toHaveBeenCalledWith(policy));
});
it('旧版首次提示默认保留，必须先预览、再明确确认才能清理', async () => {
  const client = api(),
    onClose = vi.fn(),
    user = userEvent.setup();
  render(<LegacyArtifactReview api={client} usage={usage.legacy} onClose={onClose} />);
  expect(screen.getByRole('dialog').textContent).toContain('未经确认不会删除');
  expect(client.applyCleanup).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: '查看建议清理范围' }));
  expect(client.previewCleanup).toHaveBeenCalledWith('legacy-success');
  expect(client.applyCleanup).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: '确认清理成功任务产物' }));
  await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  expect(client.applyCleanup).toHaveBeenCalledWith('fixture', true);
});
it('清空数量后改容量，自动选择容量并忽略无效数量，限制两位小数', async () => {
  const client = api(), user = userEvent.setup();
  render(<DataSettings api={client} onPolicy={vi.fn()} />);
  const size = screen.getByLabelText('产物占用上限（GB）');
  await user.clear(screen.getByLabelText('保留不同 JAR 的数量'));
  await user.clear(size);
  await user.type(size, '1.123');
  expect((screen.getByRole('radio', { name: '总占用不超过' }) as HTMLInputElement).checked).toBe(true);
  expect(screen.getByRole('button', { name: '预览并应用' }).getAttribute('aria-disabled')).toBe('true');
  await user.clear(size);
  await user.type(size, '1.25');
  await user.click(screen.getByRole('button', { name: '预览并应用' }));
  expect(client.previewCleanup).toHaveBeenCalledWith('policy', { mode: 'size', maxCount: 5, maxGB: 1.25, failedDays: 7 });
});
