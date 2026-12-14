# PowerBeat X music player

Formerly Pulse. Keep `name` (`pulse-player`) and `appId` in `package.json` as they are: users' settings and playlists live in `%APPDATA%\pulse-player`, and the installer needs the same `appId` to replace older versions.

## Run
`npm start`

## Build
Two editions (see README, "Selling it"):
- `npm run dist`: personal edition, no licence: `PowerBeat-X-Personal-Setup-<version>.exe` and the portable `PowerBeat-X-Personal-<version>.exe` in `dist`.
- `npm run dist:paid`: paid edition (3-day trial, then a licence key per PC): `PowerBeat-X-Setup-<version>.exe` in `dist`.
- `npm run release`: the paid edition, published to the private `powerbeat-x-releases` repo; then check the release has the installer, `.blockmap` and `latest.yml`.
Build the personal edition before or after a paid release, never between building and publishing it.

## Release
After a build, copy the current version's files into the releases folder (`$env:RELEASES_DIR`; on this PC `D:\01.Personal-Work\Projects\GIT-Repos\02.Releases`), keeping only the latest:
- personal installer and portable exe → `Free Installers\PowerBeat X`
- paid installer → `Paid Installers\PowerBeat X`

Create the folders if they're missing.

## Licensing
Product `powerbeat-x` in the License Issuer (`PB1` keys, ECDSA P-256). The public key is in `desktop/license-key.js` and `desktop/guard.js`; `desktop/license-core.js` must stay identical to the Issuer's. Try the paid edition from source with `$env:POWERBEAT_EDITION = 'paid'`.

## Version bump
Update `version` in `package.json` before building a release.

## Commit
Ask me which branch, then commit and push.
