import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';

interface ConfirmDialogProps {
  /** Whether the confirmation dialog is open. */
  open: boolean;
  /** Dialog title. */
  title: string;
  /** Explanation of the action and its consequences. */
  description: string;
  /** Label for the confirming action. */
  confirmLabel: string;
  /** Whether the action is destructive. */
  destructive?: boolean;
  /** Disables actions while the operation is pending. */
  pending?: boolean;
  /** Optional error message shown inside the dialog. */
  error?: ReactNode;
  /** Optional extra content (e.g. checkboxes) shown inside the dialog body. */
  children?: ReactNode;
  /** Called when the user confirms. */
  onConfirm: () => void;
  /** Called when the dialog is dismissed. */
  onCancel: () => void;
}

/** Confirmation modal for destructive repository actions. */
export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel,
  destructive = false,
  pending = false,
  error,
  children,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const { t } = useTranslation();
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !pending) {
          onCancel();
        }
      }}
      title={title}
      description={description}
      footer={
        <>
          <Button type="button" variant="outline" onClick={onCancel} disabled={pending}>
            {t('dialog.cancel')}
          </Button>
          <Button
            type="button"
            variant={destructive ? 'danger' : 'default'}
            onClick={onConfirm}
            disabled={pending}
          >
            {pending ? t('dialog.working') : confirmLabel}
          </Button>
        </>
      }
    >
      {children}
      {error ? (
        <p role="alert" className={children ? 'mt-2 text-sm text-danger' : 'text-sm text-danger'}>
          {error}
        </p>
      ) : null}
    </Dialog>
  );
}
