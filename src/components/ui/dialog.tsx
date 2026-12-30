import { X } from 'lucide-react';
import { Dialog as RadixDialog } from 'radix-ui';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { cn } from '@/lib/utils';

import { Button } from './button';

interface DialogProps {
  /** Whether the dialog is open. */
  open: boolean;
  /** Called when the dialog requests to open or close. */
  onOpenChange: (open: boolean) => void;
  /** Accessible dialog title. */
  title: string;
  /** Optional descriptive text below the title. */
  description?: string;
  /** Dialog body content. */
  children?: ReactNode;
  /** Optional action row rendered at the bottom. */
  footer?: ReactNode;
  /** Additional classes for the dialog surface. */
  className?: string;
  /** Additional classes for the scrollable dialog body wrapper. */
  bodyClassName?: string;
}

/** Accessible modal dialog wrapping Radix Dialog behavior. */
export function Dialog({
  open,
  onOpenChange,
  title,
  description,
  children,
  footer,
  className,
  bodyClassName,
}: DialogProps) {
  const { t } = useTranslation();
  return (
    <RadixDialog.Root open={open} onOpenChange={onOpenChange}>
      <RadixDialog.Portal>
        <RadixDialog.Overlay className="fixed inset-0 z-40 bg-black/55" />
        <div className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center p-4">
          <RadixDialog.Content
            {...(description ? {} : { 'aria-describedby': undefined })}
            className={cn(
              'pointer-events-auto flex max-h-[min(42rem,calc(100vh-2rem))] w-[min(34rem,calc(100vw-2rem))] flex-col rounded-lg border border-border-strong/80 bg-surface p-5 text-foreground shadow-xl focus:outline-none',
              className,
            )}
          >
            <div className="flex items-start justify-between gap-4">
              <div className="min-w-0">
                <RadixDialog.Title className="text-base font-semibold tracking-tight">
                  {title}
                </RadixDialog.Title>
                {description ? (
                  <RadixDialog.Description className="mt-1 text-sm text-muted-foreground">
                    {description}
                  </RadixDialog.Description>
                ) : null}
              </div>
              <RadixDialog.Close asChild>
                <Button type="button" variant="ghost" size="icon" aria-label={t('dialog.close')}>
                  <X aria-hidden className="size-4" />
                </Button>
              </RadixDialog.Close>
            </div>
            {children !== undefined && children !== null && children !== false ? (
              <div
                className={cn(
                  'r-scroll -mx-1 mt-4 min-h-0 flex-1 overflow-auto px-1 py-0.5',
                  bodyClassName,
                )}
              >
                {children}
              </div>
            ) : null}
            {footer ? <div className="mt-5 flex justify-end gap-2">{footer}</div> : null}
          </RadixDialog.Content>
        </div>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  );
}
