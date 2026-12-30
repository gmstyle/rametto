import { open as openDialog } from '@tauri-apps/plugin-dialog';
import { ChevronDown, ChevronRight, FolderOpen } from 'lucide-react';
import { useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import type { RepositoryDto, SyncProgressDto_Serialize } from '@/lib/bindings';
import { BackendCommandError, commandErrorMessageKey } from '@/lib/errors';

import { cancelJob, cloneRepository } from './api';
import { deriveRepoNameFromUrl, joinRepositoryPath } from './clone-utils';
import { rawPathFromString } from './paths';

interface CloneRepositoryDialogProps {
  /** Whether the dialog is open. */
  open: boolean;
  /** Called when the dialog requests to open or close. */
  onOpenChange: (open: boolean) => void;
  /** Called with the cloned and opened repository identity. */
  onCloned: (repository: RepositoryDto) => void;
}

/** Modal dialog to clone a Git repository with live progress and cancellation. */
export function CloneRepositoryDialog({
  open,
  onOpenChange,
  onCloned,
}: CloneRepositoryDialogProps) {
  const { t } = useTranslation();
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={t('clone.title')}
      description={t('clone.description')}
      className="w-[min(32rem,calc(100vw-2rem))]"
    >
      {open ? (
        <CloneRepositoryForm
          onClose={() => onOpenChange(false)}
          onCloned={(repo) => {
            onOpenChange(false);
            onCloned(repo);
          }}
        />
      ) : null}
    </Dialog>
  );
}

interface CloneRepositoryFormProps {
  onClose: () => void;
  onCloned: (repository: RepositoryDto) => void;
}

function CloneRepositoryForm({ onClose, onCloned }: CloneRepositoryFormProps) {
  const { t } = useTranslation();
  const [url, setUrl] = useState('');
  const [parentDir, setParentDir] = useState('');
  const [folderName, setFolderName] = useState('');
  const [folderEdited, setFolderEdited] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [branch, setBranch] = useState('');
  const [shallow, setShallow] = useState(false);
  const [isPending, setIsPending] = useState(false);
  const [progress, setProgress] = useState<SyncProgressDto_Serialize | null>(null);
  const [error, setError] = useState<{ message: string; details: string | null } | null>(null);
  const [showDetails, setShowDetails] = useState(false);
  const activeJobIdRef = useRef<string | null>(null);

  const destinationPreview = joinRepositoryPath(parentDir, folderName);
  const canSubmit =
    !isPending &&
    url.trim().length > 0 &&
    parentDir.trim().length > 0 &&
    folderName.trim().length > 0;

  const handleUrlChange = (nextUrl: string) => {
    setUrl(nextUrl);
    if (!folderEdited) {
      setFolderName(deriveRepoNameFromUrl(nextUrl));
    }
  };

  const pickParentDir = async () => {
    try {
      const selected = await openDialog({
        directory: true,
        multiple: false,
        title: t('clone.browseTitle'),
      });
      if (typeof selected === 'string') {
        setParentDir(selected);
        setError(null);
      }
    } catch {
      setError({ message: t('clone.failed'), details: null });
    }
  };

  const handleCancel = () => {
    if (isPending && activeJobIdRef.current) {
      void cancelJob(activeJobIdRef.current).catch(() => undefined);
    } else if (!isPending) {
      onClose();
    }
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canSubmit) {
      return;
    }
    setIsPending(true);
    setError(null);
    setShowDetails(false);
    setProgress(null);
    activeJobIdRef.current = null;
    try {
      const trimmedBranch = branch.trim();
      const repo = await cloneRepository(
        {
          url: url.trim(),
          destination: rawPathFromString(destinationPreview),
          branch: trimmedBranch.length > 0 ? trimmedBranch : null,
          depth: shallow ? 1 : null,
        },
        (next) => {
          activeJobIdRef.current = next.jobId;
          setProgress(next);
        },
      );
      onCloned(repo);
    } catch (err) {
      const key = commandErrorMessageKey(err);
      const message = key ? t(key) : t('clone.failed');
      const details =
        err instanceof BackendCommandError
          ? err.details
            ? Object.values(err.details).join('\n')
            : err.message
          : null;
      setError({ message, details });
    } finally {
      activeJobIdRef.current = null;
      setIsPending(false);
    }
  };

  const phaseLabel = progress ? t(`sync.phases.${progress.phase}`) : t('clone.cloning');

  return (
    <form className="flex flex-col gap-4 text-sm" onSubmit={(event) => void handleSubmit(event)}>
      <label className="flex flex-col gap-1.5">
        <span className="text-xs font-medium text-muted-foreground">{t('clone.urlLabel')}</span>
        <Input
          value={url}
          onChange={(event) => handleUrlChange(event.target.value)}
          placeholder="https://github.com/owner/repository.git"
          className="font-mono text-xs"
          disabled={isPending}
          autoFocus
        />
      </label>

      <div className="flex flex-col gap-1.5">
        <label htmlFor="clone-parent-dir" className="text-xs font-medium text-muted-foreground">
          {t('clone.destinationLabel')}
        </label>
        <div className="flex gap-2">
          <Input
            id="clone-parent-dir"
            value={parentDir}
            onChange={(event) => setParentDir(event.target.value)}
            placeholder={t('clone.destinationPlaceholder')}
            className="flex-1 font-mono text-xs"
            disabled={isPending}
          />
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={isPending}
            onClick={() => void pickParentDir()}
          >
            <FolderOpen aria-hidden className="size-4" />
            {t('clone.browseButton')}
          </Button>
        </div>
      </div>

      <div className="flex flex-col gap-1.5">
        <label htmlFor="clone-folder-name" className="text-xs font-medium text-muted-foreground">
          {t('clone.folderNameLabel')}
        </label>
        <Input
          id="clone-folder-name"
          value={folderName}
          onChange={(event) => {
            setFolderEdited(true);
            setFolderName(event.target.value);
          }}
          placeholder={t('clone.folderNamePlaceholder')}
          className="font-mono text-xs"
          disabled={isPending}
        />
        {destinationPreview.length > 0 && parentDir.trim().length > 0 ? (
          <p className="truncate font-mono text-[11px] text-muted-foreground">
            {t('clone.destinationPreview', { path: destinationPreview })}
          </p>
        ) : null}
      </div>

      <div className="border-t border-border pt-2">
        <button
          type="button"
          className="flex items-center gap-1 text-xs font-medium text-muted-foreground hover:text-foreground"
          aria-expanded={advancedOpen}
          onClick={() => setAdvancedOpen((value) => !value)}
        >
          {advancedOpen ? (
            <ChevronDown aria-hidden className="size-3.5" />
          ) : (
            <ChevronRight aria-hidden className="size-3.5" />
          )}
          <span>{t('clone.advancedOptions')}</span>
        </button>

        {advancedOpen ? (
          <div className="mt-3 flex flex-col gap-3">
            <label className="flex flex-col gap-1.5">
              <span className="text-xs font-medium text-muted-foreground">
                {t('clone.branchLabel')}
              </span>
              <Input
                value={branch}
                onChange={(event) => setBranch(event.target.value)}
                placeholder={t('clone.branchPlaceholder')}
                className="font-mono text-xs"
                disabled={isPending}
              />
            </label>

            <label className="flex items-center gap-2 text-xs">
              <input
                type="checkbox"
                checked={shallow}
                disabled={isPending}
                onChange={(event) => setShallow(event.target.checked)}
                className="size-3.5 accent-primary"
              />
              <span>{t('clone.shallowLabel')}</span>
            </label>
          </div>
        ) : null}
      </div>

      {isPending ? (
        <div role="status" className="flex flex-col gap-1.5 rounded-md bg-surface-muted p-3">
          <div className="flex items-center justify-between text-xs">
            <span className="font-medium">{phaseLabel}</span>
            {progress?.percent !== null && progress?.percent !== undefined ? (
              <span className="font-mono text-muted-foreground">{progress.percent}%</span>
            ) : null}
          </div>
          <div className="h-1.5 overflow-hidden rounded-full bg-border">
            <div
              className="h-full bg-primary transition-all"
              style={{
                width:
                  progress?.percent !== null && progress?.percent !== undefined
                    ? `${Math.min(100, Math.max(0, progress.percent))}%`
                    : '35%',
              }}
            />
          </div>
        </div>
      ) : null}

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
        <Button type="button" variant="outline" size="sm" onClick={handleCancel}>
          {isPending ? t('sync.cancel') : t('dialog.cancel')}
        </Button>
        <Button type="submit" size="sm" disabled={!canSubmit}>
          {isPending ? t('clone.cloning') : t('clone.submit')}
        </Button>
      </div>
    </form>
  );
}
