import { Checkbox as CheckboxPrimitive, Label as LabelPrimitive } from 'radix-ui';
import { Check } from 'lucide-react';
import type { ComponentProps, ReactNode } from 'react';
import { cn } from '@/lib/utils';

const field =
  'w-full rounded-sm border border-line bg-transparent px-3 text-[14px] text-ink placeholder:text-muted transition-[border-color,box-shadow] duration-150 outline-none focus-visible:border-advance focus-visible:ring-1 focus-visible:ring-advance disabled:cursor-not-allowed disabled:opacity-50 aria-[invalid=true]:border-red';

export function Input({ className, ...props }: ComponentProps<'input'>) {
  return <input data-slot="input" className={cn(field, 'h-10', className)} {...props} />;
}

export function Textarea({ className, ...props }: ComponentProps<'textarea'>) {
  return <textarea data-slot="textarea" className={cn(field, 'min-h-20 py-2 leading-normal', className)} {...props} />;
}

export function Label({ className, ...props }: ComponentProps<typeof LabelPrimitive.Root>) {
  return <LabelPrimitive.Root data-slot="label" className={cn('text-[13px] font-medium text-ink', className)} {...props} />;
}

/** Selection controls use signal green for the checked state (GLOBAL-DESIGN). */
export function Checkbox({ className, ...props }: ComponentProps<typeof CheckboxPrimitive.Root>) {
  return (
    <CheckboxPrimitive.Root
      data-slot="checkbox"
      className={cn(
        'peer grid size-4 shrink-0 place-content-center rounded-xs border border-muted/60 bg-card transition-colors duration-150 data-[state=checked]:border-advance data-[state=checked]:bg-advance data-[state=checked]:text-on-advance disabled:cursor-not-allowed disabled:opacity-50',
        className,
      )}
      {...props}
    >
      <CheckboxPrimitive.Indicator>
        <Check className="size-3 stroke-[3]" />
      </CheckboxPrimitive.Indicator>
    </CheckboxPrimitive.Root>
  );
}

/** Label + control + hint/error, stacked with the `gap` rhythm. */
export function Field({
  label,
  htmlFor,
  hint,
  error,
  children,
}: {
  label: string;
  htmlFor: string;
  hint?: ReactNode;
  error?: string | undefined;
  children: ReactNode;
}) {
  return (
    <div className="grid gap-2">
      <Label htmlFor={htmlFor}>{label}</Label>
      {children}
      {error ? (
        <p className="text-[12px] text-red" role="alert">
          {error}
        </p>
      ) : hint ? (
        <p className="text-[12px] text-muted">{hint}</p>
      ) : null}
    </div>
  );
}

/** A small segmented choice, e.g. 30 / 60 / 90 days. */
export function Segmented<T extends string | number>({
  value,
  options,
  onChange,
  label,
}: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
  label: string;
}) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex rounded-sm border border-line bg-card/60 p-0.5">
      {options.map((o) => (
        <button
          key={String(o.value)}
          type="button"
          role="radio"
          aria-checked={o.value === value}
          onClick={() => onChange(o.value)}
          className={cn(
            'h-8 rounded-xs px-3 font-mono text-[13px] tabular text-muted transition-colors duration-150',
            o.value === value ? 'bg-advance-tint font-medium text-on-tint' : 'hover:text-ink',
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
