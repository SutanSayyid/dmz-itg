import { cva, type VariantProps } from 'class-variance-authority';
import { Slot } from 'radix-ui';
import type { ComponentProps } from 'react';
import { cn } from '@/lib/utils';

/**
 * GLOBAL-DESIGN buttons. `advance` is the one green action per screen,
 * `commit` saves inside a card, `outline` is the workhorse.
 */
const buttonVariants = cva(
  'inline-flex shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-sm text-[14px] font-medium transition-[background-color,border-color,color,transform] duration-150 ease-out select-none active:scale-[0.98] disabled:pointer-events-none disabled:opacity-50 [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:stroke-[1.75]',
  {
    variants: {
      variant: {
        advance: 'bg-advance text-on-advance hover:bg-advance-hover',
        commit: 'bg-commit text-on-commit hover:bg-commit-hover',
        outline: 'border border-line bg-card/70 text-ink hover:bg-hover',
        ghost: 'text-muted hover:bg-hover hover:text-ink',
        destructive: 'bg-red text-on-red hover:bg-red/90',
        'destructive-outline': 'border border-line bg-card/70 text-red hover:border-red/40 hover:bg-red/5',
      },
      size: {
        default: 'h-9 px-4',
        sm: 'h-8 px-3 text-[13px]',
        icon: 'size-9',
        'icon-sm': 'size-8',
      },
    },
    defaultVariants: { variant: 'outline', size: 'default' },
  },
);

export function Button({
  className,
  variant,
  size,
  asChild = false,
  ...props
}: ComponentProps<'button'> & VariantProps<typeof buttonVariants> & { asChild?: boolean }) {
  const Comp = asChild ? Slot.Root : 'button';
  return <Comp data-slot="button" className={cn(buttonVariants({ variant, size }), className)} {...props} />;
}

export { buttonVariants };
