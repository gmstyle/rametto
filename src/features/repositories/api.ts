import { Channel } from '@tauri-apps/api/core';

import {
  commands,
  type AddRemoteDto,
  type AddWorktreeRequestDto_Deserialize,
  type AppendIgnoreRuleDto,
  type ApplyPatchRequestDto_Deserialize,
  type CherryPickRequestDto_Deserialize,
  type CloneRepositoryDto_Deserialize,
  type CommitDiffDto_Serialize,
  type CommitFilterRequestDto,
  type CommitLogPageDto_Serialize,
  type CommitRequestDto_Deserialize,
  type CommitSignatureDto_Serialize,
  type CommitSummaryDto,
  type CommandError,
  type ConflictFileDto_Serialize,
  type CreateBranchDto_Deserialize,
  type CreateTagDto_Deserialize,
  type DeleteRemoteRefRequestDto,
  type DiffSideDto,
  type ExportPatchRequestDto,
  type ExternalDirectoryTargetDto,
  type FetchRequestDto_Deserialize,
  type FileBlameDto_Serialize,
  type FileDiffDto_Serialize,
  type FileHistoryPageDto_Serialize,
  type FilteredCommitsPageDto,
  type HistoryOperationResultDto_Serialize,
  type InitRepositoryDto_Deserialize,
  type InteractiveRebasePlanDto,
  type InteractiveRebaseRequestDto,
  type LockWorktreeRequestDto_Deserialize,
  type MergeRequestDto_Deserialize,
  type PatchRequestDto_Deserialize,
  type PullRequestDto_Deserialize,
  type PushRequestDto_Deserialize,
  type PushTagsRequestDto_Deserialize,
  type RangeDiffDto_Serialize,
  type RawPathDto,
  type RebaseRequestDto,
  type RecentRepositoryDto,
  type ReflogEntryDto_Serialize,
  type RemoteDto_Serialize,
  type RemoveWorktreeRequestDto,
  type RenameBranchDto,
  type RenameRemoteDto,
  type RepositoryDto,
  type RepositoryGitConfigDto_Serialize,
  type RepositoryRefDto_Serialize,
  type RepositoryStateDto_Serialize,
  type RepositoryStatusDto_Serialize,
  type ResetRequestDto,
  type ResolveConflictRequestDto_Deserialize,
  type RevertRequestDto_Deserialize,
  type SearchPageDto_Serialize,
  type SessionDto_Deserialize,
  type SessionDto_Serialize,
  type SetRemoteUrlDto,
  type LogScopeDto,
  type SubmoduleInfoDto_Serialize,
  type UpdateRepositoryGitConfigDto_Deserialize,
  type UpdateSubmodulesRequestDto,
  type SetUpstreamDto_Deserialize,
  type StashEntryDto,
  type StashPushDto_Deserialize,
  type SyncProgressDto_Serialize,
  type SyncSummaryDto_Serialize,
  type WorktreeDiffDto_Serialize,
  type WorktreeInfoDto_Serialize,
} from '@/lib/bindings';
import { BackendCommandError } from '@/lib/errors';

type CommandEnvelope<T> = { status: 'ok'; data: T } | { status: 'error'; error: CommandError };

export async function unwrapCommand<T>(result: Promise<CommandEnvelope<T>>): Promise<T> {
  const envelope = await result;
  if (envelope.status === 'error') {
    throw new BackendCommandError(envelope.error);
  }
  return envelope.data;
}

/** Fetches remembered repositories from settings, newest first. */
export function fetchRecentRepositories(): Promise<RecentRepositoryDto[]> {
  return unwrapCommand(commands.recentRepositories());
}

/** Opens a local repository by raw path and registers it in the shell. */
export function openRepository(path: RawPathDto): Promise<RepositoryDto> {
  return unwrapCommand(commands.openRepository(path));
}

/** Initializes a new Git repository and registers it in the shell. */
export function initRepository(request: InitRepositoryDto_Deserialize): Promise<RepositoryDto> {
  return unwrapCommand(commands.initRepository(request));
}

/** Clones a Git repository with live progress and registers it in the shell. */
export function cloneRepository(
  request: CloneRepositoryDto_Deserialize,
  onProgress?: (progress: SyncProgressDto_Serialize) => void,
): Promise<RepositoryDto> {
  const channel = new Channel<SyncProgressDto_Serialize>();
  if (onProgress) {
    channel.onmessage = onProgress;
  }
  return unwrapCommand(commands.cloneRepository(request, channel));
}

/** Closes an open repository and releases its filesystem watcher. */
export async function closeRepository(repoId: string): Promise<void> {
  await unwrapCommand(commands.closeRepository(repoId));
}

/** Fetches repository HEAD and in-progress operation state. */
export function fetchRepositoryState(repoId: string): Promise<RepositoryStateDto_Serialize> {
  return unwrapCommand(commands.repositoryState(repoId));
}

/** Fetches repository references in stable order. */
export function fetchRepositoryRefs(repoId: string): Promise<RepositoryRefDto_Serialize[]> {
  return unwrapCommand(commands.repositoryRefs(repoId));
}

/** Fetches working-tree and index status. */
export function fetchRepositoryStatus(repoId: string): Promise<RepositoryStatusDto_Serialize> {
  return unwrapCommand(commands.repositoryStatus(repoId));
}

/** Fetches one paginated commit log page. */
export function fetchRepositoryLog(
  repoId: string,
  cursor: string | null,
  limit = 50,
  scope: LogScopeDto = 'all',
): Promise<CommitLogPageDto_Serialize> {
  return unwrapCommand(commands.repositoryLog(repoId, cursor, limit, scope));
}

/** Fetches commit metadata and per-file diffs against the first parent. */
export function fetchCommitDiff(repoId: string, oid: string): Promise<CommitDiffDto_Serialize> {
  return unwrapCommand(commands.commitDiff(repoId, oid));
}

/** Fetches the aggregated diff between two revisions (`baseRef` -> `headRef`). */
export function fetchCompareRevisions(
  repoId: string,
  baseRef: string,
  headRef: string,
): Promise<RangeDiffDto_Serialize> {
  return unwrapCommand(commands.compareRevisions(repoId, baseRef, headRef));
}

/** Loads one file's diff from a revision comparison with raised limits. */
export function loadFullCompareFileDiff(
  repoId: string,
  baseRef: string,
  headRef: string,
  path: RawPathDto,
): Promise<FileDiffDto_Serialize> {
  return unwrapCommand(commands.loadFullCompareFileDiff(repoId, baseRef, headRef, path));
}

/** Fetches staged or unstaged working-tree diffs. */
export function fetchWorktreeDiff(
  repoId: string,
  side: Exclude<DiffSideDto, 'commit'>,
): Promise<WorktreeDiffDto_Serialize> {
  return unwrapCommand(commands.worktreeDiff(repoId, side));
}

/** Loads one file's diff with raised limits for explicit expansion. */
export function loadFullFileDiff(
  repoId: string,
  side: DiffSideDto,
  oid: string | null,
  path: RawPathDto,
): Promise<FileDiffDto_Serialize> {
  return unwrapCommand(commands.loadFullFileDiff(repoId, side, oid, path));
}

/** Emits a focus-origin change event covering every repository scope. */
export async function focusRepository(repoId: string): Promise<void> {
  await unwrapCommand(commands.focusRepository(repoId));
}

/** Loads the persisted repository session. */
export function loadSession(): Promise<SessionDto_Serialize> {
  return unwrapCommand(commands.loadSession());
}

/** Persists and normalizes the repository session. */
export function saveSession(session: SessionDto_Deserialize): Promise<SessionDto_Serialize> {
  return unwrapCommand(commands.saveSession(session));
}

/** Stages or unstages a file, hunk or selected lines. */
export async function stagePatch(
  repoId: string,
  request: PatchRequestDto_Deserialize,
): Promise<void> {
  await unwrapCommand(commands.stagePatch(repoId, request));
}

/** Stages all non-conflicted unstaged and untracked paths. */
export async function stageAll(repoId: string): Promise<void> {
  await unwrapCommand(commands.stageAll(repoId));
}

/** Unstages all non-conflicted staged paths back to HEAD. */
export async function unstageAll(repoId: string): Promise<void> {
  await unwrapCommand(commands.unstageAll(repoId));
}

/** Stages the selected non-conflicted unstaged or untracked paths. */
export async function stagePaths(repoId: string, paths: RawPathDto[]): Promise<void> {
  await unwrapCommand(commands.stagePaths(repoId, paths));
}

/** Unstages the selected non-conflicted staged paths back to HEAD. */
export async function unstagePaths(repoId: string, paths: RawPathDto[]): Promise<void> {
  await unwrapCommand(commands.unstagePaths(repoId, paths));
}

/** Discards unstaged changes or removes untracked files for the selected paths. */
export async function discardPaths(repoId: string, paths: RawPathDto[]): Promise<void> {
  await unwrapCommand(commands.discardPaths(repoId, paths));
}

/** Discards unstaged changes for a path or removes an untracked file. */
export async function discardChanges(repoId: string, path: RawPathDto): Promise<void> {
  await unwrapCommand(commands.discardChanges(repoId, path));
}

/** Creates a commit from the index or amends HEAD. */
export function commitChanges(
  repoId: string,
  request: CommitRequestDto_Deserialize,
): Promise<CommitSummaryDto> {
  return unwrapCommand(commands.commit(repoId, request));
}

/** Reads and verifies the cryptographic signature (if any) of a single commit. */
export function fetchCommitSignature(
  repoId: string,
  oid: string,
): Promise<CommitSignatureDto_Serialize> {
  return unwrapCommand(commands.commitSignature(repoId, oid));
}

/** Reads local and effective Git identity and signing configuration for a repository. */
export function fetchRepositoryGitConfig(
  repoId: string,
): Promise<RepositoryGitConfigDto_Serialize> {
  return unwrapCommand(commands.repositoryGitConfig(repoId));
}

/** Updates Git identity and signing configuration in local or global scope. */
export function updateRepositoryGitConfig(
  repoId: string,
  request: UpdateRepositoryGitConfigDto_Deserialize,
): Promise<RepositoryGitConfigDto_Serialize> {
  return unwrapCommand(commands.updateRepositoryGitConfig(repoId, request));
}

/** Creates a local branch. */
export async function createBranch(
  repoId: string,
  request: CreateBranchDto_Deserialize,
): Promise<void> {
  await unwrapCommand(commands.createBranch(repoId, request));
}

/** Renames a local branch. */
export async function renameBranch(repoId: string, request: RenameBranchDto): Promise<void> {
  await unwrapCommand(commands.renameBranch(repoId, request));
}

/** Deletes a local branch. */
export async function deleteBranch(repoId: string, name: string): Promise<void> {
  await unwrapCommand(commands.deleteBranch(repoId, name));
}

/** Switches to an existing local branch. */
export async function checkoutBranch(repoId: string, name: string): Promise<void> {
  await unwrapCommand(commands.checkoutBranch(repoId, name));
}

/** Creates a lightweight or annotated tag. */
export async function createTag(repoId: string, request: CreateTagDto_Deserialize): Promise<void> {
  await unwrapCommand(commands.createTag(repoId, request));
}

/** Deletes a tag. */
export async function deleteTag(repoId: string, name: string): Promise<void> {
  await unwrapCommand(commands.deleteTag(repoId, name));
}

/** Fetches the stash stack for a repository. */
export function fetchStashes(repoId: string): Promise<StashEntryDto[]> {
  return unwrapCommand(commands.stashList(repoId));
}

/** Fetches commit metadata and per-file diff for a stash entry. */
export function fetchStashDiff(repoId: string, index: number): Promise<CommitDiffDto_Serialize> {
  return unwrapCommand(commands.stashDiff(repoId, index));
}

/** Opens the repository root in a terminal emulator. */
export async function openInTerminal(repoId: string): Promise<void> {
  await unwrapCommand(commands.openInTerminal(repoId));
}

/** Opens the repository root or a relative file in an external editor. */
export async function openInEditor(repoId: string, path?: RawPathDto): Promise<void> {
  await unwrapCommand(commands.openInEditor(repoId, path ?? null));
}

/** Reveals the repository root or a file's parent directory in the file manager. */
export async function revealInFileManager(repoId: string, path?: RawPathDto): Promise<void> {
  await unwrapCommand(commands.revealInFileManager(repoId, path ?? null));
}

export { openExternalUrl } from '@/lib/external';

/** Pushes working-tree changes to the stash stack. */
export async function stashPush(repoId: string, request: StashPushDto_Deserialize): Promise<void> {
  await unwrapCommand(commands.stashPush(repoId, request));
}

/** Applies a stash entry without removing it. */
export async function stashApply(repoId: string, index: number): Promise<void> {
  await unwrapCommand(commands.stashApply(repoId, index));
}

/** Applies and removes a stash entry. */
export async function stashPop(repoId: string, index: number): Promise<void> {
  await unwrapCommand(commands.stashPop(repoId, index));
}

/** Drops a stash entry from the stack. */
export async function stashDrop(repoId: string, index: number): Promise<void> {
  await unwrapCommand(commands.stashDrop(repoId, index));
}

/** Searches references and commit history. */
export function searchRepository(
  repoId: string,
  query: string,
  offset: number,
  limit: number,
): Promise<SearchPageDto_Serialize> {
  return unwrapCommand(commands.searchRepository(repoId, query, offset, limit));
}

/** Filters commit history by text, author, pathspec, and pickaxe (`-S`). */
export function filterCommits(
  repoId: string,
  request: CommitFilterRequestDto,
): Promise<FilteredCommitsPageDto> {
  return unwrapCommand(commands.filterCommits(repoId, request));
}

/** Cancels any active commit-filter scan for an open repository. */
export async function cancelCommitFilter(repoId: string): Promise<void> {
  await unwrapCommand(commands.cancelCommitFilter(repoId));
}

/** Fetches configured remotes for a repository. */
export function fetchRepositoryRemotes(repoId: string): Promise<RemoteDto_Serialize[]> {
  return unwrapCommand(commands.repositoryRemotes(repoId));
}

/** Adds a new Git remote. */
export async function addRemote(repoId: string, request: AddRemoteDto): Promise<void> {
  await unwrapCommand(commands.addRemote(repoId, request));
}

/** Renames an existing Git remote. */
export async function renameRemote(repoId: string, request: RenameRemoteDto): Promise<void> {
  await unwrapCommand(commands.renameRemote(repoId, request));
}

/** Removes an existing Git remote. */
export async function removeRemote(repoId: string, name: string): Promise<void> {
  await unwrapCommand(commands.removeRemote(repoId, name));
}

/** Updates a remote fetch or push URL. */
export async function setRemoteUrl(repoId: string, request: SetRemoteUrlDto): Promise<void> {
  await unwrapCommand(commands.setRemoteUrl(repoId, request));
}

/** Sets or clears upstream tracking for a local branch. */
export async function setUpstream(
  repoId: string,
  request: SetUpstreamDto_Deserialize,
): Promise<void> {
  await unwrapCommand(commands.setUpstream(repoId, request));
}

/** Fetches objects and refs from one or all remotes with streaming progress. */
export function fetchRemote(
  repoId: string,
  request: FetchRequestDto_Deserialize,
  onProgress?: (progress: SyncProgressDto_Serialize) => void,
): Promise<SyncSummaryDto_Serialize> {
  const channel = new Channel<SyncProgressDto_Serialize>();
  channel.onmessage = (message) => onProgress?.(message);
  return unwrapCommand(commands.fetchRemote(repoId, request, channel));
}

/** Pulls changes into the current branch with streaming progress. */
export function pullBranch(
  repoId: string,
  request: PullRequestDto_Deserialize,
  onProgress?: (progress: SyncProgressDto_Serialize) => void,
): Promise<SyncSummaryDto_Serialize> {
  const channel = new Channel<SyncProgressDto_Serialize>();
  channel.onmessage = (message) => onProgress?.(message);
  return unwrapCommand(commands.pullBranch(repoId, request, channel));
}

/** Pushes a local branch to a remote with streaming progress. */
export function pushBranch(
  repoId: string,
  request: PushRequestDto_Deserialize,
  onProgress?: (progress: SyncProgressDto_Serialize) => void,
): Promise<SyncSummaryDto_Serialize> {
  const channel = new Channel<SyncProgressDto_Serialize>();
  channel.onmessage = (message) => onProgress?.(message);
  return unwrapCommand(commands.pushBranch(repoId, request, channel));
}

/** Pushes one tag or all local tags to one or all remotes with streaming progress. */
export function pushTags(
  repoId: string,
  request: PushTagsRequestDto_Deserialize,
  onProgress?: (progress: SyncProgressDto_Serialize) => void,
): Promise<SyncSummaryDto_Serialize> {
  const channel = new Channel<SyncProgressDto_Serialize>();
  channel.onmessage = (message) => onProgress?.(message);
  return unwrapCommand(commands.pushTags(repoId, request, channel));
}

/** Deletes a branch or tag on a remote with streaming progress. */
export function deleteRemoteRef(
  repoId: string,
  request: DeleteRemoteRefRequestDto,
  onProgress?: (progress: SyncProgressDto_Serialize) => void,
): Promise<SyncSummaryDto_Serialize> {
  const channel = new Channel<SyncProgressDto_Serialize>();
  channel.onmessage = (message) => onProgress?.(message);
  return unwrapCommand(commands.deleteRemoteRef(repoId, request, channel));
}

/** Requests cooperative cancellation of a running sync job. */
export function cancelJob(jobId: string): Promise<boolean> {
  return unwrapCommand(commands.cancelJob(jobId));
}

/** Merges a ref or commit into the current branch. */
export function mergeRef(
  repoId: string,
  request: MergeRequestDto_Deserialize,
): Promise<HistoryOperationResultDto_Serialize> {
  return unwrapCommand(commands.mergeRef(repoId, request));
}

/** Rebases the current branch onto another ref or commit. */
export function rebaseOnto(
  repoId: string,
  request: RebaseRequestDto,
): Promise<HistoryOperationResultDto_Serialize> {
  return unwrapCommand(commands.rebaseOnto(repoId, request));
}

/** Loads the read-only snapshot used to populate the visual interactive rebase dialog. */
export function fetchInteractiveRebasePlan(
  repoId: string,
  baseOid: string,
): Promise<InteractiveRebasePlanDto> {
  return unwrapCommand(commands.interactiveRebasePlan(repoId, baseOid));
}

/** Executes a visual interactive rebase on top of `request.baseOid`. */
export function runInteractiveRebase(
  repoId: string,
  request: InteractiveRebaseRequestDto,
): Promise<HistoryOperationResultDto_Serialize> {
  return unwrapCommand(commands.interactiveRebase(repoId, request));
}

/** Cherry-picks a commit onto HEAD. */
export function cherryPickCommit(
  repoId: string,
  request: CherryPickRequestDto_Deserialize,
): Promise<HistoryOperationResultDto_Serialize> {
  return unwrapCommand(commands.cherryPickCommit(repoId, request));
}

/** Reverts a commit on top of HEAD. */
export function revertCommit(
  repoId: string,
  request: RevertRequestDto_Deserialize,
): Promise<HistoryOperationResultDto_Serialize> {
  return unwrapCommand(commands.revertCommit(repoId, request));
}

/** Continues the currently active history operation. */
export function continueOperation(repoId: string): Promise<HistoryOperationResultDto_Serialize> {
  return unwrapCommand(commands.continueOperation(repoId));
}

/** Aborts the currently active history operation. */
export function abortOperation(repoId: string): Promise<HistoryOperationResultDto_Serialize> {
  return unwrapCommand(commands.abortOperation(repoId));
}

/** Skips the current commit in an active rebase, cherry-pick, or revert. */
export function skipOperation(repoId: string): Promise<HistoryOperationResultDto_Serialize> {
  return unwrapCommand(commands.skipOperation(repoId));
}

/** Resets HEAD to a target commit with soft, mixed, or hard mode. */
export function resetHead(
  repoId: string,
  request: ResetRequestDto,
): Promise<HistoryOperationResultDto_Serialize> {
  return unwrapCommand(commands.resetHead(repoId, request));
}

/** Fetches the HEAD reflog entries newest-first. */
export function fetchRepositoryReflog(
  repoId: string,
  limit: number | null = 100,
): Promise<ReflogEntryDto_Serialize[]> {
  return unwrapCommand(commands.repositoryReflog(repoId, limit));
}

/** Inspects index stages and working-tree content for a conflicted file. */
export function fetchConflictFile(
  repoId: string,
  path: RawPathDto,
): Promise<ConflictFileDto_Serialize> {
  return unwrapCommand(commands.conflictFile(repoId, path));
}

/** Resolves a conflicted file using the requested strategy. */
export async function resolveConflict(
  repoId: string,
  request: ResolveConflictRequestDto_Deserialize,
): Promise<void> {
  await unwrapCommand(commands.resolveConflict(repoId, request));
}

/** Reads paginated history for a single file, following renames. */
export function fetchFileHistory(
  repoId: string,
  path: RawPathDto,
  revision: string | null = null,
  limit = 50,
  offset = 0,
): Promise<FileHistoryPageDto_Serialize> {
  return unwrapCommand(commands.fileHistory(repoId, path, revision, limit, offset));
}

/** Reads the diff of a single file within a commit against its first parent. */
export function fetchFileCommitDiff(
  repoId: string,
  oid: string,
  path: RawPathDto,
): Promise<FileDiffDto_Serialize> {
  return unwrapCommand(commands.fileCommitDiff(repoId, oid, path));
}

/** Computes line-level blame annotations for a tracked file. */
export function fetchFileBlame(
  repoId: string,
  path: RawPathDto,
  revision: string | null = null,
): Promise<FileBlameDto_Serialize> {
  return unwrapCommand(commands.fileBlame(repoId, path, revision));
}

/** Lists main and linked worktrees for a repository. */
export function fetchRepositoryWorktrees(repoId: string): Promise<WorktreeInfoDto_Serialize[]> {
  return unwrapCommand(commands.repositoryWorktrees(repoId));
}

/** Creates a new linked worktree. */
export function addWorktree(
  repoId: string,
  request: AddWorktreeRequestDto_Deserialize,
): Promise<WorktreeInfoDto_Serialize> {
  return unwrapCommand(commands.addWorktree(repoId, request));
}

/** Removes a linked worktree. */
export async function removeWorktree(
  repoId: string,
  request: RemoveWorktreeRequestDto,
): Promise<void> {
  await unwrapCommand(commands.removeWorktree(repoId, request));
}

/** Locks a linked worktree with an optional reason. */
export async function lockWorktree(
  repoId: string,
  request: LockWorktreeRequestDto_Deserialize,
): Promise<void> {
  await unwrapCommand(commands.lockWorktree(repoId, request));
}

/** Unlocks a linked worktree. */
export async function unlockWorktree(repoId: string, path: RawPathDto): Promise<void> {
  await unwrapCommand(commands.unlockWorktree(repoId, path));
}

/** Prunes stale worktree administrative metadata. */
export async function pruneWorktrees(repoId: string): Promise<void> {
  await unwrapCommand(commands.pruneWorktrees(repoId));
}

/** Lists submodules declared in `.gitmodules`. */
export function fetchRepositorySubmodules(repoId: string): Promise<SubmoduleInfoDto_Serialize[]> {
  return unwrapCommand(commands.repositorySubmodules(repoId));
}

/** Initializes and/or updates submodules. */
export function updateSubmodules(
  repoId: string,
  request: UpdateSubmodulesRequestDto,
): Promise<SubmoduleInfoDto_Serialize[]> {
  return unwrapCommand(commands.updateSubmodules(repoId, request));
}

/** Opens a verified linked worktree or initialized submodule in a terminal or file manager. */
export async function openLinkedDirectoryExternal(
  repoId: string,
  path: RawPathDto,
  target: ExternalDirectoryTargetDto,
): Promise<void> {
  await unwrapCommand(commands.openLinkedDirectoryExternal(repoId, path, target));
}

/** Appends a deduplicated ignore pattern to `.gitignore` or `.git/info/exclude`. */
export function appendGitignoreRule(
  repoId: string,
  request: AppendIgnoreRuleDto,
): Promise<boolean> {
  return unwrapCommand(commands.appendGitignoreRule(repoId, request));
}

/** Restores a single file in the working tree from the given revision. */
export async function restoreFileFromRevision(
  repoId: string,
  revision: string,
  path: RawPathDto,
): Promise<void> {
  await unwrapCommand(commands.restoreFileFromRevision(repoId, revision, path));
}

/** Exports a commit or working-tree diff into a `.patch` file. */
export async function exportPatch(repoId: string, request: ExportPatchRequestDto): Promise<void> {
  await unwrapCommand(commands.exportPatch(repoId, request));
}

/** Validates and optionally applies a `.patch` file to the working tree. */
export async function applyPatch(
  repoId: string,
  request: ApplyPatchRequestDto_Deserialize,
): Promise<void> {
  await unwrapCommand(commands.applyPatch(repoId, request));
}

/** Reads the configured `commit.template` file (bounded to 64 KiB), or returns `null`. */
export function fetchCommitTemplate(repoId: string): Promise<string | null> {
  return unwrapCommand(commands.commitTemplate(repoId));
}
