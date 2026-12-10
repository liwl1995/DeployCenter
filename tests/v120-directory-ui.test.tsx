import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DirectorySettings } from '../src/DirectorySettings';
import type { DesktopAPI } from '../src/platform';
const api = () =>
  ({
    directoryInfo: vi.fn().mockResolvedValue({ path: 'E:\\原数据', bytes: 1024, files: 2 }),
    migrationState: vi.fn().mockResolvedValue({
      state: 'idle',
      total: 0,
      copied: 0,
      files: 0,
      totalFiles: 0,
      message: '',
    }),
    onEvent: vi.fn(() => () => {}),
    inspectExistingDirectory: vi.fn().mockResolvedValue({
      path:'F:\\已有目录', proof:'a'.repeat(64), databaseVersion:7,
      services:3, targets:4, servers:2, history:6, warnings:[],
    }),
    switchDirectory: vi.fn().mockResolvedValue(undefined),
    previewCleanup: vi.fn().mockResolvedValue({
      bytes: 100,
      files: 1,
      tasks: [],
      warnings: [],
      protected: 0,
      token: 'fixture',
    }),
    inspectDirectory: vi.fn().mockResolvedValue({
      path: 'E:\\新数据',
      valid: true,
      errors: [],
      available: 10000000,
      required: 2048,
      empty: true,
      writable: true,
    }),
    migrateDirectory: vi.fn().mockResolvedValue({
      state: 'pending',
      total: 1024,
      copied: 1024,
      files: 2,
      totalFiles: 2,
      message: '请重启',
      target: 'E:\\新数据',
    }),
    keepOldData: vi.fn().mockResolvedValue(undefined),
    removeOldData: vi.fn().mockResolvedValue(undefined),
    restart: vi.fn().mockResolvedValue(undefined),
  }) as unknown as DesktopAPI;
afterEach(cleanup);
it('选择目录并检查通过后，从目录步骤直接开始迁移', async () => {
  const client = api(), user = userEvent.setup();
  render(<DirectorySettings api={client} />);
  await screen.findByDisplayValue('E:\\原数据');
  await user.click(screen.getByRole('button', { name: '更换数据目录' }));
  await user.click(screen.getByRole('button', { name: '下一步' }));
  await user.type(screen.getByLabelText('选择上级目录'), 'E:\\新数据');
  await user.click(screen.getByRole('button', { name: '检查目录' }));
  await screen.findByText('目录检查通过');
  expect(client.migrateDirectory).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: '开始迁移' }));
  await waitFor(() => expect(client.migrateDirectory).toHaveBeenCalledWith('E:\\新数据'));
});
it('有中断任务时迁移按钮禁用并说明原因', async () => {
  render(
    <DirectorySettings api={api()} blocked="存在中断任务，请先核实结果" />,
  );
  expect(screen.getByRole('button', { name: '更换数据目录' }).hasAttribute('disabled')).toBe(true);
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.getByRole('status').textContent).toContain('中断任务');
});
it('启用已有目录先显示内容对照，确认后才请求切换', async () => {
  const client = api(), user = userEvent.setup();
  render(<DirectorySettings api={client} currentCounts={{ services:9, targets:0, servers:0, history:0 }} />);
  await screen.findByDisplayValue('E:\\原数据');
  await user.click(screen.getByRole('button', { name:'更换数据目录' }));
  await user.click(screen.getByRole('radio', { name:/使用已有数据目录/ }));
  await user.click(screen.getByRole('button', { name:'下一步' }));
  await user.type(screen.getByLabelText('选择已有数据目录'), 'F:\\已有目录');
  await user.click(screen.getByRole('button', { name:'检查目录' }));
  await screen.findByText('已识别数据目录，数据库检查通过');
  await user.click(screen.getByRole('button', { name:'下一步' }));
  expect(within(screen.getByRole('table')).getByText('9')).toBeTruthy();
  expect(client.switchDirectory).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name:'确认切换' }));
  expect(client.switchDirectory).toHaveBeenCalledWith('F:\\已有目录','a'.repeat(64));
  expect(client.migrateDirectory).not.toHaveBeenCalled();
});
it('旧副本默认保留，删除必须输入完整路径', async () => {
  const client = api(),
    user = userEvent.setup();
  vi.mocked(client.directoryInfo).mockResolvedValue({
    path: 'E:\\新数据',
    bytes: 1024,
    files: 2,
    previous: 'E:\\原数据',
  });
  vi.mocked(client.removeOldData).mockResolvedValue(false);
  render(<DirectorySettings api={client} />);
  await screen.findByText('原数据副本仍保留');
  expect(client.removeOldData).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: '查看清理范围' }));
  const d = within(screen.getByRole('dialog'));
  expect(d.getByRole('button', { name: '删除已核对的旧副本' }).hasAttribute('disabled')).toBe(true);
  await user.type(d.getByLabelText('输入完整旧目录路径确认'), 'E:\\原数据');
  await user.click(d.getByRole('button', { name: '删除已核对的旧副本' }));
  await waitFor(() => expect(client.removeOldData).toHaveBeenCalledWith('E:\\原数据'));
  await screen.findByText(/已清理迁移清单中的文件。未核对内容保留在/);
});
