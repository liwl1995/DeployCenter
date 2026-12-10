import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ServerCredentials } from '../src/ServerCredentials';
import { seed } from '../src/model';
import { createTask } from '../src/engine';
import type { DesktopAPI } from '../src/platform';
import type { ReleaseSchedule } from '../src/schedules';

afterEach(cleanup);

it('清除前说明依赖这些凭据的待执行计划，返回时保留凭据', async () => {
  const db = seed();
  const task = createTask(db, db.services[0], [db.targets[0]], {}, 'existing');
  const server = { ...task.targets[0].server, auth: 'password' as const, credentialMode: 'windows' as const };
  const schedule: ReleaseSchedule = {
    id: 'pending', task, state: 'waiting', createdAt: 1, scheduledAt: 2, reason: '',
    preparationId: 'prep', approval: { productionWord: '', allowWeak: false, protectCurrent: true }, configuration: '', pins: '',
  };
  const clear = vi.fn();
  const api = { savedCredentialIds: vi.fn().mockResolvedValue([server.id]), clearSavedCredentials: clear } as unknown as DesktopAPI;
  const user = userEvent.setup();
  render(<ServerCredentials api={api} servers={[server]} saved={[server.id]}
    schedules={[schedule, { ...schedule, id: 'finished', state: 'completed' }]} onSavedChange={vi.fn()} notify={vi.fn()} />);
  await user.click(screen.getByRole('button', { name: '管理凭据' }));
  const manager = within(screen.getByRole('dialog'));
  await user.click(await manager.findByRole('button', { name: '全部清除' }));
  expect(manager.getByText(/有 1 项待执行的发布计划/)).toBeTruthy();
  await user.click(manager.getByRole('button', { name: '返回' }));
  expect(clear).not.toHaveBeenCalled();
  expect(manager.getByText(server.name)).toBeTruthy();
});
