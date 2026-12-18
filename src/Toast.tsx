import { createContext, useEffect, useState } from 'react';

const appearances = {
  success: { icon: '✓', duration: 2600 },
  info: { icon: 'i', duration: 2600 },
  warning: { icon: '!', duration: 4000 },
  error: { icon: '✕', duration: 5000 },
} as const;

type ToastKind = keyof typeof appearances;
export type Notify = (kind: ToastKind, title: string, description?: string, duration?: number) => void;
export type ToastNotice = { id: number; kind: ToastKind; title: string; description?: string; duration?: number };
/** 同级按到达顺序展示，错误优先，连续重复的提示不重置计时。 */
export function enqueueToast(queue: ToastNotice[], notice: ToastNotice) {
  if (queue.some((item) => item.kind === notice.kind && item.title === notice.title && item.description === notice.description)) return queue;
  const next = notice.kind === 'error' && queue.length && queue[0].kind !== 'error'
    ? [...queue.slice(1), notice] : [...queue, notice];
  next.sort((a, b) => Number(b.kind === 'error') - Number(a.kind === 'error'));
  if (next.length > 4) {
    const index = next.findIndex((item, i) => i > 0 && item.kind !== 'error');
    next.splice(index < 0 ? 1 : index, 1);
  }
  return next;
}

export const ToastContext = createContext<Notify>(() => {});

/** 调用方以提醒 ID 为 key，每次触发独立计时并重播入场。 */
export function GlobalToast({ notice, onDismiss }: { notice: ToastNotice; onDismiss: (id: number) => void }) {
  const [exiting, setExiting] = useState(false);
  const { kind, id, title, description } = notice;
  const { icon } = appearances[kind];
  const extra = kind === 'error' ? Math.min(7000, Math.max(0, (notice.title.length + (notice.description?.length ?? 0) - 40) * 60)) : 0;
  const duration = notice.duration ?? (appearances[kind].duration + extra);
  useEffect(() => {
    const fade = setTimeout(() => setExiting(true), duration);
    const remove = setTimeout(() => onDismiss(id), duration + 180);
    return () => { clearTimeout(fade); clearTimeout(remove); };
  }, [duration, id, onDismiss]);

  return <div className="toast-position">
    <div className="toast" data-kind={kind} data-exiting={exiting || undefined}
      role={kind === 'error' ? 'alert' : 'status'} aria-atomic="true">
      <span className="toast-icon" aria-hidden="true">{icon}</span>
      <div className="toast-content">
        <strong className="toast-title">{title}</strong>
        {description && <div className="toast-description">{description}</div>}
      </div>
    </div>
  </div>;
}
