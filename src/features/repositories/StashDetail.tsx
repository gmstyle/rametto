import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ArchiveRestore, Trash2 } from 'lucide-react';
import { lazy, Suspense, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { ConfirmDialog } from '@/components/ConfirmDialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { RowContextMenu, type MenuEntry } from '@/components/ui/menu';
import { SplitHandle } from '@/components/ui/split-handle';
import type { FileChangeKindDto, FileDiffDto_Serialize, InspectorLayoutDto } from '@/lib/bindings';
import { commandErrorMessageKey } from '@/lib/errors';
import { cn } from '@/lib/utils';

import {
  loadFullFileDiff,
  openInEditor,
  revealInFileManager,
  stashApply,
  stashDrop,
  stashPop,
} from './api';
import type { FileInspectorTarget } from './FileInspectorDialog';
import { useStashDiff } from './queries';
import { invalidateRepositoryScopesFor } from './use-repo-changed-events';

const DiffViewer = lazy(() => import('./DiffViewer'));

interface StashDetailProps {
  /** Repository identifier. */
  repoId: string;
  /** Selected stash metadata. */
  stash: { index: number; oid: string; message: string };
  /** Repository root path used when copying full file paths. */
  repoRootDisplay?: string;
  /** Inspector docking position controlling whether files sit beside or above the diff. */
  inspectorLayout?: InspectorLayoutDto;
  /** Switches to Local Changes (used on conflict recovery). */
  onSelectChanges?: () => void;
  /** Called after the stash is removed via pop or drop. */
  onStashMutated?: () => void;
  /** Optional callback to open file history or blame for a file. */
  onInspectFile?: (target: FileInspectorTarget) => void;
}

function statusLetter(status: FileChangeKindDto): string {
  switch (status) {
    case 'added':
      return 'A';
    case 'deleted':
      return 'D';
    case 'renamed':
      return 'R';
    case 'copied':
      return 'C';
    case 'typeChange':
      return 'T';
    case 'modified':
      return 'M';
    default:
      return '?';
  }
}

function statusLetterClass(status: FileChangeKindDto): string {
  switch (status) {
    case 'added':
      return 'text-diff-addition-foreground';
    case 'deleted':
      return 'text-diff-deletion-foreground';
    case 'modified':
    case 'renamed':
    case 'copied':
      return 'text-warning';
    default:
      return 'text-muted-foreground';
  }
}

function fileStats(file: FileDiffDto_Serialize): { added: number; deleted: number } {
  let added = 0;
  let deleted = 0;
  for (const hunk of file.hunks) {
    for (const line of hunk.lines) {
      if (line.kind === 'addition') {
        added += 1;
      } else if (line.kind === 'deletion') {
        deleted += 1;
      }
    }
  }
  return { added, deleted };
}

type StashActionKind = 'apply' | 'pop' | 'drop';

/** Read-only diff preview for a stash entry with direct Apply, Pop, and Drop actions. */
export function StashDetail({
  repoId,
  stash,
  repoRootDisplay,
  inspectorLayout = 'bottom',
  onSelectChanges,
  onStashMutated,
  onInspectFile,
}: StashDetailProps) {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const query = useStashDiff(repoId, stash.index);
  const [fileSelection, setFileSelection] = useState<{ key: string; stashOid: string } | null>(
    null,
  );
  const [filesMode, setFilesMode] = useState<'flat' | 'tree'>('tree');
  const [dropConfirmOpen, setDropConfirmOpen] = useState(false);
  const [noticeText, setNoticeText] = useState<string | null>(null);
  const [fullDiffs, setFullDiffs] = useState<Map<string, FileDiffDto_Serialize>>(() => new Map());
  const [filesHeight, setFilesHeight] = useState(192);
  const stacked = inspectorLayout === 'right';

  const actionMutation = useMutation({
    mutationFn: (kind: StashActionKind) => {
      if (kind === 'apply') {
        return stashApply(repoId, stash.index);
      }
      if (kind === 'pop') {
        return stashPop(repoId, stash.index);
      }
      return stashDrop(repoId, stash.index);
    },
    onSuccess: (_data, kind) => {
      setDropConfirmOpen(false);
      if (kind === 'apply') {
        setNoticeText(t('stashes.applied'));
        invalidateRepositoryScopesFor(queryClient, repoId, ['status']);
      } else if (kind === 'pop') {
        setNoticeText(t('stashes.popped'));
        invalidateRepositoryScopesFor(queryClient, repoId, ['status', 'head', 'refs', 'stash']);
        onStashMutated?.();
      } else {
        setNoticeText(t('stashes.dropped'));
        invalidateRepositoryScopesFor(queryClient, repoId, ['stash']);
        onStashMutated?.();
      }
    },
    onSettled: (_data, error, kind) => {
      if (error && (kind === 'apply' || kind === 'pop')) {
        setNoticeText(null);
        invalidateRepositoryScopesFor(queryClient, repoId, ['status', 'stash']);
      }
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

  const dateFormatter = useMemo(
    () =>
      new Intl.DateTimeFormat(i18n.language, {
        dateStyle: 'medium',
        timeStyle: 'short',
      }),
    [i18n.language],
  );

  const files = useMemo(() => query.data?.files ?? [], [query.data]);
  const selectedKey = fileSelection?.stashOid === stash.oid ? fileSelection.key : null;
  const rawSelectedFile: FileDiffDto_Serialize | undefined =
    files.find((file) => file.path.bytesBase64 === selectedKey) ?? files[0];
  const selectedFile =
    rawSelectedFile && query.data
      ? (fullDiffs.get(`${query.data.commit.oid}:${rawSelectedFile.path.bytesBase64}`) ??
        rawSelectedFile)
      : undefined;

  const treeGroups = useMemo(() => {
    const groups = new Map<string, { file: FileDiffDto_Serialize; label: string }[]>();
    for (const file of files) {
      const slash = file.path.display.lastIndexOf('/');
      const dir = slash > 0 ? file.path.display.slice(0, slash) : '.';
      const label = slash > 0 ? file.path.display.slice(slash + 1) : file.path.display;
      const list = groups.get(dir);
      if (list) {
        list.push({ file, label });
      } else {
        groups.set(dir, [{ file, label }]);
      }
    }
    return [...groups.entries()];
  }, [files]);

  const errorKey = commandErrorMessageKey(query.error);
  const actionErrorKey = commandErrorMessageKey(actionMutation.error);
  const actionErrorIsConflict = actionErrorKey === 'errors.unresolvedConflicts';
  const fullDiffErrorKey = commandErrorMessageKey(fullDiffMutation.error);
  const title = stash.message || t('stashes.unnamed', { index: stash.index });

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
              onSelect: () =>
                onInspectFile({ path: file.path, revision: stash.oid, tab: 'history' }),
            },
            {
              kind: 'item' as const,
              key: 'file-blame',
              label: t('fileInspector.blameMenu'),
              onSelect: () => onInspectFile({ path: file.path, revision: stash.oid, tab: 'blame' }),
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
    ];
    return (
      <RowContextMenu key={file.path.bytesBase64} items={fileMenu}>
        <button
          type="button"
          aria-pressed={selected}
          title={file.path.display}
          onClick={() => setFileSelection({ stashOid: stash.oid, key: file.path.bytesBase64 })}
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
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant="outline" className="font-mono">
                {`stash@{${String(stash.index)}}`}
              </Badge>
              <h2 className="truncate text-sm font-semibold">{title}</h2>
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <code className="rounded border border-border bg-surface px-1.5 py-0.5 font-mono">
                {stash.oid.slice(0, 7)}
              </code>
              {query.data ? (
                <time dateTime={new Date(query.data.commit.committedAt * 1000).toISOString()}>
                  {dateFormatter.format(new Date(query.data.commit.committedAt * 1000))}
                </time>
              ) : null}
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 px-2 text-xs"
              disabled={actionMutation.isPending}
              onClick={() => {
                setNoticeText(null);
                actionMutation.reset();
                actionMutation.mutate('apply');
              }}
            >
              <ArchiveRestore aria-hidden className="size-3.5" />
              {t('stashes.apply')}
            </Button>
            <Button
              type="button"
              variant="default"
              size="sm"
              className="h-7 px-2 text-xs"
              disabled={actionMutation.isPending}
              onClick={() => {
                setNoticeText(null);
                actionMutation.reset();
                actionMutation.mutate('pop');
              }}
            >
              {t('stashes.pop')}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 px-2 text-xs text-danger"
              disabled={actionMutation.isPending}
              onClick={() => {
                actionMutation.reset();
                setDropConfirmOpen(true);
              }}
            >
              <Trash2 aria-hidden className="size-3.5" />
              {t('stashes.drop')}
            </Button>
          </div>
        </div>

        {actionMutation.isError && !dropConfirmOpen ? (
          <div
            role="alert"
            className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-md bg-diff-deletion-bg px-2.5 py-1.5 text-xs text-diff-deletion-foreground"
          >
            <span>{t(actionErrorKey ?? 'stashes.error')}</span>
            <div className="flex items-center gap-1.5">
              {actionErrorIsConflict && onSelectChanges ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-6 px-2 text-xs"
                  onClick={() => {
                    actionMutation.reset();
                    onSelectChanges();
                  }}
                >
                  {t('history.viewConflicts')}
                </Button>
              ) : null}
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-6 px-2 text-xs"
                onClick={() => actionMutation.reset()}
              >
                {t('history.dismiss')}
              </Button>
            </div>
          </div>
        ) : noticeText ? (
          <div
            role="status"
            className="mt-2 flex items-center justify-between gap-2 rounded-md bg-surface-muted px-2.5 py-1 text-xs text-foreground"
          >
            <span>{noticeText}</span>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-5 px-1.5 text-xs"
              onClick={() => setNoticeText(null)}
            >
              {t('history.dismiss')}
            </Button>
          </div>
        ) : null}
      </header>

      {query.isPending ? (
        <p role="status" className="p-4 text-sm text-muted-foreground">
          {t('stashes.inspectLoading')}
        </p>
      ) : query.isError ? (
        <p role="alert" className="p-4 text-sm text-danger">
          {t(errorKey ?? 'stashes.inspectError')}
        </p>
      ) : files.length === 0 ? (
        <p className="p-4 text-sm text-muted-foreground">{t('stashes.filesEmpty')}</p>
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
            {selectedFile && query.data ? (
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
                    fullDiffMutation.mutate({
                      commitOid: query.data.commit.oid,
                      target: selectedFile,
                    })
                  }
                  loadingFullDiff={fullDiffMutation.isPending}
                  fullDiffError={
                    fullDiffMutation.isError ? t(fullDiffErrorKey ?? 'diff.loadFullError') : null
                  }
                  onOpenFileHistory={
                    onInspectFile
                      ? () =>
                          onInspectFile({
                            path: selectedFile.path,
                            revision: stash.oid,
                            tab: 'history',
                          })
                      : undefined
                  }
                  onOpenFileBlame={
                    onInspectFile
                      ? () =>
                          onInspectFile({
                            path: selectedFile.path,
                            revision: stash.oid,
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

      <ConfirmDialog
        open={dropConfirmOpen}
        title={t('stashes.dropTitle')}
        description={t('stashes.dropDescription', { index: stash.index })}
        confirmLabel={t('stashes.dropConfirm')}
        destructive
        pending={actionMutation.isPending}
        error={
          actionMutation.isError ? <span>{t(actionErrorKey ?? 'stashes.error')}</span> : undefined
        }
        onCancel={() => {
          if (!actionMutation.isPending) {
            setDropConfirmOpen(false);
            actionMutation.reset();
          }
        }}
        onConfirm={() => actionMutation.mutate('drop')}
      />
    </div>
  );
}
