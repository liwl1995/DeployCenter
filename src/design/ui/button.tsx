import { forwardRef, type ButtonHTMLAttributes } from 'react';
import { cn } from '../lib/utils';

type Variant = 'default' | 'neutral' | 'quiet' | 'ghost' | 'link' | 'danger' | 'stop';
type Size = 'compact' | 'regular' | 'icon-compact';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: Size;
  /** 使用不占布局空间的忙碌指示，并阻止重复点击。 */
  busy?: boolean;
}

const variants: Record<Variant, string> = {
  default: 'button primary',
  neutral: 'button',
  quiet: 'button button-quiet',
  ghost: 'button button-quiet',
  link: 'link',
  danger: 'button danger',
  stop: 'button stop-action',
};

/** 普通操作共享主次样式，复合控件可保留专用布局和键盘语义。 */
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant = 'default', size = 'regular', busy, disabled, ...props }, ref) => (
    <button
      className={cn(
        size === 'icon-compact' ? 'icon-button' : variants[variant],
        size === 'regular' && 'button-regular',
        className,
      )}
      ref={ref}
      {...props}
      disabled={disabled || busy}
      aria-busy={busy ?? props['aria-busy']}
      data-button-busy={busy || undefined}
    />
  ),
);
Button.displayName = 'Button';
