---
name: patron-dev-fast
description: >-
  The proven fast path for any Patron coding task: one git worktree per task from the
  latest deploy branch, the exact gate commands CI runs (API unit / integration / e2e,
  admin and storefront lint, types, build), a throwaway Postgres + Redis with CI's dummy
  env, the known traps (prisma generate after a schema merge, e2e after integration,
  Next "../lib/is-error", CodeQL password names, gh REST only, CI only on PRs, Northflank
  deploys on merge) and when to reach for the design / React / Playwright / Context7 /
  LSP / code-simplifier tools. Use for "ابدأ مهمة", "مسار سريع", "شغّل الاختبارات",
  "البوابات", "worktree", "فشل CI", or before the first command of any change.
---

# Patron dev fast path

What to know is in `patron-skill` (architecture, API, data model). How to fix is in
`patron-auto-fixer`. How to publish is in `patron-release` (its Render text is history:
production is on Northflank since 17 Dec 2026, see `patron-skill` §10). Working-style rules
(scope, tokens, short reports, `.claude/WORK_STATE.md`) are in `patron-efficient-dev`.
This skill is only the shortest proven route from "task received" to "gates green, one commit".

## 1. One worktree per task
```bash
cd /home/user/patron                                   # main checkout
git fetch origin claude/patron-monorepo-setup-1o2gl7
git worktree add -b claude/<task> .claude/worktrees/<task> origin/claude/patron-monorepo-setup-1o2gl7
cd .claude/worktrees/<task> && npm ci                  # a new worktree has no node_modules
(cd apps/api && npx prisma generate)                   # before any API typecheck or test
```
- Always branch from `origin/...` after a fetch, never from a stale local branch.
- `.claude/worktrees/` is git-ignored (`.gitignore`), so worktrees never leak into commits.
- The stash is shared by every worktree and session: never bare `git stash` / `pop`.
  Park work in a WIP commit instead.
- Commit per app, `git add <exact paths>`, Arabic message (CLAUDE.md §0), attribution lines last.
- Never push to `claude/patron-monorepo-setup-1o2gl7` and never open a PR unless asked.

## 2. Gates (the exact commands CI runs)
`.github/workflows/ci.yml` runs each app from its own directory. Run the same:

| Where | Command | Notes |
|---|---|---|
| `apps/api` | `npx prisma generate` | after `npm ci` and after any merge/rebase that touched `prisma/schema.prisma` |
| `apps/api` | `npm run lint:check` | `eslint "{src,test}/**/*.ts" --max-warnings=0` |
| `apps/api` | `npm run typecheck` | `tsc --noEmit` |
| `apps/api` | `npx prisma format --check` | only when the schema changed; plus a committed migration |
| `apps/api` | `npm run test:unit -- --coverage` | `test/jest-unit.json`; thresholds 70 branches / 80 functions / 80 lines |
| `apps/api` | `npm run test:integration` | `test/jest-integration.json`, real Postgres, `maxWorkers: 1` |
| `apps/api` | `npm run test:e2e` | `test/jest-e2e.json`, same database, **after** integration (§3) |
| `apps/admin` | `npm run lint:check && npm run typecheck && npm run build` | |
| `apps/storefront` | `npm run lint:check && npm run typecheck && npm test && npm run build` | `npm test` = `node --test test/*.test.mjs` |
| root | `node --test tools/discovery/test/*.test.mjs tools/ai-team/test/*.test.mjs` | only when `tools/` changed |

Speed order: the one spec you changed first
(`npx jest --config test/jest-unit.json test/unit/<name>.spec.ts`), then lint + typecheck,
then the full unit suite, then integration + e2e once at the end. Skip suites only for apps
the diff does not touch (a storefront-only change does not need API integration).
Mobile (`flutter analyze`, `flutter test`) runs in CI; see `patron-mobile`.

## 3. Throwaway Postgres + Redis with CI's env
Check first: `pg_isready -h 127.0.0.1 -p 5432; redis-cli ping`.

Postgres missing? Start a private cluster as a non-root user (verified recipe; the
`pgrunner` user exists in the container, and `initdb` refuses root):
```bash
B=/usr/lib/postgresql/16/bin; D=/tmp/pg-<task>
mkdir -p $D && chown pgrunner $D
runuser -u pgrunner -- $B/initdb -D $D/data -U postgres --auth=trust -E UTF8
runuser -u pgrunner -- $B/pg_ctl -D $D/data -o "-p 5432 -k $D" -l $D/log start
psql -h 127.0.0.1 -U postgres -c "CREATE ROLE patron LOGIN PASSWORD 'patron' CREATEDB" \
     -c "CREATE DATABASE patron_test OWNER patron"
redis-cli ping || redis-server --daemonize yes
```
(Pick another port if 5432 is taken and change `DATABASE_URL` to match. Stop with
`pg_ctl -D $D/data stop` and `rm -rf $D` when done.)

Environment: copy the `env:` block of the `api-integration` job in `ci.yml`. Those are
public dummy values for a throwaway database only; never put a real key here, and never
point `DATABASE_URL` at production.
```bash
cd apps/api
export DATABASE_URL='postgresql://patron:patron@localhost:5432/patron_test?schema=public'
export REDIS_HOST=localhost REDIS_PORT=6379 NODE_ENV=test
export ENCRYPTION_KEY=$(printf 'a%.0s' {1..64})              # 64 hex chars, like CI
export JWT_ACCESS_SECRET=ci-access-secret-at-least-32-characters
export JWT_REFRESH_SECRET=ci-refresh-secret-at-least-32-characters
npx prisma migrate deploy
npm run test:integration && npm run test:e2e
```
- Without `DATABASE_URL`, `test/integration/setup.ts` starts a testcontainers Postgres
  (needs Docker); with it, it uses yours. It also defaults `ENCRYPTION_KEY` / JWT secrets
  when unset.
- **e2e must run after integration on the same database.** `test/integration/truncate.ts`
  empties every table (except `_prisma_migrations`) before each integration test, which
  also clears `market_countries`. A freshly migrated DB still holds the Mauritania-only
  markets from migration `20261217000000_mauritania_only`, so e2e quotes in USD fail with
  `CURRENCY_NOT_OFFERED` (`markets/served-markets.ts`). CI runs integration then e2e; do
  the same, or re-create the DB and run both again.
- A rerun on a dirty DB: `dropdb -h 127.0.0.1 -U postgres patron_test && createdb -h
  127.0.0.1 -U postgres -O patron patron_test`, then `migrate deploy` again.
- Running the whole shop in a browser is `patron-live-tester`, not this skill.

## 4. Known traps (each one cost a session)
- **Types fail after a merge**: someone changed `schema.prisma`; run `npx prisma generate`.
  Same after a clean `npm ci` (every spec fails on missing Prisma types otherwise).
- **`next build` → "Can't resolve '../lib/is-error'"**: a second local build trips on the
  stub `node_modules/next` the first one left. `rm -rf apps/<app>/node_modules
  apps/<app>/.next`, reinstall from the root, rebuild. Local only.
- **Google Fonts fetch fails in `next build`**: network; retry once.
- **CI triggers**: `on: pull_request` (and pushes to `main`, which is not used). A push to
  a feature branch without a PR runs nothing. `concurrency: cancel-in-progress` means a new
  commit pushed to the PR cancels the running run: push once, when the gates are green
  locally, then wait for the whole run.
- **Deploy**: Northflank builds `claude/patron-monorepo-setup-1o2gl7` as soon as a PR is
  merged into it, per app folder that changed, **without waiting for CI**. So merge only a
  head whose checks are all green, and only with the owner's approval (`patron-release`).
  After the merge check each service's `deployedSHA`.
- **CodeQL reads names**: anything named `password`/`passwd`/`secret` is treated as a
  credential (clear-text logging, hard-coded credential alerts). Name non-secret things
  precisely (as `requiresSecretLogin` in `providers/sensitive-inputs.ts` does), generate test credentials at
  runtime (`randomUUID()`), and keep dangerous-regex fixtures in a JSON file (commit
  `2c07b29`).
- **GitHub**: GraphQL is refused, so `gh pr` / `gh issue` / `gh repo view` fail. Use REST:
  ```bash
  gh api repos/YAHYASIDE/patron/pulls/<n>
  gh api repos/YAHYASIDE/patron/commits/<sha>/check-runs --jq '.check_runs[]|[.name,.status,.conclusion]|@tsv'
  gh api repos/YAHYASIDE/patron/actions/jobs/<job-id>/logs
  ```
- **Throttling during manual tests** (429): wait the window out; do not raise limits.
- **Lockfiles**: a dependency change updates both the root `package-lock.json` and the
  app's own lockfile (CLAUDE.md §5).

## 5. Which extra tool, when
Tools installed for this project (by the owner's setup task; check they are loaded in the
session before relying on one). None of them gets production keys or customer data.

| Need | Use |
|---|---|
| Visual direction for a new screen, landing or redesign | skill `frontend-design`, then `patron-ui-ux` for Patron's RTL/Arabic rules |
| Palettes, typography, UX checklists, component patterns | skill `ui-ux-pro-max` |
| React / Next.js code (server vs client components, data fetching, bundle size, re-renders) | skill `vercel-react-best-practices`; `patron-performance` for measuring |
| Cleaning up a finished diff (no behaviour change) | agent `code-simplifier`, then re-run the gates |
| Seeing a local page (screenshots, RTL, phone width, console errors) | Playwright MCP against the local store/admin only, never production |
| Current docs of a library at the version in `package.json` (NestJS, Prisma 6, Next, BullMQ) | Context7 MCP, instead of guessing an API from memory |
| Go to definition, find references, type errors while editing TS | the TypeScript LSP; `npm run typecheck` stays the gate |

Order of work for UI: design skill → build → Playwright check at 390px and desktop →
`code-simplifier` → gates. For API: test first → code → gates → `code-simplifier` only if
it does not touch money paths (those stay as written and go through
`patron-payment-guardian`).

## 6. Done means
- Gates of every touched app green locally, with the commands above.
- One commit per app, exact paths added, Arabic message with the attribution lines.
- Arabic summary to the owner: what changed, what was fixed, what is left (CLAUDE.md §0).

## Verify this skill worked
The task ran in its own worktree from a fresh `origin` base, every gate in §2 for the
touched apps passed locally before any push, and no trap in §4 cost a CI round-trip.
