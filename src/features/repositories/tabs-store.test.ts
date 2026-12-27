import { describe, expect, it } from 'vitest';

import { createTabsStore } from './tabs-store-context';
import { makeRepository } from '@/test/fixtures';

describe('repository tabs store', () => {
  it('opens, deduplicates by repository identity or root, activates and closes tabs', () => {
    const store = createTabsStore();
    const demo = makeRepository('repo-1', 'demo');
    const other = makeRepository('repo-2', 'other');

    store.getState().openTab(demo);
    store.getState().openTab(other);
    expect(store.getState().tabs.map((tab) => tab.repoId)).toEqual(['repo-1', 'repo-2']);
    expect(store.getState().activeRepoId).toBe('repo-2');

    store.getState().activateTab('repo-1');
    expect(store.getState().activeRepoId).toBe('repo-1');

    store.getState().activateTab('missing');
    expect(store.getState().activeRepoId).toBe('repo-1');

    const renamed = { ...demo, repoId: 'repo-1b', name: 'renamed' };
    store.getState().openTab(renamed);
    expect(store.getState().tabs).toHaveLength(2);
    expect(store.getState().tabs[0]?.name).toBe('renamed');
    expect(store.getState().activeRepoId).toBe('repo-1b');

    store.getState().closeTab('repo-1b');
    expect(store.getState().tabs.map((tab) => tab.repoId)).toEqual(['repo-2']);
    expect(store.getState().activeRepoId).toBe('repo-2');

    store.getState().closeTab('repo-2');
    expect(store.getState().tabs).toEqual([]);
    expect(store.getState().activeRepoId).toBeNull();

    store.getState().setTabs([demo], 'repo-1');
    expect(store.getState().tabs).toEqual([demo]);
    expect(store.getState().activeRepoId).toBe('repo-1');
  });

  it('activates the last tab when closing an inactive last tab and leaves active unchanged otherwise', () => {
    const store = createTabsStore();
    const first = makeRepository('repo-1', 'first');
    const second = makeRepository('repo-2', 'second');
    store.getState().setTabs([first, second], 'repo-1');

    store.getState().closeTab('repo-2');
    expect(store.getState().activeRepoId).toBe('repo-1');
    expect(store.getState().tabs.map((tab) => tab.repoId)).toEqual(['repo-1']);

    store.getState().setTabs([first, second], 'repo-2');
    store.getState().closeTab('repo-1');
    expect(store.getState().activeRepoId).toBe('repo-2');
  });

  it('merges restored session tabs without dropping manually opened repositories', () => {
    const store = createTabsStore();
    const restoredA = makeRepository('repo-a', 'alpha');
    const restoredB = makeRepository('repo-b', 'beta');
    const manual = makeRepository('repo-c', 'gamma');

    store.getState().openTab(manual);
    store.getState().mergeRestoredTabs([restoredA, restoredB], restoredA.root.display);

    expect(store.getState().tabs.map((tab) => tab.repoId)).toEqual(['repo-a', 'repo-b', 'repo-c']);
    expect(store.getState().activeRepoId).toBe('repo-c');

    const empty = createTabsStore();
    empty.getState().mergeRestoredTabs([restoredA, restoredB], restoredB.root.display);
    expect(empty.getState().tabs.map((tab) => tab.repoId)).toEqual(['repo-a', 'repo-b']);
    expect(empty.getState().activeRepoId).toBe('repo-b');
  });
});
