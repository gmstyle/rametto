import { ChevronRight } from 'lucide-react';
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
      icon?: ReactNode;
      shortcut?: string;
    }
  | {
      kind: 'submenu';
      key: string;
      label: string;
      icon?: ReactNode;
      disabled?: boolean;
      items: readonly MenuEntry[];
    };

function renderMenuItemContent(entry: Extract<MenuEntry, { kind: 'item' }>) {
  return (
    <>
      <span className="flex min-w-0 items-center gap-2">
        {entry.icon ? <span className="shrink-0 text-muted-foreground">{entry.icon}</span> : null}
        <span className="truncate">{entry.label}</span>
      </span>
      {entry.shortcut ? (
        <kbd className="ml-4 shrink-0 font-mono text-[10px] text-muted-foreground">
          {entry.shortcut}
        </kbd>
      ) : null}
    </>
  );
}

function renderDropdownEntries(items: readonly MenuEntry[]): ReactNode {
  return items.map((entry) => {
    if (entry.kind === 'separator') {
      return <RadixDropdownMenu.Separator key={entry.key} className="my-1 h-px bg-border" />;
    }
    if (entry.kind === 'submenu') {
      return (
        <RadixDropdownMenu.Sub key={entry.key}>
          <RadixDropdownMenu.SubTrigger disabled={entry.disabled} className={menuItemClass}>
            <span className="flex min-w-0 items-center gap-2">
              {entry.icon ? (
                <span className="shrink-0 text-muted-foreground">{entry.icon}</span>
              ) : null}
              <span className="truncate">{entry.label}</span>
            </span>
            <ChevronRight aria-hidden className="ml-4 size-3.5 shrink-0 text-muted-foreground" />
          </RadixDropdownMenu.SubTrigger>
          <RadixDropdownMenu.Portal>
            <RadixDropdownMenu.SubContent sideOffset={4} className={menuContentClass}>
              {renderDropdownEntries(entry.items)}
            </RadixDropdownMenu.SubContent>
          </RadixDropdownMenu.Portal>
        </RadixDropdownMenu.Sub>
      );
    }
    return (
      <RadixDropdownMenu.Item
        key={entry.key}
        disabled={entry.disabled}
        onSelect={entry.onSelect}
        className={cn(menuItemClass, entry.destructive && menuDangerClass)}
      >
        {renderMenuItemContent(entry)}
      </RadixDropdownMenu.Item>
    );
  });
}

function renderContextEntries(items: readonly MenuEntry[]): ReactNode {
  return items.map((entry) => {
    if (entry.kind === 'separator') {
      return <RadixContextMenu.Separator key={entry.key} className="my-1 h-px bg-border" />;
    }
    if (entry.kind === 'submenu') {
      return (
        <RadixContextMenu.Sub key={entry.key}>
          <RadixContextMenu.SubTrigger disabled={entry.disabled} className={menuItemClass}>
            <span className="flex min-w-0 items-center gap-2">
              {entry.icon ? (
                <span className="shrink-0 text-muted-foreground">{entry.icon}</span>
              ) : null}
              <span className="truncate">{entry.label}</span>
            </span>
            <ChevronRight aria-hidden className="ml-4 size-3.5 shrink-0 text-muted-foreground" />
          </RadixContextMenu.SubTrigger>
          <RadixContextMenu.Portal>
            <RadixContextMenu.SubContent sideOffset={4} className={menuContentClass}>
              {renderContextEntries(entry.items)}
            </RadixContextMenu.SubContent>
          </RadixContextMenu.Portal>
        </RadixContextMenu.Sub>
      );
    }
    return (
      <RadixContextMenu.Item
        key={entry.key}
        disabled={entry.disabled}
        onSelect={entry.onSelect}
        className={cn(menuItemClass, entry.destructive && menuDangerClass)}
      >
        {renderMenuItemContent(entry)}
      </RadixContextMenu.Item>
    );
  });
}

interface ActionMenuProps {
  /** Trigger element (typically a subtle `⋯` icon button). */
  trigger: ReactNode;
  /** Menu entries. */
  items: readonly MenuEntry[];
  /** Alignment relative to the trigger. */
  align?: 'start' | 'center' | 'end';
  /** Additional classes for the menu surface. */
  contentClassName?: string;
  /** Optional handler invoked when focus returns after closing the menu. */
  onCloseAutoFocus?: (event: Event) => void;
  /** Optional handler invoked when the menu opens or closes. */
  onOpenChange?: (open: boolean) => void;
}

/** Accessible dropdown action menu wrapping Radix DropdownMenu. */
export function ActionMenu({
  trigger,
  items,
  align = 'end',
  contentClassName,
  onCloseAutoFocus,
  onOpenChange,
}: ActionMenuProps) {
  return (
    <RadixDropdownMenu.Root onOpenChange={onOpenChange}>
      <RadixDropdownMenu.Trigger asChild>{trigger}</RadixDropdownMenu.Trigger>
      <RadixDropdownMenu.Portal>
        <RadixDropdownMenu.Content
          align={align}
          sideOffset={4}
          onCloseAutoFocus={onCloseAutoFocus}
          className={cn(menuContentClass, contentClassName)}
        >
          {renderDropdownEntries(items)}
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
          {renderContextEntries(items)}
        </RadixContextMenu.Content>
      </RadixContextMenu.Portal>
    </RadixContextMenu.Root>
  );
}
