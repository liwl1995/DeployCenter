import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Field, Modal } from '../src/ui';
import { TargetForm } from '../src/forms';
import { seed, validDatabase } from '../src/model';
import App from '../src/App';
afterEach(() => {
  cleanup();
  localStorage.clear();
});
it('复杂字段提供独立可聚焦问号，简单字段无问号，输入框标签保持准确', async () => {
  const user = userEvent.setup();
  render(
    <>
      <Field label="服务名称">
        <input />
      </Field>
      <Field label="产物目录">
        <input />
      </Field>
    </>,
  );
  expect(screen.queryByRole('button', { name: '服务名称说明' })).toBeNull();
  const help = screen.getByRole('button', { name: '产物目录说明' });
  await user.click(help);
  expect(document.activeElement).toBe(help);
  expect(screen.getByRole('tooltip').textContent).toContain('项目根目录');
  await user.click(screen.getByLabelText('产物目录'));
  expect(document.activeElement).toBe(screen.getByLabelText('产物目录'));
});
it('健康检查可保存启动等待和分钟级窗口，原配置编辑时使用兼容窗口', async () => {
  const db = seed(),
    onSave = vi.fn();
  const user = userEvent.setup();
  render(<TargetForm initial={db.targets[3]} db={db} onSave={onSave} onClose={() => {}} />);
  await user.click(screen.getByRole('button', { name: '下一步' }));
  await user.click(screen.getByRole('button', { name: '下一步' }));
  const preview = () => within(screen.getByRole('region', { name: '健康检查时间轴' }));
  await user.selectOptions(screen.getByLabelText('检查方式'), 'http');
  expect(screen.getByText(/有可用备份时，可在任务详情发起回滚并确认/)).toBeTruthy();
  await user.click(screen.getByRole('button', { name: '最长等待窗口（秒）说明' }));
  expect(screen.getByRole('tooltip').textContent).toContain('在任务详情手动发起并确认回滚');
  await user.keyboard('{Escape}');
  expect(screen.queryByRole('tooltip')).toBeNull();
  await user.type(screen.getByLabelText('HTTP 健康地址'), 'http://127.0.0.1:8080/health');
  await user.clear(screen.getByLabelText('启动等待（秒）'));
  await user.type(screen.getByLabelText('启动等待（秒）'), '30');
  await user.clear(screen.getByLabelText('最长等待窗口（秒）'));
  await user.type(screen.getByLabelText('最长等待窗口（秒）'), '600');
  expect(preview().getByText('等待 30 秒')).toBeTruthy();
  expect(preview().getByText('从首次探测起最多 600 秒')).toBeTruthy();
  fireEvent.change(screen.getByLabelText('单次超时（秒）'), { target: { value: '8' } });
  fireEvent.change(screen.getByLabelText('重试间隔（秒）'), { target: { value: '11' } });
  expect(preview().getByText('单次最多 8 秒')).toBeTruthy();
  expect(preview().getByText('未通过后等待 11 秒再试')).toBeTruthy();
  await user.click(screen.getByRole('button', { name: '下一步' }));
  await user.click(screen.getByRole('button', { name: '保存配置' }));
  expect(onSave).toHaveBeenCalledOnce();
  expect(onSave.mock.calls[0][0].health).toMatchObject({ startDelay: 30, maxWait: 600 });
});
it('旧的全局探测设置不影响新目标，已有目标保留自己的配置', async () => {
  const db = seed();
  const legacy = { ...db, settings: { ...db.settings, healthProbeDefaults: { timeout: 25, interval: 8 } } };
  expect(validDatabase(legacy)).toBe(true);
  localStorage.setItem('deploy-center-v2', JSON.stringify(legacy));
  const user = userEvent.setup();
  render(<App />);
  await user.click(screen.getByRole('button', { name: '设置' }));
  await user.click(screen.getByRole('tab', { name: '部署与构建' }));
  expect(screen.queryByLabelText('默认探测超时（秒）')).toBeNull();
  expect(screen.queryByLabelText('默认探测间隔（秒）')).toBeNull();
  const saved = JSON.parse(localStorage.getItem('deploy-center-v2')!);
  expect(saved.targets.map(({ health }: { health: unknown }) => health)).toEqual(db.targets.map(({ health }) => health));
  await user.click(screen.getByRole('button', { name: '返回应用' }));
  await user.click(screen.getByRole('button', { name: '添加部署目标' }));
  const dialog = within(screen.getByRole('dialog'));
  await user.type(dialog.getByLabelText('环境名称'), '测试环境');
  await user.selectOptions(dialog.getByLabelText('关联服务器'), db.servers[0].id);
  await user.type(dialog.getByLabelText('远程 JAR 目录'), '/opt/example');
  await user.type(dialog.getByLabelText('远程 JAR 文件名'), 'example.jar');
  await user.click(dialog.getByRole('button', { name: '下一步' }));
  await user.type(dialog.getByLabelText('启动命令'), './example.jar start');
  await user.click(dialog.getByRole('button', { name: '下一步' }));
  expect(dialog.getByLabelText('检查方式')).toHaveProperty('value', 'none');
  await user.selectOptions(dialog.getByLabelText('检查方式'), 'http');
  expect(dialog.getByLabelText('单次超时（秒）')).toHaveProperty('value', '10');
  expect(dialog.getByLabelText('重试间隔（秒）')).toHaveProperty('value', '5');
  expect(dialog.getByLabelText('最长等待窗口（秒）')).toHaveProperty('value', '300');
});
it('任务页与历史详情都有可用的返回入口', async () => {
  localStorage.clear();
  const user = userEvent.setup();
  render(<App />);
  await user.click(screen.getByRole('button', { name: '部署' }));
  await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '部署' }));
  await user.click(screen.getByRole('button', { name: '返回部署' }));
  expect(screen.getByRole('region', { name: '服务工作台' })).toBeTruthy();
  await user.click(screen.getByRole('button', { name: '部署历史' }));
  await user.click(screen.getAllByRole('button', { name: '详情' })[0]);
  await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '返回' }));
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('问号浮层按 Escape 先关闭说明，保留弹窗；再次 Escape 沿用弹窗关闭行为', async () => {
  const user = userEvent.setup();
  const close = vi.fn();
  render(
    <Modal title="帮助键盘验收" onClose={close}>
      <Field label="产物目录">
        <input />
      </Field>
    </Modal>,
  );
  await user.click(screen.getByRole('button', { name: '产物目录说明' }));
  expect(screen.getByRole('tooltip')).toBeTruthy();
  await user.keyboard('{Escape}');
  expect(screen.queryByRole('tooltip')).toBeNull();
  expect(close).not.toHaveBeenCalled();
  await user.keyboard('{Escape}');
  expect(close).toHaveBeenCalledOnce();
});
