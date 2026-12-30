import { open as openDialog } from '@tauri-apps/plugin-dialog';
import { FolderOpen } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import type { RepositoryDto } from '@/lib/bindings';
import { BackendCommandError, commandErrorMessageKey } from '@/lib/errors';

import { initRepository } from './api';
import { rawPathFromString } from './paths';

interface InitRepositoryDialogProps {
  /** Whether the dialog is open. */
  open: boolean;
  /** Called when the dialog requests to open or close. */
  onOpenChange: (open: boolean) => void;
  /** Called with the initialized and opened repository identity. */
  onInitialized: (repository: RepositoryDto) => void;
}

/** Modal dialog to initialize a new Git repository in a chosen folder. */
export function InitRepositoryDialog({
  open,
  onOpenChange,
  onInitialized,
}: InitRepositoryDialogProps) {
  const { t } = useTranslation();
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={t('init.title')}
      description={t('init.description')}
      className="w-[min(30rem,calc(100vw-2rem))]"
    >
      {open ? (
        <InitRepositoryForm
          onCancel={() => onOpenChange(false)}
          onInitialized={(repo) => {
            onOpenChange(false);
            onInitialized(repo);
          }}
        />
      ) : null}
    </Dialog>
  );
}

interface InitRepositoryFormProps {
  onCancel: () => void;
  onInitialized: (repository: RepositoryDto) => void;
}

function InitRepositoryForm({ onCancel, onInitialized }: InitRepositoryFormProps) {
  const { t } = useTranslation();
  const [directory, setDirectory] = useState('');
  const [initialBranch, setInitialBranch] = useState('main');
  const [isPending, setIsPending] = useState(false);
  const [error, setError] = useState<{ message: string; details: string | null } | null>(null);
  const [showDetails, setShowDetails] = useState(false);

  const pickDirectory = async () => {
    try {
      const selected = await openDialog({
        directory: true,
        multiple: false,
        title: t('init.browseTitle'),
      });
      if (typeof selected === 'string') {
        setDirectory(selected);
        setError(null);
      }
    } catch {
      setError({ message: t('init.failed'), details: null });
    }
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmedDir = directory.trim();
    if (!trimmedDir) {
      return;
    }
    setIsPending(true);
    setError(null);
    setShowDetails(false);
    try {
      const trimmedBranch = initialBranch.trim();
      const repo = await initRepository({
        path: rawPathFromString(trimmedDir),
        initialBranch: trimmedBranch.length > 0 ? trimmedBranch : null,
      });
      onInitialized(repo);
    } catch (err) {
      const key = commandErrorMessageKey(err);
      const message = key ? t(key) : t('init.failed');
      const details =
        err instanceof BackendCommandError
          ? err.details
            ? Object.values(err.details).join('\n')
            : err.message
          : null;
      setError({ message, details });
    } finally {
      setIsPending(false);
    }
  };

  return (
    <form className="flex flex-col gap-4 text-sm" onSubmit={(event) => void handleSubmit(event)}>
      <div className="flex flex-col gap-1.5">
        <label htmlFor="init-repo-directory" className="text-xs font-medium text-muted-foreground">
          {t('init.directoryLabel')}
        </label>
        <div className="flex gap-2">
          <Input
            id="init-repo-directory"
            value={directory}
            onChange={(event) => setDirectory(event.target.value)}
            placeholder={t('init.directoryPlaceholder')}
            className="flex-1 font-mono text-xs"
            disabled={isPending}
            autoFocus
          />
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={isPending}
            onClick={() => void pickDirectory()}
          >
            <FolderOpen aria-hidden className="size-4" />
            {t('init.browseButton')}
          </Button>
        </div>
      </div>

      <label className="flex flex-col gap-1.5">
        <span className="text-xs font-medium text-muted-foreground">
          {t('init.initialBranchLabel')}
        </span>
        <Input
          value={initialBranch}
          onChange={(event) => setInitialBranch(event.target.value)}
          placeholder="main"
          className="font-mono text-xs"
          disabled={isPending}
        />
      </label>

      {error ? (
        <div
          role="alert"
          className="rounded-md border border-danger/40 bg-diff-deletion-bg px-3 py-2 text-xs text-diff-deletion-foreground"
        >
          <div className="flex items-center justify-between gap-2">
            <span>{error.message}</span>
            {error.details ? (
              <button
                type="button"
                className="shrink-0 underline underline-offset-2"
                onClick={() => setShowDetails((value) => !value)}
              >
                {showDetails ? t('sync.hideDetails') : t('sync.showDetails')}
              </button>
            ) : null}
          </div>
          {showDetails && error.details ? (
            <pre className="mt-2 max-h-24 overflow-auto font-mono text-[11px] whitespace-pre-wrap">
              {error.details}
            </pre>
          ) : null}
        </div>
      ) : null}

      <div className="flex justify-end gap-2 pt-1">
        <Button type="button" variant="outline" size="sm" disabled={isPending} onClick={onCancel}>
          {t('dialog.cancel')}
        </Button>
        <Button type="submit" size="sm" disabled={isPending || directory.trim().length === 0}>
          {isPending ? t('init.submitting') : t('init.submit')}
        </Button>
      </div>
    </form>
  );
}
