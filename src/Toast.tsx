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
export const ToastContext = createContext<Notify>(() => {});

/** 调用方以提醒 ID 为 key，每次触发独立计时并重播入场。 */
export function GlobalToast({ notice, onDismiss }: { notice: ToastNotice; onDismiss: (id: number) => void }) {
  const [exiting, setExiting] = useState(false);
  const { kind, id, title, description } = notice;
  const { icon } = appearances[kind];
  const duration = notice.duration ?? appearances[kind].duration;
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
