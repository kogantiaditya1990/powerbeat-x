# Pulse music player

## Run
`npm start`

## Build
`npm run dist` makes the installer (`Pulse Setup <version>.exe`) and the portable exe (`Pulse <version>.exe`) in `dist`.

## Release
After a build, copy the installer and the portable exe for the current version into:

`$env:RELEASES_DIR\Free Installers\Pulse Player`

- Create the folder if it's missing.
- `RELEASES_DIR` is the base folder. On this PC it is `D:\01.Personal-Work\Projects\GIT-Repos\02.Releases`.

## Version bump
Update `version` in `package.json` before building a release.

## Commit
Ask me which branch, then commit and push.
