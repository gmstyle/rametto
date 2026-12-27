# ADR 0004 — UI primitives: Radix Primitives

- Status: Accepted (M0)
- Date: 2026-12-26

## Context

Rametto needs accessible unstyled primitives (menus, dialogs, tooltips,
popovers, tabs) that fit a custom token-based design system. The plan required
an M0 choice between Radix and Base UI based on accessibility, maintenance and
styling fit.

## Decision

Use **Radix Primitives** through the unified `radix-ui` package, wrapped by
project-owned components in `src/components/ui/`.

Rationale from the M0 spike:

- Mature, stable composition API (`asChild`, `Portal`, controlled/uncontrolled
  parts) with well-documented WAI-ARIA behavior and focus management.
- Unified package provides consistent versioning and broad component coverage
  for the M2/M3 surfaces (Dialog, DropdownMenu, ContextMenu, Popover, Tooltip,
  Tabs, Toast).
- Works cleanly with Tailwind v4 tokens and CVA variants; no styling lock-in.
- Large production ecosystem and predictable maintenance for the v0.1 window.

Base UI (`@base-ui/react`) was evaluated and is a credible future option: it
has a modern `render` composition API and active development, but Radix's stable
API and ecosystem reduce delivery risk for v0.1.

## Consequences

- Primitives are imported only from `radix-ui`; feature code uses our wrappers,
  not raw primitives, so components can be re-styled or swapped later.
- Every primitive wrapper preserves ARIA attributes, accessible names, focus
  visibility and keyboard behavior; icon-only buttons require labels.
- The M0 shell includes a Button (`Slot` support) and a Tooltip-wrapped theme
  toggle to validate the integration. Revisit Base UI at a major version if it
  offers concrete accessibility/maintenance advantages.
