## Task
<!-- e.g. T03 HostAPI -->

## What changed

## Verified
- [ ] `npm run typecheck`
- [ ] `npm run lint`
- [ ] `npm test` (unit + jsdom)
- [ ] `npm run test:e2e` (if UI / operations changed; `npx playwright test <file>` targeted + full when relevant)
- [ ] `npx playwright test tests/e2e/smoke.spec.ts` (smoke-only for docs / release changes, if full E2E not run)
- [ ] CI green (`check` + `e2e`; `package` when applicable; **not** local `npm run dist*`)
- [ ] Commits follow Conventional Commits (`docs:`, `feat:`, `fix:`, `test:`, `chore:`, `chore(release):`, …)

## Not verified / limitations
<!-- Be explicit about anything you could not run: local vs CI, Windows vs Linux, packaged builds,
     workflow_dispatch results, unverified Blender checks, etc. -->

## Checklist
- [ ] Acceptance criteria of the task are met
- [ ] Architecture rules in AGENTS.md respected (no Electron/Node in renderer, security flags, pure `layout/`, i18n, own widgets)
- [ ] No Blender code/assets copied
- [ ] Docs updated + `CHANGELOG.md` updated (`docs:` / `chore(release):` as appropriate); `docs/open-questions.md` entries resolved / re-dated if touched
- [ ] No new dependencies, or justified above (why; size; license; platform; alternatives)
- [ ] No new warnings; nothing left failing; honest report of what was NOT verified
