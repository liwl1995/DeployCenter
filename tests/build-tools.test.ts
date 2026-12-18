import { expect, it } from 'vitest';
import { seed } from '../src/model';
import { availableName, referencesTool, toolErrors, toolPath, toolsFor, updateTools } from '../src/buildTools';
import { enqueueToast, type ToastNotice } from '../src/Toast';

it('中文空格及 bin、关键程序统一到同一登记路径', () => {
  const root = 'D:\\工具 目录\\jdk21';
  for (const suffix of ['', '\\bin', '\\bin\\java.exe', '\\bin\\javac.exe']) {
    expect(toolPath('jdk', root + suffix)).toBe(root);
  }
  for (const suffix of ['', '\\bin', '\\bin\\mvn.cmd'])
    expect(toolPath('maven', root + suffix)).toBe(root + '\\bin\\mvn.cmd');
  const first = { name: 'JDK 21', path: root };
  expect(toolErrors('jdk', { name: 'jdk 21', path: 'd:/工具 目录/jdk21/' }, [first])).toMatchObject({
    name: expect.stringContaining('已存在'), path: expect.stringContaining('已登记'),
  });
  expect(availableName(first.name, [first, { ...first, name: 'JDK 21 (2)' }])).toBe('JDK 21 (3)');
  expect(toolErrors('jdk', { ...first, path: 'relative' }, []).path).toContain('绝对路径');
});

it('更新服务引用不更改原始快照，引用中不允许删除', () => {
  const db = seed(), first = db.jdks[0];
  db.services[0].jdk = first.name;
  const next = updateTools(db, 'jdk', [{ ...first, name: '新名称' }], first);
  expect(next.services[0].jdk).toBe('新名称');
  expect(db.services[0].jdk).toBe(first.name);
  expect(() => updateTools(db, 'jdk', [], first)).toThrow('引用');
});

it('Wrapper 与系统 PATH 不引用 Maven，自动备选及显式选择随编辑同步', () => {
  const db = seed(), entry = { name: 'A', path: 'D:/maven/bin/mvn.cmd' };
  db.mavens = [];
  db.services = [{ ...db.services[0], tool: 'wrapper', mavenPath: entry.path }];
  expect(toolsFor(db, 'maven')).toEqual([]);
  expect(referencesTool({ ...db.services[0], tool: 'maven', mavenPath: '' }, 'maven', entry)).toBe(false);
  db.mavens = [entry];
  for (const tool of ['auto', 'maven'] as const) {
    db.services[0].tool = tool;
    const next = updateTools(db, 'maven', [{ ...entry, path: 'D:/other/bin/mvn.cmd' }], entry);
    expect(next.services[0].mavenPath).toBe('D:/other/bin/mvn.cmd');
  }
});

it('错误优先，重复消息不重播，队列不超过四条', () => {
  const error: ToastNotice = { id: 1, kind: 'error', title: '失败' };
  let queue = enqueueToast([{ id: 0, kind: 'info', title: '提示' }], error);
  expect(enqueueToast(queue, { ...error, id: 2 })).toBe(queue);
  for (let id = 3; id < 10; id++) queue = enqueueToast(queue, { id, kind: 'success', title: String(id) });
  expect(queue[0]).toBe(error);
  expect(queue).toHaveLength(4);
});
