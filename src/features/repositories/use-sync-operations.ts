import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useState } from 'react';

import type {
  DeleteRemoteRefRequestDto,
  FetchRequestDto_Deserialize,
  PullRequestDto_Deserialize,
  PushRequestDto_Deserialize,
  PushTagsRequestDto_Deserialize,
  SyncProgressDto_Serialize,
  SyncSummaryDto_Serialize,
} from '@/lib/bindings';
import { BackendCommandError } from '@/lib/errors';

import { cancelJob, deleteRemoteRef, fetchRemote, pullBranch, pushBranch, pushTags } from './api';
import { invalidateRepositoryScopesFor } from './use-repo-changed-events';

/** Type of network synchronization operation. */
export type SyncKind = 'fetch' | 'pull' | 'push';

/** Active sync job state tracked by the workspace. */
export interface ActiveSyncJob {
  kind: SyncKind;
  progress: SyncProgressDto_Serialize | null;
  cancelling: boolean;
}

/** Completion notice for the last finished sync operation. */
export interface SyncNotice {
  kind: SyncKind;
  summary: SyncSummaryDto_Serialize;
}

/** Controller returned by `useSyncOperations`. */
export interface SyncOperationsController {
  activeJob: ActiveSyncJob | null;
  notice: SyncNotice | null;
  error: unknown;
  pushDialogRequested: boolean;
  consumePushDialogRequest: () => void;
  runFetch: (request: FetchRequestDto_Deserialize) => Promise<void>;
  runPull: (request: PullRequestDto_Deserialize) => Promise<void>;
  runPush: (request: PushRequestDto_Deserialize) => Promise<void>;
  runPushTags: (request: PushTagsRequestDto_Deserialize) => Promise<boolean>;
  runDeleteRemoteRef: (request: DeleteRemoteRefRequestDto) => Promise<boolean>;
  cancelActiveJob: () => Promise<void>;
  clearFeedback: () => void;
}

/** Manages fetch, pull and push jobs with live Channel progress and cancellation. */
export function useSyncOperations(repoId: string): SyncOperationsController {
  const queryClient = useQueryClient();
  const [activeJob, setActiveJob] = useState<ActiveSyncJob | null>(null);
  const [notice, setNotice] = useState<SyncNotice | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [pushDialogRequested, setPushDialogRequested] = useState(false);

  useEffect(() => {
    if (!notice) {
      return;
    }
    const timer = window.setTimeout(() => {
      setNotice(null);
    }, 5000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const execute = useCallback(
    async (
      kind: SyncKind,
      scopes: readonly ('status' | 'head' | 'refs' | 'operations')[],
      task: (
        onProgress: (progress: SyncProgressDto_Serialize) => void,
      ) => Promise<SyncSummaryDto_Serialize>,
    ): Promise<boolean> => {
      setNotice(null);
      setError(null);
      setActiveJob({ kind, progress: null, cancelling: false });
      try {
        const summary = await task((progress) => {
          setActiveJob((current) =>
            current ? { ...current, progress } : { kind, progress, cancelling: false },
          );
        });
        setNotice({ kind, summary });
        invalidateRepositoryScopesFor(queryClient, repoId, scopes);
        return true;
      } catch (caught) {
        if (
          kind === 'push' &&
          caught instanceof BackendCommandError &&
          caught.code === 'no_upstream'
        ) {
          setPushDialogRequested(true);
        }
        setError(caught);
        return false;
      } finally {
        setActiveJob(null);
      }
    },
    [queryClient, repoId],
  );

  const runFetch = useCallback(
    async (request: FetchRequestDto_Deserialize) => {
      await execute('fetch', ['refs', 'head'], (onProgress) =>
        fetchRemote(repoId, request, onProgress),
      );
    },
    [execute, repoId],
  );

  const runPull = useCallback(
    async (request: PullRequestDto_Deserialize) => {
      await execute('pull', ['head', 'refs', 'status', 'operations'], (onProgress) =>
        pullBranch(repoId, request, onProgress),
      );
    },
    [execute, repoId],
  );

  const runPush = useCallback(
    async (request: PushRequestDto_Deserialize) => {
      await execute('push', ['head', 'refs'], (onProgress) =>
        pushBranch(repoId, request, onProgress),
      );
    },
    [execute, repoId],
  );

  const runPushTags = useCallback(
    (request: PushTagsRequestDto_Deserialize) =>
      execute('push', ['refs'], (onProgress) => pushTags(repoId, request, onProgress)),
    [execute, repoId],
  );

  const runDeleteRemoteRef = useCallback(
    (request: DeleteRemoteRefRequestDto) =>
      execute('push', ['refs', 'head'], (onProgress) =>
        deleteRemoteRef(repoId, request, onProgress),
      ),
    [execute, repoId],
  );

  const cancelActiveJob = useCallback(async () => {
    const jobId = activeJob?.progress?.jobId;
    if (!jobId) {
      return;
    }
    setActiveJob((current) => (current ? { ...current, cancelling: true } : null));
    try {
      await cancelJob(jobId);
    } catch {
      // Cancellation is best-effort if the job already exited.
    }
  }, [activeJob]);

  const clearFeedback = useCallback(() => {
    setNotice(null);
    setError(null);
  }, []);

  const consumePushDialogRequest = useCallback(() => {
    setPushDialogRequested(false);
  }, []);

  return {
    activeJob,
    notice,
    error,
    pushDialogRequested,
    consumePushDialogRequest,
    runFetch,
    runPull,
    runPush,
    runPushTags,
    runDeleteRemoteRef,
    cancelActiveJob,
    clearFeedback,
  };
}
