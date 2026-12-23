# Keys go to the Linux keyring, with a file as fallback

On Linux, keys were kept in a file that only the user can open but that is not encrypted. They now go to the system
keyring. Without one, GrepLens still uses the file and says that it is not encrypted. Keys in the file move once a
keyring is open: each is saved, read back and compared, and the file is deleted only when all of them match.

A locked keyring is not the same as no keyring: GrepLens asks the user to unlock it and never falls back to the file.
Only an action that needs the key opens the system's window, not showing the status.

## Considered options

- **Keep only the file:** several paid keys would sit unencrypted together.
- **Require a keyring:** online AI would be unavailable on Linux systems that have none.

## Consequences

Versions before 0.4.0 do not look in the keyring. After going back to one, the key has to be pasted again.
