import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { seed } from '../src/model';
import { createTask } from '../src/engine';
import { TaskView } from '../src/TaskView';
import { ConfirmTargets } from '../src/ConfirmTargets';
import App from '../src/App';

afterEach(() => {
  cleanup();
  localStorage.clear();
});

function fixture() {
  const db = seed();
  const task = createTask(db, db.services[0], [db.targets[0]], {}, 'rebuild');
  task.status = 'success';
  task.buildSteps.forEach((step) => {
    step.status = 'success';
  });
  task.targets[0].status = 'success';
  task.targets[0].steps.forEach((step) => {
    step.status = 'success';
  });
  return task;
}
const actions = {
  inspected: 0,
  setInspected: vi.fn(),
  backLabel: '返回部署历史',
  onBack: vi.fn(),
  onCancel: vi.fn(),
  onFailure: vi.fn(),
  demoMode: false,
  onRetry: vi.fn().mockResolvedValue(undefined),
  onPrepareAgain: vi.fn(),
  onIdentity: vi.fn(),
  onCopy: vi.fn(),
  onLog: vi.fn(),
};
it('部署确认提示未配置健康检查，完成后按实际目标状态显示健康未验证', () => {
  const task = fixture();
  task.targets[0].target.health.type = 'none';
  const view = render(<ConfirmTargets task={task} />);
  expect(screen.getByText(/部署后标记为「健康未验证」/).querySelector('svg')).toBeTruthy();
  task.targets[0].target.health.type = 'http';
  view.rerender(<ConfirmTargets task={task} />);
  expect(screen.queryByText(/部署后标记为/)).toBeNull();
  task.targets[0].status = 'unverified';
  view.rerender(<TaskView {...actions} task={task} />);
  expect(screen.getByText('健康未验证').querySelector('svg')).toBeTruthy();
  expect(screen.queryByText('已部署成功')).toBeNull();
});

it('切换目标不改变未验证数量，部分失败时优先显示任务结果', () => {
  const task = fixture();
  const other = structuredClone(task.targets[0]);
  other.target.id += '-other';
  other.status = 'unverified';
  task.targets.push(other);
  const view = render(<TaskView {...actions} task={task} />);
  expect(screen.getByText('1 个目标健康未验证')).toBeTruthy();
  view.rerender(<TaskView {...actions} task={task} inspected={1} />);
  expect(screen.getByText('1 个目标健康未验证')).toBeTruthy();
  expect(screen.getByText('已部署，未执行健康检查。')).toBeTruthy();
  task.status = 'partial';
  task.targets[0].status = 'failed';
  view.rerender(<TaskView {...actions} task={task} inspected={1} />);
  expect(screen.getByText('部分完成')).toBeTruthy();
});

it('任务页成功结论在摘要中，步骤默认折叠，日志只保留级别和跟随', () => {
  const task = fixture();
  render(<TaskView {...actions} task={task} />);
  expect(screen.getByText('已部署成功')).toBeTruthy();
  expect(document.querySelector('.task-result-banner')).toBeNull();
  expect(screen.queryByRole('heading', { name: '构建详情' })).toBeNull();
  const viewer = document.querySelector('.log-viewer') as HTMLElement;
  expect(within(viewer).getByLabelText('日志级别')).toBeTruthy();
  expect(within(viewer).getByLabelText('跟随最新')).toBeTruthy();
  expect(within(viewer).queryByRole('textbox')).toBeNull();
  expect(within(viewer).queryByRole('button', { name: /复制|导出|上一处|下一处/ })).toBeNull();
  const stages = screen.getByRole('group', { name: '部署阶段' });
  const build = within(stages).getByRole('button', { name: /构建/ });
  fireEvent.mouseEnter(build);
  expect(screen.getByRole('tooltip').textContent).toContain('构建详情');
  fireEvent.mouseLeave(build);
  expect(screen.queryByRole('tooltip')).toBeNull();
  fireEvent.focus(build);
  expect(screen.getByRole('tooltip')).toBeTruthy();
  fireEvent.keyDown(build, { key: 'Escape' });
  expect(screen.queryByRole('tooltip')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '更多任务操作' }));
  expect(screen.getByRole('menuitem', { name: '导出完整日志' })).toBeTruthy();
});
it('同一阶段的子步骤交接时保留旋转外环，全部完成后再显示对勾', () => {
  const task = fixture();
  task.status = 'running';
  task.targets[0].status = 'running';
  task.targets[0].steps.forEach((step) => { step.status = 'pending'; });
  task.buildSteps[1].status = 'running';
  task.buildSteps[2].status = 'pending';
  const view = render(<TaskView {...actions} task={structuredClone(task)} />);
  const build = within(screen.getByRole('group', { name: '部署阶段' })).getByRole('button', { name: /构建/ });
  const ring = build.querySelector('.spin');
  expect(ring).toBeTruthy();
  task.buildSteps[1].status = 'success';
  view.rerender(<TaskView {...actions} task={structuredClone(task)} />);
  expect(build.querySelector('.spin')).toBe(ring);
  task.buildSteps[2].status = 'running';
  view.rerender(<TaskView {...actions} task={structuredClone(task)} />);
  expect(build.querySelector('.spin')).toBe(ring);
  task.buildSteps[2].status = 'success';
  view.rerender(<TaskView {...actions} task={structuredClone(task)} />);
  expect(build.querySelector('.spin')).toBeNull();
  expect(build.classList.contains('task-tone-success')).toBe(true);
});
it('部署中突出运行状态，取消为描边操作，失败后优先定位日志', () => {
  const task = fixture();
  task.status = 'running';
  task.targets[0].status = 'running';
  const onCancel = vi.fn();
  const view = render(<TaskView {...actions} task={task} onCancel={onCancel} />);
  expect(screen.getByText('部署中').classList.contains('deploy-running')).toBe(true);
  const cancel = screen.getByRole('button', { name: '取消部署' });
  expect(cancel.classList.contains('deploy-cancel')).toBe(true);
  expect(cancel.classList.contains('primary')).toBe(false);
  fireEvent.click(cancel);
  expect(onCancel).toHaveBeenCalledOnce();
  task.status = 'failed';
  task.targets[0].status = 'failed';
  view.rerender(<TaskView {...actions} task={task} />);
  expect(screen.getByRole('button', { name: '重试失败目标' }).classList.contains('primary')).toBe(false);
  expect(screen.getByRole('button', { name: '查看失败位置' }).classList.contains('primary')).toBe(true);
});
it('失败时收起阶段详情，定位按钮直接跳到错误日志', () => {
  const task = fixture();
  task.status = 'failed';
  task.buildSteps[1].status = 'failed';
  task.targets[0].steps.forEach((step) => {
    step.status = 'pending';
  });
  task.buildLogs = ['正在准备构建', '错误：构建命令失败'];
  render(<TaskView {...actions} task={task} />);
  expect(screen.getByText('构建部署文件失败。')).toBeTruthy();
  expect(screen.queryByRole('tooltip')).toBeNull();
  const stages = screen.getByRole('group', { name: '部署阶段' });
  expect(within(stages).getByRole('button', { name: '上传与校验 · 未执行' })).toBeTruthy();
  const stageHeaders = screen.getByRole('log').querySelectorAll('.deploy-log-phase[data-log-row] button');
  expect(stageHeaders[0].textContent).toContain('构建');
  expect(stageHeaders[1].textContent).toContain('上传与校验 · 未执行');
  expect(stageHeaders[1].querySelector('.deploy-log-duration')?.textContent).toBe('—');
  expect((stageHeaders[1] as HTMLButtonElement).disabled).toBe(true);
  fireEvent.mouseEnter(within(stages).getByRole('button', { name: '构建 · 失败' }));
  expect(screen.getByRole('tooltip').textContent).toContain('构建详情');
  fireEvent.change(screen.getByLabelText('日志级别'), { target: { value: 'error' } });
  expect(screen.queryByText('正在准备构建')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '查看失败位置' }));
  expect(screen.queryByRole('tooltip')).toBeNull();
  expect((screen.getByLabelText('日志级别') as HTMLSelectElement).value).toBe('all');
});
it('删除首页与重复上次部署入口，品牌按钮返回一键部署', () => {
  render(<App />);
  expect(screen.queryByRole('button', { name: '首页总览' })).toBeNull();
  expect(screen.queryByRole('button', { name: '重复上次部署' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '服务管理' }));
  const brand = screen.getByText('YOTOO 部署中心').closest('a')!;
  fireEvent.click(brand);
  expect(screen.getByRole('region', { name: '服务工作台' })).toBeTruthy();
});

it('多目标部分完成时，查看成功目标仍显示整个任务的部分完成状态', () => {
  const task = fixture();
  task.status = 'partial';
  task.targets.push(structuredClone(task.targets[0]));
  task.targets[1].target.id = 'another-target';
  task.targets[1].status = 'failed';
  render(<TaskView {...actions} task={task} />);
  expect(
    within(document.querySelector('.task-page-header') as HTMLElement).getByText('部分完成'),
  ).toBeTruthy();
});
