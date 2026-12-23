# Custom addresses need https, except on the user's own devices

A custom address receives the key and the document text, so an internet address must use `https`. Plain `http` is
accepted only for this computer and private network addresses, so that a home AI server works without a certificate. The
user confirms the exact address first. A device on the network is still another device: a workspace marked "Keep on this
computer" does not use it.

## Considered options

- **https everywhere:** safer on the local network, but most people cannot set up a certificate at home.
- **Any address with a warning:** a mistyped or false address would receive the key unprotected.
