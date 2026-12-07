import * as React from 'react';
import { cn } from '../lib/utils';

interface IndicatorRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * 分段控件 / 页签的滑块：量出选中项（selector 命中的子元素）相对容器的位置，
 * 让一块绝对定位的指示条从上一项滑过去。容器要 position: relative。
 * 只有从一个有效选中项切换到另一个时才播放过渡，显示隐藏面板和布局变化直接定位。
 */
export function useSlidingIndicator<T extends HTMLElement>(selector: string, value: unknown) {
  const ref = React.useRef<T>(null);
  const previousValue = React.useRef(value);
  const [indicator, setIndicator] = React.useState<{ rect: IndicatorRect | null; animate: boolean }>({ rect: null, animate: false });

  React.useLayoutEffect(() => {
    const container = ref.current;
    if (!container) return;
    const measure = (selectionChanged: boolean) => {
      const target = container.querySelector<HTMLElement>(selector);
      const width = target?.offsetWidth ?? 0;
      const height = target?.offsetHeight ?? 0;
      // 隐藏面板会量到零尺寸，不能把它当成过渡的起点。
      const next = target && width > 0 && height > 0
        ? { x: target.offsetLeft, y: target.offsetTop, width, height }
        : null;
      setIndicator((current) => {
        const previous = current.rect;
        if (previous === next || (previous && next &&
          previous.x === next.x && previous.y === next.y &&
          previous.width === next.width && previous.height === next.height)) return current;
        return { rect: next, animate: selectionChanged && previous !== null && next !== null };
      });
    };
    measure(!Object.is(previousValue.current, value));
    previousValue.current = value;
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => measure(false));
    observer.observe(container);
    for (const button of container.querySelectorAll(':scope > button')) observer.observe(button);
    return () => observer.disconnect();
  }, [selector, value]);

  return { ref, ...indicator };
}

const MOTION =
  'transition-[transform,width,height] duration-200 ease-out motion-reduce:transition-none';

/** 滑块挪的是 left / top，不用 transform，理由见 SegmentThumb。 */
const THUMB_MOTION =
  'transition-[left,top,width,height] duration-200 ease-out motion-reduce:transition-none';

/**
 * 分段控件的白底凸起块，垫在选中项下面。按钮自己要 relative + 不画底色。
 * 不用 transform 滑：WebKit 给 transform 过渡开合成层，压在滑块上的按钮也被提成层，
 * 层按整像素对齐，图标在滑动开始和结束时会抖半个像素。
 */
export function SegmentThumb({
  rect,
  animate,
  className,
}: {
  rect: IndicatorRect | null;
  animate: boolean;
  /** 圆角等，和选中项一致 */
  className?: string;
}) {
  if (!rect) return null;
  return (
    <span
      aria-hidden="true"
      className={cn(
        'pointer-events-none absolute bg-surface shadow-v7-sm',
        animate && THUMB_MOTION,
        className,
      )}
      style={{
        left: rect.x,
        top: rect.y,
        width: rect.width,
        height: rect.height,
      }}
    />
  );
}

/** 页签的下划线：贴着容器底边，只滑横向位置和宽度。 */
export function TabUnderline({
  rect,
  animate,
  className,
}: {
  rect: IndicatorRect | null;
  animate: boolean;
  className?: string;
}) {
  if (!rect) return null;
  return (
    <span
      aria-hidden="true"
      className={cn(
        'pointer-events-none absolute bottom-0 left-0 h-0.5 rounded-full bg-fg-1',
        animate && MOTION,
        className,
      )}
      style={{ transform: `translateX(${rect.x}px)`, width: rect.width }}
    />
  );
}
