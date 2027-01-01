import { useMutation } from '@tanstack/react-query';
import { ArrowLeftRight, ArrowRight } from 'lucide-react';
import { lazy, Suspense, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { CommandErrorAlert } from '@/components/CommandErrorAlert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import type { FileDiffDto_Serialize } from '@/lib/bindings';
import { commandErrorMessageKey, extractCommandErrorDetails } from '@/lib/errors';
import { cn } from '@/lib/utils';

import { loadFullCompareFileDiff } from './api';
import {
  fileStats,
  groupFilesByDirectory,
  statusLetter,
  statusLetterClass,
} from './diff-file-utils';
import { useCompareRevisions } from './queries';

const DiffViewer = lazy(() => import('./DiffViewer'));

/** Resolved revision pair displayed in `CompareDialog`. */
export interface CompareTarget {
  baseRef: string;
  baseLabel: string;
  headRef: string;
  headLabel: string;
}

interface CompareDialogProps {
  /** Repository identifier. */
  repoId: string;
  /** Revisions to compare, or `null` when closed. */
  target: CompareTarget | null;
  /** Closes the comparison dialog. */
  onClose: () => void;
}

/** Modal dialog displaying the aggregated diff between any two Git revisions. */
export function CompareDialog({ repoId, target, onClose }: CompareDialogProps) {
  const { t } = useTranslation();

  return (
    <Dialog
      open={target !== null}
      onOpenChange={(open) => {
        if (!open) {
          onClose();
        }
      }}
      title={t('compare.title')}
      className="h-[min(48rem,calc(100vh-2rem))] max-h-[calc(100vh-2rem)] w-[min(72rem,calc(100vw-2rem))]"
      bodyClassName="mx-0 flex flex-col overflow-hidden px-0 py-0"
    >
      {target ? (
        <CompareDialogBody
          key={`${target.baseRef}..${target.headRef}`}
          repoId={repoId}
          target={target}
        />
      ) : null}
    </Dialog>
  );
}

function CompareDialogBody({ repoId, target }: { repoId: string; target: CompareTarget }) {
  const { t } = useTranslation();
  const [swapped, setSwapped] = useState(false);
  const [filesMode, setFilesMode] = useState<'flat' | 'tree'>('tree');
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [fullDiffs, setFullDiffs] = useState<Map<string, FileDiffDto_Serialize>>(() => new Map());

  const activeBaseRef = swapped ? target.headRef : target.baseRef;
  const activeBaseLabel = swapped ? target.headLabel : target.baseLabel;
  const activeHeadRef = swapped ? target.baseRef : target.headRef;
  const activeHeadLabel = swapped ? target.baseLabel : target.headLabel;

  const query = useCompareRevisions(repoId, activeBaseRef, activeHeadRef, true);
  const files = useMemo(() => query.data?.files ?? [], [query.data]);

  const totals = useMemo(() => {
    let added = 0;
    let deleted = 0;
    for (const file of files) {
      const stats = fileStats(file);
      added += stats.added;
      deleted += stats.deleted;
    }
    return { added, deleted };
  }, [files]);

  const treeGroups = useMemo(() => groupFilesByDirectory(files), [files]);

  const rawSelectedFile = files.find((file) => file.path.bytesBase64 === selectedKey) ?? files[0];
  const cachePrefix = `${activeBaseRef}..${activeHeadRef}`;
  const selectedFile = rawSelectedFile
    ? (fullDiffs.get(`${cachePrefix}:${rawSelectedFile.path.bytesBase64}`) ?? rawSelectedFile)
    : undefined;

  const fullDiffMutation = useMutation({
    mutationFn: (args: { baseRef: string; headRef: string; file: FileDiffDto_Serialize }) =>
      loadFullCompareFileDiff(repoId, args.baseRef, args.headRef, args.file.path),
    onSuccess: (loaded, variables) => {
      const cacheKey = `${variables.baseRef}..${variables.headRef}:${loaded.path.bytesBase64}`;
      setFullDiffs((current) => {
        const next = new Map(current);
        next.set(cacheKey, loaded);
        return next;
      });
    },
  });

  const fullDiffErrorKey = commandErrorMessageKey(fullDiffMutation.error);
  const fullDiffError = fullDiffMutation.isError
    ? t(fullDiffErrorKey ?? 'diff.loadFullError')
    : null;

  const renderFileButton = (file: FileDiffDto_Serialize, label: string, indented: boolean) => {
    const selected = selectedFile?.path.bytesBase64 === file.path.bytesBase64;
    const { added, deleted } = fileStats(file);
    return (
      <button
        key={file.path.bytesBase64}
        type="button"
        aria-pressed={selected}
        title={file.path.display}
        onClick={() => setSelectedKey(file.path.bytesBase64)}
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
          </span>
        ) : null}
      </button>
    );
  };

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border bg-background px-3 py-2 text-xs">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1.5">
            <Badge variant="outline" className="font-mono">
              {activeBaseLabel}
            </Badge>
            {query.data ? (
              <code
                title={query.data.base.summary}
                className="font-mono text-[11px] text-muted-foreground"
              >
                {query.data.base.shortOid}
              </code>
            ) : null}
          </span>
          <ArrowRight aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="inline-flex items-center gap-1.5">
            <Badge variant="branch" className="font-mono">
              {activeHeadLabel}
            </Badge>
            {query.data ? (
              <code
                title={query.data.head.summary}
                className="font-mono text-[11px] text-muted-foreground"
              >
                {query.data.head.shortOid}
              </code>
            ) : null}
          </span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-6 gap-1 px-2 text-xs"
            onClick={() => {
              setSwapped((current) => !current);
              fullDiffMutation.reset();
            }}
          >
            <ArrowLeftRight aria-hidden className="size-3" />
            <span>{t('compare.swap')}</span>
          </Button>
        </div>

        {query.isSuccess && files.length > 0 ? (
          <div className="flex shrink-0 items-center gap-2 text-xs tabular-nums">
            <span className="text-muted-foreground">
              {t('compare.filesCount', { count: files.length })}
            </span>
            {totals.added > 0 ? (
              <span className="font-mono text-success">+{totals.added}</span>
            ) : null}
            {totals.deleted > 0 ? (
              <span className="font-mono text-danger">-{totals.deleted}</span>
            ) : null}
          </div>
        ) : null}
      </div>

      {query.isPending ? (
        <p role="status" className="p-4 text-sm text-muted-foreground">
          {t('compare.loading')}
        </p>
      ) : query.isError ? (
        <div className="p-4">
          <CommandErrorAlert
            message={t(commandErrorMessageKey(query.error) ?? 'compare.error')}
            details={extractCommandErrorDetails(query.error)}
          />
        </div>
      ) : files.length === 0 ? (
        <p className="p-4 text-sm text-muted-foreground">{t('compare.noDifferences')}</p>
      ) : (
        <div className="flex min-h-0 flex-1 overflow-hidden">
          <div className="flex min-h-0 w-64 shrink-0 flex-col overflow-hidden border-r border-border bg-surface">
            <div className="flex h-8 shrink-0 items-center justify-between gap-2 border-b border-border bg-background px-2.5 text-xs">
              <span className="font-medium text-muted-foreground">
                {t('compare.filesCount', { count: files.length })}
              </span>
              <div
                role="group"
                className="inline-flex h-5 shrink-0 items-center overflow-hidden rounded border border-border bg-surface"
              >
                <button
                  type="button"
                  aria-pressed={filesMode === 'flat'}
                  onClick={() => setFilesMode('flat')}
                  className={cn(
                    'h-full border-r border-border px-1.5 text-[11px] font-medium transition-colors',
                    filesMode === 'flat'
                      ? 'bg-accent text-accent-foreground'
                      : 'text-muted-foreground hover:bg-surface-muted hover:text-foreground',
                  )}
                >
                  {t('workspace.filesFlat')}
                </button>
                <button
                  type="button"
                  aria-pressed={filesMode === 'tree'}
                  onClick={() => setFilesMode('tree')}
                  className={cn(
                    'h-full px-1.5 text-[11px] font-medium transition-colors',
                    filesMode === 'tree'
                      ? 'bg-accent text-accent-foreground'
                      : 'text-muted-foreground hover:bg-surface-muted hover:text-foreground',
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
                        <div className="border-b border-border/50 bg-surface-muted/40 px-2.5 py-1 font-mono text-[11px] text-muted-foreground">
                          {dir}/
                        </div>
                      ) : null}
                      {entries.map(({ file, label }) => renderFileButton(file, label, dir !== '.'))}
                    </div>
                  ))}
            </div>
          </div>

          <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-surface">
            {selectedFile ? (
              <Suspense
                fallback={
                  <p role="status" className="p-4 text-sm text-muted-foreground">
                    {t('diff.loading')}
                  </p>
                }
              >
                <DiffViewer
                  file={selectedFile}
                  onLoadFullDiff={() =>
                    fullDiffMutation.mutate({
                      baseRef: activeBaseRef,
                      headRef: activeHeadRef,
                      file: selectedFile,
                    })
                  }
                  loadingFullDiff={fullDiffMutation.isPending}
                  fullDiffError={fullDiffError}
                />
              </Suspense>
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
}
