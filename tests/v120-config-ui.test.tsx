import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { DesktopAPI } from '../src/platform';
import { ToastContext } from '../src/Toast';
const bridge = vi.hoisted(() => ({
  sshAliases: vi.fn(),
  testDraft: vi.fn(),
  save: vi.fn(),
  checkTool: vi.fn(),
  detectMavens: vi.fn(),
  toolInfo: vi.fn(),
  choose: vi.fn(),
}));
vi.mock('../src/platform', async (original) => ({
  ...(await original<typeof import('../src/platform')>()),
  desktop: bridge,
}));
import { ServerForm, ServiceForm, TargetForm } from '../src/forms';
import { MoreMenu, DeleteEntity } from '../src/EntityActions';
import { BuildEnvironment, useBuildEnvironmentChecks } from '../src/BuildEnvironment';
import { seed, type Database } from '../src/model';
import { useState } from 'react';
beforeEach(() => {
  vi.clearAllMocks();
  bridge.sshAliases.mockResolvedValue({
    hosts: ['campus', 'crm'],
    warnings: ['候选列表可能不完整，可手动输入。'],
  });
  bridge.testDraft.mockResolvedValue({
    ok: true,
    output: '连接可用',
    command: 'id',
    kind: 'server',
    time: '2026-11-04T00:00:00Z',
  });
  bridge.save.mockResolvedValue(undefined);
  bridge.checkTool.mockResolvedValue('Java 21 测试版本');
  bridge.toolInfo.mockImplementation(async (id: string) => ({
    serviceId: id,
    available: true,
    tool: 'E:/tools/apache-maven/bin/mvn.cmd',
    version: 'Apache Maven 测试版本',
    workDir: 'fixture',
    javaVersion: 'Java 21',
    reason: '',
  }));
});
afterEach(cleanup);
it('更多菜单有键盘退出及禁用原因；有历史删除必须输入正确名称', async () => {
  const user = userEvent.setup(),
    remove = vi.fn().mockResolvedValue(undefined);
  const menu = render(
    <MoreMenu
      label="更多服务器操作"
      actions={[
        { label: '删除服务器', onClick: () => {}, disabled: true, reason: '正在被目标使用' },
      ]}
    />,
  );
  await user.click(screen.getByRole('button', { name: '更多服务器操作' }));
  const item = screen.getByRole('menuitem', { name: '删除服务器' });
  expect(item.hasAttribute('disabled')).toBe(true);
  expect(item.parentElement?.getAttribute('title')).toBe('正在被目标使用');
  await user.keyboard('{Escape}');
  expect(screen.queryByRole('menu')).toBeNull();
  menu.unmount();
  render(
    <DeleteEntity
      kind="服务"
      name="验收服务"
      hasHistory={true}
      reason=""
      description="删除关联配置，保留历史。"
      onClose={() => {}}
      onDelete={remove}
    />,
  );
  expect(screen.getByRole('button', { name: '删除配置' }).hasAttribute('disabled')).toBe(true);
  await user.type(screen.getByLabelText('输入名称确认删除'), '验收服务');
  await user.click(screen.getByRole('button', { name: '删除配置' }));
  expect(remove).toHaveBeenCalledOnce();
});
it('服务器表单显示别名候选且标签关联输入；草稿测试不保存配置或口令', async () => {
  const user = userEvent.setup(),
    db = seed(),
    save = vi.fn(),
    tested = vi.fn(),
    notify = vi.fn(),
    initial = { ...db.servers[0], auth: 'alias' as const };
  const { container } = render(
    <ToastContext.Provider value={notify}>
      <ServerForm initial={initial} db={db} onSave={save} onClose={() => {}} onTestResult={tested} />
    </ToastContext.Provider>,
  );
  await waitFor(() => expect(container.querySelectorAll('datalist option')).toHaveLength(2));
  expect(screen.getByLabelText('SSH 别名').tagName).toBe('INPUT');
  await user.selectOptions(screen.getByLabelText('认证方式'), 'password');
  await user.type(screen.getByLabelText('IP 地址或域名'), '192.0.2.20');
  await user.type(screen.getByLabelText('登录用户名'), 'fixture');
  await user.click(screen.getByRole('button', { name: /^验证$/ }));
  const prompt = within(screen.getByRole('dialog', { name: '验证服务器连接' }));
  await user.type(prompt.getByLabelText(/密码$/), 'not-for-storage');
  await user.click(prompt.getByRole('button', { name: /^验证$/ }));
  await waitFor(() => expect(notify).toHaveBeenCalledWith('success', '连接验证通过'));
  expect(screen.queryByText('连接可用')).toBeNull();
  expect(save).not.toHaveBeenCalled();
  expect(bridge.save).not.toHaveBeenCalled();
  expect(bridge.testDraft).toHaveBeenCalledOnce();
  expect(JSON.stringify(bridge.testDraft.mock.calls[0][0])).not.toContain('not-for-storage');
  expect(screen.queryByRole('dialog', { name: '验证服务器连接' })).toBeNull();
  expect(tested).toHaveBeenCalledOnce();
});
it('SSH 私钥验证先复用已保存口令，失败后可单独输入本次口令', async () => {
  const user = userEvent.setup();
  const db = seed();
  const server = { ...db.servers[0], auth: 'key' as const, credentialMode: 'windows' as const,
    host: '192.0.2.20', user: 'fixture', keyPath: 'E:\\ssh\\fixture' };
  db.servers = [server];
  const notify = vi.fn();
  bridge.testDraft.mockRejectedValueOnce(new Error('私钥口令错误'));
  render(<ToastContext.Provider value={notify}>
    <ServerForm initial={server} db={db} saved={[server.id]} onSave={() => {}} onClose={() => {}} />
  </ToastContext.Provider>);
  const verify = screen.getByRole('button', { name: /^验证$/ });
  await user.click(verify);
  await waitFor(() => expect(notify).toHaveBeenCalledWith('error', '连接验证失败', expect.stringContaining('私钥口令错误')));
  expect(bridge.testDraft).toHaveBeenLastCalledWith(server, undefined);
  await user.click(verify);
  const prompt = within(screen.getByRole('dialog', { name: '验证服务器连接' }));
  await user.type(prompt.getByLabelText(/私钥口令$/), 'only-this-check');
  await user.click(prompt.getByRole('button', { name: /^验证$/ }));
  await waitFor(() => expect(notify).toHaveBeenLastCalledWith('success', '连接验证通过'));
  expect(bridge.testDraft).toHaveBeenLastCalledWith(server, 'only-this-check');
  expect(bridge.save).not.toHaveBeenCalled();
});
it('本机构建路径浏览以项目根目录开始，保留项目相对路径和手动编辑', async () => {
  const user = userEvent.setup();
  const db = seed();
  const root = 'E:\\projects\\project';
  render(<ServiceForm initial={{ ...db.services[0], root }} db={db} onSave={() => {}} onClose={() => {}} onNotify={() => {}} />);
  bridge.choose.mockResolvedValueOnce('e:\\Projects\\project\\module');
  await user.click(screen.getByRole('button', { name: '浏览… 构建工作目录' }));
  expect(bridge.choose).toHaveBeenLastCalledWith('directory', root);
  expect((screen.getByLabelText('构建工作目录') as HTMLInputElement).value).toBe('module');
  bridge.choose.mockResolvedValueOnce(null);
  await user.click(screen.getByRole('button', { name: '浏览… 构建工作目录' }));
  expect((screen.getByLabelText('构建工作目录') as HTMLInputElement).value).toBe('module');
  const output = screen.getByLabelText('产物目录') as HTMLInputElement;
  await user.clear(output);
  await user.type(output, 'target-not-yet-created');
  expect(screen.getByText(/本地 JAR · .*target-not-yet-created/)).toBeTruthy();
});
it('本机 Maven 按需检测，PATH 扫描后通过提示反馈并收录新路径', async () => {
  const seedDb = seed(), api = bridge as unknown as DesktopAPI, user = userEvent.setup();
  const notify = vi.fn();
  function Fixture() {
    const [db, setDb] = useState<Database>(seedDb);
    const checks = useBuildEnvironmentChecks(api, db, true);
    return <BuildEnvironment api={api} db={db} checks={checks} onChangeMaven={setDb} onNotify={notify}
      onAdd={() => {}} onScan={() => {}} onDelete={() => {}} deletionReason={() => ''} />;
  }
  render(<Fixture />);
  await waitFor(() => expect(bridge.checkTool).toHaveBeenCalledTimes(seedDb.jdks.length));
  const jdkPanel = screen.getByRole('tabpanel', { name: 'JDK 管理' });
  await user.click(within(jdkPanel).getByRole('row', { name: 'JDK ' + seedDb.jdks[0].name }));
  expect(jdkPanel.querySelector('.compact-detail-row')).toBeNull();
  await user.click(screen.getByRole('tab', { name: 'Maven 管理' }));
  expect(screen.getByRole('row', { name: 'Maven maven-3.6.1' })).toBeTruthy();
  await user.click(screen.getByRole('button', { name: '添加 Maven' }));
  const dialog = screen.getByRole('dialog', { name: '添加 Maven' });
  const mavenPath = 'E:/tools/apache-maven/bin/mvn.cmd';
  await user.type(within(dialog).getByLabelText('名称'), 'Apache Maven 3.9');
  await user.type(within(dialog).getByLabelText('Maven 可执行文件'), mavenPath);
  await user.click(within(dialog).getByRole('button', { name: /^添加$/ }));
  const row = screen.getByRole('row', { name: 'Maven Apache Maven 3.9' });
  expect(bridge.toolInfo).not.toHaveBeenCalled();
  bridge.checkTool.mockResolvedValueOnce('Apache Maven 3.9.9');
  await user.click(within(row).getByRole('button', { name: /更多 Maven 操作/ }));
  await user.click(screen.getByRole('menuitem', { name: '检测版本' }));
  expect(await within(row).findByText('Maven 3.9.9')).toBeTruthy();
  expect(bridge.checkTool).toHaveBeenLastCalledWith('maven', mavenPath);
  await user.click(within(row).getByRole('button', { name: /更多 Maven 操作/ }));
  expect(screen.queryByRole('menuitem', { name: '设为默认' })).toBeNull();
  await user.keyboard('{Escape}');
  bridge.detectMavens.mockResolvedValueOnce([{ name: 'PATH Maven', path: 'E:/tools/path-maven/bin/mvn.cmd' }]);
  await user.click(screen.getByRole('button', { name: '更多 Maven 管理操作' }));
  await user.click(screen.getByRole('menuitem', { name: '检测 PATH 中的 Maven' }));
  expect(await screen.findByRole('row', { name: 'Maven PATH Maven' })).toBeTruthy();
  expect(notify).toHaveBeenCalledWith('info', 'PATH 检测完成', '已收录尚未登记的 Maven。');
  expect(screen.queryByText('PATH 检测完成')).toBeNull();
  expect(screen.queryByLabelText('检测使用的 JDK')).toBeNull();
});

it('服务默认使用系统 PATH，可验证尚未保存的指定 Maven', async () => {
  const db = seed(), save = vi.fn(), notify = vi.fn(), user = userEvent.setup();
  const path = 'E:/tools/apache-maven/bin/mvn.cmd';
  db.mavens = [{ name: 'Maven 3.9', path }];
  const initial = { ...db.services[0], tool: 'auto' as const, useDefaultMaven: undefined, mavenPath: '' };
  render(<ServiceForm initial={initial} db={db} onSave={save} onClose={() => {}} onNotify={notify} />);
  const choice = screen.getByLabelText('本机 Maven') as HTMLSelectElement;
  expect(choice.value).toBe('');
  expect(within(choice).queryByRole('option', { name: /默认 Maven/ })).toBeNull();
  await user.selectOptions(choice, within(choice).getByRole('option', { name: 'Maven 3.9' }));
  const verify = screen.getByRole('button', { name: '验证' });
  expect(within(verify.parentElement!).getAllByRole('button').map((button) => button.textContent)).toEqual(['取消', '验证', '保存配置']);
  await user.click(verify);
  await waitFor(() => expect(notify).toHaveBeenCalledWith('success', '构建配置验证通过'));
  expect(screen.queryByText('构建配置验证通过')).toBeNull();
  expect(screen.queryByText('Apache Maven 测试版本')).toBeNull();
  expect(bridge.toolInfo).toHaveBeenCalledWith(initial.id, expect.objectContaining({ mavenPath: path, tool: 'auto' }));
  expect(save).not.toHaveBeenCalled();
  bridge.toolInfo.mockRejectedValueOnce(new Error('找不到 Maven'));
  await user.click(verify);
  await waitFor(() => expect(notify).toHaveBeenLastCalledWith('error', '构建配置验证失败', '找不到 Maven'));
  expect(save).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: '保存配置' }));
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ mavenPath: path }));
});

it('部署目标只在最后一步保存，日志观察只在健康检查页显示', async () => {
  const db = seed(),
    save = vi.fn(),
    user = userEvent.setup();
  const { container } = render(
    <TargetForm initial={db.targets[0]} db={db} onSave={save} onClose={() => {}} />,
  );
  const logSections = screen.getAllByText('部署后日志观察');
  expect(logSections).toHaveLength(1);
  const [logs] = logSections;
  expect(logs.closest('[hidden]')).toBeTruthy();
  expect(screen.queryByRole('button', { name: '上一步' })).toBeNull();
  await user.clear(screen.getByLabelText('环境名称'));
  await user.type(screen.getByLabelText('环境名称'), '验收环境{Enter}');
  for (const name of ['运行方式', '健康检查', '备份与安全']) {
    expect(screen.queryByRole('button', { name: '保存配置' })).toBeNull();
    fireEvent.submit(container.querySelector('form')!);
    expect(save).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: '下一步' }));
    const tab = screen.getByRole('tab', { name, selected: true });
    expect(document.activeElement).toBe(tab);
    expect(Boolean(logs.closest('[hidden]'))).toBe(name !== '健康检查');
  }
  expect(screen.queryByRole('button', { name: '下一步' })).toBeNull();
  await user.click(screen.getByRole('button', { name: '上一步' }));
  expect(screen.getByRole('tab', { name: '健康检查', selected: true })).toBeTruthy();
  await user.click(screen.getByRole('tab', { name: '基本信息' }));
  expect((screen.getByLabelText('环境名称') as HTMLInputElement).value).toBe('验收环境');
  await user.click(screen.getByRole('tab', { name: '备份与安全' }));
  await user.click(screen.getByRole('button', { name: '保存配置' }));
  expect(save).toHaveBeenCalledOnce();
  expect(save.mock.calls[0][0].name).toBe('验收环境');
});
it('普通JAR自动观察必须配置日志路径，校验失败会返回健康检查并展开设置', async () => {
  const db = seed(),
    initial = db.targets.find((t) => t.mode === 'jar')!,
    save = vi.fn(),
    user = userEvent.setup();
  render(<TargetForm initial={initial} db={db} onSave={save} onClose={() => {}} />);
  await user.click(screen.getByRole('tab', { name: '健康检查' }));
  const logs = screen.getByText('部署后日志观察');
  await user.click(logs);
  await user.click(screen.getByRole('switch', { name: '健康未验证时自动观察日志' }));
  await user.click(logs);
  await user.click(screen.getByRole('button', { name: '下一步' }));
  await user.click(screen.getByRole('button', { name: '保存配置' }));
  expect(save).not.toHaveBeenCalled();
  expect(screen.getByRole('tab', { name: '健康检查', selected: true })).toBeTruthy();
  expect(logs.closest('details')?.open).toBe(true);
  expect(screen.getByRole('alert').textContent).toContain('应用日志绝对路径');
  await user.type(screen.getByLabelText('应用日志绝对路径'), '/var/log/应用.log');
  await user.clear(screen.getByLabelText('默认观察时间（秒）'));
  await user.type(screen.getByLabelText('默认观察时间（秒）'), '90');
  await user.click(screen.getByRole('button', { name: '下一步' }));
  await user.click(screen.getByRole('button', { name: '保存配置' }));
  expect(save.mock.calls[0][0].observation).toEqual({ enabled: true, duration: 90 });
});
