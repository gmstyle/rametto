import { Popover as RadixPopover } from 'radix-ui';
import type { ReactNode } from 'react';

import { cn } from '@/lib/utils';

interface PopoverProps {
  /** Trigger element rendered inside the popover root. */
  trigger: ReactNode;
  /** Floating popover panel contents. */
  children: ReactNode;
  /** Horizontal alignment relative to the trigger. */
  align?: 'start' | 'center' | 'end';
  /** Additional class names for the popover content surface. */
  className?: string;
  /** Optional controlled open state. */
  open?: boolean;
  /** Optional callback fired when open state changes. */
  onOpenChange?: (open: boolean) => void;
}

/** Accessible popover built on Radix Popover with semantic surface tokens. */
export function Popover({
  trigger,
  children,
  align = 'end',
  className,
  open,
  onOpenChange,
}: PopoverProps) {
  return (
    <RadixPopover.Root open={open} onOpenChange={onOpenChange}>
      <RadixPopover.Trigger asChild>{trigger}</RadixPopover.Trigger>
      <RadixPopover.Portal>
        <RadixPopover.Content
          align={align}
          sideOffset={6}
          className={cn(
            'z-50 w-64 rounded-lg border border-border-strong bg-surface p-3 text-foreground shadow-xl outline-none',
            className,
          )}
        >
          {children}
        </RadixPopover.Content>
      </RadixPopover.Portal>
    </RadixPopover.Root>
  );
}
