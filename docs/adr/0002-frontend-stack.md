# ADR 0002 — Frontend stack

- Status: Accepted (M0)
- Date: 2026-12-26

## Context

The UI is a desktop, keyboard-first Git client with large virtualized views
(commit graph, diffs), a command palette, light/dark themes and English/Italian
localization. It must stay responsive while Rust performs blocking Git work and
must keep backend state separate from ephemeral UI state.

## Decision

- **React 19** function components and hooks only, **TypeScript** in strict mode
  (`strict`, `noUncheckedIndexedAccess`, `verbatimModuleSyntax`), **Vite** as
  build/dev server.
- **TanStack Query v5** owns all backend state fetched through typed Tauri
  commands. Query keys are feature-scoped and include the repository id. Results
  are invalidated by `repo://changed` scopes and mutation outcomes.
- **Zustand v5** owns only ephemeral UI state (tabs/layout, theme preference,
  palette visibility). Persistent settings are loaded from the Rust store and
  mirrored into stores at runtime; critical state is never persisted in
  `localStorage`.
- **Tailwind CSS v4** with CSS-first configuration and semantic CSS variables
  (colors, radii, typography, spacing). Light and dark themes are driven by
  tokens on `:root` and `.dark`; density is a token scale. No ad-hoc palette
  classes in feature code.
- **Radix Primitives** (unified `radix-ui` package) for accessible unstyled
  behaviors; see ADR 0004. **Lucide** icons.
- **TanStack Virtual** for long commit lists and diffs; **Shiki** for read-only
  syntax highlighting under the limits in ADR 0009.
- **i18next + react-i18next** with JSON catalogs (`en` source, `it` translation)
  and typed keys via module augmentation; see ADR 0010.
- Feature-based folders: `src/app`, `src/features/<feature>`,
  `src/components/ui`, `src/lib`, `src/locales`, `src/styles`. No business logic
  in components; Tauri command calls live behind feature API adapters.
- Error boundaries isolate major areas; heavy panels are lazy-loaded.

## Consequences

- Clear ownership: backend data vs ephemeral UI state vs persisted settings.
- Rust stays the source of truth for DTOs through `tauri-specta` generated
  bindings (not committed).
- Frontend tests use Vitest + Testing Library with jsdom; Tauri IPC is mocked at
  the bindings boundary.

## Alternatives considered

- **Redux Toolkit**: capable, but heavier and overlaps with Query + Zustand for
  this app's needs.
- **SWR**: minimal, but TanStack Query's invalidation, mutation and infinite
  query APIs fit the graph/diff pagination better.
- **CSS-in-JS / component library**: rejected to keep a distinctive calm visual
  identity and predictable bundle size with token-driven Tailwind.
