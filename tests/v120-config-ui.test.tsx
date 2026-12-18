import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { DesktopAPI } from '../src/platform';
import { ToastContext } from '../src/Toast';
const bridge = vi.hoisted(() => ({
  sshAliases: vi.fn(),
  testDraft: vi.fn(),
  save: vi.fn(),
  verifyInstallation: vi.fn(),
  checkTool: vi.fn(),
  detectMavens: vi.fn(),
  toolInfo: vi.fn(),
  checkServicePaths: vi.fn(),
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
import type { ServicePathIssues } from '../src/service-paths';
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
  bridge.checkServicePaths.mockResolvedValue({});
  bridge.verifyInstallation.mockResolvedValue('Apache Maven 3.9.8');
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
it('有关联目标的服务器修改 SSH 配置文件也直接保存', async () => {
  const db = seed(), user = userEvent.setup(), save = vi.fn();
  const initial = { ...db.servers[0], auth: 'alias' as const, sshConfigFile: 'C:\\example\\old.conf' };
  db.servers[0] = initial;
  db.targets = [{ ...db.targets[0], name: '正式验收目标', serverId: initial.id, production: true }];
  render(<ServerForm initial={initial} db={db} onSave={save} onClose={() => {}} />);
  const file = screen.getByLabelText('SSH 配置文件（可选）');
  fireEvent.change(file, { target: { value: 'C:\\example\\new.conf' } });
  await user.click(screen.getByRole('button', { name: '保存配置' }));
  expect(screen.queryByRole('dialog', { name: '确认变更服务器连接' })).toBeNull();
  expect(save).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ sshConfigFile: 'C:\\example\\new.conf' }));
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
  fireEvent.blur(output);
  expect(bridge.checkServicePaths).toHaveBeenLastCalledWith(expect.objectContaining({ jarDir: 'target-not-yet-created' }));
});
it('路径检查过期结果不可覆盖新输入，成功时静默，产物尚未生成允许保存', async () => {
  const db = seed(), save = vi.fn(), user = userEvent.setup();
  render(<ServiceForm initial={db.services[0]} db={db} onSave={save} onClose={() => {}} onNotify={() => {}} />);
  const work = screen.getByLabelText('构建工作目录');
  const jar = screen.getByLabelText('本地 JAR 文件名');
  let first!: (issues: ServicePathIssues) => void;
  bridge.checkServicePaths.mockImplementationOnce(() => new Promise<ServicePathIssues>((resolve) => { first = resolve; }));
  fireEvent.change(work, { target: { value: 'wrong' } });
  fireEvent.blur(work);
  expect(await screen.findByRole('status', { name: '构建工作目录检查中' })).toBeTruthy();
  fireEvent.change(work, { target: { value: '.' } });
  fireEvent.blur(work);
  await waitFor(() => expect(screen.queryByRole('status', { name: '构建工作目录检查中' })).toBeNull());
  first({ workDir: { status: 'error', message: '未找到目录', path: 'C:\\example\\wrong' } });
  bridge.checkServicePaths.mockResolvedValue({ jarDir: { status: 'warning', message: '未找到目录或尚未构建', path: 'C:\\example\\target' } });
  fireEvent.change(jar, { target: { value: 'new.jar' } });
  fireEvent.blur(jar);
  expect(await screen.findByRole('button', { name: '产物目录：未找到目录或尚未构建' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: /本地 JAR 文件名：/ })).toBeNull();
  bridge.checkServicePaths.mockResolvedValue({ jarName: { status: 'warning', message: '未找到 JAR 或尚未构建', path: 'C:\\example\\target\\newer.jar' } });
  fireEvent.change(jar, { target: { value: 'newer.jar' } });
  fireEvent.blur(jar);
  expect(await screen.findByRole('button', { name: '本地 JAR 文件名：未找到 JAR 或尚未构建' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: /产物目录：/ })).toBeNull();
  expect(screen.queryByRole('button', { name: /构建工作目录：/ })).toBeNull();
  await user.click(screen.getByRole('button', { name: '保存配置' }));
  await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({ workDir: '.', jarName: 'newer.jar' })));
});
it('已有服务打开就检查目录，验证和保存均拦截无效构建目录，产物警告仍可保存', async () => {
  const db = seed(), user = userEvent.setup(), save = vi.fn(), notify = vi.fn();
  const initial = { ...db.services[0], root: 'C:\\example\\missing', workDir: '.' };
  bridge.checkServicePaths.mockResolvedValue({ root: { status: 'error', message: '未找到目录', path: initial.root } });
  render(<ServiceForm initial={initial} db={db} onSave={save} onClose={() => {}} onNotify={notify} />);
  expect(await screen.findByRole('button', { name: '项目根目录：未找到目录' })).toBeTruthy();
  await user.click(screen.getByRole('button', { name: /^验证$/ }));
  await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('项目根目录')));
  expect(screen.getByLabelText('项目根目录').getAttribute('aria-invalid')).toBe('true');
  expect(bridge.toolInfo).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: '保存配置' }));
  await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('项目根目录')));
  expect(screen.getByLabelText('项目根目录').getAttribute('aria-invalid')).toBe('true');
  expect(save).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(screen.getByLabelText('项目根目录'));

  bridge.checkServicePaths.mockResolvedValue({ workDir: { status: 'error', message: '未找到目录', path: 'C:\\example\\missing-module' } });
  fireEvent.change(screen.getByLabelText('项目根目录'), { target: { value: 'C:\\example' } });
  await user.click(screen.getByRole('button', { name: '保存配置' }));
  await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('构建工作目录')));
  expect(screen.getByLabelText('构建工作目录').getAttribute('aria-invalid')).toBe('true');
  expect(save).not.toHaveBeenCalled();

  bridge.checkServicePaths.mockResolvedValue({ jarDir: { status: 'warning', message: '未找到目录或尚未构建', path: 'C:\\example\\target' } });
  bridge.toolInfo.mockRejectedValueOnce(new Error("ENOENT: no such file or directory, stat 'C:\\example'"));
  await user.click(screen.getByRole('button', { name: /^验证$/ }));
  await waitFor(() => expect(notify).toHaveBeenLastCalledWith('error', '构建配置验证失败', '找不到构建所需的目录或程序，请检查项目目录、JDK 和 Maven 配置。'));
  await user.click(screen.getByRole('button', { name: '保存配置' }));
  await waitFor(() => expect(save).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ root: 'C:\\example' })));
});
it('JDK 重新定位失败不改引用，修复后同步服务，禁止直接删除', async () => {
  const data = seed(), api = bridge as unknown as DesktopAPI, user = userEvent.setup();
  data.jdks = [{ name: '旧工具', path: 'D:/bad' }];
  data.services[0].jdk = '旧工具';
  bridge.checkTool.mockRejectedValueOnce(new Error('缺少 javac'));
  function Fixture() {
    const [db, setDb] = useState(data);
    const checks = useBuildEnvironmentChecks(api, db, true);
    return <BuildEnvironment api={api} db={db} checks={checks} onChange={setDb} onNotify={() => {}} />;
  }
  render(<Fixture />);
  await screen.findByText('不可用');
  await user.click(screen.getByRole('button', { name: /更多 JDK 操作/ }));
  expect(screen.getByRole('menuitem', { name: '删除 JDK 配置' }).hasAttribute('disabled')).toBe(true);
  await user.click(screen.getByRole('menuitem', { name: '重新定位安装目录' }));
  bridge.verifyInstallation.mockRejectedValueOnce(new Error('缺少 javac'));
  const form = within(screen.getByRole('dialog'));
  await user.click(form.getByText('保存'));
  await form.findByText('缺少 javac');
  expect(bridge.save).not.toHaveBeenCalled();
  fireEvent.change(form.getByLabelText('JDK 安装目录'), { target: { value: 'D:/new/bin/java.exe' } });
  fireEvent.change(form.getByLabelText('名称'), { target: { value: '已修复' } });
  await user.click(form.getByText('保存'));
  await screen.findByRole('row', { name: 'JDK 已修复' });
  expect(bridge.save.mock.calls[0][0].jdks).toEqual([{ name: '已修复', path: 'D:/new' }]);
  expect(bridge.save.mock.calls[0][0].services[0].jdk).toBe('已修复');
});

it('本机 Maven 按需检测，PATH 扫描后勾选收录新路径', async () => {
  const seedDb = seed(), api = bridge as unknown as DesktopAPI, user = userEvent.setup();
  const notify = vi.fn();
  function Fixture() {
    const [db, setDb] = useState<Database>(seedDb);
    const checks = useBuildEnvironmentChecks(api, db, true);
    return <BuildEnvironment api={api} db={db} checks={checks} onChange={setDb} onNotify={notify} />;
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
  const row = await screen.findByRole('row', { name: 'Maven Apache Maven 3.9' });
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
  const scan = await screen.findByRole('dialog', { name: 'Maven 扫描结果' });
  expect(screen.queryByRole('row', { name: 'Maven PATH Maven' })).toBeNull();
  await user.click(within(scan).getByRole('checkbox'));
  await user.click(within(scan).getByText('收录所选'));
  expect(await screen.findByRole('row', { name: 'Maven PATH Maven' })).toBeTruthy();
  expect(notify).toHaveBeenCalledWith('success', '已添加 1 个 Maven');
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
  const first = screen.getByRole('tab', { name: '基本信息' });
  first.focus();
  await user.keyboard('{ArrowRight}{End}');
  await user.click(screen.getByRole('tab', { name: '备份与安全' }));
  expect(first.getAttribute('aria-selected')).toBe('true');
  expect(screen.getByRole('tab', { name: '备份与安全' })).toHaveProperty('disabled', true);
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
  await user.click(screen.getByRole('button', { name: '上一步' }));
  await user.click(screen.getByRole('button', { name: '上一步' }));
  expect((screen.getByLabelText('环境名称') as HTMLInputElement).value).toBe('验收环境');
  for (let step = 0; step < 3; step++) await user.click(screen.getByRole('button', { name: '下一步' }));
  await user.click(screen.getByRole('button', { name: '保存配置' }));
  expect(save).toHaveBeenCalledOnce();
  expect(save.mock.calls[0][0].name).toBe('验收环境');
});
it('运行方式切换保留两边草稿和共用超时，保存只采用选中方式', async () => {
  const db = seed(), user = userEvent.setup(), save = vi.fn();
  const initial = { ...db.targets[0], mode: 'jar' as const, stop: './example.jar stop', start: './example.jar start',
    container: '', containerJar: '', health: { ...db.targets[0].health, type: 'none' as const } };
  render(<TargetForm initial={initial} db={db} onSave={save} onClose={() => {}} />);
  await user.click(screen.getByRole('button', { name: '下一步' }));
  const run = within(screen.getByRole('tabpanel', { name: '运行方式' }));
  const jar = run.getByRole('radio', { name: '普通 JAR' }), docker = run.getByRole('radio', { name: 'Docker JAR' });
  fireEvent.change(run.getByLabelText('停止命令'), { target: { value: './custom.jar stop' } });
  expect(run.getByText('高级', { exact: true }).closest('details')?.open).toBe(true);
  fireEvent.change(run.getByLabelText('替代重启命令'), { target: { value: './custom.jar restart' } });
  fireEvent.change(run.getByLabelText('远程命令超时'), { target: { value: '60' } });
  await user.click(docker);
  fireEvent.change(run.getByLabelText('容器名称'), { target: { value: 'example-container' } });
  fireEvent.change(run.getByLabelText('容器内 JAR 路径'), { target: { value: '/app/example.jar' } });
  expect(run.getByLabelText('远程命令超时')).toHaveProperty('value', '60');
  await user.click(jar);
  expect(run.getByLabelText('停止命令')).toHaveProperty('value', './custom.jar stop');
  expect(run.getByLabelText('替代重启命令')).toHaveProperty('value', './custom.jar restart');
  await user.click(docker);
  expect(run.getByLabelText('容器名称')).toHaveProperty('value', 'example-container');
  await user.click(screen.getByRole('button', { name: '下一步' }));
  await user.click(screen.getByRole('button', { name: '下一步' }));
  await user.click(screen.getByRole('button', { name: '保存配置' }));
  expect(save).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ mode: 'docker', commandTimeout: 60,
    container: 'example-container', containerJar: '/app/example.jar', stop: '', start: '', restart: '', chmod: false }));
});
it('普通JAR自动观察未配置日志路径时下一步停在健康检查', async () => {
  const db = seed(),
    initial = db.targets.find((t) => t.mode === 'jar')!,
    save = vi.fn(),
    user = userEvent.setup();
  render(<TargetForm initial={initial} db={db} onSave={save} onClose={() => {}} />);
  await user.click(screen.getByRole('button', { name: '下一步' }));
  await user.click(screen.getByRole('button', { name: '下一步' }));
  const logs = screen.getByText('部署后日志观察');
  await user.click(logs);
  await user.click(screen.getByRole('switch', { name: '健康未验证时自动观察日志' }));
  await user.click(logs);
  await user.click(screen.getByRole('button', { name: '下一步' }));
  expect(screen.queryByRole('button', { name: '保存配置' })).toBeNull();
  expect(save).not.toHaveBeenCalled();
  expect(screen.getByRole('tab', { name: '健康检查', selected: true })).toBeTruthy();
  expect(screen.getByText('请填写有效的应用日志绝对路径')).toBeTruthy();
  await user.type(screen.getByLabelText('应用日志绝对路径'), '/var/log/应用.log');
  await user.click(logs);
  await user.clear(screen.getByLabelText('默认观察时间（秒）'));
  await user.type(screen.getByLabelText('默认观察时间（秒）'), '90');
  await user.click(screen.getByRole('button', { name: '下一步' }));
  await user.click(screen.getByRole('button', { name: '保存配置' }));
  expect(save.mock.calls[0][0].observation).toEqual({ enabled: true, duration: 90 });
});
