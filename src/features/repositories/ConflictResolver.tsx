import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { ConfirmDialog } from '@/components/ConfirmDialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import type {
  ConflictFileDto_Serialize,
  ConflictKindDto,
  ConflictResolutionKindDto,
  RawPathDto,
} from '@/lib/bindings';
import { commandErrorMessageKey } from '@/lib/errors';

import { resolveConflict } from './api';
import { useConflictFile } from './queries';
import { invalidateRepositoryScopesFor } from './use-repo-changed-events';

interface ConflictResolverProps {
  /** Repository identifier. */
  repoId: string;
  /** Raw path of the conflicted file. */
  path: RawPathDto;
}

const conflictKindLabelKeys = {
  bothModified: 'conflicts.kinds.bothModified',
  bothAdded: 'conflicts.kinds.bothAdded',
  deletedByUs: 'conflicts.kinds.deletedByUs',
  deletedByThem: 'conflicts.kinds.deletedByThem',
  bothDeleted: 'conflicts.kinds.bothDeleted',
  addedByUs: 'conflicts.kinds.addedByUs',
  addedByThem: 'conflicts.kinds.addedByThem',
  other: 'conflicts.kinds.other',
} as const satisfies Record<ConflictKindDto, string>;

interface ParsedConflictBlock {
  id: string;
  startLine: number;
  endLine: number;
  oursLines: string[];
  theirsLines: string[];
}

function parseConflictBlocks(text: string): ParsedConflictBlock[] {
  const blocks: ParsedConflictBlock[] = [];
  const rawLines = text.split('\n');
  let state: 'outside' | 'ours' | 'base' | 'theirs' = 'outside';
  let startLine = 0;
  let oursLines: string[] = [];
  let theirsLines: string[] = [];

  for (let i = 0; i < rawLines.length; i += 1) {
    const line = (rawLines[i] ?? '').replace(/\r$/, '');
    if (state === 'outside') {
      if (line.startsWith('<<<<<<<')) {
        state = 'ours';
        startLine = i + 1;
        oursLines = [];
        theirsLines = [];
      }
    } else if (state === 'ours') {
      if (line.startsWith('|||||||')) {
        state = 'base';
      } else if (line.startsWith('=======')) {
        state = 'theirs';
      } else {
        oursLines.push(line);
      }
    } else if (state === 'base') {
      if (line.startsWith('=======')) {
        state = 'theirs';
      }
    } else if (line.startsWith('>>>>>>>')) {
      blocks.push({
        id: `conflict-${String(blocks.length)}-${String(startLine)}`,
        startLine,
        endLine: i + 1,
        oursLines,
        theirsLines,
      });
      state = 'outside';
    } else {
      theirsLines.push(line);
    }
  }
  return blocks;
}

function replaceConflictBlock(
  text: string,
  hunkIndex: number,
  replacementLines: readonly string[],
): string {
  const lines = text.split('\n');
  const newline = text.includes('\r\n') ? '\r\n' : '\n';
  let current = -1;
  let start = -1;
  let end = -1;
  for (let i = 0; i < lines.length; i += 1) {
    const line = (lines[i] ?? '').replace(/\r$/, '');
    if (start === -1 && line.startsWith('<<<<<<<')) {
      current += 1;
      if (current === hunkIndex) {
        start = i;
      }
    } else if (start !== -1 && line.startsWith('>>>>>>>')) {
      end = i;
      break;
    }
  }
  if (start === -1 || end === -1) {
    return text;
  }
  const formatted = replacementLines.map((line) => (newline === '\r\n' ? `${line}\r` : line));
  return [...lines.slice(0, start), ...formatted, ...lines.slice(end + 1)].join('\n');
}

function StagePane({
  label,
  content,
  isBinary,
  truncated,
}: {
  label: string;
  content: string | null | undefined;
  isBinary: boolean;
  truncated: boolean;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex min-w-0 flex-col rounded-md border border-border bg-surface">
      <div className="border-b border-border bg-surface-muted px-2 py-1 text-[0.6875rem] font-semibold text-muted-foreground">
        {label}
      </div>
      {content === null || content === undefined ? (
        <p className="p-2 text-xs text-muted-foreground">
          {isBinary ? t('conflicts.binaryNotice') : t('conflicts.missingStage')}
        </p>
      ) : (
        <pre className="max-h-48 overflow-auto p-2 font-mono text-xs break-words whitespace-pre-wrap">
          {content}
          {truncated ? '\n…' : ''}
        </pre>
      )}
    </div>
  );
}

/** Three-way conflict inspection and resolution editor. */
export function ConflictResolver({ repoId, path }: ConflictResolverProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const query = useConflictFile(repoId, path);
  const [threeWayOpen, setThreeWayOpen] = useState(true);
  const [confirmMarkResolved, setConfirmMarkResolved] = useState(false);
  const [draftState, setDraftState] = useState<{ key: string; value: string } | null>(null);

  const mutation = useMutation({
    mutationFn: (args: { resolution: ConflictResolutionKindDto; content?: string | null }) =>
      resolveConflict(repoId, {
        path,
        resolution: args.resolution,
        content: args.content ?? null,
      }),
    onSuccess: () => {
      setConfirmMarkResolved(false);
      setDraftState(null);
      invalidateRepositoryScopesFor(queryClient, repoId, ['status', 'operations']);
    },
  });

  if (query.isPending) {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        {t('conflicts.loading')}
      </p>
    );
  }

  if (query.isError) {
    const key = commandErrorMessageKey(query.error);
    return (
      <p role="alert" className="text-sm text-danger">
        {t(key ?? 'conflicts.error')}
      </p>
    );
  }

  const file: ConflictFileDto_Serialize | undefined = query.data;
  if (!file) {
    return null;
  }

  const draftKey = `${path.bytesBase64}:${file.workingTree ?? ''}`;
  const effectiveText = draftState?.key === draftKey ? draftState.value : (file.workingTree ?? '');
  const activeHunks = parseConflictBlocks(effectiveText);
  const markerCount = activeHunks.length;
  const canEditInline =
    file.workingTreeExists && !file.workingTreeIsBinary && !file.workingTreeTruncated;
  const mutationErrorKey = commandErrorMessageKey(mutation.error);

  const applyHunkChoice = (
    hunkIndex: number,
    choice: 'ours' | 'theirs' | 'both',
    oursLines: string[],
    theirsLines: string[],
  ) => {
    const replacement =
      choice === 'ours'
        ? oursLines
        : choice === 'theirs'
          ? theirsLines
          : [...oursLines, ...theirsLines];
    setDraftState({
      key: draftKey,
      value: replaceConflictBlock(effectiveText, hunkIndex, replacement),
    });
  };

  return (
    <section aria-label={t('conflicts.title')} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-sm font-semibold">{t('conflicts.title')}</h3>
          <Badge variant="outline">{t(conflictKindLabelKeys[file.kind])}</Badge>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={mutation.isPending}
            onClick={() => mutation.mutate({ resolution: 'ours' })}
          >
            {t('conflicts.useOurs')}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={mutation.isPending}
            onClick={() => mutation.mutate({ resolution: 'theirs' })}
          >
            {t('conflicts.useTheirs')}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={mutation.isPending}
            onClick={() => {
              if (file.hasConflictMarkers && markerCount > 0) {
                setConfirmMarkResolved(true);
              } else {
                mutation.mutate({ resolution: 'markResolved' });
              }
            }}
          >
            {t('conflicts.markResolved')}
          </Button>
        </div>
      </div>

      {mutation.isError ? (
        <p role="alert" className="text-xs text-danger">
          {t(mutationErrorKey ?? 'conflicts.error')}
        </p>
      ) : null}

      {file.workingTreeEncodingLossy ? (
        <p
          role="note"
          className="rounded-md bg-diff-notice-bg px-2.5 py-1.5 text-xs text-diff-notice-foreground"
        >
          {t('conflicts.encodingLossyNotice')}
        </p>
      ) : null}

      {!file.workingTreeExists ? (
        <p
          role="note"
          className="rounded-md bg-surface-muted px-2.5 py-1.5 text-xs text-muted-foreground"
        >
          {t('conflicts.missingWorkingTree')}
        </p>
      ) : null}

      {file.workingTreeIsBinary ? (
        <p
          role="note"
          className="rounded-md bg-diff-notice-bg px-2.5 py-1.5 text-xs text-diff-notice-foreground"
        >
          {t('conflicts.binaryNotice')}
        </p>
      ) : null}

      {file.workingTreeTruncated ? (
        <p
          role="note"
          className="rounded-md bg-diff-notice-bg px-2.5 py-1.5 text-xs text-diff-notice-foreground"
        >
          {t('conflicts.truncatedNotice')}
        </p>
      ) : null}

      <div className="flex flex-col gap-2">
        <button
          type="button"
          aria-expanded={threeWayOpen}
          onClick={() => setThreeWayOpen((open) => !open)}
          className="inline-flex w-fit items-center gap-1 text-xs font-semibold text-muted-foreground hover:text-foreground"
        >
          {threeWayOpen ? (
            <ChevronDown aria-hidden className="size-3.5" />
          ) : (
            <ChevronRight aria-hidden className="size-3.5" />
          )}
          {t('conflicts.threeWayToggle')}
        </button>
        {threeWayOpen ? (
          <div className="grid gap-2 md:grid-cols-3">
            <StagePane
              label={t('conflicts.base')}
              content={file.base?.content}
              isBinary={file.base?.isBinary ?? false}
              truncated={file.base?.truncated ?? false}
            />
            <StagePane
              label={t('conflicts.ours')}
              content={file.ours?.content}
              isBinary={file.ours?.isBinary ?? false}
              truncated={file.ours?.truncated ?? false}
            />
            <StagePane
              label={t('conflicts.theirs')}
              content={file.theirs?.content}
              isBinary={file.theirs?.isBinary ?? false}
              truncated={file.theirs?.truncated ?? false}
            />
          </div>
        ) : null}
      </div>

      {canEditInline ? (
        <>
          {activeHunks.length > 0 ? (
            <div className="flex flex-col gap-2">
              {activeHunks.map((hunk, index) => (
                <div
                  key={hunk.id}
                  className="rounded-md border border-border bg-surface-muted/40 p-2 text-xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold">
                      {t('conflicts.hunkTitle', {
                        index: index + 1,
                        total: activeHunks.length,
                        start: hunk.startLine,
                        end: hunk.endLine,
                      })}
                    </span>
                    <div className="flex flex-wrap gap-1">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-6 px-2 text-[0.6875rem]"
                        onClick={() =>
                          applyHunkChoice(index, 'ours', hunk.oursLines, hunk.theirsLines)
                        }
                      >
                        {t('conflicts.acceptOurs')}
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-6 px-2 text-[0.6875rem]"
                        onClick={() =>
                          applyHunkChoice(index, 'theirs', hunk.oursLines, hunk.theirsLines)
                        }
                      >
                        {t('conflicts.acceptTheirs')}
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-6 px-2 text-[0.6875rem]"
                        onClick={() =>
                          applyHunkChoice(index, 'both', hunk.oursLines, hunk.theirsLines)
                        }
                      >
                        {t('conflicts.acceptBoth')}
                      </Button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          ) : null}

          <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label htmlFor="conflict-merged-editor" className="text-xs font-semibold">
                {t('conflicts.editorLabel')}
              </label>
              <span
                className={
                  markerCount > 0
                    ? 'text-xs font-medium text-warning tabular-nums'
                    : 'text-xs font-medium text-success'
                }
              >
                {markerCount > 0
                  ? t('conflicts.markersRemaining', { count: markerCount })
                  : t('conflicts.noMarkers')}
              </span>
            </div>
            <Textarea
              id="conflict-merged-editor"
              aria-label={t('conflicts.editorLabel')}
              value={effectiveText}
              onChange={(event) => setDraftState({ key: draftKey, value: event.target.value })}
              rows={10}
              className="font-mono text-xs"
            />
            <div className="flex flex-wrap items-center justify-end gap-2">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={mutation.isPending || draftState?.key !== draftKey}
                onClick={() => setDraftState(null)}
              >
                {t('conflicts.resetEdits')}
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={mutation.isPending}
                onClick={() =>
                  mutation.mutate({ resolution: 'customContent', content: effectiveText })
                }
              >
                {t('conflicts.saveResolved')}
              </Button>
            </div>
          </div>
        </>
      ) : null}

      <ConfirmDialog
        open={confirmMarkResolved}
        title={t('conflicts.markResolvedTitle')}
        description={t('conflicts.markResolvedDescription', { path: path.display })}
        confirmLabel={t('conflicts.markResolvedConfirm')}
        pending={mutation.isPending}
        onCancel={() => setConfirmMarkResolved(false)}
        onConfirm={() => mutation.mutate({ resolution: 'markResolved' })}
      />
    </section>
  );
}
