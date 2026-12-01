import { useId, useMemo, useState, type KeyboardEvent } from 'react';
import { cn } from '@/lib/utils';
import { Input } from './field';

export interface ComboboxOption {
  value: string;
  label?: string;
  disabled?: boolean;
  /** Shown after the label, e.g. why the option cannot be picked. */
  hint?: string | null;
}

/** Case-insensitive substring match over the option labels. */
export function filterOptions(options: ComboboxOption[], query: string): ComboboxOption[] {
  const q = query.trim().toLowerCase();
  return q ? options.filter((o) => (o.label ?? o.value).toLowerCase().includes(q)) : options;
}

/**
 * A text input that filters a list. Arrow keys move through selectable options, Enter picks,
 * Escape closes. Disabled options are shown but can be neither highlighted nor picked.
 */
export function Combobox({ label, value, onChange, options, placeholder, disabled, className, emptyText = 'No matches' }: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: ComboboxOption[];
  placeholder?: string;
  disabled?: boolean;
  className?: string;
  emptyText?: string;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(-1);
  const shown = useMemo(() => filterOptions(options, query), [options, query]);
  const selectable = shown.map((o, i) => (o.disabled ? -1 : i)).filter((i) => i >= 0);
  const selected = options.find((o) => o.value === value);

  const close = () => { setOpen(false); setQuery(''); setActive(-1); };
  const pick = (o: ComboboxOption) => {
    if (o.disabled) return;
    onChange(o.value);
    close();
  };
  const move = (dir: 1 | -1) => {
    if (selectable.length === 0) return;
    setOpen(true);
    const at = selectable.indexOf(active);
    const next = at === -1 ? (dir === 1 ? 0 : selectable.length - 1) : (at + dir + selectable.length) % selectable.length;
    setActive(selectable[next]!);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); move(1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); move(-1); }
    else if (e.key === 'Enter' && open && active >= 0 && shown[active]) { e.preventDefault(); pick(shown[active]!); }
    else if (e.key === 'Escape' && open) { e.preventDefault(); close(); }
  };

  return (
    <div className={cn('relative', className)}>
      <Input
        role="combobox"
        aria-label={label}
        aria-expanded={open}
        aria-controls={`${id}-list`}
        aria-autocomplete="list"
        aria-activedescendant={open && active >= 0 ? `${id}-${active}` : undefined}
        autoComplete="off"
        disabled={disabled}
        placeholder={placeholder}
        value={open ? query : (selected?.label ?? selected?.value ?? '')}
        onFocus={() => { setOpen(true); setQuery(''); }}
        onBlur={close}
        onChange={(e) => { setQuery(e.target.value); setOpen(true); setActive(-1); }}
        onKeyDown={onKeyDown}
      />
      {open && !disabled && (
        <ul id={`${id}-list`} role="listbox" aria-label={label} className="absolute z-10 mt-1 max-h-64 w-full overflow-auto rounded-[var(--radius)] border border-border bg-background py-1 shadow-md">
          {shown.length === 0 && <li className="px-3 py-1.5 text-sm text-muted-foreground">{emptyText}</li>}
          {shown.map((o, i) => (
            <li
              key={o.value}
              id={`${id}-${i}`}
              role="option"
              aria-selected={o.value === value}
              aria-disabled={o.disabled || undefined}
              // mousedown (not click) so the input's blur does not close the list before the pick lands.
              onMouseDown={(e) => { e.preventDefault(); pick(o); }}
              onMouseEnter={() => !o.disabled && setActive(i)}
              className={cn('px-3 py-1.5 text-sm', o.disabled ? 'cursor-not-allowed text-muted-foreground' : 'cursor-pointer', i === active && 'bg-muted')}
            >
              {o.label ?? o.value}{o.hint ? ` — ${o.hint}` : ''}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
