import { ChevronDown } from 'lucide-react';
import type { ComponentProps } from 'react';

import { cn } from '@/lib/utils';

/** Native select styled consistently with the design system. */
function Select({ className, children, ...props }: ComponentProps<'select'>) {
  return (
    <span className="relative inline-flex w-full items-center">
      <select
        data-slot="select"
        className={cn(
          'h-8 w-full appearance-none rounded-md border border-border-strong/70 bg-background py-0 pr-7 pl-2.5 text-xs text-foreground transition-colors hover:border-border-strong focus-visible:border-primary focus-visible:ring-2 focus-visible:ring-primary/25 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50',
          className,
        )}
        {...props}
      >
        {children}
      </select>
      <ChevronDown
        aria-hidden
        className="pointer-events-none absolute right-2 size-3.5 text-muted-foreground"
      />
    </span>
  );
}

export { Select };
