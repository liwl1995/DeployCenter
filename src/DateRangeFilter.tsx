import { Button } from './design/ui/button';
import { useState } from 'react';
import { Modal } from './ui';
import { DateRangeCalendar } from './DateRangeCalendar';
import { recentDates, type DateRange } from './date-range';
import { SegmentedControl } from './design/ui/segmented-control';

const statisticsPresets = [
  { label: '近 7 天', value: 7 },
  { label: '近 30 天', value: 30 },
  { label: '近 90 天', value: 90 },
];

export function DateRangeFilter({
  value,
  onChange,
  statistics = false,
}: {
  id?: string;
  value: DateRange;
  onChange: (range: DateRange) => void;
  statistics?: boolean;
}) {
  const [open, setOpen] = useState(false),
    [draft, setDraft] = useState(value);
  const valid = !!draft.from && !!draft.to && draft.from <= draft.to;
  const activePreset = statistics ? statisticsPresets.find(({ value: days }) => {
    const range = recentDates(days);
    return range.from === value.from && range.to === value.to;
  })?.value : undefined;
  return (
    <div className="date-range-control" role="group" aria-label="部署日期">
      <div className="date-shortcuts">
        {statistics ? <SegmentedControl size="sm" aria-label="统计日期快捷范围" items={statisticsPresets}
          value={activePreset ?? 0} onValueChange={(days) => onChange(recentDates(days))} /> : [
          { label: '全部日期', days: 0 },
          { label: '今天', days: 1 },
          { label: '近 7 天', days: 7 },
          { label: '近 30 天', days: 30 },
        ].map(({ label, days }) => {
          const range = days ? recentDates(days) : { from: '', to: '' };
          return <Button
            key={label}
            variant="neutral" size="compact"
            onClick={() => onChange(range)}
          >
            {label}
          </Button>;
        })}
        <Button
          variant="neutral" size="compact"
          onClick={() => {
            setDraft(value);
            setOpen(true);
          }}
        >
          {statistics ? '日期范围' : '自定义'}
        </Button>
      </div>
      {(!statistics || activePreset === undefined) && (value.from || value.to) && (
        <p className="note" role="status">
          {value.from} 至 {value.to}
        </p>
      )}
      {open && (
        <Modal title="自定义日期范围" onClose={() => setOpen(false)} footer={<>
            <Button variant="neutral" size="compact" onClick={() => setOpen(false)}>
              取消
            </Button>
            <Button
              variant="default" size="compact"
              disabled={!valid}
              onClick={() => {
                onChange(draft);
                setOpen(false);
              }}
            >
              应用日期范围
            </Button>
        </>}>
          <DateRangeCalendar value={draft} onChange={setDraft} />
        </Modal>
      )}
    </div>
  );
}
