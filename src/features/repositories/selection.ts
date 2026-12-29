/** What the right-hand detail pane is currently inspecting. */
export type Selection =
  | { kind: 'changes' }
  | { kind: 'commit'; oid: string }
  | { kind: 'stash'; index: number; oid: string; message: string }
  | null;
