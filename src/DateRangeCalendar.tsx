import { useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Button } from './design/ui/button';
import { localDateKey, type DateRange } from './date-range';

const weekdays = ['一', '二', '三', '四', '五', '六', '日'];
const dayOffsets: Record<string, number | undefined> = {
  ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7,
};
const orderedRange = (first: string, second: string) =>
  first <= second ? { from: first, to: second } : { from: second, to: first };

export function DateRangeCalendar({ value, onChange }: {
  value: DateRange;
  onChange: (range: DateRange) => void;
}) {
  const [cursor, setCursor] = useState(() => {
    const selected = value.from || value.to;
    return selected ? new Date(selected + 'T12:00:00') : new Date();
  });
  const [preview, setPreview] = useState('');
  const grid = useRef<HTMLDivElement>(null);
  const moveFocus = useRef(false);
  const year = cursor.getFullYear(), month = cursor.getMonth();
  const focusedDate = localDateKey(cursor);
  const today = localDateKey(new Date());
  const first = (new Date(year, month, 1).getDay() + 6) % 7;
  const count = new Date(year, month + 1, 0).getDate();
  const choosingEnd = !!value.from && !value.to;
  const visibleRange = choosingEnd && preview ? orderedRange(value.from, preview) : value;

  useLayoutEffect(() => {
    if (!moveFocus.current) return;
    moveFocus.current = false;
    grid.current?.querySelector<HTMLButtonElement>('button[tabindex="0"]')?.focus();
  }, [focusedDate]);

  function moveMonth(offset: number) {
    setPreview('');
    const days = new Date(year, month + offset + 1, 0).getDate();
    setCursor(new Date(year, month + offset, Math.min(cursor.getDate(), days)));
  }

  function onDayKey(event: KeyboardEvent<HTMLButtonElement>) {
    const offset = dayOffsets[event.key];
    if (event.key === 'PageUp' || event.key === 'PageDown') {
      event.preventDefault();
      moveFocus.current = true;
      moveMonth(event.key === 'PageUp' ? -1 : 1);
    } else if (offset !== undefined) {
      event.preventDefault();
      moveFocus.current = true;
      setPreview('');
      setCursor(new Date(year, month, cursor.getDate() + offset));
    }
  }

  return (
    <div className="date-range-calendar">
      <div className="date-range-calendar-selection" aria-live="polite">
        <span>开始 <strong>{value.from || '请选择'}</strong></span>
        <span aria-hidden="true">至</span>
        <span>结束 <strong>{value.to || '请选择'}</strong></span>
      </div>
      <div className="date-range-calendar-header">
        <Button variant="neutral" size="icon-compact" aria-label="上个月" onClick={() => moveMonth(-1)}>
          <ChevronLeft size={16} />
        </Button>
        <strong aria-live="polite">{year} 年 {month + 1} 月</strong>
        <Button variant="neutral" size="icon-compact" aria-label="下个月" onClick={() => moveMonth(1)}>
          <ChevronRight size={16} />
        </Button>
      </div>
      <div ref={grid} className="date-range-calendar-grid" role="group" aria-label="选择部署日期"
        onPointerLeave={() => setPreview('')}>
        {weekdays.map((day) => <span className="date-range-weekday" key={day} aria-hidden="true">周{day}</span>)}
        {Array.from({ length: 42 }, (_, index) => {
          const day = index - first + 1;
          if (day < 1 || day > count) return <span key={index} aria-hidden="true" />;
          const date = localDateKey(new Date(year, month, day));
          const selected = date === value.from || (!!value.to && date >= value.from && date <= value.to);
          const between = !!visibleRange.to && date >= visibleRange.from && date <= visibleRange.to;
          return (
            <button
              key={index}
              type="button"
              className="date-range-calendar-day"
              aria-label={date}
              aria-pressed={selected}
              aria-current={date === today ? 'date' : undefined}
              data-edge={date === value.from || date === value.to ? true : undefined}
              data-in-range={between ? true : undefined}
              data-autofocus={date === focusedDate ? true : undefined}
              tabIndex={date === focusedDate ? 0 : -1}
              onPointerEnter={() => choosingEnd && setPreview(date)}
              onKeyDown={onDayKey}
              onClick={() => {
                setCursor(new Date(year, month, day));
                setPreview('');
                onChange(choosingEnd ? orderedRange(value.from, date) : { from: date, to: '' });
              }}
            >
              {day}
            </button>
          );
        })}
      </div>
      <p className="note date-range-calendar-hint">{choosingEnd ? '请选择结束日期' : '点击日期开始选择新的区间'}</p>
    </div>
  );
}
