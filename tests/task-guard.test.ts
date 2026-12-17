// @vitest-environment node
import { it, expect } from 'vitest';
import { TaskGuard, exitBlock } from '../electron/task-guard';

it.each(['start', 'apply-backups', 'resolve-workbench', 'docker-start', 'operations-run', 'apply-cleanup', 'migrate-directory'])(
  '%s 在异步准备和落盘期间保护写入，读取与取消可继续', async (name) => {
    const guard = new TaskGuard(() => ({}));
    let finish!: () => void;
    const task = guard.run(name, () => new Promise<void>((resolve) => { finish = resolve; }));
    expect(exitBlock(guard.state())).toBeTruthy();
    for (const action of ['start', 'apply-backups', 'resolve-workbench', 'docker-start', 'operations-run',
      'apply-cleanup', 'migrate-directory', 'restart', 'install-update'])
      await expect(guard.run(action, () => true)).rejects.toThrow();
    for (const action of ['docker-read', 'cancel', 'trust'])
      await expect(guard.run(action, () => true)).resolves.toBe(true);
    finish();
    await task;
    expect(exitBlock(guard.state())).toBeUndefined();
  },
);
it('退出提示区分备份、核实、迁移和清理', () => {
  expect(exitBlock({ backup: true })).toContain('备份');
  expect(exitBlock({ workbench: true })).toContain('核实');
  expect(exitBlock({ migration: true })).toContain('迁移');
  expect(exitBlock({ cleanup: true })).toContain('保存');
  expect(exitBlock({ deploy: true }, false)).toBeUndefined();
});
