import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';

interface CreateBranchDialogProps {
  /** Whether the dialog is open. */
  open: boolean;
  /** Optional pre-filled branch name (e.g. when creating from a remote branch). */
  initialName?: string;
  /** Target commit OID, or `null` for `HEAD`. */
  targetOid: string | null;
  /** Human-readable source ref label (e.g. `develop`, `origin/feat`, `v1.0.0`). */
  sourceLabel: string | null;
  /** Optional remote-tracking branch to configure as upstream. */
  trackUpstream: string | null;
  /** Whether the create mutation is currently running. */
  pending: boolean;
  /** Localized error text returned by the create mutation, if any. */
  errorText: string | null;
  /** Closes the dialog. */
  onClose: () => void;
  /** Submits the validated branch name and checkout preference. */
  onSubmit: (values: { name: string; checkout: boolean }) => void;
}

/** Shared modal dialog for creating a local branch from HEAD, a ref, or a commit. */
export function CreateBranchDialog({
  open,
  initialName = '',
  targetOid,
  sourceLabel,
  trackUpstream,
  pending,
  errorText,
  onClose,
  onSubmit,
}: CreateBranchDialogProps) {
  const formKey = `${targetOid ?? 'head'}:${sourceLabel ?? ''}:${initialName}:${trackUpstream ?? ''}`;

  if (!open) {
    return null;
  }

  return (
    <CreateBranchDialogContent
      key={formKey}
      initialName={initialName}
      targetOid={targetOid}
      sourceLabel={sourceLabel}
      trackUpstream={trackUpstream}
      pending={pending}
      errorText={errorText}
      onClose={onClose}
      onSubmit={onSubmit}
    />
  );
}

function CreateBranchDialogContent({
  initialName,
  targetOid,
  sourceLabel,
  trackUpstream,
  pending,
  errorText,
  onClose,
  onSubmit,
}: Omit<CreateBranchDialogProps, 'open'> & { initialName: string }) {
  const { t } = useTranslation();
  const [name, setName] = useState(initialName);
  const [checkout, setCheckout] = useState(true);
  const trimmedName = name.trim();
  const canSubmit = !pending && trimmedName.length > 0;

  const description = sourceLabel
    ? t('refs.fromSource', { source: sourceLabel })
    : targetOid
      ? t('refs.targetSelected', { oid: targetOid.slice(0, 7) })
      : t('refs.targetHead');

  return (
    <Dialog
      open
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !pending) {
          onClose();
        }
      }}
      title={t('refs.createBranchTitle')}
      description={description}
      footer={
        <>
          <Button type="button" variant="outline" onClick={onClose} disabled={pending}>
            {t('dialog.cancel')}
          </Button>
          <Button
            type="button"
            disabled={!canSubmit}
            onClick={() => onSubmit({ name: trimmedName, checkout })}
          >
            {pending ? t('dialog.working') : t('refs.createBranchAction')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <label className="flex flex-col gap-1.5 text-sm">
          <span>{t('refs.branchNameLabel')}</span>
          <Input
            autoFocus
            value={name}
            placeholder={t('refs.branchNamePlaceholder')}
            onChange={(event) => setName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && canSubmit) {
                onSubmit({ name: trimmedName, checkout });
              }
            }}
          />
        </label>
        <div className="flex flex-col gap-1.5">
          <label className="inline-flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={checkout}
              onChange={(event) => setCheckout(event.target.checked)}
            />
            {t('refs.checkoutAfterCreate')}
          </label>
          {trackUpstream ? (
            <p className="text-xs text-muted-foreground">
              {t('refs.tracksUpstream', { upstream: trackUpstream })}
            </p>
          ) : null}
        </div>
      </div>
      {errorText ? (
        <p role="alert" className="mt-2 text-sm text-danger">
          {errorText}
        </p>
      ) : null}
    </Dialog>
  );
}
