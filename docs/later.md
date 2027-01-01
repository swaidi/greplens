# Left for later

Improvements noticed while working on something else. Take one when an update already touches that code.

- `profiles/` holds skills under an older name. Rename the module; keep the stored folder name.
- `main.py`, `Workspace.tsx` and `i18n.ts` are large. Split the part being changed, not the whole file.
- The interface now runs a few tests (vitest). Widen coverage as screens are changed.
- About 70 fire-and-forget calls are marked `void` so `no-floating-promises` passes. They log a failure to the
  console but tell the user nothing. When one of these screens is changed, route its call through a helper that
  shows the user a short failure notice.
- `vite` needs a major upgrade; the current one is behind on fixes to its development server. It is not part of the app.
