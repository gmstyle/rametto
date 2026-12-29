import { ArrowDownToLine, ArrowUpFromLine, MoreHorizontal, RefreshCw, X } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Select } from '@/components/ui/select';
import type { PullStrategyDto, RepositoryStateDto_Serialize, SyncPhaseDto } from '@/lib/bindings';
import { BackendCommandError, commandErrorMessageKey } from '@/lib/errors';

import { useRepositoryRemotes } from './queries';
import type { SyncOperationsController } from './use-sync-operations';

interface SyncToolbarProps {
  /** Repository identifier. */
  repoId: string;
  /** Current repository state including tracking info. */
  state: RepositoryStateDto_Serialize | undefined;
  /** Workspace sync job controller. */
  sync: SyncOperationsController;
  /** Renders only the compact segmented buttons without the feedback strip. */
  inline?: boolean;
  /** Renders only active progress, notice, or error banners. */
  feedbackOnly?: boolean;
}

const phaseLabelKeys = {
  starting: 'sync.phases.starting',
  counting: 'sync.phases.counting',
  compressing: 'sync.phases.compressing',
  receiving: 'sync.phases.receiving',
  resolving: 'sync.phases.resolving',
  writing: 'sync.phases.writing',
  updatingRefs: 'sync.phases.updatingRefs',
  done: 'sync.phases.done',
} as const satisfies Record<SyncPhaseDto, string>;

/** Fetch, Pull and Push actions with options dialogs, progress and cancellation. */
export function SyncToolbar({
  repoId,
  state,
  sync,
  inline = false,
  feedbackOnly = false,
}: SyncToolbarProps) {
  const { t } = useTranslation();
  const remotesQuery = useRepositoryRemotes(repoId);
  const remotes = remotesQuery.data ?? [];
  const [pullOpen, setPullOpen] = useState(false);
  const [pushOpen, setPushOpen] = useState(false);
  const [pullStrategy, setPullStrategy] = useState<PullStrategyDto>('fastForwardOnly');
  const [pullRemote, setPullRemote] = useState('');
  const [pushRemote, setPushRemote] = useState('');
  const [setUpstream, setSetUpstream] = useState(false);
  const [forceWithLease, setForceWithLease] = useState(false);
  const [pushTags, setPushTags] = useState(false);
  const [expandedError, setExpandedError] = useState<unknown>(null);

  const busy = sync.activeJob !== null;
  const tracking = state?.tracking ?? null;
  const errorKey = commandErrorMessageKey(sync.error);
  const diagnosticOutput =
    sync.error instanceof BackendCommandError ? (sync.error.details?.output ?? null) : null;
  const detailsOpen = sync.error !== null && expandedError === sync.error;
  const defaultRemote = tracking?.remote ?? remotes[0]?.name ?? '';
  const isPushOpen = pushOpen || sync.pushDialogRequested;
  const effectivePushRemote = pushRemote || defaultRemote;
  const effectiveSetUpstream = sync.pushDialogRequested ? true : setUpstream;

  const closePushDialog = () => {
    setPushOpen(false);
    if (sync.pushDialogRequested) {
      sync.consumePushDialogRequest();
    }
  };

  const handleQuickPush = () => {
    if (!tracking) {
      setPushRemote(defaultRemote);
      setSetUpstream(true);
      setForceWithLease(false);
      setPushOpen(true);
      return;
    }
    void sync.runPush({
      remote: null,
      branch: null,
      setUpstream: false,
      forceWithLease: false,
      tags: false,
    });
  };

  const hasFeedback = Boolean(sync.activeJob || sync.notice || sync.error);
  if (feedbackOnly && !hasFeedback) {
    return null;
  }

  return (
    <div className={inline ? 'flex items-center' : 'flex flex-col gap-1.5'}>
      {!feedbackOnly ? (
        <div
          className="inline-flex h-7 items-center overflow-hidden rounded-md border border-border bg-surface"
          role="group"
          aria-label={t('sync.title')}
        >
          <button
            type="button"
            disabled={busy || remotes.length === 0}
            onClick={() => void sync.runFetch({ remote: null, prune: false, tags: false })}
            className="inline-flex h-full items-center gap-1 border-r border-border px-2 text-xs font-medium text-foreground transition-colors hover:bg-surface-muted disabled:pointer-events-none disabled:opacity-45"
          >
            <RefreshCw
              aria-hidden
              className={
                busy && sync.activeJob?.kind === 'fetch' ? 'size-3 animate-spin' : 'size-3'
              }
            />
            <span>{t('sync.fetch')}</span>
          </button>
          <button
            type="button"
            disabled={busy || remotes.length === 0}
            onClick={() => {
              setPullRemote(tracking?.remote ?? '');
              setPullOpen(true);
            }}
            className="inline-flex h-full items-center gap-1 border-r border-border px-2 text-xs font-medium text-foreground transition-colors hover:bg-surface-muted disabled:pointer-events-none disabled:opacity-45"
          >
            <ArrowDownToLine aria-hidden className="size-3" />
            <span>{t('sync.pull')}</span>
            {tracking && tracking.behind > 0 ? (
              <span className="font-mono font-semibold text-warning tabular-nums">
                {tracking.behind}
              </span>
            ) : null}
          </button>
          <button
            type="button"
            disabled={busy || remotes.length === 0}
            onClick={handleQuickPush}
            className="inline-flex h-full items-center gap-1 border-r border-border px-2 text-xs font-medium text-foreground transition-colors hover:bg-surface-muted disabled:pointer-events-none disabled:opacity-45"
          >
            <ArrowUpFromLine aria-hidden className="size-3" />
            <span>{t('sync.push')}</span>
            {tracking && tracking.ahead > 0 ? (
              <span className="font-mono font-semibold text-success tabular-nums">
                {tracking.ahead}
              </span>
            ) : null}
          </button>
          <button
            type="button"
            aria-label={t('sync.pushOptions')}
            title={t('sync.pushOptions')}
            disabled={busy || remotes.length === 0}
            onClick={() => {
              setPushRemote(defaultRemote);
              setSetUpstream(!tracking);
              setForceWithLease(false);
              setPushTags(false);
              setPushOpen(true);
            }}
            className="inline-flex h-full items-center px-1.5 text-muted-foreground transition-colors hover:bg-surface-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-45"
          >
            <MoreHorizontal aria-hidden className="size-3.5" />
          </button>
        </div>
      ) : null}

      {!inline && sync.activeJob ? (
        <div
          role="status"
          aria-live="polite"
          className="flex flex-wrap items-center gap-2 border-t border-border bg-surface-muted px-3 py-1 text-xs"
        >
          <span className="font-medium">
            {t(phaseLabelKeys[sync.activeJob.progress?.phase ?? 'starting'])}
          </span>
          {sync.activeJob.progress?.percent !== null &&
          sync.activeJob.progress?.percent !== undefined ? (
            <span className="text-muted-foreground tabular-nums">
              {sync.activeJob.progress.percent}%
            </span>
          ) : null}
          {sync.activeJob.progress?.current !== null &&
          sync.activeJob.progress?.current !== undefined &&
          sync.activeJob.progress?.total !== null &&
          sync.activeJob.progress?.total !== undefined ? (
            <span className="text-muted-foreground tabular-nums">
              ({sync.activeJob.progress.current}/{sync.activeJob.progress.total})
            </span>
          ) : null}
          <div className="ml-auto flex items-center gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-6 px-2 text-[0.6875rem]"
              disabled={!sync.activeJob.progress?.jobId || sync.activeJob.cancelling}
              onClick={() => void sync.cancelActiveJob()}
            >
              {sync.activeJob.cancelling ? t('sync.cancelling') : t('sync.cancel')}
            </Button>
          </div>
        </div>
      ) : null}

      {!inline && sync.notice ? (
        <div
          role="status"
          className="flex items-center justify-between gap-2 border-t border-border bg-accent px-3 py-1 text-xs text-accent-foreground"
        >
          <span>
            {t(`sync.${sync.notice.kind}Complete`, {
              count: sync.notice.summary.updatedRefs,
            })}
          </span>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-5"
            aria-label={t('sync.dismiss')}
            onClick={sync.clearFeedback}
          >
            <X aria-hidden className="size-3" />
          </Button>
        </div>
      ) : null}

      {!inline && sync.error ? (
        <div
          role="alert"
          className="flex flex-col gap-1 border-t border-danger/30 bg-diff-deletion-bg px-3 py-1 text-xs text-diff-deletion-foreground"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="min-w-0 truncate">{t(errorKey ?? 'sync.error')}</span>
            <div className="flex shrink-0 items-center gap-1">
              {diagnosticOutput ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-5 px-1.5 text-[0.6875rem]"
                  aria-expanded={detailsOpen}
                  onClick={() =>
                    setExpandedError((current: unknown) =>
                      current === sync.error ? null : sync.error,
                    )
                  }
                >
                  {detailsOpen ? t('sync.hideDetails') : t('sync.showDetails')}
                </Button>
              ) : null}
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="size-5"
                aria-label={t('sync.dismiss')}
                onClick={sync.clearFeedback}
              >
                <X aria-hidden className="size-3" />
              </Button>
            </div>
          </div>
          {diagnosticOutput && detailsOpen ? (
            <pre
              aria-label={t('sync.outputLabel')}
              className="max-h-24 overflow-auto rounded-sm border border-border bg-surface p-2 font-mono text-[0.6875rem] break-words whitespace-pre-wrap text-foreground"
            >
              {diagnosticOutput}
            </pre>
          ) : null}
        </div>
      ) : null}

      <Dialog
        open={pullOpen}
        onOpenChange={setPullOpen}
        title={t('sync.pullDialogTitle')}
        description={t('sync.pullDialogDescription')}
        footer={
          <>
            <Button type="button" variant="outline" onClick={() => setPullOpen(false)}>
              {t('dialog.cancel')}
            </Button>
            <Button
              type="button"
              disabled={busy}
              onClick={() => {
                setPullOpen(false);
                void sync.runPull({
                  remote: pullRemote || null,
                  branch: null,
                  strategy: pullStrategy,
                });
              }}
            >
              {t('sync.pull')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <label className="flex flex-col gap-1.5 text-sm">
            <span>{t('sync.remoteLabel')}</span>
            <Select
              aria-label={t('sync.remoteLabel')}
              value={pullRemote}
              onChange={(event) => setPullRemote(event.target.value)}
            >
              <option value="">{t('sync.defaultUpstream')}</option>
              {remotes.map((remote) => (
                <option key={remote.name} value={remote.name}>
                  {remote.name}
                </option>
              ))}
            </Select>
          </label>
          <label className="flex flex-col gap-1.5 text-sm">
            <span>{t('sync.pullStrategyLabel')}</span>
            <Select
              aria-label={t('sync.pullStrategyLabel')}
              value={pullStrategy}
              onChange={(event) => setPullStrategy(event.target.value as PullStrategyDto)}
            >
              <option value="fastForwardOnly">{t('sync.strategyFastForwardOnly')}</option>
              <option value="merge">{t('sync.strategyMerge')}</option>
              <option value="rebase">{t('sync.strategyRebase')}</option>
            </Select>
          </label>
        </div>
      </Dialog>

      <Dialog
        open={isPushOpen}
        onOpenChange={(open) => {
          if (!open) {
            closePushDialog();
          } else {
            setPushOpen(true);
          }
        }}
        title={t('sync.pushDialogTitle')}
        description={t('sync.pushDialogDescription')}
        footer={
          <>
            <Button type="button" variant="outline" onClick={closePushDialog}>
              {t('dialog.cancel')}
            </Button>
            <Button
              type="button"
              variant={forceWithLease ? 'danger' : 'default'}
              disabled={busy}
              onClick={() => {
                closePushDialog();
                void sync.runPush({
                  remote: effectivePushRemote || null,
                  branch: null,
                  setUpstream: effectiveSetUpstream,
                  forceWithLease,
                  tags: pushTags,
                });
              }}
            >
              {t('sync.push')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <label className="flex flex-col gap-1.5 text-sm">
            <span>{t('sync.remoteLabel')}</span>
            <Select
              aria-label={t('sync.remoteLabel')}
              value={effectivePushRemote}
              onChange={(event) => setPushRemote(event.target.value)}
            >
              {tracking ? <option value="">{t('sync.defaultUpstream')}</option> : null}
              {remotes.map((remote) => (
                <option key={remote.name} value={remote.name}>
                  {remote.name}
                </option>
              ))}
            </Select>
          </label>
          <label className="inline-flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={effectiveSetUpstream}
              onChange={(event) => {
                if (sync.pushDialogRequested) {
                  sync.consumePushDialogRequest();
                  setPushOpen(true);
                }
                setSetUpstream(event.target.checked);
              }}
            />
            {t('sync.setUpstream')}
          </label>
          <label className="inline-flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={pushTags}
              onChange={(event) => setPushTags(event.target.checked)}
            />
            {t('sync.pushTags')}
          </label>
          <label className="inline-flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={forceWithLease}
              onChange={(event) => setForceWithLease(event.target.checked)}
            />
            {t('sync.forceWithLease')}
          </label>
          {forceWithLease ? (
            <p
              role="note"
              className="rounded-md bg-diff-notice-bg px-2.5 py-1.5 text-xs text-diff-notice-foreground"
            >
              {t('sync.forceWithLeaseWarning')}
            </p>
          ) : null}
        </div>
      </Dialog>
    </div>
  );
}
