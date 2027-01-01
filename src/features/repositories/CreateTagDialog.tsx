import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';

interface CreateTagDialogProps {
  /** Whether the dialog is open. */
  open: boolean;
  /** Target commit OID, or `null` for `HEAD`. */
  targetOid: string | null;
  /** Human-readable source ref label (e.g. `main`, `origin/dev`). */
  sourceLabel: string | null;
  /** Configured remote names available for optional immediate push. */
  remoteNames: readonly string[];
  /** Default remote name preselected when pushing after tag creation. */
  defaultPushRemote: string;
  /** Whether the create mutation is currently running. */
  pending: boolean;
  /** Localized error text returned by the create mutation, if any. */
  errorText: string | null;
  /** Closes the dialog. */
  onClose: () => void;
  /** Submits the tag name, optional annotation message, and optional push target. */
  onSubmit: (values: { name: string; message: string | null; pushRemote: string | null }) => void;
}

/** Shared modal dialog for creating lightweight or annotated tags with optional push. */
export function CreateTagDialog({
  open,
  targetOid,
  sourceLabel,
  remoteNames,
  defaultPushRemote,
  pending,
  errorText,
  onClose,
  onSubmit,
}: CreateTagDialogProps) {
  if (!open) {
    return null;
  }

  return (
    <CreateTagDialogContent
      key={`${targetOid ?? 'head'}:${sourceLabel ?? ''}`}
      targetOid={targetOid}
      sourceLabel={sourceLabel}
      remoteNames={remoteNames}
      defaultPushRemote={defaultPushRemote}
      pending={pending}
      errorText={errorText}
      onClose={onClose}
      onSubmit={onSubmit}
    />
  );
}

function CreateTagDialogContent({
  targetOid,
  sourceLabel,
  remoteNames,
  defaultPushRemote,
  pending,
  errorText,
  onClose,
  onSubmit,
}: Omit<CreateTagDialogProps, 'open'>) {
  const { t } = useTranslation();
  const [name, setName] = useState('');
  const [message, setMessage] = useState('');
  const [pushAfterCreate, setPushAfterCreate] = useState(false);
  const [pushRemote, setPushRemote] = useState(defaultPushRemote);

  const trimmedName = name.trim();
  const trimmedMessage = message.trim();
  const effectiveRemote = pushRemote || defaultPushRemote;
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
      title={t('refs.createTagTitle')}
      description={description}
      footer={
        <>
          <Button type="button" variant="outline" onClick={onClose} disabled={pending}>
            {t('dialog.cancel')}
          </Button>
          <Button
            type="button"
            disabled={!canSubmit}
            onClick={() =>
              onSubmit({
                name: trimmedName,
                message: trimmedMessage.length > 0 ? trimmedMessage : null,
                pushRemote: pushAfterCreate && effectiveRemote ? effectiveRemote : null,
              })
            }
          >
            {pending ? t('dialog.working') : t('refs.createTagAction')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <label className="flex flex-col gap-1.5 text-sm">
          <span>{t('refs.tagNameLabel')}</span>
          <Input
            autoFocus
            value={name}
            placeholder={t('refs.tagNamePlaceholder')}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        <label className="flex flex-col gap-1.5 text-sm">
          <span>{t('refs.tagMessageLabel')}</span>
          <Textarea
            value={message}
            placeholder={t('refs.tagMessagePlaceholder')}
            onChange={(event) => setMessage(event.target.value)}
          />
        </label>
        {remoteNames.length > 0 ? (
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <label className="inline-flex items-center gap-2">
              <input
                type="checkbox"
                checked={pushAfterCreate}
                onChange={(event) => setPushAfterCreate(event.target.checked)}
              />
              {t('refs.pushAfterCreate', { remote: effectiveRemote })}
            </label>
            {remoteNames.length > 1 && pushAfterCreate ? (
              <Select
                aria-label={t('refs.pushRemoteLabel')}
                value={effectiveRemote}
                onChange={(event) => setPushRemote(event.target.value)}
                className="h-7 w-auto text-xs"
              >
                {remoteNames.map((remote) => (
                  <option key={remote} value={remote}>
                    {remote}
                  </option>
                ))}
              </Select>
            ) : null}
          </div>
        ) : null}
      </div>
      {errorText ? (
        <p role="alert" className="mt-2 text-sm text-danger">
          {errorText}
        </p>
      ) : null}
    </Dialog>
  );
}
