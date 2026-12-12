import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DockerActionForm, DockerComposeEditor, type DockerReadFn } from '../src/DockerDialogs';

afterEach(cleanup);

it('编辑 Compose 校验失败后保留草稿，放弃前可以返回继续编辑', async () => {
  const user = userEvent.setup();
  const close = vi.fn();
  const read: DockerReadFn = async (request) => {
    if (request.kind === 'compose-config') return { kind: 'config', yaml: 'services: {}', revision: 'r1' };
    throw new Error('模拟配置校验失败');
  };
  render(<DockerComposeEditor name="demo" read={read} locked={false} onClose={close} onSave={vi.fn()} onApply={vi.fn()} />);
  const editor = within(screen.getByRole('dialog', { name: 'Compose 配置 · demo' }));
  const yaml = await editor.findByRole('textbox', { name: '配置文件' }) as HTMLTextAreaElement;
  await user.type(yaml, ' # draft');
  await user.click(editor.getByRole('button', { name: '校验配置' }));
  expect((await editor.findByRole('alert')).textContent).toContain('模拟配置校验失败');
  await user.keyboard('{Escape}');
  const discard = () => within(screen.getByRole('dialog', { name: '放弃本次修改？' }));
  await user.click(discard().getByRole('button', { name: '继续编辑' }));
  expect(yaml.value).toBe('services: {} # draft');
  expect(close).not.toHaveBeenCalled();
  await user.click(editor.getByRole('button', { name: '关闭' }));
  await user.click(discard().getByRole('button', { name: '放弃修改' }));
  expect(close).toHaveBeenCalledTimes(1);
});

it('Compose 导入从确认页返回时以表单初始值判断修改，恢复原值后直接退出', async () => {
  const user = userEvent.setup();
  const close = vi.fn();
  render(<DockerActionForm title="导入 Compose" fields={[{ name: 'name', label: '项目名称' }]}
    draft={{ name: 'demo' }} guardChanges onSubmit={vi.fn()} onClose={close} />);
  const editor = within(screen.getByRole('dialog', { name: '导入 Compose' }));
  await user.click(editor.getByRole('button', { name: '取消' }));
  await user.click(screen.getByRole('button', { name: '继续编辑' }));
  const name = editor.getByRole('textbox', { name: '项目名称' }) as HTMLInputElement;
  expect(name.value).toBe('demo');
  await user.clear(name);
  await user.click(editor.getByRole('button', { name: '取消' }));
  expect(screen.queryByRole('dialog', { name: '放弃本次修改？' })).toBeNull();
  expect(close).toHaveBeenCalledTimes(1);
});
