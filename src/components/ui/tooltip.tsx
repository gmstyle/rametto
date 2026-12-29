import { Tooltip as RadixTooltip } from 'radix-ui';
import type { ComponentProps, ReactNode } from 'react';

import { cn } from '@/lib/utils';

/** Provides shared tooltip timing to the application tree. */
function TooltipProvider({ ...props }: ComponentProps<typeof RadixTooltip.Provider>) {
  return <RadixTooltip.Provider delayDuration={350} skipDelayDuration={150} {...props} />;
}

interface TooltipProps {
  /** Text shown inside the tooltip. */
  content: ReactNode;
  /** Element that triggers the tooltip and receives its accessible description. */
  children: ReactNode;
  /** Optional side of the trigger where the tooltip is rendered. */
  side?: ComponentProps<typeof RadixTooltip.Content>['side'];
  /** Additional classes for the tooltip content surface. */
  className?: string;
}

/** Tooltip wrapper that composes its trigger with a single child element. */
function Tooltip({ content, children, side = 'bottom', className }: TooltipProps) {
  return (
    <RadixTooltip.Root>
      <RadixTooltip.Trigger asChild>{children}</RadixTooltip.Trigger>
      <RadixTooltip.Portal>
        <RadixTooltip.Content
          side={side}
          sideOffset={8}
          className={cn(
            'z-50 rounded-md border border-border-strong bg-surface-muted px-2.5 py-1.5 text-xs font-medium text-foreground shadow-lg',
            className,
          )}
        >
          {content}
          <RadixTooltip.Arrow className="fill-surface-muted" />
        </RadixTooltip.Content>
      </RadixTooltip.Portal>
    </RadixTooltip.Root>
  );
}

export { Tooltip, TooltipProvider };
