# Releasing

Release `vX.Y.Z` (example `v0.2.0`). **Do not create a tag or a GitHub Release as part of release
*preparation*;** this document describes the actual release after the version-bump PR is ready.
T11 prepared v0.2.0 but created no tag / release. Packaging details: [docs/packaging.md](packaging.md).

## Prerequisites

- `main` is green: **CI `check` + `e2e`** (and `package` from a previous `workflow_dispatch`, if you
  want a dry run). `typecheck`, `lint`, `npm test`, `npm run test:e2e`, no new warnings.
- Clean tree. Owner approval. Windows packaging runs on **GitHub Actions only** (not on a local PC;
  disk-usage policy; AGENTS "GitHub Actions heavy"). No release artifacts are built locally.
- Bundled-font + third-party notices current (`THIRD_PARTY_NOTICES.md`, `src/renderer/assets/fonts/*`);
  app license is **GPL-3.0-or-later** (`LICENSE`, shipped byte-identical in the package); no Blender
  assets/code.
- **GPL source offer:** source for each release = the tagged commit + the source archive GitHub
  attaches automatically to each release. Keep the repository public, or provide the source another
  way when distributing binaries.
- `docs/RELEASING.md`, `docs/packaging.md`, `README.md`, `CHANGELOG.md` match version; electron-builder
  artifact names derive from `${version}` (no hard-coded old version).
- Manual-only checks in [`docs/manual-checklist.md`](manual-checklist.md) are complete for this
  release (IME, drag smoothness, high-DPI sharpness, tab scrolling, extra-window restore, installer
  localization/keyboard access). Keep the unchecked items in the release PR until the owner verifies
  them.

## 1. Prepare + merge

1. Create `task/release-vX.Y.Z` (or task branch) from `main`.
2. Bump `version` in **`package.json` + `package-lock.json`, in the same commit.** Either:

   ```
   npm version X.Y.Z --no-git-tag-version
   # or: npm pkg set version=X.Y.Z + edit package-lock.json version + packages[""].version
   ```

   Do **not** let `npm version` create a git tag; release tagging happens after merge on `main`.
3. Update `CHANGELOG.md`:
   - move `[Unreleased]` items for this version into `## [X.Y.Z] - YYYY-MM-DD` (Keep a Changelog);
   - leave `[Unreleased]` for next cycle; date from actual release day (git tag date), not invented.
4. Check packaging names + docs:
   - `electron-builder.yml` `artifactName` `layout-app-${version}-portable.${ext}`;
   - `nsis.artifactName` `layout-app-${version}-setup.${ext}`;
   - output `release/layout-app-X.Y.Z-portable.exe`, `release/layout-app-X.Y.Z-setup.exe`;
   - `docs/packaging.md`, `README.md`, `docs/RELEASING.md` version examples.
5. Verify tag/version match logic **locally** (no tag is created):

   ```powershell
   # same checks as CI `Verify tag matches package.json version`, against the tag you will push
   $tag = 'vX.Y.Z'                         # e.g. v0.2.0
   $expected = $tag.Substring(1)
   $actual = (Get-Content package.json -Raw | ConvertFrom-Json).version
   if ($actual -ne $expected) {
     throw "tag $tag does not match package.json version $actual; bump the version, merge, then tag v$actual"
   }
   Write-Host "tag $tag matches package.json version $actual"
   ```

   `node -e` equivalent:

   ```
   node -e "const p=require('./package.json');const tag='vX.Y.Z';const expected=tag.slice(1);if(p.version!==expected){throw new Error('mismatch')}console.log('tag',tag,'matches package.json version',p.version)"
   ```

   CI on a `v*` tag runs the PowerShell check above and **fails on mismatch**. On `workflow_dispatch`
   this check is **skipped**; artifacts are built from `package.json` `version`.
6. PR against `main`, template filled. **Merge** the version + docs + changelog change to `main` as
   one release-prep commit series; tag only the **merge commit** on `main`, not a feature branch.

   Commit style: `chore(release):`, `docs:`. Version bump + lock + changelog + docs in **one commit**
   for release prep. Do not mix feature changes.

## 2. Dry run (optional)

On GitHub Actions, `ci` → **`workflow_dispatch`** on the branch or `main`. The `package` job runs:

1. `npm ci`
2. tag/version check **skipped** (`github.event_name != 'workflow_dispatch'`)
3. `npm run build`
4. `npm run dist:win`, which runs `electron-builder --win --x64 --publish never` after `npm run build`
   - **portable**: `release/layout-app-X.Y.Z-portable.exe` (artifact `layout-app-portable`, 14 days)
   - **NSIS installer**: `release/layout-app-X.Y.Z-setup.exe` (artifact `layout-app-installer`, 14 days)
   - `release/win-unpacked/layout-app.exe` intermediate (not uploaded separately; not an artifact
     release asset)
5. **Packaged smoke** `tests/e2e/packaged.spec.ts` against `release/win-unpacked/layout-app.exe`
   with temporary `LAYOUTAPP_DATA`
6. **Installed-app smoke** `tests/e2e/installed.spec.ts` after silent NSIS install
   `/S /DATADIR=<temp data> /D=<temp install>`, verifying `location.json`, `dataPath()`, saved
   layouts/presets in chosen folder
7. On `workflow_dispatch`, **no draft release** is created (`if: startsWith(github.ref, 'refs/tags/v')`
   on *Attach artifacts to draft release*); artifacts appear on the workflow run page.

Required `check` + `e2e` jobs must pass (`needs: [check, e2e]`). `package` runs on `v*` tags or
`workflow_dispatch`. On `v*` tags, `check` + `e2e` run first on the tag ref.

## 3. Tag `vX.Y.Z`

After the release-prep PR is merged to `main` and `main` CI is green:

```
git checkout main
git pull --ff-only
# verify package.json version == X.Y.Z and package-lock.json matches
git tag vX.Y.Z                  # e.g. git tag v0.2.0
git push origin vX.Y.Z
```

- Tag name **must equal `v` + `package.json` `version`.** CI `Verify tag matches package.json version`
  checks `$tag.Substring(1) -eq version`; mismatch fails with `tag vX.Y.Z does not match
  package.json version …; bump the version, merge, then tag v$actual`.
- Tag pattern `v*` triggers CI; `check` + `e2e` + `package`. (Pushes to `main` without a tag do not
  run `package` unless `workflow_dispatch`.)
- **No tag is created by T11 / release preparation; create tags only when owner says release.**

## 4. What the `package` job does (on tag `vX.Y.Z`)

See `.github/workflows/ci.yml` `package`. Windows `windows-latest`, `contents: write`.

- Checks out tag; Node from `.nvmrc`; `npm ci`.
- **Verify tag matches package.json version** (`vX.Y.Z` → `X.Y.Z`; on `workflow_dispatch` skipped;
  on other refs without `v*` tag `package` normally isn't triggered; if run, the `if` on this step
  only checks tags matching `refs/tags/v`).
- `npm run build`; `npm run dist:win`; `electron-builder --win --x64 --publish never`.
- Locate `release/layout-app-X.Y.Z-portable.exe`, `release/layout-app-X.Y.Z-setup.exe`,
  `release/win-unpacked/layout-app.exe`; **prints portable + setup size**.
- Packaged + installed smoke tests (above); uploads Playwright report on failure.
- Uploads artifacts `layout-app-portable`, `layout-app-installer` (14 days; `if-no-files-found:
  error`).
- **Attach artifacts to draft release** (`if: startsWith(github.ref, 'refs/tags/v')`):
  `softprops/action-gh-release@v2`, **`draft: true`**, `generate_release_notes: true`, files
  `layout-app-X.Y.Z-portable.exe` + `layout-app-X.Y.Z-setup.exe`. No publish; no extra uploads;
  unsigned builds; no code signing; no auto-update; no tag/release creation elsewhere.

## 5. Publish the draft release

1. Wait for `check`, `e2e`, `package` on tag `vX.Y.Z` to be green. Both artifacts must be attached
   to the **draft** GitHub Release; confirm names + sizes read `X.Y.Z`:
   `layout-app-X.Y.Z-portable.exe`, `layout-app-X.Y.Z-setup.exe`. Confirm `CHANGELOG.md`
   `[X.Y.Z]` section + generated release notes; note **unsigned SmartScreen**; data locations;
   uninstall keeps data; no auto-update. (GitHub `generate_release_notes` adds commits/PRs; keep
   changelog link.)
2. Sanity-check one portable + one installer on clean Windows 10/11 if possible: first-run
   SmartScreen → More info → Run anyway; installer data folder; uninstall keeps data. Confirm
   bundled `LICENSE` (GPL-3.0-or-later; same bytes as the repo file), `THIRD_PARTY_NOTICES.md`,
   `LICENSE.electron.txt`, `LICENSES.chromium.html` in packaged output (`node
   scripts/check-packaged-licenses.mjs` checks this in CI; third-party font notices are in
   `app.asar`; Electron provides its own runtime licenses in the Electron distribution; **owner**
   confirms final legal packaging requirements). Run
   [`docs/manual-checklist.md`](manual-checklist.md) while the package is installed.
3. **Publish**: GitHub Releases → find draft `vX.Y.Z` → edit notes → **Publish release**. Publishing
   is **owner action**; agents do not publish.
4. After publish, verify release URL + downloads; `workflow_dispatch` artifacts are not release
   assets.

## 6. Rollback

- **Never move a published tag.** Do not `git tag -f`, `git push -f` `vX.Y.Z`, re-point `vX.Y.Z`,
  re-upload different bits under the same version, or re-publish `vX.Y.Z`. Released tags + assets
  are immutable for consumers.
- **Before the draft is published** (still draft): you may delete the draft release and delete the
  tag (`git push origin :refs/tags/vX.Y.Z` + `git tag -d vX.Y.Z`) **only if nothing was consumed**
  and owner approves; then fix + re-tag `vX.Y.Z`. But once **published**, no tag moves.
- **After publish, or if a bad release shipped:** ship a **patch version instead**. `vX.Y.(Z+1)`
  (e.g. `v0.2.1`): fix on `main`, bump `package.json` + `package-lock.json` + `CHANGELOG.md`
  `[X.Y.(Z+1)]`, merge, tag `vX.Y.(Z+1)`, let `package` build `layout-app-X.Y.(Z+1)-*`, publish new
  draft → publish. Keep `vX.Y.Z` release notes; mark it *deprecated / superseded by vX.Y.(Z+1)* in
  release notes if editing notes (not the tag); recommend upgrade. Revert the offending commits on
  `main` first if needed; still ship the revert as `X.Y.(Z+1)`, not by moving `vX.Y.Z`.
- **Bad draft (not published):** close/delete draft; do not move published tag (none); re-run after
  fix with a new tag only if `vX.Y.Z` wasn't public; if `vX.Y.Z` was pushed but no release was
  published, prefer patch `vX.Y.(Z+1)` rather than rewriting history.
- **Bad tag push, CI failed before `package`, nothing published, nothing consumed:** if tag not
  published, delete + re-push **only with explicit owner approval**; safer is patch version. If a
  tag `vX.Y.Z` was already pushed, never re-point it once any release/artifacts were published.
- Data migrations / breaking changes require owner; rollback of a published version is still a
  **forward patch release**, not a moved tag.
