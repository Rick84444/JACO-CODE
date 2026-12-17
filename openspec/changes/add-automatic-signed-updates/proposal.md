# Automatic signed updates

## Why
Users had to update by hand. The Windows signed update path existed but could not work: no key was pinned,
releases carried no update payload, manifests expired after 7 days and nothing started an install.

## What changes
- A publisher key (`jaco-update-2026`) is pinned; the private key exists only as the Actions secret.
- The Windows release publishes a signed payload of the installed layout.
- The health guardian installs a published newer version when JACO is idle, with the existing verify and rollback.
- Installed JACO Lite stages a newer build whose `latest.json` is signed; it is used from the next start.
- `JACO_AUTO_UPDATE=0` turns both off.

## Out of scope
Android APK, zip/git installations of Lite (notice only), Authenticode signing of Setup.exe, releasing a version.
