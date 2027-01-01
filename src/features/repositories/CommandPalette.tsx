import { Search } from 'lucide-react';
import { useEffect, useMemo, useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import type { RemoteWebInfoDto, SearchResultDto } from '@/lib/bindings';
import { commandErrorMessageKey } from '@/lib/errors';

import { useRepositorySearch } from './queries';
import { isMergeRequestProvider } from './web-links';
import { usePreferencesContext } from '../settings/preferences-context';

interface CommandPaletteProps {
  /** Repository identifier used for global search. */
  repoId: string;
  /** Whether the palette is open. */
  open: boolean;
  /** Opens or closes the palette. */
  onOpenChange: (open: boolean) => void;
  /** Selects the working-tree changes row. */
  onSelectChanges: () => void;
  /** Selects a commit in the workspace. */
  onSelectCommit: (oid: string) => void;
  /** Opens the repository picker. */
  onOpenRepository: () => void;
  /** Opens the clone repository dialog. */
  onCloneRepository?: () => void;
  /** Opens the initialize repository dialog. */
  onInitRepository?: () => void;
  /** Opens the keyboard shortcuts dialog. */
  onShowShortcuts: () => void;
  /** Optional handler to open diagnostics and check for updates. */
  onCheckForUpdates?: () => void;
  /** Optional fetch command handler. */
  onFetch?: () => void;
  /** Optional pull command handler. */
  onPull?: () => void;
  /** Optional push command handler. */
  onPush?: () => void;
  /** Optional reflog dialog opener. */
  onOpenReflog?: () => void;
  /** Optional continue in-progress operation handler. */
  onContinueOperation?: () => void;
  /** Optional abort in-progress operation handler. */
  onAbortOperation?: () => void;
  /** Optional skip commit in active operation handler. */
  onSkipOperation?: () => void;
  /** Optional external terminal launcher. */
  onOpenInTerminal?: () => void;
  /** Optional external editor launcher. */
  onOpenInEditor?: () => void;
  /** Optional file manager launcher. */
  onRevealInFileManager?: () => void;
  /** Optional copy repository path action. */
  onCopyRepoPath?: () => void;
  /** Optional repository settings dialog opener. */
  onOpenRepoSettings?: () => void;
  /** Optional worktree creation dialog opener. */
  onAddWorktree?: () => void;
  /** Optional update all submodules handler. */
  onUpdateSubmodules?: () => void;
  /** Optional handler to apply a `.patch` file from disk. */
  onApplyPatch?: () => void;
  /** Optional handler to export the active commit as a `.patch` file. */
  onExportCommitPatch?: () => void;
  /** Primary hosted remote web link metadata, when detected. */
  webRemote?: RemoteWebInfoDto | null;
  /** Opens the repository root on the detected hosting provider. */
  onOpenRepoOnWeb?: () => void;
  /** Copies the repository web URL to the clipboard. */
  onCopyRepoWebLink?: () => void;
  /** Opens the active commit on the detected hosting provider. */
  onOpenCommitOnWeb?: () => void;
  /** Opens the create PR/MR browser page for the current branch. */
  onCreatePrOnWeb?: () => void;
}

interface PaletteCommand {
  id: string;
  label: string;
  run: () => void;
}

type PaletteItem =
  | { kind: 'command'; key: string; command: PaletteCommand }
  | { kind: 'result'; key: string; result: SearchResultDto };

function resultKindLabelKey(
  kind: SearchResultDto['kind'],
):
  | 'palette.kinds.commit'
  | 'palette.kinds.localBranch'
  | 'palette.kinds.remoteBranch'
  | 'palette.kinds.tag' {
  switch (kind) {
    case 'commit':
      return 'palette.kinds.commit';
    case 'localBranch':
      return 'palette.kinds.localBranch';
    case 'remoteBranch':
      return 'palette.kinds.remoteBranch';
    case 'tag':
      return 'palette.kinds.tag';
  }
}

/** Keyboard-driven command palette with local commands and global search. */
export function CommandPalette(props: CommandPaletteProps) {
  const { t } = useTranslation();
  return (
    <Dialog
      open={props.open}
      onOpenChange={props.onOpenChange}
      title={t('palette.title')}
      description={t('palette.description')}
      className="w-[min(40rem,calc(100vw-2rem))]"
    >
      {props.open ? <CommandPaletteContent {...props} /> : null}
    </Dialog>
  );
}

function CommandPaletteContent({
  repoId,
  onOpenChange,
  onSelectChanges,
  onSelectCommit,
  onOpenRepository,
  onCloneRepository,
  onInitRepository,
  onShowShortcuts,
  onCheckForUpdates,
  onFetch,
  onPull,
  onPush,
  onOpenReflog,
  onOpenRepoSettings,
  onAddWorktree,
  onUpdateSubmodules,
  onApplyPatch,
  onExportCommitPatch,
  onContinueOperation,
  onAbortOperation,
  onSkipOperation,
  onOpenInTerminal,
  onOpenInEditor,
  onRevealInFileManager,
  onCopyRepoPath,
  webRemote = null,
  onOpenRepoOnWeb,
  onCopyRepoWebLink,
  onOpenCommitOnWeb,
  onCreatePrOnWeb,
}: CommandPaletteProps) {
  const { t } = useTranslation();
  const preferences = usePreferencesContext();
  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const density = preferences.preferences.density ?? 'comfortable';

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(query.trim());
    }, 180);
    return () => window.clearTimeout(timer);
  }, [query]);

  const searchQuery = useRepositorySearch(repoId, debouncedQuery);
  const searchErrorKey = commandErrorMessageKey(searchQuery.error);
  const results = useMemo(
    () => searchQuery.data?.pages.flatMap((page) => page.results) ?? [],
    [searchQuery.data],
  );

  const commands = useMemo<PaletteCommand[]>(
    () => [
      {
        id: 'changes',
        label: t('palette.commands.changes'),
        run: onSelectChanges,
      },
      ...(onFetch ? [{ id: 'fetch', label: t('palette.commands.fetch'), run: onFetch }] : []),
      ...(onPull ? [{ id: 'pull', label: t('palette.commands.pull'), run: onPull }] : []),
      ...(onPush ? [{ id: 'push', label: t('palette.commands.push'), run: onPush }] : []),
      ...(onOpenReflog
        ? [{ id: 'reflog', label: t('palette.commands.reflog'), run: onOpenReflog }]
        : []),
      ...(onAddWorktree
        ? [{ id: 'add-worktree', label: t('palette.commands.addWorktree'), run: onAddWorktree }]
        : []),
      ...(onUpdateSubmodules
        ? [
            {
              id: 'update-submodules',
              label: t('palette.commands.updateSubmodules'),
              run: onUpdateSubmodules,
            },
          ]
        : []),
      ...(onApplyPatch
        ? [
            {
              id: 'apply-patch',
              label: t('patch.applyFile'),
              run: onApplyPatch,
            },
          ]
        : []),
      ...(onExportCommitPatch
        ? [
            {
              id: 'export-commit-patch',
              label: t('patch.exportCommit'),
              run: onExportCommitPatch,
            },
          ]
        : []),
      ...(onContinueOperation
        ? [
            {
              id: 'continue-operation',
              label: t('palette.commands.continueOperation'),
              run: onContinueOperation,
            },
          ]
        : []),
      ...(onSkipOperation
        ? [
            {
              id: 'skip-operation',
              label: t('palette.commands.skipOperation'),
              run: onSkipOperation,
            },
          ]
        : []),
      ...(onAbortOperation
        ? [
            {
              id: 'abort-operation',
              label: t('palette.commands.abortOperation'),
              run: onAbortOperation,
            },
          ]
        : []),
      {
        id: 'open',
        label: t('palette.commands.openRepository'),
        run: onOpenRepository,
      },
      ...(onOpenInTerminal
        ? [
            {
              id: 'open-terminal',
              label: t('palette.commands.openInTerminal'),
              run: onOpenInTerminal,
            },
          ]
        : []),
      ...(onOpenInEditor
        ? [
            {
              id: 'open-editor',
              label: t('palette.commands.openInEditor'),
              run: onOpenInEditor,
            },
          ]
        : []),
      ...(onRevealInFileManager
        ? [
            {
              id: 'reveal-file-manager',
              label: t('palette.commands.revealInFileManager'),
              run: onRevealInFileManager,
            },
          ]
        : []),
      ...(onCopyRepoPath
        ? [
            {
              id: 'copy-repo-path',
              label: t('palette.commands.copyRepoPath'),
              run: onCopyRepoPath,
            },
          ]
        : []),
      ...(webRemote && onOpenRepoOnWeb
        ? [
            {
              id: 'open-repo-web',
              label: t('webLinks.openRepoOnProvider', { provider: webRemote.providerLabel }),
              run: onOpenRepoOnWeb,
            },
          ]
        : []),
      ...(webRemote && onCopyRepoWebLink
        ? [
            {
              id: 'copy-repo-web',
              label: t('webLinks.copyRepoLink', { provider: webRemote.providerLabel }),
              run: onCopyRepoWebLink,
            },
          ]
        : []),
      ...(webRemote && onOpenCommitOnWeb
        ? [
            {
              id: 'open-commit-web',
              label: t('webLinks.openCommitOnProvider', { provider: webRemote.providerLabel }),
              run: onOpenCommitOnWeb,
            },
          ]
        : []),
      ...(webRemote && onCreatePrOnWeb
        ? [
            {
              id: 'create-pr-web',
              label: t(
                isMergeRequestProvider(webRemote.provider)
                  ? 'webLinks.createMr'
                  : 'webLinks.createPr',
                { provider: webRemote.providerLabel },
              ),
              run: onCreatePrOnWeb,
            },
          ]
        : []),
      ...(onCloneRepository
        ? [
            {
              id: 'clone-repository',
              label: t('palette.commands.cloneRepository'),
              run: onCloneRepository,
            },
          ]
        : []),
      ...(onInitRepository
        ? [
            {
              id: 'init-repository',
              label: t('palette.commands.initRepository'),
              run: onInitRepository,
            },
          ]
        : []),
      ...(onOpenRepoSettings
        ? [
            {
              id: 'repo-settings',
              label: t('palette.commands.repoSettings'),
              run: onOpenRepoSettings,
            },
          ]
        : []),
      {
        id: 'theme',
        label: t('palette.commands.toggleTheme'),
        run: preferences.toggleTheme,
      },
      {
        id: 'density',
        label: t('palette.commands.toggleDensity'),
        run: () => preferences.setDensity(density === 'compact' ? 'comfortable' : 'compact'),
      },
      {
        id: 'shortcuts',
        label: t('palette.commands.shortcuts'),
        run: onShowShortcuts,
      },
      ...(onCheckForUpdates
        ? [
            {
              id: 'check-for-updates',
              label: t('palette.commands.checkForUpdates'),
              run: onCheckForUpdates,
            },
          ]
        : []),
    ],
    [
      density,
      onAbortOperation,
      onApplyPatch,
      onCheckForUpdates,
      onCloneRepository,
      onContinueOperation,
      onExportCommitPatch,
      onCopyRepoPath,
      onFetch,
      onInitRepository,
      onOpenInEditor,
      onOpenInTerminal,
      onOpenReflog,
      onOpenRepoSettings,
      onAddWorktree,
      onUpdateSubmodules,
      onOpenRepository,
      onOpenCommitOnWeb,
      onOpenRepoOnWeb,
      onCopyRepoWebLink,
      onCreatePrOnWeb,
      onPull,
      onPush,
      onRevealInFileManager,
      onSelectChanges,
      onShowShortcuts,
      onSkipOperation,
      preferences,
      t,
      webRemote,
    ],
  );

  const filteredCommands = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) {
      return commands;
    }
    return commands.filter((command) => command.label.toLowerCase().includes(needle));
  }, [commands, query]);

  const items = useMemo<PaletteItem[]>(
    () => [
      ...filteredCommands.map<PaletteItem>((command) => ({
        kind: 'command',
        key: `command:${command.id}`,
        command,
      })),
      ...results.map<PaletteItem>((result) => ({
        kind: 'result',
        key: `result:${result.kind}:${result.oid}:${result.title}`,
        result,
      })),
    ],
    [filteredCommands, results],
  );
  const activeIndex = Math.min(selectedIndex, Math.max(items.length - 1, 0));

  const activate = (item: PaletteItem | undefined) => {
    if (!item) {
      return;
    }
    if (item.kind === 'command') {
      item.command.run();
    } else {
      onSelectCommit(item.result.oid);
    }
    setQuery('');
    setDebouncedQuery('');
    setSelectedIndex(0);
    onOpenChange(false);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setSelectedIndex((current) => Math.min(current + 1, Math.max(items.length - 1, 0)));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setSelectedIndex((current) => Math.max(current - 1, 0));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      activate(items[activeIndex]);
    }
  };

  const searching = debouncedQuery.length > 0;

  return (
    <div className="flex flex-col gap-3">
      <div className="relative">
        <Search
          aria-hidden
          className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
        />
        <Input
          autoFocus
          role="combobox"
          aria-label={t('palette.inputLabel')}
          aria-expanded="true"
          aria-controls="command-palette-list"
          aria-autocomplete="list"
          aria-activedescendant={
            items[activeIndex] ? `palette-item-${String(activeIndex)}` : undefined
          }
          placeholder={t('palette.placeholder')}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setSelectedIndex(0);
          }}
          onKeyDown={handleKeyDown}
          className="pl-9"
        />
      </div>

      <div
        id="command-palette-list"
        role="listbox"
        aria-label={t('palette.resultsLabel')}
        className="flex max-h-80 flex-col gap-1 overflow-auto"
      >
        {items.map((item, index) => {
          const selected = index === activeIndex;
          if (item.kind === 'command') {
            return (
              <button
                key={item.key}
                id={`palette-item-${String(index)}`}
                type="button"
                role="option"
                aria-selected={selected}
                onClick={() => activate(item)}
                className={`flex items-center justify-between gap-2 rounded-md px-2.5 py-2 text-left text-sm transition-colors ${
                  selected ? 'bg-accent text-accent-foreground' : 'hover:bg-accent'
                }`}
              >
                <span>{item.command.label}</span>
                {item.command.id === 'open' ? (
                  <span className="text-xs text-muted-foreground">Ctrl+O</span>
                ) : null}
              </button>
            );
          }
          return (
            <button
              key={item.key}
              id={`palette-item-${String(index)}`}
              type="button"
              role="option"
              aria-selected={selected}
              onClick={() => activate(item)}
              className={`flex items-center gap-2 rounded-md px-2.5 py-2 text-left text-sm transition-colors ${
                selected ? 'bg-accent text-accent-foreground' : 'hover:bg-accent'
              }`}
            >
              <Badge variant="outline" className="shrink-0">
                {t(resultKindLabelKey(item.result.kind))}
              </Badge>
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium">{item.result.title}</span>
                <span className="block truncate text-xs text-muted-foreground">
                  {item.result.subtitle}
                </span>
              </span>
            </button>
          );
        })}

        {items.length === 0 && !searching ? (
          <p className="px-2 py-3 text-sm text-muted-foreground">{t('palette.noCommands')}</p>
        ) : null}
        {items.length === 0 && searching && searchQuery.isPending ? (
          <p role="status" className="px-2 py-3 text-sm text-muted-foreground">
            {t('palette.searching')}
          </p>
        ) : null}
        {searchQuery.isError ? (
          <p role="alert" className="px-2 py-3 text-sm text-danger">
            {t(searchErrorKey ?? 'palette.searchError')}
          </p>
        ) : null}
        {searching &&
        searchQuery.isSuccess &&
        results.length === 0 &&
        filteredCommands.length === 0 ? (
          <p className="px-2 py-3 text-sm text-muted-foreground">{t('palette.noResults')}</p>
        ) : null}
      </div>

      {searching && searchQuery.hasNextPage ? (
        <div className="flex justify-center">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={searchQuery.isFetchingNextPage}
            onClick={() => void searchQuery.fetchNextPage()}
          >
            {searchQuery.isFetchingNextPage ? t('palette.loadingMore') : t('palette.loadMore')}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
