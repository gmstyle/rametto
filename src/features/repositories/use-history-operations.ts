import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import type {
  CherryPickRequestDto_Deserialize,
  HistoryOperationResultDto_Serialize,
  InteractiveRebaseRequestDto,
  MergeRequestDto_Deserialize,
  RebaseRequestDto,
  ResetModeDto,
  ResetRequestDto,
  RevertRequestDto_Deserialize,
} from '@/lib/bindings';
import { commandErrorMessageKey, type ErrorMessageKey } from '@/lib/errors';

import {
  abortOperation,
  cherryPickCommit,
  continueOperation,
  mergeRef,
  rebaseOnto,
  resetHead,
  revertCommit,
  runInteractiveRebase as runInteractiveRebaseApi,
  skipOperation,
} from './api';
import { invalidateRepositoryScopesFor } from './use-repo-changed-events';

/** Undo target captured after a non-conflicting history mutation. */
export interface HistoryUndoEntry {
  label: string;
  previousHeadOid: string;
  afterHeadOid: string;
  resetMode: ResetModeDto;
}

type HistoryAction =
  | { kind: 'merge'; request: MergeRequestDto_Deserialize; label: string }
  | { kind: 'rebase'; request: RebaseRequestDto; label: string }
  | { kind: 'interactiveRebase'; request: InteractiveRebaseRequestDto; label: string }
  | { kind: 'cherryPick'; request: CherryPickRequestDto_Deserialize; label: string }
  | { kind: 'revert'; request: RevertRequestDto_Deserialize; label: string }
  | { kind: 'reset'; request: ResetRequestDto; label: string }
  | { kind: 'undo'; request: ResetRequestDto; label: string }
  | { kind: 'continue'; label: string }
  | { kind: 'abort'; label: string }
  | { kind: 'skip'; label: string };

function executeHistoryAction(
  repoId: string,
  action: HistoryAction,
): Promise<HistoryOperationResultDto_Serialize> {
  switch (action.kind) {
    case 'merge':
      return mergeRef(repoId, action.request);
    case 'rebase':
      return rebaseOnto(repoId, action.request);
    case 'interactiveRebase':
      return runInteractiveRebaseApi(repoId, action.request);
    case 'cherryPick':
      return cherryPickCommit(repoId, action.request);
    case 'revert':
      return revertCommit(repoId, action.request);
    case 'reset':
    case 'undo':
      return resetHead(repoId, action.request);
    case 'continue':
      return continueOperation(repoId);
    case 'abort':
      return abortOperation(repoId);
    case 'skip':
      return skipOperation(repoId);
  }
}

export interface HistoryOperationsController {
  busy: boolean;
  errorKey: ErrorMessageKey | 'history.error' | null;
  notice: string | null;
  undoEntry: HistoryUndoEntry | null;
  runMerge: (request: MergeRequestDto_Deserialize) => Promise<HistoryOperationResultDto_Serialize>;
  runRebase: (request: RebaseRequestDto) => Promise<HistoryOperationResultDto_Serialize>;
  runInteractiveRebase: (
    request: InteractiveRebaseRequestDto,
    label?: string,
  ) => Promise<HistoryOperationResultDto_Serialize>;
  runCherryPick: (
    request: CherryPickRequestDto_Deserialize,
  ) => Promise<HistoryOperationResultDto_Serialize>;
  runRevert: (
    request: RevertRequestDto_Deserialize,
  ) => Promise<HistoryOperationResultDto_Serialize>;
  runReset: (request: ResetRequestDto) => Promise<HistoryOperationResultDto_Serialize>;
  runContinue: () => Promise<HistoryOperationResultDto_Serialize>;
  runAbort: () => Promise<HistoryOperationResultDto_Serialize>;
  runSkip: () => Promise<HistoryOperationResultDto_Serialize>;
  runUndo: () => Promise<HistoryOperationResultDto_Serialize | null>;
  dismissNotice: () => void;
  dismissUndo: () => void;
  clearError: () => void;
}

function undoResetModeFor(action: HistoryAction): ResetModeDto {
  if (action.kind === 'reset') {
    if (action.request.mode === 'soft') {
      return 'soft';
    }
    if (action.request.mode === 'mixed') {
      return 'mixed';
    }
  }
  return 'keep';
}

/** Coordinates history sequencing, reset, and one-click undo state for a repository. */
export function useHistoryOperations(
  repoId: string,
  onConflicted?: () => void,
  currentHeadOid?: string | null,
): HistoryOperationsController {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [notice, setNotice] = useState<string | null>(null);
  const [undoEntry, setUndoEntry] = useState<HistoryUndoEntry | null>(null);

  const mutation = useMutation({
    mutationFn: (action: HistoryAction) => executeHistoryAction(repoId, action),
    onSuccess: (result, action) => {
      invalidateRepositoryScopesFor(queryClient, repoId, ['head', 'refs', 'status', 'operations']);
      if (result.outcome === 'conflicted') {
        setUndoEntry(null);
        setNotice(t('history.conflictedNotice'));
        onConflicted?.();
        return;
      }
      if (result.outcome === 'paused') {
        setUndoEntry(null);
        setNotice(t('history.rebasePausedNotice'));
        onConflicted?.();
        return;
      }
      if (
        result.previousHeadOid &&
        result.headOid &&
        result.previousHeadOid !== result.headOid &&
        action.kind !== 'abort' &&
        action.kind !== 'undo'
      ) {
        setUndoEntry({
          label: action.label,
          previousHeadOid: result.previousHeadOid,
          afterHeadOid: result.headOid,
          resetMode: undoResetModeFor(action),
        });
      } else {
        setUndoEntry(null);
      }
      setNotice(null);
    },
  });

  const errorKey: ErrorMessageKey | 'history.error' | null = mutation.isError
    ? (commandErrorMessageKey(mutation.error) ?? 'history.error')
    : null;
  const effectiveUndoEntry =
    undoEntry && (!currentHeadOid || currentHeadOid === undoEntry.afterHeadOid) ? undoEntry : null;

  const run = (action: HistoryAction) => {
    mutation.reset();
    return mutation.mutateAsync(action);
  };

  return {
    busy: mutation.isPending,
    errorKey,
    notice,
    undoEntry: effectiveUndoEntry,
    runMerge: (request) =>
      run({
        kind: 'merge',
        request,
        label: t('history.mergedLabel', { target: request.target }),
      }),
    runRebase: (request) =>
      run({
        kind: 'rebase',
        request,
        label: t('history.rebasedLabel', { onto: request.onto }),
      }),
    runInteractiveRebase: (request, label) =>
      run({
        kind: 'interactiveRebase',
        request,
        label: label ?? t('history.interactiveRebasedLabel', { base: request.baseOid.slice(0, 7) }),
      }),
    runCherryPick: (request) =>
      run({
        kind: 'cherryPick',
        request,
        label: t('history.cherryPickedLabel', { oid: request.commitOid.slice(0, 7) }),
      }),
    runRevert: (request) =>
      run({
        kind: 'revert',
        request,
        label: t('history.revertedLabel', { oid: request.commitOid.slice(0, 7) }),
      }),
    runReset: (request) =>
      run({
        kind: 'reset',
        request,
        label: t('history.resetLabel', {
          mode: request.mode,
          target: request.target.slice(0, 7),
        }),
      }),
    runContinue: () => run({ kind: 'continue', label: t('history.continue') }),
    runAbort: () => run({ kind: 'abort', label: t('history.abort') }),
    runSkip: () => run({ kind: 'skip', label: t('history.skip') }),
    runUndo: async () => {
      if (!effectiveUndoEntry) {
        return null;
      }
      const result = await run({
        kind: 'undo',
        request: {
          target: effectiveUndoEntry.previousHeadOid,
          mode: effectiveUndoEntry.resetMode,
        },
        label: t('history.undo'),
      });
      setUndoEntry(null);
      return result;
    },
    dismissNotice: () => setNotice(null),
    dismissUndo: () => setUndoEntry(null),
    clearError: () => mutation.reset(),
  };
}
