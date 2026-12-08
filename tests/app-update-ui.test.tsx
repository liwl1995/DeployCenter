import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { AppUpdateSettings } from '../src/AppUpdateSettings';
import { Modal } from '../src/ui';
import App from '../src/App';
import type { DesktopAPI, DesktopEvent } from '../src/platform';
import type { AppUpdate } from '../src/app-update';
import { ToastContext } from '../src/Toast';

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
});
function client(stage: AppUpdate['stage'] = 'idle') {
  let listener: (event: DesktopEvent) => void = () => {};
  const state: AppUpdate = {
    currentVersion: '1.5.2',
    stage,
    received: 0,
    speed: 0,
    ...(stage === 'ready'
      ? {
          release: {
            version: '1.5.3',
            notes: '<script>test</script>',
            publishedAt: '',
            size: 1024,
          },
        }
      : {}),
  };
  const api = {
    updateState: vi.fn().mockResolvedValue(state),
    checkUpdate: vi.fn().mockResolvedValue({ ...state, stage: 'current' }),
    downloadUpdate: vi.fn().mockResolvedValue({ ...state, stage: 'ready' }),
    cancelUpdate: vi.fn().mockResolvedValue(undefined),
    installUpdate: vi.fn().mockResolvedValue({ ...state, stage: 'installing' }),
    onEvent: vi.fn((fn: (event: DesktopEvent) => void) => {
      listener = fn;
      return () => {};
    }),
  };
  return {
    api: api as unknown as DesktopAPI,
    mocks: api,
    emit: (update: AppUpdate) => listener({ kind: 'update', update }),
    state,
  };
}
it('手动检查，下载和安装独立，订阅下载进度并支持取消', async () => {
  const f = client();
  render(<AppUpdateSettings api={f.api} version="1.5.2" active={false} />);
  await waitFor(() => expect(f.mocks.updateState).toHaveBeenCalled());
  expect(f.mocks.checkUpdate).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '检查更新' }));
  await waitFor(() => expect(screen.getByText('当前已是最新版本。')).toBeTruthy());
  act(() =>
    f.emit({
      ...f.state,
      stage: 'available',
      release: { version: '1.5.3', notes: '<script>不执行</script>', publishedAt: '', size: 100 },
    }),
  );
  expect(screen.getByRole('button', { name: '下载更新' })).toBeTruthy();
  expect(document.querySelector('script')).toBeNull();
  expect(f.mocks.installUpdate).not.toHaveBeenCalled();
  act(() =>
    f.emit({
      ...f.state,
      stage: 'downloading',
      received: 50,
      speed: 10,
      release: { version: '1.5.3', notes: '', publishedAt: '', size: 100 },
    }),
  );
  const progress = screen.getByRole('progressbar', { name: '安装包下载进度' });
  expect(progress.getAttribute('aria-valuenow')).toBe('50');
  expect(progress.getAttribute('data-downloading')).toBe('true');
  expect(progress.querySelector<HTMLElement>('.update-progress-fill')?.style.width).toBe('50%');
  fireEvent.click(screen.getByRole('button', { name: '取消下载' }));
  await waitFor(() => expect(f.mocks.cancelUpdate).toHaveBeenCalled());
});
it('更新并重启只需点击一次，活动任务禁止安装，拒绝时显示原因', async () => {
  const f = client('ready');
  const view = render(<AppUpdateSettings api={f.api} version="1.5.2" active />);
  await waitFor(() =>
    expect(screen.getByRole('button', { name: '更新并重启' }).hasAttribute('disabled')).toBe(true),
  );
  view.rerender(<AppUpdateSettings api={f.api} version="1.5.2" active={false} />);
  expect(f.mocks.installUpdate).not.toHaveBeenCalled();
  f.mocks.installUpdate.mockRejectedValueOnce(new Error('请先核实未结束的任务'));
  fireEvent.click(screen.getByRole('button', { name: '更新并重启' }));
  await waitFor(() =>
    expect(screen.getAllByRole('alert').some((e) => e.textContent?.includes('核实'))).toBe(true),
  );
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(f.mocks.installUpdate).toHaveBeenCalledOnce();
});
it('移除页面快捷键和说明，Ctrl Enter 不再提交；Esc 和 Tab 仍可用', async () => {
  render(<App />);
  fireEvent.click(screen.getByRole('button', { name: /^设置$/ }));
  fireEvent.keyDown(window, { altKey: true, key: '1' });
  expect(screen.getByRole('heading', { name: /^设置$/ })).toBeTruthy();
  expect(screen.queryByText('快捷键', { exact: true })).toBeNull();
  const close = vi.fn(),
    submit = vi.fn();
  render(
    <Modal title="测试确认" onClose={close}>
      <button data-confirm onClick={submit}>
        提交
      </button>
    </Modal>,
  );
  fireEvent.keyDown(document, { ctrlKey: true, key: 'Enter' });
  expect(submit).not.toHaveBeenCalled();
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(close).toHaveBeenCalledOnce();
});

it('新版信息显示版本号和安装包大小，远端更新说明不进入界面', async () => {
  const f = client('ready');
  f.state.release!.notes =
    '# 版本优化\n\n- 缓存恢复\n\n[版本页面](https://example.com/release)';
  render(<AppUpdateSettings api={f.api} version="1.5.6" active={false} />);
  await waitFor(() => expect(screen.getByText('新版本 v1.5.3')).toBeTruthy());
  expect(screen.getByText('0.0 MB')).toBeTruthy();
  expect(screen.queryByText('查看更新说明')).toBeNull();
  expect(screen.queryByText(/版本优化|缓存恢复|版本页面/)).toBeNull();
  expect(screen.queryByRole('link')).toBeNull();
});
it('校验阶段显示填满的进度并收起下载流光', async () => {
  const f = client('verifying');
  f.state.release = { version: '1.5.3', notes: '', publishedAt: '', size: 100 };
  f.state.received = 100;
  render(<AppUpdateSettings api={f.api} version="1.5.2" active={false} />);
  const progress = await screen.findByRole('progressbar', { name: '安装包下载进度' });
  expect(progress.getAttribute('aria-valuenow')).toBe('100');
  expect(progress.getAttribute('data-downloading')).toBe('false');
  expect(screen.getByText(/100% · 校验中/)).toBeTruthy();
});
it('缓存位置单独展示，旧版缓存先检查再复用，错误移除 IPC 包装并使用失败提示', async () => {
  const f = client('idle');
  f.state.stage = 'cached';
  f.state.cacheDirectory = 'D:\\自定义 数据\\Updates';
  f.state.installerPath = 'D:\\自定义 数据\\Updates\\update-abc\\setup.exe';
  const open = vi.fn().mockResolvedValue(undefined);
  const notify = vi.fn();
  f.api.openUpdateCache = open;
  render(<ToastContext.Provider value={notify}>
    <AppUpdateSettings api={f.api} version="1.5.6" active={false} />
  </ToastContext.Provider>);
  await waitFor(() =>
    expect(screen.getByRole('button', { name: '检查更新' })).toBeTruthy(),
  );
  expect(screen.getByText(f.state.installerPath)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '打开下载位置' }));
  await waitFor(() => expect(open).toHaveBeenCalledTimes(1));
  f.mocks.checkUpdate.mockRejectedValueOnce(
    new Error("Error invoking remote method 'deploy:check-update': Error: 无法访问更新服务器"),
  );
  fireEvent.click(screen.getByRole('button', { name: '检查更新' }));
  await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('无法访问更新服务器'));
  expect(screen.getByRole('alert').classList.contains('update-error')).toBe(true);
  open.mockRejectedValueOnce(new Error('目录无法访问'));
  fireEvent.click(screen.getByRole('button', { name: '打开下载位置' }));
  await waitFor(() => expect(notify).toHaveBeenCalledWith('error', '无法打开下载位置', 'Error: 目录无法访问'));
  expect(screen.getByRole('alert').textContent).toBe('无法访问更新服务器');
});
