# Left for later

Improvements noticed while working on something else. Take one when an update already touches that code.

- `profiles/` holds skills under an older name. Rename the module; keep the stored folder name.
- `main.py`, `Workspace.tsx` and `i18n.ts` are large. Split the part being changed, not the whole file.
- The interface has no automatic tests, only type checks and the linter.
- About 70 calls in the interface do not handle a failure themselves. A linter rule can find them
  (`no-floating-promises`).
- `vite` needs a major upgrade; the current one is behind on fixes to its development server. It is not part of the app.
