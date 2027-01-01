import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { App } from '@/app/App';
import { rawPathFromString } from '@/features/repositories/paths';
import {
  makeCommit,
  makeFileDiff,
  makeLogRow,
  makeRef,
  makeStatusEntry,
  makeStatusSummary,
} from '@/test/fixtures';
import {
  commands,
  type CommitDiffDto_Serialize,
  type RepoChangedEvent,
  type RepositoryDto,
  type RepositoryStatusDto_Serialize,
  type RepositoryStateDto_Serialize,
  type WorktreeDiffDto_Serialize,
} from '@/lib/bindings';

const eventMocks = vi.hoisted(() => ({
  listen: vi.fn(),
}));

const dialogMocks = vi.hoisted(() => ({
  open: vi.fn(),
}));

vi.mock('@/lib/bindings', () => ({
  commands: {
    engineStatus: vi.fn(),
    recentRepositories: vi.fn(),
    openRepository: vi.fn(),
    initRepository: vi.fn(),
    cloneRepository: vi.fn(),
    closeRepository: vi.fn(),
    repositoryState: vi.fn(),
    repositoryRefs: vi.fn(),
    repositoryStatus: vi.fn(),
    repositoryLog: vi.fn(),
    commitDiff: vi.fn(),
    worktreeDiff: vi.fn(),
    loadFullFileDiff: vi.fn(),
    fileHistory: vi.fn(),
    fileCommitDiff: vi.fn(),
    fileBlame: vi.fn(),
    stashList: vi.fn(),
    stashDiff: vi.fn(),
    stagePatch: vi.fn(),
    stageAll: vi.fn(),
    unstageAll: vi.fn(),
    stagePaths: vi.fn(),
    unstagePaths: vi.fn(),
    discardPaths: vi.fn(),
    discardChanges: vi.fn(),
    commit: vi.fn(),
    createBranch: vi.fn(),
    renameBranch: vi.fn(),
    deleteBranch: vi.fn(),
    checkoutBranch: vi.fn(),
    createTag: vi.fn(),
    deleteTag: vi.fn(),
    stashPush: vi.fn(),
    stashApply: vi.fn(),
    stashPop: vi.fn(),
    stashDrop: vi.fn(),
    openInTerminal: vi.fn(),
    openInEditor: vi.fn(),
    revealInFileManager: vi.fn(),
    openExternalUrl: vi.fn(),
    commitSignature: vi.fn(),
    repositoryGitConfig: vi.fn(),
    updateRepositoryGitConfig: vi.fn(),
    repositoryRemotes: vi.fn(),
    repositoryWorktrees: vi.fn(),
    addWorktree: vi.fn(),
    removeWorktree: vi.fn(),
    lockWorktree: vi.fn(),
    unlockWorktree: vi.fn(),
    pruneWorktrees: vi.fn(),
    repositorySubmodules: vi.fn(),
    updateSubmodules: vi.fn(),
    openLinkedDirectoryExternal: vi.fn(),
    mergeRef: vi.fn(),
    rebaseOnto: vi.fn(),
    interactiveRebasePlan: vi.fn(),
    interactiveRebase: vi.fn(),
    cherryPickCommit: vi.fn(),
    revertCommit: vi.fn(),
    continueOperation: vi.fn(),
    abortOperation: vi.fn(),
    skipOperation: vi.fn(),
    resetHead: vi.fn(),
    repositoryReflog: vi.fn(),
    conflictFile: vi.fn(),
    resolveConflict: vi.fn(),
    addRemote: vi.fn(),
    renameRemote: vi.fn(),
    removeRemote: vi.fn(),
    setRemoteUrl: vi.fn(),
    setUpstream: vi.fn(),
    fetchRemote: vi.fn(),
    pullBranch: vi.fn(),
    pushBranch: vi.fn(),
    cancelJob: vi.fn(),
    searchRepository: vi.fn(),
    focusRepository: vi.fn(),
    loadSession: vi.fn(),
    saveSession: vi.fn(),
    loadAppSettings: vi.fn(),
    saveAppSettings: vi.fn(),
    diagnosticsSummary: vi.fn(),
    checkForUpdates: vi.fn(),
    installUpdate: vi.fn(),
    restartApp: vi.fn(),
  },
  events: {
    repoChanged: {
      listen: eventMocks.listen,
    },
  },
}));

vi.mock('@tauri-apps/api/core', () => ({
  Channel: class {
    onmessage: ((message: unknown) => void) | null = null;
  },
}));

vi.mock('@tauri-apps/plugin-dialog', () => ({
  open: dialogMocks.open,
}));

const engineStatus = vi.mocked(commands.engineStatus);
const recentRepositories = vi.mocked(commands.recentRepositories);
const openRepository = vi.mocked(commands.openRepository);
const initRepository = vi.mocked(commands.initRepository);
const cloneRepository = vi.mocked(commands.cloneRepository);
const closeRepository = vi.mocked(commands.closeRepository);
const repositoryState = vi.mocked(commands.repositoryState);
const repositoryRefs = vi.mocked(commands.repositoryRefs);
const repositoryStatus = vi.mocked(commands.repositoryStatus);
const repositoryLog = vi.mocked(commands.repositoryLog);
const commitDiff = vi.mocked(commands.commitDiff);
const worktreeDiff = vi.mocked(commands.worktreeDiff);
const stashList = vi.mocked(commands.stashList);
const searchRepository = vi.mocked(commands.searchRepository);
const focusRepository = vi.mocked(commands.focusRepository);
const repositoryRemotes = vi.mocked(commands.repositoryRemotes);
const repositoryWorktrees = vi.mocked(commands.repositoryWorktrees);
const repositorySubmodules = vi.mocked(commands.repositorySubmodules);
const loadSession = vi.mocked(commands.loadSession);
const saveSession = vi.mocked(commands.saveSession);
const loadAppSettings = vi.mocked(commands.loadAppSettings);
const saveAppSettings = vi.mocked(commands.saveAppSettings);
const diagnosticsSummary = vi.mocked(commands.diagnosticsSummary);

const engineStatusData = {
  engines: [
    { backend: 'git2' as const, available: true, version: '1.9.2' },
    { backend: 'gitCli' as const, available: true, version: '2.98.0' },
  ],
};

const demoPath = rawPathFromString('/tmp/demo');
const otherPath = rawPathFromString('/tmp/other');
const missingPath = rawPathFromString('/tmp/missing');

const demoRepository: RepositoryDto = {
  repoId: 'repo-1',
  name: 'demo',
  root: demoPath,
};
const otherRepository: RepositoryDto = {
  repoId: 'repo-2',
  name: 'other',
  root: otherPath,
};

const demoHeadOid = '1234567890abcdef1234567890abcdef12345678';
const otherHeadOid = 'abcdef0123456789abcdef0123456789abcdef01';

const demoCommit = makeCommit(demoHeadOid, {
  shortOid: '1234567',
  summary: 'Initial commit',
});

const otherCommit = makeCommit(otherHeadOid, {
  shortOid: 'abcdef0',
  summary: 'Other commit',
});

const demoStatus: RepositoryStatusDto_Serialize = {
  summary: makeStatusSummary({ staged: 1, unstaged: 2, untracked: 3 }),
  entries: [makeStatusEntry('staged.txt', { staged: 'modified' })],
};

const demoStagedDiff: WorktreeDiffDto_Serialize = {
  side: 'staged',
  baseOid: demoHeadOid,
  files: [makeFileDiff('staged.txt', { side: 'staged', stateToken: `staged:${demoHeadOid}` })],
};

function repositoryStateFor(headOid: string, shortOid: string, branch: string) {
  return {
    status: 'ok' as const,
    data: {
      head: {
        oid: headOid,
        shortOid,
        branch,
        detached: false,
        unborn: false,
      },
      operation: null,
      tracking: null,
    } satisfies RepositoryStateDto_Serialize,
  };
}

function commitDiffFor(commit: ReturnType<typeof makeCommit>): {
  status: 'ok';
  data: CommitDiffDto_Serialize;
} {
  return {
    status: 'ok',
    data: { commit, baseOid: null, files: [] },
  };
}

function installRepositoryMocks() {
  openRepository.mockImplementation((path) => {
    if (path.bytesBase64 === demoPath.bytesBase64) {
      return Promise.resolve({ status: 'ok', data: demoRepository });
    }
    if (path.bytesBase64 === otherPath.bytesBase64) {
      return Promise.resolve({ status: 'ok', data: otherRepository });
    }
    return Promise.resolve({
      status: 'error',
      error: { code: 'not_a_repository', message: 'not found', details: null },
    });
  });
  repositoryState.mockImplementation((repoId) => {
    if (repoId === demoRepository.repoId) {
      return Promise.resolve(repositoryStateFor(demoHeadOid, '1234567', 'main'));
    }
    if (repoId === otherRepository.repoId) {
      return Promise.resolve(repositoryStateFor(otherHeadOid, 'abcdef0', 'dev'));
    }
    return Promise.resolve({
      status: 'error',
      error: { code: 'unknown_repository', message: 'missing', details: null },
    });
  });
  repositoryRefs.mockImplementation((repoId) => {
    if (repoId === demoRepository.repoId) {
      return Promise.resolve({
        status: 'ok',
        data: [makeRef('main', { isHead: true, commitOid: demoHeadOid })],
      });
    }
    if (repoId === otherRepository.repoId) {
      return Promise.resolve({
        status: 'ok',
        data: [makeRef('dev', { isHead: true, commitOid: otherHeadOid })],
      });
    }
    return Promise.resolve({ status: 'ok', data: [] });
  });
  repositoryStatus.mockImplementation((repoId) => {
    if (repoId === demoRepository.repoId) {
      return Promise.resolve({ status: 'ok', data: demoStatus });
    }
    if (repoId === otherRepository.repoId) {
      return Promise.resolve({
        status: 'ok',
        data: { summary: makeStatusSummary(), entries: [] },
      });
    }
    return Promise.resolve({
      status: 'error',
      error: { code: 'unknown_repository', message: 'missing', details: null },
    });
  });
  repositoryLog.mockImplementation((repoId) => {
    if (repoId === demoRepository.repoId) {
      return Promise.resolve({
        status: 'ok',
        data: { commits: [makeLogRow(demoCommit)], nextCursor: null },
      });
    }
    if (repoId === otherRepository.repoId) {
      return Promise.resolve({
        status: 'ok',
        data: { commits: [makeLogRow(otherCommit)], nextCursor: null },
      });
    }
    return Promise.resolve({
      status: 'error',
      error: { code: 'unknown_repository', message: 'missing', details: null },
    });
  });
  commitDiff.mockImplementation((repoId, oid) => {
    const commit =
      repoId === otherRepository.repoId
        ? makeCommit(oid, { summary: otherCommit.summary, parentOids: [] })
        : makeCommit(oid, { summary: demoCommit.summary, parentOids: [] });
    return Promise.resolve(commitDiffFor(commit));
  });
  worktreeDiff.mockImplementation((repoId, side) => {
    if (repoId === demoRepository.repoId && side === 'staged') {
      return Promise.resolve({ status: 'ok', data: demoStagedDiff });
    }
    return Promise.resolve({
      status: 'ok',
      data: { side, baseOid: null, files: [] },
    });
  });
  closeRepository.mockResolvedValue({ status: 'ok', data: null });
  focusRepository.mockResolvedValue({ status: 'ok', data: null });
  stashList.mockResolvedValue({ status: 'ok', data: [] });
  repositoryRemotes.mockResolvedValue({ status: 'ok', data: [] });
  repositoryWorktrees.mockResolvedValue({ status: 'ok', data: [] });
  repositorySubmodules.mockResolvedValue({ status: 'ok', data: [] });
  searchRepository.mockResolvedValue({
    status: 'ok',
    data: { results: [], nextOffset: null },
  });
}

function mockOpenedDemo() {
  recentRepositories.mockResolvedValue({
    status: 'ok',
    data: [{ path: demoPath, name: 'demo', lastOpenedAt: 1_760_000_000 }],
  });
}

describe('App shell', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    eventMocks.listen.mockResolvedValue(() => undefined);
    dialogMocks.open.mockResolvedValue(null);
    engineStatus.mockResolvedValue({ status: 'ok', data: engineStatusData });
    diagnosticsSummary.mockResolvedValue({
      status: 'ok',
      data: {
        appVersion: '0.2.0',
        os: 'linux',
        arch: 'x86_64',
        channel: 'development',
        logDir: '/tmp/rametto/logs',
        defaultExportPath: '/tmp/rametto-diagnostics.txt',
        telemetryEnabled: false,
        entries: [],
        lastCrash: null,
      },
    });
    recentRepositories.mockResolvedValue({ status: 'ok', data: [] });
    loadSession.mockResolvedValue({
      status: 'ok',
      data: { tabs: [], activePath: null },
    });
    saveSession.mockImplementation((session) =>
      Promise.resolve({
        status: 'ok',
        data: { tabs: session.tabs, activePath: session.activePath ?? null },
      }),
    );
    loadAppSettings.mockResolvedValue({
      status: 'ok',
      data: {
        locale: null,
        theme: null,
        density: null,
        palette: null,
        checkForUpdates: null,
        inspectorLayout: null,
        sidebarWidth: null,
        graphSplitPct: null,
      },
    });
    saveAppSettings.mockImplementation((settings) =>
      Promise.resolve({
        status: 'ok',
        data: {
          locale: settings.locale ?? null,
          theme: settings.theme ?? null,
          density: settings.density ?? null,
          palette: settings.palette ?? null,
          checkForUpdates: settings.checkForUpdates ?? null,
          inspectorLayout: settings.inspectorLayout ?? null,
          sidebarWidth: settings.sidebarWidth ?? null,
          graphSplitPct: settings.graphSplitPct ?? null,
        },
      }),
    );
    installRepositoryMocks();
  });

  it('shows the startup splash screen while preferences and session load', async () => {
    let resolveSettings!: (value: Awaited<ReturnType<typeof loadAppSettings>>) => void;
    let resolveSession!: (value: Awaited<ReturnType<typeof loadSession>>) => void;
    loadAppSettings.mockReturnValue(
      new Promise((resolve) => {
        resolveSettings = resolve;
      }),
    );
    loadSession.mockReturnValue(
      new Promise((resolve) => {
        resolveSession = resolve;
      }),
    );

    render(<App />);

    expect(screen.getByRole('status', { name: 'Starting Rametto' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'No repository open' })).not.toBeInTheDocument();

    resolveSettings({
      status: 'ok',
      data: {
        locale: null,
        theme: null,
        density: null,
        palette: null,
        checkForUpdates: null,
        inspectorLayout: null,
        sidebarWidth: null,
        graphSplitPct: null,
      },
    });

    expect(await screen.findByText('Restoring repositories…')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'No repository open' })).not.toBeInTheDocument();

    resolveSession({ status: 'ok', data: { tabs: [], activePath: null } });

    expect(await screen.findByRole('heading', { name: 'No repository open' })).toBeInTheDocument();
    expect(screen.queryByRole('status', { name: 'Starting Rametto' })).not.toBeInTheDocument();
  });

  it('renders the header and empty workspace state without footer clutter', async () => {
    const user = userEvent.setup();
    render(<App />);

    expect(await screen.findByRole('banner')).toHaveTextContent('Rametto');
    expect(screen.getByRole('heading', { name: 'No repository open' })).toBeInTheDocument();
    expect(
      screen.getByText('Open a local Git repository to inspect its history and working tree.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('contentinfo')).not.toBeInTheDocument();
    expect(screen.queryByRole('status', { name: 'Git engine status' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Application menu' }));
    await user.click(await screen.findByRole('menuitem', { name: /Diagnostics/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Diagnostics & updates' });
    const status = await within(dialog).findByRole('status', { name: 'Git engine status' });
    expect(await within(status).findByText('libgit2')).toBeInTheDocument();
    expect(within(status).getByText('1.9.2')).toBeInTheDocument();
    expect(within(status).getByText('Git CLI')).toBeInTheDocument();
    expect(within(status).getByText('2.98.0')).toBeInTheDocument();
    expect(within(status).getAllByText('Available')).toHaveLength(2);
  });

  it('reports unavailable engines inside diagnostics without relying on color alone', async () => {
    const user = userEvent.setup();
    engineStatus.mockResolvedValue({
      status: 'ok',
      data: {
        engines: [
          { backend: 'git2', available: true, version: '1.9.2' },
          { backend: 'gitCli', available: false, version: null },
        ],
      },
    });

    render(<App />);
    await screen.findByRole('heading', { name: 'No repository open' });
    await user.click(screen.getByRole('button', { name: 'Application menu' }));
    await user.click(await screen.findByRole('menuitem', { name: /Diagnostics/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Diagnostics & updates' });
    const status = await within(dialog).findByRole('status', { name: 'Git engine status' });
    expect(await within(status).findByText('Unavailable')).toBeInTheDocument();
    expect(within(status).getByText('Available')).toBeInTheDocument();
  });

  it('localizes structured backend errors from their error code', async () => {
    const user = userEvent.setup();
    engineStatus.mockResolvedValue({
      status: 'error',
      error: {
        code: 'internal',
        message: 'engine status failed',
        details: null,
      },
    });

    render(<App />);
    await screen.findByRole('heading', { name: 'No repository open' });
    await user.click(screen.getByRole('button', { name: 'Application menu' }));
    await user.click(await screen.findByRole('menuitem', { name: /Diagnostics/ }));
    expect(await screen.findByText('An unexpected error occurred.')).toBeInTheDocument();
  });

  it('opens a recent repository and shows tabs, refs, graph, changes row and detail', async () => {
    const user = userEvent.setup();
    mockOpenedDemo();
    render(<App />);

    await user.click(await screen.findByRole('button', { name: /demo/ }));

    expect(openRepository).toHaveBeenCalledWith(demoPath);
    expect(await screen.findByRole('heading', { name: 'demo' })).toBeInTheDocument();
    expect(screen.getAllByText('/tmp/demo').length).toBeGreaterThan(0);

    const tab = screen.getByRole('tab', { name: 'demo' });
    expect(tab).toHaveAttribute('aria-selected', 'true');

    const head = await screen.findByLabelText('Repository HEAD');
    expect(within(head).getByText('main')).toBeInTheDocument();
    expect(within(head).getByText('1234567')).toBeInTheDocument();

    const refs = screen.getByRole('complementary', { name: 'References' });
    expect(await within(refs).findByRole('button', { name: 'Select main' })).toBeInTheDocument();

    const graph = await screen.findByRole('region', { name: 'Commits' });
    expect(await within(graph).findByText('Initial commit')).toBeInTheDocument();
    expect(within(graph).getByLabelText('Lane 1')).toBeInTheDocument();
    expect(within(refs).getByRole('button', { name: /Local Changes/ })).toBeInTheDocument();

    const details = screen.getByRole('complementary', { name: 'Details' });
    expect(
      await within(details).findByRole('heading', { name: 'Initial commit' }),
    ).toBeInTheDocument();
    expect(within(details).getByText('This commit has no file changes.')).toBeInTheDocument();
    expect(eventMocks.listen).toHaveBeenCalledTimes(1);
  });

  it('invalidates only queries affected by repo://changed scopes, including worktree diffs', async () => {
    const user = userEvent.setup();
    let handler: ((event: { payload: RepoChangedEvent }) => void) | undefined;
    eventMocks.listen.mockImplementation(
      (callback: (event: { payload: RepoChangedEvent }) => void) => {
        handler = callback;
        return Promise.resolve(() => undefined);
      },
    );
    mockOpenedDemo();
    render(<App />);

    await user.click(await screen.findByRole('button', { name: /demo/ }));
    const graph = await screen.findByRole('region', { name: 'Commits' });
    await within(graph).findByText('Initial commit');
    await waitFor(() => {
      expect(repositoryStatus).toHaveBeenCalledTimes(1);
      expect(repositoryState).toHaveBeenCalledTimes(1);
      expect(repositoryLog).toHaveBeenCalledTimes(1);
      expect(repositoryRefs).toHaveBeenCalledTimes(1);
    });

    const refs = screen.getByRole('complementary', { name: 'References' });
    await user.click(within(refs).getByRole('button', { name: /Local Changes/ }));
    await waitFor(() => expect(worktreeDiff).toHaveBeenCalledWith('repo-1', 'staged'));
    expect(commitDiff).toHaveBeenCalledTimes(1);

    await waitFor(() => expect(handler).toBeDefined());
    act(() => {
      handler?.({
        payload: { repoId: 'repo-1', scopes: ['status', 'head'], origin: 'watcher' },
      });
    });

    await waitFor(() => {
      expect(repositoryStatus).toHaveBeenCalledTimes(2);
      expect(repositoryState).toHaveBeenCalledTimes(2);
      expect(repositoryLog).toHaveBeenCalledTimes(2);
      expect(repositoryRefs).toHaveBeenCalledTimes(2);
      expect(worktreeDiff).toHaveBeenCalledTimes(4);
    });
    expect(worktreeDiff).toHaveBeenCalledWith('repo-1', 'staged');
    expect(worktreeDiff).toHaveBeenCalledWith('repo-1', 'unstaged');
    expect(commitDiff).toHaveBeenCalledTimes(1);
  });

  it('opens, switches and closes multiple repository tabs', async () => {
    const user = userEvent.setup();
    mockOpenedDemo();
    dialogMocks.open.mockResolvedValue('/tmp/other');
    render(<App />);

    await user.click(await screen.findByRole('button', { name: /demo/ }));
    await screen.findByRole('heading', { name: 'demo' });

    await user.click(screen.getByRole('button', { name: 'Open repository' }));
    await user.click(await screen.findByRole('menuitem', { name: /Open repository/ }));
    await waitFor(() => expect(openRepository).toHaveBeenCalledWith(otherPath));
    expect(await screen.findByRole('heading', { name: 'other' })).toBeInTheDocument();

    const tablist = screen.getByRole('tablist', { name: 'Open repositories' });
    const tabs = within(tablist).getAllByRole('tab');
    expect(tabs.map((tab) => tab.textContent)).toEqual(['demo', 'other']);
    expect(within(tablist).getByRole('tab', { name: 'other' })).toHaveAttribute(
      'aria-selected',
      'true',
    );

    await user.click(within(tablist).getByRole('tab', { name: 'demo' }));
    expect(await screen.findByRole('heading', { name: 'demo' })).toBeInTheDocument();
    expect(within(tablist).getByRole('tab', { name: 'demo' })).toHaveAttribute(
      'aria-selected',
      'true',
    );

    await user.click(screen.getByRole('button', { name: 'Close demo' }));
    expect(closeRepository).toHaveBeenCalledWith('repo-1');
    await waitFor(() =>
      expect(within(tablist).queryByRole('tab', { name: 'demo' })).not.toBeInTheDocument(),
    );
    expect(await screen.findByRole('heading', { name: 'other' })).toBeInTheDocument();
    await waitFor(() =>
      expect(saveSession).toHaveBeenLastCalledWith({
        tabs: [{ path: '/tmp/other', name: 'other' }],
        activePath: '/tmp/other',
      }),
    );

    await user.click(screen.getByRole('button', { name: 'Close other' }));
    expect(closeRepository).toHaveBeenCalledWith('repo-2');
    expect(await screen.findByRole('heading', { name: 'No repository open' })).toBeInTheDocument();
    await waitFor(() =>
      expect(saveSession).toHaveBeenLastCalledWith({ tabs: [], activePath: null }),
    );
  });

  it('restores tabs best-effort, skips invalid repositories and selects the saved active tab', async () => {
    const user = userEvent.setup();
    loadSession.mockResolvedValue({
      status: 'ok',
      data: {
        tabs: [
          { path: '/tmp/demo', name: 'demo' },
          { path: '/tmp/missing', name: 'missing' },
          { path: '/tmp/other', name: 'other' },
        ],
        activePath: '/tmp/other',
      },
    });
    render(<App />);

    expect(await screen.findByRole('heading', { name: 'other' })).toBeInTheDocument();
    expect(
      screen.getByText('Some previously open repositories could not be restored.'),
    ).toBeInTheDocument();
    expect(openRepository).toHaveBeenCalledWith(demoPath);
    expect(openRepository).toHaveBeenCalledWith(missingPath);
    expect(openRepository).toHaveBeenCalledWith(otherPath);

    const tablist = screen.getByRole('tablist', { name: 'Open repositories' });
    expect(within(tablist).getAllByRole('tab')).toHaveLength(2);
    expect(within(tablist).getByRole('tab', { name: 'other' })).toHaveAttribute(
      'aria-selected',
      'true',
    );

    await user.click(within(tablist).getByRole('tab', { name: 'demo' }));
    expect(await screen.findByRole('heading', { name: 'demo' })).toBeInTheDocument();
    await waitFor(() =>
      expect(saveSession).toHaveBeenLastCalledWith({
        tabs: [
          { path: '/tmp/demo', name: 'demo' },
          { path: '/tmp/other', name: 'other' },
        ],
        activePath: '/tmp/demo',
      }),
    );
  });

  it('applies loaded settings and persists theme, density and locale changes', async () => {
    const user = userEvent.setup();
    loadAppSettings.mockResolvedValue({
      status: 'ok',
      data: {
        locale: 'it',
        theme: 'dark',
        density: 'compact',
        palette: 'cobalt',
        checkForUpdates: null,
        inspectorLayout: null,
        sidebarWidth: null,
        graphSplitPct: null,
      },
    });
    render(<App />);

    expect(
      await screen.findByRole('heading', { name: 'Nessun repository aperto' }),
    ).toBeInTheDocument();
    expect(document.documentElement).toHaveClass('dark');
    expect(document.documentElement.dataset.density).toBe('compact');
    expect(document.documentElement.lang).toBe('it');
    expect(saveAppSettings).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Menu applicazione' }));
    await user.click(await screen.findByRole('menuitem', { name: /^Impostazioni(?! repository)/ }));
    const dialog = await screen.findByRole('dialog');
    await user.selectOptions(within(dialog).getByLabelText("Lingua dell'interfaccia"), 'en');
    expect(await within(dialog).findByRole('heading', { name: 'Settings' })).toBeInTheDocument();
    expect(document.documentElement.lang).toBe('en');

    await user.selectOptions(within(dialog).getByLabelText('Theme'), '');
    expect(document.documentElement).not.toHaveClass('dark');

    await user.click(within(dialog).getByRole('button', { name: 'Teal' }));
    expect(document.documentElement.dataset.palette).toBe('teal');

    await user.selectOptions(within(dialog).getByLabelText('Density'), 'comfortable');
    expect(document.documentElement.dataset.density).toBe('comfortable');

    await waitFor(() =>
      expect(saveAppSettings).toHaveBeenLastCalledWith({
        locale: 'en',
        theme: null,
        density: 'comfortable',
        palette: 'teal',
        checkForUpdates: null,
        inspectorLayout: null,
        sidebarWidth: null,
        graphSplitPct: null,
      }),
    );

    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByRole('heading', { name: 'No repository open' })).toBeInTheDocument();
  });

  it('shows a non-fatal notice when saving settings fails', async () => {
    const user = userEvent.setup();
    saveAppSettings.mockResolvedValue({
      status: 'error',
      error: { code: 'io_error', message: 'read-only', details: null },
    });
    render(<App />);
    await screen.findByRole('heading', { name: 'No repository open' });

    await user.click(screen.getByRole('button', { name: 'Application menu' }));
    await user.click(await screen.findByRole('menuitem', { name: /Settings/ }));
    const dialog = await screen.findByRole('dialog');
    await user.selectOptions(within(dialog).getByLabelText('Density'), 'compact');

    await waitFor(() =>
      expect(screen.getByText('Unable to save preferences.')).toBeInTheDocument(),
    );
    expect(
      screen.getByText('Unable to save preferences.').closest('[role="alert"]'),
    ).not.toBeNull();
  });

  it('requests a throttled refresh when the window regains focus', async () => {
    const user = userEvent.setup();
    mockOpenedDemo();
    render(<App />);
    await screen.findByRole('heading', { name: 'No repository open' });

    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    expect(focusRepository).not.toHaveBeenCalled();

    await user.click(await screen.findByRole('button', { name: /demo/ }));
    await screen.findByRole('heading', { name: 'demo' });

    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    await waitFor(() => expect(focusRepository).toHaveBeenCalledWith('repo-1'));
    expect(focusRepository).toHaveBeenCalledTimes(1);

    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    expect(focusRepository).toHaveBeenCalledTimes(1);
  });

  it('toggles between light and dark themes from the settings dialog', async () => {
    const user = userEvent.setup();
    render(<App />);
    await screen.findByRole('heading', { name: 'No repository open' });
    await waitFor(() => expect(document.documentElement.dataset.density).toBe('comfortable'));

    expect(document.documentElement).not.toHaveClass('dark');

    await user.keyboard('{Control>},{/Control}');
    const dialog = await screen.findByRole('dialog', { name: 'Settings' });
    await user.selectOptions(within(dialog).getByLabelText('Theme'), 'dark');
    expect(document.documentElement).toHaveClass('dark');

    await user.selectOptions(within(dialog).getByLabelText('Theme'), 'light');
    expect(document.documentElement).not.toHaveClass('dark');
  });

  it('uses global keyboard shortcuts to open and close repositories', async () => {
    const user = userEvent.setup();
    mockOpenedDemo();
    dialogMocks.open.mockResolvedValue('/tmp/other');
    render(<App />);
    await screen.findByRole('heading', { name: 'No repository open' });

    await user.keyboard('{Control>}o{/Control}');
    await waitFor(() => expect(openRepository).toHaveBeenCalledWith(otherPath));
    expect(await screen.findByRole('heading', { name: 'other' })).toBeInTheDocument();

    await user.keyboard('{Control>}w{/Control}');
    expect(closeRepository).toHaveBeenCalledWith('repo-2');
    expect(await screen.findByRole('heading', { name: 'No repository open' })).toBeInTheDocument();

    await user.keyboard('{Control>},{/Control}');
    expect(await screen.findByRole('dialog', { name: 'Settings' })).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('opens About and Keyboard shortcuts dialogs from the top-left application menu', async () => {
    const user = userEvent.setup();
    render(<App />);
    await screen.findByRole('heading', { name: 'No repository open' });

    expect(screen.queryByRole('button', { name: 'Settings' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Application menu' }));
    await user.click(await screen.findByRole('menuitem', { name: /About Rametto/ }));
    const aboutDialog = await screen.findByRole('dialog', { name: 'About Rametto' });
    expect(within(aboutDialog).getByText(/GPL-3.0-or-later/)).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    await user.click(screen.getByRole('button', { name: 'Application menu' }));
    await user.click(await screen.findByRole('menuitem', { name: /Keyboard shortcuts/ }));
    const shortcutsDialog = await screen.findByRole('dialog', { name: 'Keyboard shortcuts' });
    expect(within(shortcutsDialog).getByText('Ctrl/Cmd+,')).toBeInTheDocument();
    expect(within(shortcutsDialog).getByText('Ctrl/Cmd+Q')).toBeInTheDocument();
  });

  it('initializes and clones repositories from the empty picker dialogs', async () => {
    const user = userEvent.setup();
    initRepository.mockResolvedValue({ status: 'ok', data: demoRepository });
    cloneRepository.mockResolvedValue({ status: 'ok', data: otherRepository });
    render(<App />);
    await screen.findByRole('heading', { name: 'No repository open' });

    await user.click(screen.getByRole('button', { name: 'Initialize repository' }));
    const initDialog = await screen.findByRole('dialog', { name: 'Initialize repository' });
    await user.type(within(initDialog).getByLabelText('Folder'), '/tmp/demo');
    await user.click(within(initDialog).getByRole('button', { name: 'Initialize' }));
    await waitFor(() =>
      expect(initRepository).toHaveBeenCalledWith({
        path: demoPath,
        initialBranch: 'main',
      }),
    );
    expect(await screen.findByRole('heading', { name: 'demo' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Close demo' }));
    await screen.findByRole('heading', { name: 'No repository open' });

    await user.click(screen.getByRole('button', { name: 'Clone repository' }));
    const cloneDialog = await screen.findByRole('dialog', { name: 'Clone repository' });
    await user.type(
      within(cloneDialog).getByLabelText('Repository URL'),
      'https://github.com/gmstyle/other.git',
    );
    expect(within(cloneDialog).getByLabelText('Folder name')).toHaveValue('other');
    await user.type(within(cloneDialog).getByLabelText('Parent folder'), '/tmp');
    expect(within(cloneDialog).getByText('Will clone into /tmp/other')).toBeInTheDocument();
    await user.click(within(cloneDialog).getByRole('button', { name: 'Clone' }));
    await waitFor(() =>
      expect(cloneRepository).toHaveBeenCalledWith(
        {
          url: 'https://github.com/gmstyle/other.git',
          destination: otherPath,
          branch: null,
          depth: null,
        },
        expect.anything(),
      ),
    );
    expect(await screen.findByRole('heading', { name: 'other' })).toBeInTheDocument();
  });

  it('does not close the active tab when Ctrl+W is pressed inside an editable field', async () => {
    const user = userEvent.setup();
    mockOpenedDemo();
    render(<App />);

    await user.click(await screen.findByRole('button', { name: /demo/ }));
    const search = await screen.findByLabelText('Filter references');
    await user.click(search);
    await user.keyboard('{Control>}w{/Control}');

    expect(closeRepository).not.toHaveBeenCalled();
    expect(screen.getByRole('heading', { name: 'demo' })).toBeInTheDocument();
  });

  it('shows the shortcuts tooltip on focus in the minimal footer', async () => {
    const user = userEvent.setup();
    mockOpenedDemo();
    render(<App />);
    await user.click(await screen.findByRole('button', { name: /demo/ }));
    const footer = await screen.findByRole('contentinfo');
    expect(within(footer).getByText('/tmp/demo')).toBeInTheDocument();

    const shortcutsBtn = within(footer).getByRole('button', { name: 'Keyboard shortcuts' });
    await user.hover(shortcutsBtn);
    await waitFor(
      () => {
        expect(screen.getByRole('tooltip')).toHaveTextContent('Keyboard shortcuts');
      },
      { timeout: 1500 },
    );
  });

  it('suppresses native contextmenu on non-editable shell areas but keeps it on inputs', async () => {
    const user = userEvent.setup();
    mockOpenedDemo();
    render(<App />);

    await user.click(await screen.findByRole('button', { name: /demo/ }));
    const search = await screen.findByLabelText('Filter references');

    const inputEvent = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    search.dispatchEvent(inputEvent);
    expect(inputEvent.defaultPrevented).toBe(false);

    const header = screen.getAllByRole('banner')[0]!;
    const shellEvent = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    header.dispatchEvent(shellEvent);
    expect(shellEvent.defaultPrevented).toBe(true);
  });

  it('checks for updates on startup only when explicitly opted in', async () => {
    const checkForUpdates = vi.mocked(commands.checkForUpdates);
    checkForUpdates.mockResolvedValue({
      status: 'ok',
      data: {
        status: 'available',
        currentVersion: '0.2.0',
        latestVersion: '0.2.1',
        releaseUrl: 'https://github.com/gmstyle/rametto/releases/tag/v0.2.1',
        notes: 'New release',
        checkedAt: 1700000002,
        channel: 'appImage',
        canAutoUpdate: true,
      },
    });
    vi.mocked(commands.loadAppSettings).mockResolvedValueOnce({
      status: 'ok',
      data: {
        locale: 'en',
        theme: 'dark',
        density: 'comfortable',
        palette: 'cobalt',
        checkForUpdates: true,
        inspectorLayout: 'right',
        sidebarWidth: null,
        graphSplitPct: null,
      },
    });

    render(<App />);
    expect(
      await screen.findByText('Version 0.2.1 is available (current: 0.2.0).'),
    ).toBeInTheDocument();
    expect(checkForUpdates).toHaveBeenCalledTimes(1);
  });

  it('does not check for updates on startup when opt-in is disabled', async () => {
    const checkForUpdates = vi.mocked(commands.checkForUpdates);
    checkForUpdates.mockClear();

    render(<App />);
    await screen.findByRole('heading', { name: 'No repository open' });
    expect(checkForUpdates).not.toHaveBeenCalled();
  });
});
