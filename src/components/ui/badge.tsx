import { cva, type VariantProps } from 'class-variance-authority';
import type { ComponentProps } from 'react';

import { cn } from '@/lib/utils';

const badgeVariants = cva(
  'inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[0.6875rem] font-medium leading-4',
  {
    variants: {
      variant: {
        default: 'border-transparent bg-accent text-accent-foreground',
        muted: 'border-transparent bg-surface-muted text-muted-foreground',
        outline: 'border-border bg-surface text-foreground',
        success: 'border-transparent bg-diff-addition-bg text-diff-addition-foreground',
        danger: 'border-transparent bg-diff-deletion-bg text-diff-deletion-foreground',
        warning: 'border-transparent bg-diff-notice-bg text-diff-notice-foreground',
        branch: 'border-primary/30 bg-accent text-accent-foreground',
        remote: 'border-border bg-surface text-muted-foreground',
        tag: 'border-warning/40 bg-diff-notice-bg text-diff-notice-foreground',
      },
    },
    defaultVariants: {
      variant: 'default',
    },
  },
);

interface BadgeProps extends ComponentProps<'span'>, VariantProps<typeof badgeVariants> {}

/** Compact status or reference label. */
function Badge({ className, variant, ...props }: BadgeProps) {
  return (
    <span data-slot="badge" className={cn(badgeVariants({ variant }), className)} {...props} />
  );
}

export { Badge, badgeVariants };
