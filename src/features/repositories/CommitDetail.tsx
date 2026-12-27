import { useMutation } from '@tanstack/react-query';
import { lazy, Suspense, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Badge } from '@/components/ui/badge';
import type { FileChangeKindDto, FileDiffDto_Serialize } from '@/lib/bindings';
import { commandErrorMessageKey } from '@/lib/errors';
import { cn } from '@/lib/utils';

import { loadFullFileDiff } from './api';
import { useCommitDiff } from './queries';

const DiffViewer = lazy(() => import('./DiffViewer'));

interface CommitDetailProps {
  /** Repository identifier. */
  repoId: string;
  /** Commit to inspect. */
  oid: string;
  /** Selects another commit, for example a parent. */
  onSelectCommit: (oid: string) => void;
}

const statusLabelKeys = {
  added: 'fileStatus.added',
  modified: 'fileStatus.modified',
  deleted: 'fileStatus.deleted',
  renamed: 'fileStatus.renamed',
  copied: 'fileStatus.copied',
  typeChange: 'fileStatus.typeChange',
  other: 'fileStatus.other',
} as const satisfies Record<FileChangeKindDto, string>;

function statusClass(status: FileChangeKindDto): string {
  switch (status) {
    case 'added':
      return 'bg-diff-addition-bg text-diff-addition-foreground';
    case 'deleted':
      return 'bg-diff-deletion-bg text-diff-deletion-foreground';
    case 'modified':
    case 'renamed':
    case 'copied':
      return 'bg-diff-notice-bg text-diff-notice-foreground';
    default:
      return 'bg-surface-muted text-muted-foreground';
  }
}

/** Commit metadata, changed files and selected file diff. */
export function CommitDetail({ repoId, oid, onSelectCommit }: CommitDetailProps) {
  const { t, i18n } = useTranslation();
  const query = useCommitDiff(repoId, oid);
  const [fileSelection, setFileSelection] = useState<{ oid: string; key: string } | null>(null);
  const [fullDiffs, setFullDiffs] = useState<Map<string, FileDiffDto_Serialize>>(() => new Map());
  const fullDiffMutation = useMutation({
    mutationFn: (target: FileDiffDto_Serialize) =>
      loadFullFileDiff(repoId, 'commit', oid, target.path),
    onSuccess: (loaded) => {
      const cacheKey = `${oid}:${loaded.path.bytesBase64}`;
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
  const dateFormatter = new Intl.DateTimeFormat(i18n.language, {
    dateStyle: 'medium',
    timeStyle: 'long',
  });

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

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-auto p-[var(--panel-padding)]">
      <header className="flex flex-col gap-2">
        <p className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
          {t('detail.commitTitle')}
        </p>
        <h2 className="text-base leading-snug font-semibold">{commit.summary}</h2>
        <pre className="rounded-md bg-surface-muted p-3 font-sans text-sm break-words whitespace-pre-wrap">
          {commit.message}
        </pre>
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
          <dt className="text-muted-foreground">{t('detail.author')}</dt>
          <dd className="min-w-0 break-words">
            {commit.authorName}{' '}
            <span className="text-muted-foreground">&lt;{commit.authorEmail}&gt;</span>
          </dd>
          <dt className="text-muted-foreground">{t('detail.authoredAt')}</dt>
          <dd>
            <time dateTime={new Date(commit.authoredAt * 1000).toISOString()}>
              {dateFormatter.format(new Date(commit.authoredAt * 1000))}
            </time>
          </dd>
          <dt className="text-muted-foreground">{t('detail.committedAt')}</dt>
          <dd>
            <time dateTime={new Date(commit.committedAt * 1000).toISOString()}>
              {dateFormatter.format(new Date(commit.committedAt * 1000))}
            </time>
          </dd>
          <dt className="text-muted-foreground">{t('detail.oid')}</dt>
          <dd className="flex flex-wrap items-center gap-2">
            <code className="font-mono break-all">{commit.oid}</code>
          </dd>
          <dt className="text-muted-foreground">{t('detail.parents')}</dt>
          <dd>
            {commit.parentOids.length === 0 ? (
              <span className="text-muted-foreground">{t('detail.noParents')}</span>
            ) : (
              <span className="flex flex-wrap gap-1.5">
                {commit.parentOids.map((parentOid) => (
                  <button
                    key={parentOid}
                    type="button"
                    aria-label={t('detail.parentButton', { oid: parentOid.slice(0, 7) })}
                    onClick={() => onSelectCommit(parentOid)}
                    className="rounded-md border border-border bg-surface px-1.5 py-0.5 font-mono text-xs text-primary transition-colors hover:bg-accent"
                  >
                    {parentOid.slice(0, 7)}
                  </button>
                ))}
              </span>
            )}
          </dd>
        </dl>
      </header>

      {files.length === 0 ? (
        <p className="rounded-md border border-border bg-surface-muted px-3 py-2 text-sm text-muted-foreground">
          {t('detail.filesEmpty')}
        </p>
      ) : (
        <div className="flex min-h-0 flex-col gap-3">
          <h3 className="text-sm font-semibold">{t('detail.files')}</h3>
          <ul className="max-h-52 overflow-auto rounded-md border border-border">
            {files.map((file) => {
              const selected = selectedFile?.path.bytesBase64 === file.path.bytesBase64;
              return (
                <li key={file.path.bytesBase64} className="border-b border-border last:border-b-0">
                  <button
                    type="button"
                    aria-pressed={selected}
                    onClick={() => setFileSelection({ oid, key: file.path.bytesBase64 })}
                    className={cn(
                      'flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-xs transition-colors hover:bg-accent focus-visible:bg-accent',
                      selected && 'bg-accent',
                    )}
                  >
                    <Badge className={statusClass(file.status)}>
                      {t(statusLabelKeys[file.status])}
                    </Badge>
                    <span className="min-w-0 truncate font-mono">{file.path.display}</span>
                    {file.oldPath && file.oldPath.display !== file.path.display ? (
                      <span className="min-w-0 truncate font-mono text-muted-foreground">
                        ← {file.oldPath.display}
                      </span>
                    ) : null}
                  </button>
                </li>
              );
            })}
          </ul>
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
                onLoadFullDiff={() => fullDiffMutation.mutate(selectedFile)}
                loadingFullDiff={fullDiffMutation.isPending}
                fullDiffError={fullDiffError}
              />
            </Suspense>
          ) : null}
        </div>
      )}
    </div>
  );
}
