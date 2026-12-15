import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { LogAccumulator, logLevel, type LogLine } from '../src/log-model';
import { VirtualLogs } from '../src/LogViewer';
import type { DeploymentLog } from '../src/deployment-log';
import { LogWrapContext } from '../src/log-wrap';
import { ToastContext } from '../src/Toast';
import { HistoryLogViewer } from '../src/HistoryLogViewer';
afterEach(() => {
  cleanup();
  window.getSelection()?.removeAllRanges();
});
it('部署日志可展开原始输出、复制命令，并保留已完成的上传条', () => {
  const onCopy = vi.fn();
  const deployment: DeploymentLog = {
    running: false,
    onCopy,
    stages: [
      {
        name: '构建', status: 'success', duration: '2.0 秒', summary: '已完成', unreached: false,
        steps: [{ key: 'build', label: '构建部署文件', status: 'success', elapsed: 2 }],
      },
      {
        name: '上传与校验', status: 'success', duration: '1.0 秒', summary: '已完成', unreached: false,
        steps: [{ key: 'upload', label: '上传文件', status: 'success', elapsed: 1 }],
      },
      {
        name: '检查', status: 'success', duration: '1.0 秒', summary: '已完成', unreached: false,
        steps: [{ key: 'health', label: '健康检查', status: 'success', elapsed: 1 }],
      },
    ],
  };
  render(<VirtualLogs compact deployment={deployment} entries={[
    { id: 'build:0', text: '执行命令（本机）：mvnw.cmd package', stepKey: 'build', source: 'local', kind: 'command', time: 1000 },
    { id: 'build:40', text: '[INFO] BUILD SUCCESS', stepKey: 'build', kind: 'output', time: 1500 },
    { id: 'target:0', text: '上传完成 · 100% · 1.0 / 1.0 MB', stepKey: 'upload', kind: 'upload' },
    { id: 'target:40', text: '执行命令（远端）：sha256sum -- upload.jar', stepKey: 'upload', source: 'remote', kind: 'command', time: 2000 },
    { id: 'target:90', text: '\x1b[0;32mHTTP GET 返回 200（仅 2xx 通过）\x1b[0m', stepKey: 'health', time: 2500 },
    { id: 'target:130', text: '本机健康检查第 1 次：通过', stepKey: 'health', time: 2600 },
    { id: 'target:170', text: '目标结果：健康检查通过。', stepKey: 'health', time: 2700 },
  ]} />);
  expect(screen.queryByText('[INFO] BUILD SUCCESS')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: /命令输出.*1 行/ }));
  const mavenOutput = screen.getByText('[INFO] BUILD SUCCESS').closest('.deploy-log-row')!;
  expect(mavenOutput.hasAttribute('data-maven-output')).toBe(true);
  expect(mavenOutput.querySelector('time')).toBeNull();
  const maven = screen.getByText('mvnw.cmd package');
  expect(maven.closest('.deploy-log-row')?.querySelector('time')).toBeNull();
  const remote = screen.getByText('sha256sum -- upload.jar');
  expect(remote.closest('.deploy-log-row')?.querySelector('time')).toBeTruthy();
  expect(remote.parentElement?.querySelector('span')?.textContent).toBe('远端 · bash');
  fireEvent.click(maven.parentElement!.querySelector('button')!);
  expect(onCopy).toHaveBeenCalledWith('mvnw.cmd package');
  expect(screen.getByRole('progressbar', { name: '最终文件上传进度' }).getAttribute('value')).toBe('100');
  for (const text of ['本机健康检查第 1 次：通过', '目标结果：健康检查通过。']) {
    const row = screen.getByText(text).closest('.deploy-log-row') as HTMLElement;
    expect(within(row).getByRole('img', { name: '已完成' })).toBeTruthy();
  }
  const response = screen.getByText('HTTP GET 返回 200（仅 2xx 通过）').closest('.deploy-log-row') as HTMLElement;
  expect(within(response).queryByRole('img', { name: '已完成' })).toBeNull();
});
it('分片和重叠实时数据只合并一次，中文字节偏移与旧行引用保持稳定', () => {
  const c = new LogAccumulator();
  c.append('build', '中', 0, { time: 1, step: '构建' });
  const old = c.entries[0];
  c.append('build', '中文\n', 0, { time: 2, step: '构建' });
  expect(c.entries.map((l) => l.text)).toEqual(['中文']);
  expect(old.text).toBe('中');
  c.append('build', '[ERROR] 失败\n', 7, { time: 3, step: '检查' });
  expect(c.entries).toHaveLength(2);
  expect(c.entries[1]).toMatchObject({ id: 'build:7', time: 3 });
  expect(logLevel('[WARNING] test')).toBe('warning');
  expect(logLevel('普通信息')).toBe('info');
  expect(logLevel('[ERROR] 失败')).toBe('error');
});
it('日志头的显式级别优先于正文里的错误或警告关键词', () => {
  expect(logLevel('2026-12-15 14:27:31.042 INFO 13635 --- WebSocketSession[0 transport error]')).toBe('info');
  expect(logLevel('2026-12-15T06:27:31.042123456Z 2026-12-15 14:27:31.042 WARN 连接出现 error')).toBe('warning');
  expect(logLevel('\x1b[32m[INFO]\x1b[0m Resolving error handler')).toBe('info');
  expect(logLevel('2026-12-15T14:27:31.042+08:00 ERROR 连接失败')).toBe('error');
  expect(logLevel('远程检查失败，请查看详细日志')).toBe('error');
});
it('实时日志在控制码分片期间显示可读文字，拼接后保留原始字节位置', () => {
  const collector = new LogAccumulator();
  const first = '原文\x1b[3';
  const start = Buffer.byteLength(first);
  collector.append('live', first, 0);
  const { rerender } = render(<VirtualLogs entries={[...collector.entries]} grouped={false} />);
  expect(screen.getByText('原文')).toBeTruthy();

  const rest = '2m继续\x1b[0m\n';
  collector.append('live', rest + '下一行\n', start);
  rerender(<VirtualLogs entries={[...collector.entries]} grouped={false} />);
  expect(screen.getByText('原文继续')).toBeTruthy();
  expect(collector.entries).toMatchObject([
    { id: 'live:0', text: '原文\x1b[32m继续\x1b[0m' },
    { id: `live:${start + Buffer.byteLength(rest)}`, text: '下一行' },
  ]);
});
it('历史日志把 ANSI 超链接与颜色码显示为文字，保留普通方括号', () => {
  render(<HistoryLogViewer lines={[
    '错误 \x1b]8;;https://example.invalid\x1b\\详情\x1b]8;;\x1b\\ [32m',
    '\x1b[32m中文\x1b[0m',
  ]} />);
  expect(screen.getByText('错误 详情 [32m').className).toBe('log-error');
  expect(screen.getByText('中文')).toBeTruthy();
});
it('线上日志仅显示原始正文，保留级别颜色和读屏文字', () => {
  const text = '2026-12-15T00:00:00.802766302Z WARN 应用日志';
  const entries = [{ id: 'online:0', text, time: Date.parse('2026-12-15T06:17:54Z') }];
  const { container, rerender } = render(<VirtualLogs grouped={false} entries={entries} showLineMetadata={false} />);
  expect(container.querySelector('.log-line time')).toBeNull();
  expect(container.querySelector('.log-line .log-level')).toBeNull();
  expect(container.querySelector('.log-line.warning .sr-only')?.textContent?.trim()).toBe('警告');
  expect(screen.getByText(text)).toBeTruthy();
  rerender(<VirtualLogs grouped={false} entries={entries} />);
  expect(container.querySelector('.log-line time')).not.toBeNull();
  expect(container.querySelector('.log-line .log-level')).not.toBeNull();
});
it('复制全部已加载日志由全局提醒反馈，保留当前筛选和日志内容', async () => {
  const user = userEvent.setup();
  const notify = vi.fn();
  const write = vi.spyOn(navigator.clipboard, 'writeText');
  render(<ToastContext.Provider value={notify}>
    <VirtualLogs grouped={false} entries={[
      { id: '1', text: '普通日志' },
      { id: '2', text: '[ER\x1b[31mROR] 失败\x1b[0m日志' },
    ]} />
  </ToastContext.Provider>);
  await user.selectOptions(screen.getByRole('combobox', { name: '日志级别' }), 'error');
  await user.type(screen.getByRole('textbox', { name: '搜索日志' }), '失败日志');
  expect(screen.getByRole('status').textContent).toContain('1 处命中');
  const copy = screen.getByRole('button', { name: '复制已加载日志' });
  await user.click(copy);
  expect(write).toHaveBeenCalledWith('普通日志\n[ERROR] 失败日志');
  expect(notify).toHaveBeenLastCalledWith('success', '已复制全部已加载日志');
  write.mockRejectedValueOnce(new Error('剪贴板不可用'));
  await user.click(copy);
  expect(notify).toHaveBeenLastCalledWith('error', '复制失败', expect.stringContaining('Ctrl+C'));
  expect(screen.queryByText(/已复制全部已加载日志|复制失败/)).toBeNull();
  expect(screen.queryByText('普通日志')).toBeNull();
  expect(screen.getByText('[ERROR] 失败日志')).toBeTruthy();
  write.mockRestore();
});
it('上万行只渲染可见窗口，搜索可跳转，错误和警告有文字标记', async () => {
  const user = userEvent.setup(),
    lines: LogLine[] = Array.from({ length: 12000 }, (_, i) => ({
      id: String(i),
      text: i === 4321 ? '[ERROR] 唯一错误' : i === 7000 ? '[WARNING] 警告信息' : '普通信息 ' + i,
      step: '构建产物',
      time: 1000 + i,
    }));
  const { container } = render(<VirtualLogs entries={lines} />);
  expect(container.querySelectorAll('[data-log-line]').length).toBeLessThan(50);
  await user.type(screen.getByRole('textbox', { name: '搜索日志' }), '唯一错误');
  expect(screen.getByRole('status').textContent).toContain('1 处命中');
  await user.click(screen.getByRole('button', { name: '下一处' }));
  expect(screen.getByText('[ERROR] 唯一错误')).toBeTruthy();
  expect(screen.getAllByText('错误').length).toBeGreaterThan(0);
  await user.selectOptions(screen.getByRole('combobox', { name: '日志级别' }), 'warning');
  expect(container.querySelectorAll('[data-log-line]').length).toBe(2);
  expect(screen.getByText('警告')).toBeTruthy();
  await user.click(screen.getByRole('button', { name: '收起 · 构建产物' }));
  expect(container.querySelectorAll('[data-log-line]').length).toBe(0);
});
it.each([false, true])('紧凑模式 %s 的日志选区不会插入提示或随输出刷新', (compact) => {
  const first: LogLine[] = [{ id: 'one', text: '可复制的原始日志' }];
  const { container, rerender } = render(<VirtualLogs compact={compact} entries={first} />);
  const beforeSelection = container.textContent;
  const node = screen.getByText('可复制的原始日志'),
    range = document.createRange();
  range.selectNodeContents(node);
  window.getSelection()?.addRange(range);
  fireEvent(document, new Event('selectionchange'));
  expect(container.textContent).toBe(beforeSelection);
  rerender(<VirtualLogs compact={compact} entries={[...first, { id: 'two', text: '后来的日志' }]} />);
  expect(screen.getByText('可复制的原始日志')).toBe(node);
  expect(window.getSelection()?.toString()).toBe('可复制的原始日志');
  expect(screen.queryByText('后来的日志')).toBeNull();
  window.getSelection()?.removeAllRanges();
  fireEvent(document, new Event('selectionchange'));
  expect(screen.getByText('后来的日志')).toBeTruthy();
  expect(screen.getAllByText('时间未记录')).toHaveLength(2);
});

it('隐藏日志页签不计算滚动位置，恢复后跟随最新；暂停跟随则保留查看位置', () => {
  const lines: LogLine[] = Array.from({ length: 100 }, (_, i) => ({
    id: String(i),
    text: '日志' + i,
    step: '构建',
  }));
  const { container, rerender } = render(<VirtualLogs entries={lines} />);
  const viewport = container.querySelector<HTMLElement>('.log-viewport')!;
  let position = viewport.scrollTop,
    writes = 0;
  Object.defineProperty(viewport, 'scrollTop', {
    configurable: true,
    get: () => position,
    set: (value: number) => {
      position = value;
      writes++;
    },
  });
  Object.defineProperty(viewport, 'scrollHeight', { configurable: true, value: 102 * 28 });
  Object.defineProperty(viewport, 'clientHeight', { configurable: true, value: 420 });
  const more = [...lines, { id: 'new', text: '新增日志', step: '构建' }];
  rerender(<VirtualLogs active={false} entries={more} />);
  expect(writes).toBe(0);
  rerender(<VirtualLogs active={true} entries={more} />);
  expect(position).toBe(102 * 28 - 420);
  viewport.scrollTop = 112;
  fireEvent.scroll(viewport);
  expect((screen.getByLabelText('跟随最新') as HTMLInputElement).checked).toBe(false);
  const later = [...more, { id: 'later', text: '更多日志', step: '构建' }];
  writes = 0;
  rerender(<VirtualLogs active={false} entries={later} />);
  expect(writes).toBe(0);
  rerender(<VirtualLogs active={true} entries={later} />);
  expect(position).toBe(112);
});

it('真实滚动内容包含可变高进度区和滚动条时，跟随底部不使用固定附加高度', () => {
  const entries = Array.from({ length: 100 }, (_, i) => ({
    id: String(i),
    text: '日志' + i,
    step: '上传',
  }));
  const { container, rerender } = render(
    <VirtualLogs entries={entries} trailing={<div>动态上传状态</div>} />,
  );
  const viewport = container.querySelector<HTMLElement>('.log-viewport')!;
  Object.defineProperty(viewport, 'scrollHeight', { configurable: true, value: 3200 });
  Object.defineProperty(viewport, 'clientHeight', { configurable: true, value: 383 });
  rerender(
    <VirtualLogs
      entries={[...entries, { id: 'last', text: '最后一行', step: '上传' }]}
      trailing={<div>多行动态上传状态</div>}
    />,
  );
  expect(viewport.scrollTop).toBe(3200 - 383);
  expect(screen.getByText('最后一行')).toBeTruthy();
});

it('折行时只测量虚拟窗口内的日志，跳转位置包含已折行行的实际高度', async () => {
  const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(480);
  const heights = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return this.dataset.logRow === 'long' ? 112 : 28;
  });
  try {
    const entries: LogLine[] = Array.from({ length: 1000 }, (_, index) => ({
      id: index === 0 ? 'long' : String(index),
      text: index === 0 ? '长日志'.repeat(80) : '日志 ' + index,
    }));
    const { container, rerender } = render(
      <LogWrapContext.Provider value={true}>
        <VirtualLogs entries={entries} initialFollow={false} grouped={false} />
      </LogWrapContext.Provider>,
    );
    const viewport = container.querySelector<HTMLElement>('.log-viewport')!;
    expect(viewport.dataset.wrap).toBe('true');
    expect(viewport.querySelectorAll('[data-log-row]').length).toBeLessThanOrEqual(40);
    rerender(
      <LogWrapContext.Provider value={true}>
        <VirtualLogs entries={entries} initialFollow={false} grouped={false} focusLine={{ id: '10', nonce: 1 }} />
      </LogWrapContext.Provider>,
    );
    await vi.waitFor(() => expect(viewport.scrollTop).toBe(112 + 9 * 28));
    expect(screen.getByText('日志 10').parentElement?.classList.contains('log-match')).toBe(true);
  } finally {
    width.mockRestore();
    heights.mockRestore();
  }
});
