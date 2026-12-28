import { ContextMenu as RadixContextMenu, DropdownMenu as RadixDropdownMenu } from 'radix-ui';
import type { ReactNode } from 'react';

import { cn } from '@/lib/utils';

const menuContentClass =
  'z-50 min-w-48 rounded-lg border border-border-strong bg-surface p-1 text-foreground shadow-xl outline-none';

const menuItemClass =
  'flex w-full cursor-pointer items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-foreground outline-none transition-colors data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-45';

const menuDangerClass =
  'text-danger data-[highlighted]:bg-diff-deletion-bg data-[highlighted]:text-diff-deletion-foreground';

/** One entry rendered inside an action or context menu. */
export type MenuEntry =
  | { kind: 'separator'; key: string }
  | {
      kind: 'item';
      key: string;
      label: string;
      onSelect: () => void;
      disabled?: boolean;
      destructive?: boolean;
    };

interface ActionMenuProps {
  /** Trigger element (typically a subtle `⋯` icon button). */
  trigger: ReactNode;
  /** Menu entries. */
  items: readonly MenuEntry[];
  /** Alignment relative to the trigger. */
  align?: 'start' | 'center' | 'end';
}

/** Accessible dropdown action menu wrapping Radix DropdownMenu. */
export function ActionMenu({ trigger, items, align = 'end' }: ActionMenuProps) {
  return (
    <RadixDropdownMenu.Root>
      <RadixDropdownMenu.Trigger asChild>{trigger}</RadixDropdownMenu.Trigger>
      <RadixDropdownMenu.Portal>
        <RadixDropdownMenu.Content align={align} sideOffset={4} className={menuContentClass}>
          {items.map((entry) =>
            entry.kind === 'separator' ? (
              <RadixDropdownMenu.Separator key={entry.key} className="my-1 h-px bg-border" />
            ) : (
              <RadixDropdownMenu.Item
                key={entry.key}
                disabled={entry.disabled}
                onSelect={entry.onSelect}
                className={cn(menuItemClass, entry.destructive && menuDangerClass)}
              >
                {entry.label}
              </RadixDropdownMenu.Item>
            ),
          )}
        </RadixDropdownMenu.Content>
      </RadixDropdownMenu.Portal>
    </RadixDropdownMenu.Root>
  );
}

interface RowContextMenuProps {
  /** Row element wrapped as the context menu trigger. */
  children: ReactNode;
  /** Menu entries shown on right-click. */
  items: readonly MenuEntry[];
}

/** Accessible right-click context menu wrapping Radix ContextMenu. */
export function RowContextMenu({ children, items }: RowContextMenuProps) {
  return (
    <RadixContextMenu.Root>
      <RadixContextMenu.Trigger asChild>{children}</RadixContextMenu.Trigger>
      <RadixContextMenu.Portal>
        <RadixContextMenu.Content className={menuContentClass}>
          {items.map((entry) =>
            entry.kind === 'separator' ? (
              <RadixContextMenu.Separator key={entry.key} className="my-1 h-px bg-border" />
            ) : (
              <RadixContextMenu.Item
                key={entry.key}
                disabled={entry.disabled}
                onSelect={entry.onSelect}
                className={cn(menuItemClass, entry.destructive && menuDangerClass)}
              >
                {entry.label}
              </RadixContextMenu.Item>
            ),
          )}
        </RadixContextMenu.Content>
      </RadixContextMenu.Portal>
    </RadixContextMenu.Root>
  );
}
