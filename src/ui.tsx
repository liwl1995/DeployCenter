import { Button } from './design/ui/button';
import {
  useEffect,
  useLayoutEffect,
  useState,
  useId,
  useRef,
  cloneElement,
  isValidElement,
  type ReactNode,
  type ReactElement,
  type Ref,
  type ComponentPropsWithoutRef,
} from 'react';
import { createPortal } from 'react-dom';
import { helpFor } from './field-help';
import { X, Check } from 'lucide-react';
import { type Step, seconds } from './model';
import { desktop } from './platform';
export function Badge({ children, kind = '' }: { children: ReactNode; kind?: string }) {
  return <span className={'badge ' + kind}>{children}</span>;
}
export function Card({
  title,
  action,
  children,
  className = '',
}: {
  title?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={'card ' + className}>
      {title && (
        <div className="card-head">
          <h2>{title}</h2>
          {action}
        </div>
      )}
      {children}
    </section>
  );
}
/** 提示放到页面浮层，避免在矮窗口或弹窗滚动区域内被裁掉。 */
export function FieldHelp({ label, text }: { label: string; text: string }) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const tooltip = useRef<HTMLSpanElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<{ left: number; top: number }>();
  const clear = () => {
    if (timer.current) clearTimeout(timer.current);
  };
  const show = () => {
    clear();
    setOpen(true);
  };
  const leave = () => {
    clear();
    if (document.activeElement !== trigger.current)
      timer.current = setTimeout(() => setOpen(false), 150);
  };
  useEffect(() => () => clear(), []);
  useLayoutEffect(() => {
    const button = trigger.current;
    const tooltipNode = tooltip.current;
    if (!open || !button || !tooltipNode) return;
    const place = (anchor = button.getBoundingClientRect()) => {
      const tip = tooltipNode.getBoundingClientRect();
      const left = Math.max(12, Math.min(anchor.left, window.innerWidth - tip.width - 12));
      const below = anchor.bottom + 8;
      const top = below + tip.height <= window.innerHeight - 12
        ? below
        : Math.max(12, anchor.top - tip.height - 8);
      setPosition({ left, top });
    };
    const close = () => setOpen(false);
    const onScroll = (event: Event) => {
      if (document.activeElement !== button) return close();
      const anchor = button.getBoundingClientRect();
      const scroller = event.target;
      if (scroller instanceof Element && scroller.contains(button)) {
        const bounds = scroller.getBoundingClientRect();
        if (anchor.bottom <= bounds.top || anchor.top >= bounds.bottom) return close();
      }
      if (anchor.bottom <= 0 || anchor.top >= window.innerHeight) return close();
      // Tab 聚焦说明按钮时，浏览器会滚动弹窗以露出焦点。
      place(anchor);
    };
    place();
    window.addEventListener('resize', close);
    document.addEventListener('scroll', onScroll, true);
    return () => {
      window.removeEventListener('resize', close);
      document.removeEventListener('scroll', onScroll, true);
    };
  }, [open]);
  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="help-trigger"
        aria-label={label + '说明'}
        aria-describedby={open ? id : undefined}
        onMouseEnter={show}
        onMouseLeave={leave}
        onFocus={show}
        onBlur={() => setOpen(false)}
        onKeyDownCapture={(event) => {
          if (event.key === 'Escape' && open) {
            event.preventDefault();
            event.stopPropagation();
            setOpen(false);
          }
        }}
      >
        <svg
          width="14"
          height="14"
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.4"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <rect x="1" y="1" width="14" height="14" rx="3.5" />
          <path d="M6 6a2.2 2.2 0 0 1 4.3.7c0 1.7-2.3 1.8-2.3 3.2M8 12.7h.01" />
        </svg>
      </button>
      {open &&
        createPortal(
          <span
            ref={tooltip}
            className="field-tooltip"
            role="tooltip"
            id={id}
            style={{
              left: position?.left ?? 0,
              top: position?.top ?? 0,
              visibility: position ? 'visible' : 'hidden',
            }}
            onMouseEnter={show}
            onMouseLeave={leave}
          >
            {text}
          </span>,
          document.body,
        )}
    </>
  );
}
/** 等页签、折叠区和字段错误完成渲染后再定位。 */
export function focusInvalid(container: HTMLElement | null) {
  requestAnimationFrame(() => {
    if (!container?.isConnected) return;
    container.querySelector<HTMLElement>('[aria-invalid="true"]:not(:disabled)')?.focus();
  });
}

export function Field({
  label,
  hint,
  error,
  children,
  wide,
  labelAction,
  hideHelp,
}: {
  label: string;
  hint?: string;
  error?: string;
  children: ReactNode;
  wide?: boolean;
  labelAction?: ReactNode;
  hideHelp?: boolean;
}) {
  const id = useId();
  const errorId = id + '-error';
  const control = isValidElement(children)
    ? children as ReactElement<{ id?: string; 'aria-invalid'?: boolean; 'aria-describedby'?: string }>
    : undefined;
  const help = hideHelp ? undefined : helpFor(label);
  return (
    <div className={'field ' + (wide ? 'wide' : '')}>
      <div className="field-label">
        <label htmlFor={id}>{label}</label>
        {help && <FieldHelp label={label} text={help} />}
        {labelAction && <span className="field-label-action">{labelAction}</span>}
      </div>
      {control
        ? cloneElement(control, { id, ...(error ? {
          'aria-invalid': true,
          'aria-describedby': [control.props['aria-describedby'], errorId].filter(Boolean).join(' '),
        } : {}) })
        : children}
      {hint && <small>{hint}</small>}
      {error && <small id={errorId} className="field-error">{error}</small>}
    </div>
  );
}
export function Switch({
  checked,
  onChange,
  label,
  labelAction,
  description,
  help,
  disabled,
  controlRef,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
  labelAction?: ReactNode;
  description?: string;
  help?: string;
  disabled?: boolean;
  controlRef?: Ref<HTMLInputElement>;
}) {
  return (
    <div className="switch-row">
      <span>
        {labelAction || help ? (
          <span className="switch-row-label">
            <strong>{label}</strong>
            {help && <FieldHelp label={label} text={help} />}
            {labelAction}
          </span>
        ) : <strong>{label}</strong>}
        {description && <small>{description}</small>}
      </span>
      <input
        ref={controlRef}
        type="checkbox"
        role="switch"
        disabled={disabled}
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        aria-label={label}
      />
    </div>
  );
}
const modalPanels = new Set<HTMLElement>();
let modalBodyOverflow = '';

export function hasOpenModal() {
  return modalPanels.size > 0;
}

function isTopModal(panel: HTMLElement) {
  return ![...modalPanels].some(
    (other) => panel.compareDocumentPosition(other) & Node.DOCUMENT_POSITION_FOLLOWING,
  );
}

export function Modal({
  title,
  children,
  footer,
  returnFocus,
  onClose,
  wide = false,
  closeDisabled = false,
  inactive = false,
  size,
}: {
  title: string;
  children: ReactNode;
  footer?: ReactNode;
  returnFocus?: HTMLElement;
  onClose: () => void;
  wide?: boolean;
  closeDisabled?: boolean;
  inactive?: boolean;
  size?: 'compact' | 'picker' | 'form' | 'detail' | 'directory' | 'flow';
}) {
  const id = useId();
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  const cannotClose = useRef(closeDisabled);
  cannotClose.current = closeDisabled;
  useLayoutEffect(() => {
    const previous = returnFocus ?? (document.activeElement as HTMLElement | null);
    const panel = ref.current!;
    if (!modalPanels.size) {
      modalBodyOverflow = document.body.style.overflow;
      document.body.style.overflow = 'hidden';
    }
    modalPanels.add(panel);
    const controls = () => {
      const nodes = [
        ...panel.querySelectorAll<HTMLElement>(
          'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [href], summary, [tabindex="0"]',
        ),
      ];
      // 原生单选组里只有选中项进入 Tab 顺序（组内全未选中时第一项进入）。未选中的
      // radio 不能 Tab 聚焦，必须排除，否则会把焦点陷阱边界算到不可聚焦的元素上，
      // 在搜索结果为空、radio 组成为最后一组控件时导致 Tab 跳出弹窗。
      const available = nodes.filter((e) => e.tabIndex >= 0 && !e.matches(':disabled, input[type="hidden"]') &&
        !e.closest('[hidden], [inert]') && e.checkVisibility?.({ visibilityProperty: true }) !== false);
      const checkedGroups = new Set<string>();
      for (const node of available) {
        if (node instanceof HTMLInputElement && node.type === 'radio' && node.checked) {
          checkedGroups.add(node.name);
        }
      }
      const firstInGroup = new Set<string>();
      return available.filter((e) => {
        if (e instanceof HTMLInputElement && e.type === 'radio') {
          if (checkedGroups.has(e.name)) return e.checked;
          if (firstInGroup.has(e.name)) return false;
          firstInGroup.add(e.name);
          return true;
        }
        const collapsed = e.closest('details:not([open])');
        return (
          !collapsed ||
          (e.matches('summary') &&
            e.parentElement === collapsed &&
            !collapsed.parentElement?.closest('details:not([open])'))
        );
      });
    };
    const focusDefault = () => {
      const items = controls();
      (
        items.find((e) => e.hasAttribute('data-autofocus')) ||
        items.find((e) => e.matches('input,select,textarea')) ||
        items[0] || panel
      ).focus({ preventScroll: true });
    };
    const ownsFocus = (element: Element | null) => {
      if (panel.contains(element)) return true;
      // 更多菜单通过 Portal 放在页面末尾，仍属于打开菜单的那个弹窗。
      const menu = element?.closest('.entity-action-menu[id]');
      return !!menu && [...panel.querySelectorAll('[aria-haspopup="menu"][aria-expanded="true"]')]
        .some((trigger) => trigger.getAttribute('aria-controls') === menu.id);
    };
    if (isTopModal(panel)) focusDefault();
    const keepFocus = () => {
      if (isTopModal(panel) && !ownsFocus(document.activeElement)) focusDefault();
    };
    const key = (e: KeyboardEvent) => {
      if (e.defaultPrevented || !isTopModal(panel)) return;
      if (e.key === 'Escape') {
        if (globalThis.CSS?.supports?.('selector(:open)') && panel.querySelector('.entity-select:open')) return;
        e.preventDefault();
        if (!cannotClose.current) close.current();
      }
      if (e.key === 'Tab') {
        const all = controls(),
          first = all[0],
          last = all.at(-1),
          active = document.activeElement;
        if (!first || active === panel || !ownsFocus(active)) {
          e.preventDefault();
          ((e.shiftKey ? last : first) ?? panel).focus({ preventScroll: true });
        } else if (e.shiftKey && active === first) {
          e.preventDefault();
          last?.focus();
        } else if (!e.shiftKey && active === last) {
          e.preventDefault();
          first?.focus();
        }
      }
    };
    document.addEventListener('keydown', key);
    document.addEventListener('focusin', keepFocus);
    return () => {
      const restoreFocus = isTopModal(panel);
      modalPanels.delete(panel);
      if (!modalPanels.size) document.body.style.overflow = modalBodyOverflow;
      document.removeEventListener('keydown', key);
      document.removeEventListener('focusin', keepFocus);
      if (restoreFocus && previous?.isConnected) previous.focus({ preventScroll: true });
    };
  }, []);
  return (
    <div className="overlay" inert={inactive || undefined}>
      <div
        className={['modal', wide && 'modal-wide', size && 'modal-size-' + size].filter(Boolean).join(' ')}
        role="dialog"
        aria-modal="true"
        aria-labelledby={id}
        tabIndex={-1}
        ref={ref}
      >
        <header>
          <div>
            <h2 id={id}>{title}</h2>
          </div>
          <Button
            variant="ghost" size="icon-compact"
            disabled={closeDisabled}
            onClick={onClose}
            aria-label="关闭弹窗"
          >
            <X size={20} />
          </Button>
        </header>
        <div className="modal-content">{children}</div>
        {footer && <footer className="modal-footer">{footer}</footer>}
      </div>
    </div>
  );
}
export function WorkflowSteps({ labels, current, label, className }: {
  labels: readonly string[];
  current: number;
  label: string;
  className: string;
}) {
  return (
    <ol className={'workflow-steps ' + className} aria-label={label}>
      {labels.map((name, index) => (
        <li key={name} aria-current={index === current ? 'step' : undefined} data-done={index < current || undefined}>
          <span aria-hidden="true">{index < current ? <Check size={12} /> : index + 1}</span>{name}
        </li>
      ))}
    </ol>
  );
}
export function Steps({
  labels,
  details,
  current,
  failed,
  cancelled,
  finished,
  onSelect,
}: {
  labels: string[];
  details?: Step[];
  current: number;
  failed?: boolean;
  cancelled?: boolean;
  finished?: boolean;
  onSelect?: (name: string) => void;
}) {
  return (
    <ol className="steps">
      {labels.map((name, i) => {
        const detail = details?.[i];
        const status =
          detail?.status ||
          (failed && i === current
            ? 'failed'
            : i < current || finished
              ? 'success'
              : i === current && !cancelled
                ? 'running'
                : 'pending');
        const text = {
          success: '已完成',
          failed: '失败',
          skipped: '未执行',
          pending: cancelled ? '未执行' : '等待',
          running: '进行中',
        }[status];
        return (
          <li
            key={i}
            className={
              status === 'success'
                ? 'done'
                : status === 'running'
                  ? 'active'
                  : status === 'failed'
                    ? 'failed'
                    : ''
            }
          >
            <span className="step-dot">
              {status === 'success' ? <Check size={13} /> : status === 'failed' ? '!' : i + 1}
            </span>
            {onSelect ? (
              <button className="step-jump" onClick={() => onSelect(name)} title="定位此步骤的日志">
                {name}
              </button>
            ) : (
              <span>{name}</span>
            )}
            <small>
              {text}
              {details && ' · ' + seconds(detail?.elapsed || 0)}
            </small>
          </li>
        );
      })}
    </ol>
  );
}
export function Demo({ children }: { children: ReactNode }) {
  return (
    <div className="demo-controls" role="group" aria-label="演示控件">
      <Badge>演示</Badge>
      {children}
    </div>
  );
}
export function download(name: string, content: string, type = 'text/plain') {
  const url = URL.createObjectURL(new Blob([content], { type: type + ';charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function InputWithEnd({ end, ...input }: ComponentPropsWithoutRef<'input'> & { end?: ReactNode }) {
  return end === undefined ? <input {...input} /> : <div className="input-with-end">
    <input {...input} />{end}
  </div>;
}

export function PathInput({
  value,
  onChange,
  kind,
  required,
  disabled,
  label,
  id,
  browseOnly = false,
  placeholder,
  defaultPath,
  onPick,
  onError,
  end,
  onBlur,
  'aria-invalid': invalid,
  'aria-describedby': describedBy,
}: {
  id?: string;
  value: string;
  onChange: (v: string) => void;
  kind: import('./platform').PathKind;
  label?: string;
  required?: boolean;
  disabled?: boolean;
  browseOnly?: boolean;
  placeholder?: string;
  defaultPath?: string;
  onPick?: (path: string) => void;
  onError?: (error: unknown) => void;
  end?: ReactNode;
  onBlur?: ComponentPropsWithoutRef<'input'>['onBlur'];
  'aria-invalid'?: boolean;
  'aria-describedby'?: string;
}) {
  const [browsing, setBrowsing] = useState(false);
  return (
    <div className="path-input">
      <InputWithEnd
        id={id}
        aria-label={label}
        required={required}
        disabled={disabled}
        value={value}
        readOnly={browseOnly}
        className={browseOnly ? 'path-preview' : undefined}
        title={browseOnly && value ? value : undefined}
        placeholder={browseOnly ? '尚未选择' : placeholder}
        onChange={(e) => onChange(e.target.value)}
        onBlur={onBlur}
        aria-invalid={invalid}
        aria-describedby={describedBy}
        end={end}
      />
      {desktop && (
        <Button
          aria-label={label ? '浏览… ' + label : undefined}
          type="button"
          variant="neutral" size="compact"
          disabled={disabled}
          busy={browsing}
          onClick={async () => {
            if (browsing) return;
            setBrowsing(true);
            try {
              const path = await desktop!.choose(kind, defaultPath);
              if (path) (onPick ?? onChange)(path);
            } catch (error) {
              if (onError) onError(error);
              else console.error(error);
            } finally { setBrowsing(false); }
          }}
        >
          浏览…
        </Button>
      )}
    </div>
  );
}
