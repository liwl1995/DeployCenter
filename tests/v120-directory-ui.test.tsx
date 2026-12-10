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
    openDataDir: vi.fn().mockResolvedValue(undefined),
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
    dismissDirectoryNotice: vi.fn().mockResolvedValue(undefined),
    removeOldData: vi.fn().mockResolvedValue(undefined),
    restart: vi.fn().mockResolvedValue(undefined),
  }) as unknown as DesktopAPI;
afterEach(cleanup);
it('在当前目录的同一个路径框内打开目录', async () => {
  const client = api(), user = userEvent.setup();
  render(<DirectorySettings api={client} />);
  const input = await screen.findByRole('textbox', { name: '当前目录' });
  expect(input.getAttribute('readonly')).not.toBeNull();
  const open = await screen.findByRole('button', { name: '打开目录' });
  expect(open.parentElement).toBe(input.parentElement);
  await user.click(open);
  expect(client.openDataDir).toHaveBeenCalledOnce();
});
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
  const dialog = within(screen.getByRole('dialog'));
  expect(dialog.getByText('E:\\原数据')).toBeTruthy();
  expect(dialog.getByText('F:\\已有目录')).toBeTruthy();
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

it.each([
  { kind: 'migration', field: 'previous', dismissed: 'migrationNoticeDismissed', title: '原数据副本仍保留', button: '关闭旧副本提醒' },
  { kind: 'switch', field: 'switchedFrom', dismissed: 'switchNoticeDismissed', title: '上一个数据目录', button: '关闭上一个数据目录提醒' },
] as const)('关闭 $title 后重开设置仍隐藏', async ({ kind, field, dismissed, title, button }) => {
  const client = api(), user = userEvent.setup();
  const location = { path: 'E:\\新数据', bytes: 0, files: 0, [field]: 'E:\\原数据' };
  vi.mocked(client.directoryInfo).mockResolvedValue(location);
  vi.mocked(client.dismissDirectoryNotice).mockImplementation(async () => {
    vi.mocked(client.directoryInfo).mockResolvedValue({ ...location, [dismissed]: true });
  });
  const view = render(<DirectorySettings api={client} />);
  await user.click(await screen.findByRole('button', { name: button }));
  expect(client.dismissDirectoryNotice).toHaveBeenCalledWith(kind);
  expect(client.removeOldData).not.toHaveBeenCalled();
  expect(screen.queryByText(title)).toBeNull();
  view.unmount();
  render(<DirectorySettings api={client} />);
  await screen.findByDisplayValue(location.path);
  expect(screen.queryByText(title)).toBeNull();
});

it('迁移目标非空时在同一条提示显示原因并提供切换入口', async () => {
  const client = api(), user = userEvent.setup();
  const destination = 'F:\\已有目录';
  const reason = '目标目录非空，禁止覆盖或合并。';
  vi.mocked(client.inspectDirectory).mockResolvedValue({ path: destination, valid: false,
    errors: [reason], available: 0, required: 1024, empty: false, writable: true, hasExistingDatabase: true });
  render(<DirectorySettings api={client} />);
  await screen.findByDisplayValue('E:\\原数据');
  await user.click(screen.getByRole('button', { name: '更换数据目录' }));
  await user.click(screen.getByRole('button', { name: '下一步' }));
  await user.type(screen.getByLabelText('选择上级目录'), 'F:\\');
  await user.click(screen.getByRole('button', { name: '检查目录' }));
  const status = await screen.findByRole('status');
  expect(status.classList.contains('warning')).toBe(true);
  expect(status.querySelectorAll('.warning')).toHaveLength(0);
  expect(within(status).getByText('目录不可用')).toBeTruthy();
  expect(within(status).getByText(reason)).toBeTruthy();
  await user.click(within(status).getByRole('button', { name: '改为使用该目录' }));
  await screen.findByText('已识别数据目录，数据库检查通过');
  expect(client.inspectExistingDirectory).toHaveBeenCalledWith(destination);
});
