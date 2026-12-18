import { Button } from './design/ui/button';
import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Check } from 'lucide-react';
import { Field, Modal } from './ui';
export type MenuAction = {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  reason?: string;
  destructive?: boolean;
  checked?: boolean;
};
export function MoreMenu({
  label,
  actions,
  trigger: content,
  iconOnly = false,
}: {
  label: string;
  actions: MenuAction[];
  trigger?: ReactNode;
  iconOnly?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const [position, setPosition] = useState<{ left: number; top: number }>();
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const close = (restore = false) => {
    setOpen(false);
    if (restore) trigger.current?.focus();
  };
  useLayoutEffect(() => {
    if (!open || !menu.current || !trigger.current) return;
    const anchor = trigger.current.getBoundingClientRect(),
      box = menu.current.getBoundingClientRect();
    setPosition({
      left: Math.max(8, Math.min(anchor.right - box.width, window.innerWidth - box.width - 8)),
      top:
        anchor.bottom + box.height + 8 <= window.innerHeight
          ? anchor.bottom + 5
          : Math.max(8, anchor.top - box.height - 5),
    });
    const first =
      menu.current.querySelector<HTMLElement>('[aria-checked="true"]:not([disabled])') ||
      menu.current.querySelector<HTMLElement>('[role^="menuitem"]:not([disabled])');
    (first || menu.current).focus();
    const outside = (e: PointerEvent) => {
      if (!menu.current?.contains(e.target as Node) && !trigger.current?.contains(e.target as Node))
        close();
    };
    const dismiss = () => close();
    const scroll = (e: Event) => {
      if (!(e.target instanceof Node) || !menu.current?.contains(e.target)) close();
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('scroll', scroll, true);
    window.addEventListener('resize', dismiss);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('scroll', scroll, true);
      window.removeEventListener('resize', dismiss);
    };
  }, [open]);
  return (
    <div className="more-menu">
      <Button
        ref={trigger}
        variant={iconOnly ? 'ghost' : 'neutral'}
        size={iconOnly ? 'icon-compact' : 'compact'}
        className={iconOnly ? 'header-icon-button' : undefined}
        title={iconOnly ? label : undefined}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => setOpen(!open)}
        onKeyDown={(event) => {
          if (iconOnly && ['ArrowDown', 'ArrowUp'].includes(event.key)) {
            event.preventDefault();
            setOpen(true);
          }
        }}
      >
        {content ?? '更多'}
      </Button>
      {open &&
        createPortal(
          <div
            ref={menu}
            id={menuId}
            role="menu"
            tabIndex={-1}
            aria-label={label}
            className="entity-action-menu"
            style={{ left: position?.left ?? 8, top: position?.top ?? 8 }}
            onBlur={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node)) close();
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.stopPropagation();
                close(true);
              }
              if (e.key === 'Tab') {
                if (!iconOnly) e.preventDefault();
                close(true);
              }
              if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) {
                e.preventDefault();
                const items = [
                  ...menu.current!.querySelectorAll<HTMLButtonElement>(
                    '[role^="menuitem"]:not([disabled])',
                  ),
                ];
                const index = items.indexOf(document.activeElement as HTMLButtonElement);
                const next =
                  e.key === 'Home'
                    ? 0
                    : e.key === 'End'
                      ? items.length - 1
                      : (index + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
                items[next]?.focus();
              }
            }}
          >
            {actions.map((action) => (
              <span title={action.reason} key={action.label}>
                <button
                  role={action.checked === undefined ? 'menuitem' : 'menuitemradio'}
                  aria-checked={action.checked}
                  className={
                    (action.destructive ? 'destructive-menu-item' : '') +
                    (action.checked === undefined ? '' : ' menu-radio')
                  }
                  disabled={action.disabled}
                  aria-description={action.reason}
                  onClick={() => {
                    close(true);
                    action.onClick();
                  }}
                >
                  {action.checked === undefined ? (
                    action.label
                  ) : (
                    <>
                      <span className="menu-selection" aria-hidden="true">
                        {action.checked && <Check size={16} />}
                      </span>
                      <span>{action.label}</span>
                    </>
                  )}
                </button>
              </span>
            ))}
          </div>,
          document.body,
        )}
    </div>
  );
}

export function DeleteEntity({
  name,
  kind,
  hasHistory,
  reason,
  description,
  onClose,
  onDelete,
}: {
  name: string;
  kind: string;
  hasHistory: boolean;
  reason: string;
  description: string;
  onClose: () => void;
  onDelete: () => Promise<void>;
}) {
  const [value, setValue] = useState(''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  return (
    <Modal
      title={'删除' + kind + '配置？'} size="compact" closeDisabled={busy}
      onClose={() => {
        if (!busy) onClose();
      }}
    >
      <p>
        将删除 {name}。{description}
      </p>
      <p className="note">不会停止或删除服务器上的应用，也不会删除远程备份。</p>
      {hasHistory && (
        <>
          <p className="warning">
            存在历史记录，历史快照和日志会按原保留策略保留。删除目标配置后，直接回滚需要先恢复原目标配置。
          </p>
          <Field label="输入名称确认删除">
            <input
              data-autofocus
              value={value}
              onChange={(e) => setValue(e.target.value)}
              placeholder={name}
              autoComplete="off"
            />
          </Field>
        </>
      )}
      {reason && <p className="warning">{reason}</p>}
      {error && (
        <p className="warning" role="alert">
          {error}
        </p>
      )}
      <footer className="modal-actions">
        <Button
          variant="neutral" size="compact"
          data-autofocus={!hasHistory || undefined}
          disabled={busy}
          onClick={onClose}
        >
          取消
        </Button>
        <Button busy={busy}
          variant="stop" size="compact"
          disabled={busy || !!reason || (hasHistory && value !== name)}
          onClick={() => {
            setBusy(true);
            setError('');
            void onDelete()
              .catch((e) => setError(String(e)))
              .finally(() => setBusy(false));
          }}
        >
          删除配置
        </Button>
      </footer>
    </Modal>
  );
}
