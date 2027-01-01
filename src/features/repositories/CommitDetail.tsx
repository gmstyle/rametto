import { useMutation, useQueryClient } from '@tanstack/react-query';
import { save as saveFileDialog } from '@tauri-apps/plugin-dialog';
import {
  Check,
  Copy,
  GitCommitHorizontal,
  MoreHorizontal,
  ShieldAlert,
  ShieldCheck,
  ShieldQuestion,
  ShieldX,
  Undo2,
} from 'lucide-react';
import { lazy, Suspense, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { CommandErrorAlert } from '@/components/CommandErrorAlert';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { ActionMenu, RowContextMenu, type MenuEntry } from '@/components/ui/menu';
import { Popover } from '@/components/ui/popover';
import { Select } from '@/components/ui/select';
import { SplitHandle } from '@/components/ui/split-handle';
import type {
  FileDiffDto_Serialize,
  InspectorLayoutDto,
  RemoteWebInfoDto,
  ResetModeDto,
} from '@/lib/bindings';
import {
  commandErrorMessageKey,
  contextualCommandErrorKey,
  extractCommandErrorDetails,
} from '@/lib/errors';
import { cn } from '@/lib/utils';

import {
  exportPatch,
  loadFullFileDiff,
  openExternalUrl,
  openInEditor,
  restoreFileFromRevision,
  revealInFileManager,
} from './api';
import {
  fileStats,
  groupFilesByDirectory,
  statusLetter,
  statusLetterClass,
} from './diff-file-utils';
import type { FileInspectorTarget } from './FileInspectorDialog';
import { rawPathFromString } from './paths';
import { useCommitDiff, useCommitSignature } from './queries';
import type { HistoryOperationsController } from './use-history-operations';
import { invalidateRepositoryScopesFor } from './use-repo-changed-events';
import { buildWebUrl } from './web-links';

const DiffViewer = lazy(() => import('./DiffViewer'));

interface CommitDetailProps {
  /** Repository identifier. */
  repoId: string;
  /** Commit to inspect. */
  oid: string;
  /** Repository root path used when copying full file paths. */
  repoRootDisplay?: string;
  /** Inspector docking position controlling whether files sit beside or above the diff. */
  inspectorLayout?: InspectorLayoutDto;
  /** Selects another commit, for example a parent. */
  onSelectCommit: (oid: string) => void;
  /** Optional history controller enabling cherry-pick, revert, and reset actions. */
  history?: HistoryOperationsController;
  /** Optional callback to open file history or blame for a file. */
  onInspectFile?: (target: FileInspectorTarget) => void;
  /** Optional callback to start interactive rebase from this commit. */
  onInteractiveRebase?: (oid: string) => void;
  /** Whether the inspected commit is currently HEAD. */
  isHeadCommit?: boolean;
  /** Primary hosted remote web link metadata, when detected. */
  webRemote?: RemoteWebInfoDto | null;
}

function authorInitials(name: string): string {
  return (
    name
      .trim()
      .split(/\s+/)
      .map((part) => part[0] ?? '')
      .join('')
      .slice(0, 2)
      .toUpperCase() || '?'
  );
}

/** Editorial commit inspector with Flat/Tree changed-file list, +/- stats and DiffViewer. */
export function CommitDetail({
  repoId,
  oid,
  repoRootDisplay,
  inspectorLayout = 'bottom',
  onSelectCommit,
  history,
  onInspectFile,
  onInteractiveRebase,
  isHeadCommit = false,
  webRemote = null,
}: CommitDetailProps) {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const query = useCommitDiff(repoId, oid);
  const signatureQuery = useCommitSignature(repoId, oid);
  const signature = signatureQuery.data;
  const [fileSelection, setFileSelection] = useState<{ oid: string; key: string } | null>(null);
  const [fullDiffs, setFullDiffs] = useState<Map<string, FileDiffDto_Serialize>>(() => new Map());
  const [filesMode, setFilesMode] = useState<'flat' | 'tree'>('tree');
  const [bodyExpanded, setBodyExpanded] = useState(false);
  const [copiedOid, setCopiedOid] = useState<string | null>(null);
  const [actionDialog, setActionDialog] = useState<'cherryPick' | 'revert' | 'reset' | null>(null);
  const [restoreTarget, setRestoreTarget] = useState<FileDiffDto_Serialize | null>(null);
  const [noticeText, setNoticeText] = useState<string | null>(null);
  const [actionError, setActionError] = useState<{
    message: string;
    details: string | null;
  } | null>(null);
  const [noCommit, setNoCommit] = useState(false);
  const [mainline, setMainline] = useState(1);
  const [resetMode, setResetMode] = useState<ResetModeDto>('mixed');
  const [filesHeight, setFilesHeight] = useState(192);
  const stacked = inspectorLayout === 'right';

  const restoreMutation = useMutation({
    mutationFn: (target: FileDiffDto_Serialize) =>
      restoreFileFromRevision(repoId, oid, target.path),
    onSuccess: (_data, target) => {
      setRestoreTarget(null);
      setActionError(null);
      setNoticeText(t('detail.fileRestored', { path: target.path.display, oid: oid.slice(0, 7) }));
      invalidateRepositoryScopesFor(queryClient, repoId, ['status']);
    },
    onError: (error) => {
      setNoticeText(null);
      setActionError({
        message: t(contextualCommandErrorKey(error, 'detail.restoreFileError')),
        details: extractCommandErrorDetails(error),
      });
    },
  });

  const exportPatchMutation = useMutation({
    mutationFn: (destination: string) =>
      exportPatch(repoId, {
        source: { kind: 'commit', oid },
        destination: rawPathFromString(destination),
      }),
    onSuccess: () => {
      setActionError(null);
      setNoticeText(t('patch.exported'));
    },
    onError: (error) => {
      setNoticeText(null);
      setActionError({
        message: t(contextualCommandErrorKey(error, 'patch.exportError')),
        details: extractCommandErrorDetails(error),
      });
    },
  });

  const fullDiffMutation = useMutation({
    mutationFn: (args: { commitOid: string; target: FileDiffDto_Serialize }) =>
      loadFullFileDiff(repoId, 'commit', args.commitOid, args.target.path),
    onSuccess: (loaded, variables) => {
      const cacheKey = `${variables.commitOid}:${loaded.path.bytesBase64}`;
      setFullDiffs((current) => {
        const next = new Map(current);
        next.set(cacheKey, loaded);
        return next;
      });
    },
  });

  const errorKey = commandErrorMessageKey(query.error);
  const files = useMemo(() => query.data?.files ?? [], [query.data]);
  const selectedKey = fileSelection?.oid === oid ? fileSelection.key : null;
  const rawSelectedFile: FileDiffDto_Serialize | undefined =
    files.find((file) => file.path.bytesBase64 === selectedKey) ?? files[0];
  const selectedFile = rawSelectedFile
    ? (fullDiffs.get(`${oid}:${rawSelectedFile.path.bytesBase64}`) ?? rawSelectedFile)
    : undefined;
  const fullDiffErrorKey = commandErrorMessageKey(fullDiffMutation.error);
  const fullDiffError = fullDiffMutation.isError
    ? t(fullDiffErrorKey ?? 'diff.loadFullError')
    : null;
  const dateFormatter = useMemo(
    () =>
      new Intl.DateTimeFormat(i18n.language, {
        dateStyle: 'medium',
        timeStyle: 'short',
      }),
    [i18n.language],
  );

  const treeGroups = useMemo(() => groupFilesByDirectory(files), [files]);

  if (query.isPending) {
    return (
      <p role="status" className="p-4 text-sm text-muted-foreground">
        {t('detail.loading')}
      </p>
    );
  }

  if (query.isError) {
    return (
      <p role="alert" className="p-4 text-sm text-danger">
        {t(errorKey ?? 'detail.error')}
      </p>
    );
  }

  const diff = query.data;
  if (!diff) {
    return null;
  }
  const { commit } = diff;
  const messageLines = commit.message.split('\n');
  const hasBody = messageLines.slice(1).join('\n').trim().length > 0;
  const shaCopied = copiedOid === commit.oid;

  const moreMenuItems: MenuEntry[] = [
    ...(history
      ? [
          {
            kind: 'item' as const,
            key: 'revert',
            label: t('history.revert'),
            onSelect: () => {
              setNoCommit(false);
              setMainline(1);
              history.clearError();
              setActionDialog('revert');
            },
          },
          ...(onInteractiveRebase && !isHeadCommit
            ? [
                {
                  kind: 'item' as const,
                  key: 'interactive-rebase',
                  label: t('history.interactiveRebase'),
                  onSelect: () => onInteractiveRebase(commit.oid),
                },
              ]
            : []),
          {
            kind: 'item' as const,
            key: 'reset',
            label: t('history.resetHere'),
            onSelect: () => {
              setResetMode('mixed');
              history.clearError();
              setActionDialog('reset');
            },
          },
          { kind: 'separator' as const, key: 'sep' },
          {
            kind: 'item' as const,
            key: 'copy',
            label: t('workspace.copySha'),
            onSelect: () => {
              void navigator.clipboard?.writeText(commit.oid);
              setCopiedOid(commit.oid);
              window.setTimeout(() => setCopiedOid(null), 1500);
            },
          },
          {
            kind: 'item' as const,
            key: 'export-patch',
            label: t('patch.exportCommit'),
            onSelect: () => {
              void saveFileDialog({
                defaultPath: `${commit.shortOid}.patch`,
                filters: [{ name: 'Patch', extensions: ['patch', 'diff'] }],
              })
                .then((destination) => {
                  if (destination) {
                    exportPatchMutation.mutate(destination);
                  }
                })
                .catch(() => undefined);
            },
          },
        ]
      : [
          {
            kind: 'item' as const,
            key: 'export-patch',
            label: t('patch.exportCommit'),
            onSelect: () => {
              void saveFileDialog({
                defaultPath: `${commit.shortOid}.patch`,
                filters: [{ name: 'Patch', extensions: ['patch', 'diff'] }],
              })
                .then((destination) => {
                  if (destination) {
                    exportPatchMutation.mutate(destination);
                  }
                })
                .catch(() => undefined);
            },
          },
        ]),
    ...(webRemote
      ? [
          ...(history ? [{ kind: 'separator' as const, key: 'sep-web' }] : []),
          {
            kind: 'item' as const,
            key: 'open-web',
            label: t('webLinks.openOnProvider', { provider: webRemote.providerLabel }),
            onSelect: () => {
              void openExternalUrl(
                buildWebUrl(webRemote, { kind: 'commit', oid: commit.oid }),
              ).catch(() => undefined);
            },
          },
          {
            kind: 'item' as const,
            key: 'copy-web',
            label: t('webLinks.copyLink', { provider: webRemote.providerLabel }),
            onSelect: () => {
              void navigator.clipboard?.writeText(
                buildWebUrl(webRemote, { kind: 'commit', oid: commit.oid }),
              );
            },
          },
        ]
      : []),
  ];

  const renderFileButton = (file: FileDiffDto_Serialize, label: string, indented: boolean) => {
    const selected = selectedFile?.path.bytesBase64 === file.path.bytesBase64;
    const { added, deleted } = fileStats(file);
    const total = Math.max(1, added + deleted);
    const addPct = Math.round((added / total) * 100);
    const fullPath = repoRootDisplay
      ? `${repoRootDisplay.replace(/\/+$/, '')}/${file.path.display}`
      : file.path.display;
    const fileMenu: MenuEntry[] = [
      {
        kind: 'item',
        key: 'open-editor',
        label: t('external.openFile'),
        onSelect: () => {
          void openInEditor(repoId, file.path).catch(() => undefined);
        },
      },
      {
        kind: 'item',
        key: 'reveal',
        label: t('external.revealInFileManager'),
        onSelect: () => {
          void revealInFileManager(repoId, file.path).catch(() => undefined);
        },
      },
      ...(onInspectFile
        ? [
            { kind: 'separator' as const, key: 'sep-inspect' },
            {
              kind: 'item' as const,
              key: 'file-history',
              label: t('fileInspector.historyMenu'),
              onSelect: () => onInspectFile({ path: file.path, revision: oid, tab: 'history' }),
            },
            {
              kind: 'item' as const,
              key: 'file-blame',
              label: t('fileInspector.blameMenu'),
              onSelect: () => onInspectFile({ path: file.path, revision: oid, tab: 'blame' }),
            },
          ]
        : []),
      ...(file.status !== 'deleted'
        ? [
            { kind: 'separator' as const, key: 'sep-restore' },
            {
              kind: 'item' as const,
              key: 'restore-file',
              label: t('detail.restoreFileAtCommit', { oid: commit.shortOid }),
              onSelect: () => {
                restoreMutation.reset();
                setActionError(null);
                setRestoreTarget(file);
              },
            },
          ]
        : []),
      { kind: 'separator', key: 'sep' },
      {
        kind: 'item',
        key: 'copy-rel',
        label: t('changes.copyRelativePath'),
        onSelect: () => {
          void navigator.clipboard?.writeText(file.path.display);
        },
      },
      {
        kind: 'item',
        key: 'copy-full',
        label: t('changes.copyFullPath'),
        onSelect: () => {
          void navigator.clipboard?.writeText(fullPath);
        },
      },
      ...(webRemote && file.status !== 'deleted'
        ? [
            { kind: 'separator' as const, key: 'sep-web' },
            {
              kind: 'item' as const,
              key: 'open-file-web',
              label: t('webLinks.openOnProvider', { provider: webRemote.providerLabel }),
              onSelect: () => {
                void openExternalUrl(
                  buildWebUrl(webRemote, {
                    kind: 'file',
                    revision: oid,
                    path: file.path.display,
                  }),
                ).catch(() => undefined);
              },
            },
            {
              kind: 'item' as const,
              key: 'copy-file-web',
              label: t('webLinks.copyLink', { provider: webRemote.providerLabel }),
              onSelect: () => {
                void navigator.clipboard?.writeText(
                  buildWebUrl(webRemote, {
                    kind: 'file',
                    revision: oid,
                    path: file.path.display,
                  }),
                );
              },
            },
          ]
        : []),
    ];
    return (
      <RowContextMenu key={file.path.bytesBase64} items={fileMenu}>
        <button
          type="button"
          aria-pressed={selected}
          title={file.path.display}
          onClick={() => setFileSelection({ oid, key: file.path.bytesBase64 })}
          className={cn(
            'flex w-full items-center justify-between gap-2 border-b border-border/50 py-1.5 pr-2 text-left text-xs transition-colors hover:bg-surface-muted focus-visible:bg-accent',
            indented ? 'pl-5' : 'pl-2.5',
            selected && 'bg-accent text-accent-foreground',
          )}
        >
          <span className="flex min-w-0 items-center gap-1.5">
            <span
              aria-label={t(`fileStatus.${file.status}`)}
              className={cn('w-3 shrink-0 font-mono font-bold', statusLetterClass(file.status))}
            >
              {statusLetter(file.status)}
            </span>
            <span className="min-w-0 truncate font-mono">{label}</span>
          </span>
          {added > 0 || deleted > 0 ? (
            <span className="flex shrink-0 items-center gap-1.5 tabular-nums">
              {added > 0 ? <span className="font-mono text-success">+{added}</span> : null}
              {deleted > 0 ? <span className="font-mono text-danger">-{deleted}</span> : null}
              <span
                aria-hidden
                className="hidden h-1 w-6 overflow-hidden rounded-full bg-surface-muted xl:inline-flex"
              >
                <span className="bg-success" style={{ width: `${String(addPct)}%` }} />
                <span className="bg-danger" style={{ width: `${String(100 - addPct)}%` }} />
              </span>
            </span>
          ) : null}
        </button>
      </RowContextMenu>
    );
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <header className="shrink-0 border-b border-border bg-background px-3 py-2">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-baseline gap-2">
              <h2 className="text-sm leading-snug font-semibold">{commit.summary}</h2>
              {hasBody ? (
                <button
                  type="button"
                  onClick={() => setBodyExpanded((open) => !open)}
                  className="text-xs font-medium text-primary hover:underline"
                >
                  {bodyExpanded ? t('workspace.hideBody') : t('workspace.showBody')}
                </button>
              ) : null}
            </div>
            {hasBody && bodyExpanded ? (
              <pre className="mt-1.5 max-h-28 overflow-auto rounded-md border border-border bg-surface p-2 font-sans text-xs break-words whitespace-pre-wrap text-foreground select-text">
                {commit.message}
              </pre>
            ) : null}
            <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <span className="inline-flex items-center gap-1.5 text-foreground">
                <span
                  aria-hidden
                  className="inline-flex size-5 shrink-0 items-center justify-center rounded-full border border-border-strong bg-accent text-[0.6875rem] font-semibold text-accent-foreground"
                >
                  {authorInitials(commit.authorName)}
                </span>
                <span className="font-medium">{commit.authorName}</span>
                <span className="hidden text-muted-foreground sm:inline">
                  &lt;{commit.authorEmail}&gt;
                </span>
              </span>
              <time dateTime={new Date(commit.committedAt * 1000).toISOString()}>
                · {dateFormatter.format(new Date(commit.committedAt * 1000))}
              </time>
              <button
                type="button"
                aria-label={t('workspace.copySha')}
                title={commit.oid}
                onClick={() => {
                  void navigator.clipboard?.writeText(commit.oid);
                  setCopiedOid(commit.oid);
                  window.setTimeout(() => setCopiedOid(null), 1500);
                }}
                className="inline-flex items-center gap-1 rounded border border-border bg-surface px-1.5 py-0.5 font-mono text-xs text-primary transition-colors hover:bg-accent"
              >
                {shaCopied ? (
                  <Check aria-hidden className="size-3" />
                ) : (
                  <Copy aria-hidden className="size-3" />
                )}
                <span>{commit.shortOid}</span>
              </button>
              {signature && signature.status !== 'unsigned' ? (
                <Popover
                  trigger={
                    <button
                      type="button"
                      className={cn(
                        'inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[11px] font-medium transition-colors',
                        signature.status === 'good' &&
                          'border-success/40 bg-diff-addition-bg text-diff-addition-foreground',
                        (signature.status === 'goodUnknownValidity' ||
                          signature.status === 'goodExpired' ||
                          signature.status === 'goodExpiredKey') &&
                          'border-warning/40 bg-diff-notice-bg text-warning',
                        (signature.status === 'bad' || signature.status === 'goodRevokedKey') &&
                          'border-danger/40 bg-diff-deletion-bg text-diff-deletion-foreground',
                        signature.status === 'cannotVerify' &&
                          'border-border bg-surface text-muted-foreground',
                      )}
                    >
                      {signature.status === 'good' ? (
                        <ShieldCheck aria-hidden className="size-3" />
                      ) : signature.status === 'bad' || signature.status === 'goodRevokedKey' ? (
                        <ShieldX aria-hidden className="size-3" />
                      ) : signature.status === 'cannotVerify' ? (
                        <ShieldQuestion aria-hidden className="size-3" />
                      ) : (
                        <ShieldAlert aria-hidden className="size-3" />
                      )}
                      <span>{t(`signing.status.${signature.status}`)}</span>
                    </button>
                  }
                >
                  <div className="flex w-72 flex-col gap-2 text-xs">
                    <div className="flex items-center justify-between gap-2 border-b border-border pb-1.5">
                      <span className="font-semibold text-foreground">
                        {t(`signing.status.${signature.status}`)}
                      </span>
                      {signature.format ? (
                        <span className="rounded border border-border bg-surface-muted px-1.5 py-0.5 font-mono text-[10px]">
                          {signature.format === 'ssh'
                            ? 'SSH'
                            : signature.format === 'x509'
                              ? 'X.509'
                              : 'GPG'}
                        </span>
                      ) : null}
                    </div>
                    {signature.signer ? (
                      <div className="flex flex-col gap-0.5">
                        <span className="text-[11px] text-muted-foreground">
                          {t('signing.signer')}
                        </span>
                        <span className="break-all text-foreground">{signature.signer}</span>
                      </div>
                    ) : null}
                    {signature.key ? (
                      <div className="flex flex-col gap-0.5">
                        <span className="text-[11px] text-muted-foreground">
                          {t('signing.key')}
                        </span>
                        <code className="font-mono text-[11px] break-all text-foreground">
                          {signature.key}
                        </code>
                      </div>
                    ) : null}
                    {signature.fingerprint && signature.fingerprint !== signature.key ? (
                      <div className="flex flex-col gap-0.5">
                        <span className="text-[11px] text-muted-foreground">
                          {t('signing.fingerprint')}
                        </span>
                        <code className="font-mono text-[11px] break-all text-foreground">
                          {signature.fingerprint}
                        </code>
                      </div>
                    ) : null}
                    {signature.status === 'cannotVerify' && signature.format === 'ssh' ? (
                      <p className="text-[11px] text-muted-foreground">
                        {t('signing.cannotVerifySshHint')}
                      </p>
                    ) : null}
                  </div>
                </Popover>
              ) : null}
              <span className="inline-flex flex-wrap items-center gap-1">
                <span>{t('detail.parents')}:</span>
                {commit.parentOids.length === 0 ? (
                  <span>{t('detail.noParents')}</span>
                ) : (
                  commit.parentOids.map((parentOid) => (
                    <button
                      key={parentOid}
                      type="button"
                      aria-label={t('detail.parentButton', { oid: parentOid.slice(0, 7) })}
                      onClick={() => onSelectCommit(parentOid)}
                      className="rounded border border-border bg-surface px-1.5 py-0.5 font-mono text-xs text-primary transition-colors hover:bg-accent"
                    >
                      {parentOid.slice(0, 7)}
                    </button>
                  ))
                )}
              </span>
            </div>
          </div>

          {history || moreMenuItems.length > 0 ? (
            <div className="flex shrink-0 items-center gap-1">
              {history ? (
                <>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-7 px-2 text-xs"
                    disabled={history.busy}
                    onClick={() => {
                      setNoCommit(false);
                      setMainline(1);
                      history.clearError();
                      setActionDialog('cherryPick');
                    }}
                  >
                    <GitCommitHorizontal aria-hidden className="size-3.5" />
                    {t('history.cherryPick')}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="hidden h-7 px-2 text-xs sm:inline-flex"
                    disabled={history.busy}
                    onClick={() => {
                      setNoCommit(false);
                      setMainline(1);
                      history.clearError();
                      setActionDialog('revert');
                    }}
                  >
                    <Undo2 aria-hidden className="size-3.5" />
                    {t('history.revert')}
                  </Button>
                </>
              ) : null}
              {moreMenuItems.length > 0 ? (
                <ActionMenu
                  trigger={
                    <Button
                      type="button"
                      variant="outline"
                      size="icon"
                      className="size-7"
                      aria-label={t('workspace.moreActions')}
                      title={t('workspace.moreActions')}
                    >
                      <MoreHorizontal aria-hidden className="size-3.5" />
                    </Button>
                  }
                  items={moreMenuItems}
                />
              ) : null}
            </div>
          ) : null}
        </div>
      </header>

      {files.length === 0 ? (
        <p className="p-4 text-sm text-muted-foreground">{t('detail.filesEmpty')}</p>
      ) : (
        <div
          className={cn('flex min-h-0 flex-1 overflow-hidden', stacked ? 'flex-col' : 'flex-row')}
        >
          <div
            style={stacked ? { height: filesHeight } : undefined}
            className={cn(
              'flex shrink-0 flex-col overflow-hidden bg-surface',
              stacked ? 'border-b border-border' : 'w-60 border-r border-border',
            )}
          >
            <div className="flex h-7 shrink-0 items-center justify-between border-b border-border bg-background px-2.5 text-xs text-muted-foreground">
              <span className="font-semibold">
                {t('workspace.filesCount', { count: files.length })}
              </span>
              <div
                className="inline-flex h-5 items-center overflow-hidden rounded border border-border bg-surface"
                role="group"
              >
                <button
                  type="button"
                  aria-pressed={filesMode === 'flat'}
                  onClick={() => setFilesMode('flat')}
                  className={cn(
                    'h-full border-r border-border px-1.5 text-[0.6875rem] transition-colors',
                    filesMode === 'flat'
                      ? 'bg-accent font-medium text-accent-foreground'
                      : 'hover:bg-surface-muted',
                  )}
                >
                  {t('workspace.filesFlat')}
                </button>
                <button
                  type="button"
                  aria-pressed={filesMode === 'tree'}
                  onClick={() => setFilesMode('tree')}
                  className={cn(
                    'h-full px-1.5 text-[0.6875rem] transition-colors',
                    filesMode === 'tree'
                      ? 'bg-accent font-medium text-accent-foreground'
                      : 'hover:bg-surface-muted',
                  )}
                >
                  {t('workspace.filesTree')}
                </button>
              </div>
            </div>
            <div className="r-scroll min-h-0 flex-1 overflow-auto">
              {filesMode === 'flat'
                ? files.map((file) => renderFileButton(file, file.path.display, false))
                : treeGroups.map(([dir, entries]) => (
                    <div key={dir}>
                      {dir !== '.' ? (
                        <div className="truncate bg-surface-muted/60 px-2.5 py-1 font-mono text-[0.6875rem] font-medium text-muted-foreground">
                          {dir}/
                        </div>
                      ) : null}
                      {entries.map((entry) =>
                        renderFileButton(entry.file, entry.label, dir !== '.'),
                      )}
                    </div>
                  ))}
            </div>
          </div>

          {stacked ? (
            <SplitHandle
              orientation="horizontal"
              label={t('workspace.resizeFiles')}
              onDelta={(delta) =>
                setFilesHeight((height) => Math.max(96, Math.min(420, height + delta)))
              }
            />
          ) : null}

          <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden p-2">
            {selectedFile ? (
              <Suspense
                fallback={
                  <p role="status" className="text-sm text-muted-foreground">
                    {t('diff.loading')}
                  </p>
                }
              >
                <DiffViewer
                  file={selectedFile}
                  onLoadFullDiff={() =>
                    fullDiffMutation.mutate({ commitOid: oid, target: selectedFile })
                  }
                  loadingFullDiff={fullDiffMutation.isPending}
                  fullDiffError={fullDiffError}
                  onOpenFileHistory={
                    onInspectFile
                      ? () =>
                          onInspectFile({
                            path: selectedFile.path,
                            revision: oid,
                            tab: 'history',
                          })
                      : undefined
                  }
                  onOpenFileBlame={
                    onInspectFile
                      ? () =>
                          onInspectFile({
                            path: selectedFile.path,
                            revision: oid,
                            tab: 'blame',
                          })
                      : undefined
                  }
                />
              </Suspense>
            ) : null}
          </div>
        </div>
      )}

      {history ? (
        <>
          <Dialog
            open={actionDialog === 'cherryPick' || actionDialog === 'revert'}
            onOpenChange={(open) => {
              if (!open && !history.busy) {
                setActionDialog(null);
              }
            }}
            title={
              actionDialog === 'revert' ? t('history.revertTitle') : t('history.cherryPickTitle')
            }
            description={
              actionDialog === 'revert'
                ? t('history.revertDescription', { oid: commit.shortOid })
                : t('history.cherryPickDescription', { oid: commit.shortOid })
            }
            footer={
              <>
                <Button
                  type="button"
                  variant="outline"
                  disabled={history.busy}
                  onClick={() => setActionDialog(null)}
                >
                  {t('dialog.cancel')}
                </Button>
                <Button
                  type="button"
                  disabled={history.busy}
                  onClick={() => {
                    const req = {
                      commitOid: commit.oid,
                      noCommit,
                      mainline: commit.parentOids.length > 1 ? mainline : null,
                    };
                    const promise =
                      actionDialog === 'revert'
                        ? history.runRevert(req)
                        : history.runCherryPick(req);
                    void promise
                      .then(() => setActionDialog(null))
                      .catch(() => {
                        /* error displayed via history.errorKey */
                      });
                  }}
                >
                  {history.busy
                    ? t('dialog.working')
                    : actionDialog === 'revert'
                      ? t('history.revertConfirm')
                      : t('history.cherryPickConfirm')}
                </Button>
              </>
            }
          >
            <div className="flex flex-col gap-3 text-sm">
              <label className="inline-flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={noCommit}
                  onChange={(event) => setNoCommit(event.target.checked)}
                />
                {t('history.noCommit')}
              </label>
              {commit.parentOids.length > 1 ? (
                <label className="flex flex-col gap-1">
                  <span>{t('history.mainlineLabel')}</span>
                  <Select
                    value={String(mainline)}
                    onChange={(event) => setMainline(Number(event.target.value))}
                  >
                    {commit.parentOids.map((parentOid, idx) => (
                      <option key={parentOid} value={idx + 1}>
                        {t('history.mainlineOption', {
                          index: idx + 1,
                          oid: parentOid.slice(0, 7),
                        })}
                      </option>
                    ))}
                  </Select>
                </label>
              ) : null}
              {history.errorKey ? (
                <p role="alert" className="text-xs text-danger">
                  {t(history.errorKey)}
                </p>
              ) : null}
            </div>
          </Dialog>

          <Dialog
            open={actionDialog === 'reset'}
            onOpenChange={(open) => {
              if (!open && !history.busy) {
                setActionDialog(null);
              }
            }}
            title={t('history.resetTitle')}
            description={t('history.resetDescription', { oid: commit.shortOid })}
            footer={
              <>
                <Button
                  type="button"
                  variant="outline"
                  disabled={history.busy}
                  onClick={() => setActionDialog(null)}
                >
                  {t('dialog.cancel')}
                </Button>
                <Button
                  type="button"
                  variant={resetMode === 'hard' ? 'danger' : 'default'}
                  disabled={history.busy}
                  onClick={() => {
                    void history
                      .runReset({ target: commit.oid, mode: resetMode })
                      .then(() => setActionDialog(null))
                      .catch(() => {
                        /* error displayed via history.errorKey */
                      });
                  }}
                >
                  {history.busy ? t('dialog.working') : t('history.resetConfirm')}
                </Button>
              </>
            }
          >
            <div className="flex flex-col gap-3 text-sm">
              <label className="flex flex-col gap-1">
                <span>{t('history.resetModeLabel')}</span>
                <Select
                  value={resetMode}
                  onChange={(event) => setResetMode(event.target.value as ResetModeDto)}
                >
                  <option value="soft">{t('history.resetSoft')}</option>
                  <option value="mixed">{t('history.resetMixed')}</option>
                  <option value="hard">{t('history.resetHard')}</option>
                </Select>
              </label>
              {resetMode === 'hard' ? (
                <p
                  role="alert"
                  className="rounded-md bg-diff-deletion-bg px-2.5 py-1.5 text-xs text-diff-deletion-foreground"
                >
                  {t('history.resetHardWarning')}
                </p>
              ) : null}
              {history.errorKey ? (
                <p role="alert" className="text-xs text-danger">
                  {t(history.errorKey)}
                </p>
              ) : null}
            </div>
          </Dialog>
        </>
      ) : null}
      <ConfirmDialog
        open={restoreTarget !== null}
        title={t('detail.restoreFileTitle')}
        description={t('detail.restoreFileDescription', {
          path: restoreTarget?.path.display ?? '',
          oid: commit.shortOid,
        })}
        confirmLabel={t('detail.restoreFileConfirm')}
        pending={restoreMutation.isPending}
        error={
          restoreMutation.isError ? (
            <span>
              {t(commandErrorMessageKey(restoreMutation.error) ?? 'detail.restoreFileError')}
            </span>
          ) : undefined
        }
        onCancel={() => {
          if (!restoreMutation.isPending) {
            setRestoreTarget(null);
            restoreMutation.reset();
          }
        }}
        onConfirm={() => {
          if (restoreTarget) {
            restoreMutation.mutate(restoreTarget);
          }
        }}
      />
      {actionError !== null ? (
        <div className="shrink-0 border-t border-border bg-background px-3 py-1.5">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0 flex-1">
              <CommandErrorAlert message={actionError.message} details={actionError.details} />
            </div>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-6 shrink-0 px-2 text-xs"
              onClick={() => setActionError(null)}
            >
              {t('history.dismiss')}
            </Button>
          </div>
        </div>
      ) : noticeText ? (
        <div
          role="status"
          className="flex shrink-0 items-center justify-between gap-2 border-t border-border bg-surface-muted px-3 py-1 text-xs text-foreground"
        >
          <span className="truncate">{noticeText}</span>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-5 px-1.5 text-[0.6875rem]"
            onClick={() => setNoticeText(null)}
          >
            {t('history.dismiss')}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
