import type { ComponentProps } from 'react';
import { EntityIcon, type EntityIconKind } from './entity-icons';
import type { EntityIcon as Icon } from './model';

export type EntityOption = { value: string; label: string; icon?: Icon };

export function EntitySelect({ kind, options, empty, value, onValueChange, className, ...props }:
  Omit<ComponentProps<'select'>, 'children' | 'value' | 'onChange'> & {
    kind: EntityIconKind;
    options: EntityOption[];
    empty?: EntityOption;
    value: string;
    onValueChange: (value: string) => void;
  }) {
  const selected = options.find((item) => item.value === value) ?? (empty ? undefined : options[0]);
  const optionContent = (item: EntityOption) => <>
    <span className="entity-select-icon" aria-hidden="true"><EntityIcon kind={kind} icon={item.icon} size={15} /></span>
    <span className="entity-select-label">{item.label}</span>
  </>;

  return <select {...props} className={['entity-select', className].filter(Boolean).join(' ')}
    value={value} onChange={(event) => onValueChange(event.target.value)}>
    {/* 直接渲染当前项，确保改图标时无需重新选择选项。 */}
    <button type="button" className="entity-select-trigger" tabIndex={-1} aria-hidden="true">
      {selected ? optionContent(selected) : <span className="entity-select-label">{empty?.label ?? options[0]?.label}</span>}
    </button>
    {empty && <option value={empty.value}>{empty.label}</option>}
    {options.map((item) => <option key={item.value} value={item.value}>{optionContent(item)}</option>)}
  </select>;
}
