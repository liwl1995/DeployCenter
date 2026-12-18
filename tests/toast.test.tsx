import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { GlobalToast } from '../src/Toast';
import { CredentialSession } from '../src/credentials';

afterEach(() => { cleanup(); vi.useRealTimers(); });

it('长错误在默认五秒后仍可读，最终自动关闭', () => {
  vi.useFakeTimers();
  const dismiss = vi.fn();
  render(<GlobalToast notice={{ id: 2, kind: 'error', title: '验证失败', description: '详细错误'.repeat(30) }} onDismiss={dismiss} />);
  act(() => vi.advanceTimersByTime(5500));
  expect(screen.getByRole('alert').hasAttribute('data-exiting')).toBe(false);
  act(() => vi.advanceTimersByTime(7000));
  expect(dismiss).toHaveBeenCalledWith(2);
});

it.each([
  ['success', '✓', 'status', 2600],
  ['info', 'i', 'status', 2600],
  ['warning', '!', 'status', 4000],
  ['error', '✕', 'alert', 5000],
] as const)('%s 提醒显示符号与说明，按对应时长淡出', (kind, icon, role, duration) => {
  vi.useFakeTimers();
  const onDismiss = vi.fn();
  render(<GlobalToast notice={{ id: 1, kind, title: '提醒标题', description: '提醒说明' }} onDismiss={onDismiss} />);
  const toast = screen.getByRole(role);
  expect(toast.querySelector('.toast-icon')?.textContent).toBe(icon);
  expect(toast.querySelector('.toast-icon')?.getAttribute('aria-hidden')).toBe('true');
  expect(toast.querySelector('.toast-title')?.textContent).toBe('提醒标题');
  expect(toast.querySelector('.toast-description')?.textContent).toBe('提醒说明');
  expect(screen.queryByRole('button')).toBeNull();
  act(() => vi.advanceTimersByTime(duration - 1));
  expect(toast.hasAttribute('data-exiting')).toBe(false);
  act(() => vi.advanceTimersByTime(1));
  expect(toast.getAttribute('data-exiting')).toBe('true');
  expect(onDismiss).not.toHaveBeenCalled();
  act(() => vi.advanceTimersByTime(180));
  expect(onDismiss).toHaveBeenCalledOnce();
  expect(onDismiss).toHaveBeenCalledWith(1);
});

it('相同文案替换旧提醒，旧计时器不会提前结束新提醒', () => {
  vi.useFakeTimers();
  const onDismiss = vi.fn();
  const view = (id: number) => <GlobalToast key={id} notice={{ id, kind: 'info', title: '已复制' }} onDismiss={onDismiss} />;
  const { rerender } = render(view(1));
  act(() => vi.advanceTimersByTime(2000));
  rerender(view(2));
  act(() => vi.advanceTimersByTime(2000));
  expect(onDismiss).not.toHaveBeenCalled();
  expect(screen.getAllByRole('status')).toHaveLength(1);
  expect(screen.getByRole('status').hasAttribute('data-exiting')).toBe(false);
  act(() => vi.advanceTimersByTime(780));
  expect(onDismiss).toHaveBeenCalledExactlyOnceWith(2);
});

it('提醒说明隐藏会话口令、带引号的令牌和地址中的凭据', () => {
  const session = new CredentialSession();
  session.set({ testServer: 'local-fixture-value' });
  const safe = session.redact('连接失败 local-fixture-value API_TOKEN="several private words" https://user:private-url@example.test');
  expect(safe).toContain('连接失败');
  expect(safe).toContain('API_TOKEN=[已隐藏]');
  expect(safe).toContain('https://[已隐藏]@example.test');
  expect(safe).not.toMatch(/local-fixture-value|private words|private-url/);
});
