# Deployment pipeline

Production is served by **Vercel** (Git integration: every push to `main`
auto-deploys). GitHub Actions runs CI on every pull request and, on merge
to `main`, applies database migrations and verifies the production schema.
Nothing deploys from a pull request, and nothing deploys unless the CI run
on `main` is green.

> Render was retired when serving moved to Vercel. The Render web service
> (`ph-news-workbench`) has been suspended via the Render API; delete it in
> the Render dashboard once the Vercel deployment has soaked. The old
> Render deploy scripts (`render-deploy.mjs`, `verify-render-env.mjs`,
> `verify-production.mjs`) were removed with the deploy job.

```
feature branch
   │  pull request
   ▼
CI (ci.yml)  +  CodeRabbit review  ──►  human approval  ──►  merge
                                                                     │
                              main push                                │
                                   ▼                                   │
                    CI again (deploy.yml → ci.yml)                     │
                                   ▼                                   ▼
                        migrate DB  ──►  verify schema      Deploy to Vercel (Git)
```

| Stage | Workflow | Job | What it does |
| --- | --- | --- | --- |
| Pull request | `ci.yml` | `static`, `test`, `docker`, `e2e` | Lint, types, unit tests, image build + Trivy scan, Playwright against the image |
| Pull request | CodeRabbit | — | AI review, informational only — it never approves or blocks; the required CI checks and a human approval gate the merge |
| Merge to `main` | `deploy.yml` | `resolve` | Picks the one commit the whole pipeline works on |
| Merge to `main` | `deploy.yml` | `ci` | The same CI, run as a reusable workflow |
| Merge to `main` | `deploy.yml` | `migrate` | Runs pending `migrate-*.mjs` against the production database, each exactly once (tracked in `schema_migrations`) |
| Merge to `main` | `deploy.yml` | `verify` | Verifies the production schema (tables + columns) against `scripts/verify-production-schema.mjs` |
| Merge to `main` | Vercel Git | production deployment | Builds and serves the Next.js app; preview deployments per pull request |

The `migrate` and `verify` jobs gate on the merged CI being green
(`needs: [resolve, ci]` / `[resolve, ci, migrate]`), so a red CI run stops
migrations before anything new serves.

Migrations run **concurrently with** the Vercel deployment, on purpose:
additive migrations (`ADD COLUMN IF NOT EXISTS`, `CREATE TABLE IF NOT
EXISTS`) are invisible to the code already serving, while new code needs
its schema in place. A new `migrate-*.mjs` file committed to the repo is
picked up automatically on the next merge — a migration can no longer be
forgotten. Legacy `migrate-*.js` (CommonJS one-offs) are tracked but never
executed automatically.

The `verify` job queries `information_schema` on the production database
and fails the pipeline if any table or column the app expects is missing.
This catches drift introduced by manual rollbacks, Neon branch resets, or
races with the concurrent Vercel deployment — any situation where the
schema ended up behind the code. When a new migration adds a table or a
column the app reads or writes, add it to `REQUIRED_TABLES` /
`REQUIRED_COLUMNS` in the script.

One commit runs the whole pipeline. The `resolve` job validates it once and
hands it to CI (as the checkout ref and the image tag) and to the migrate
job (as the checkout ref), so the code that was tested is the code whose
schema is applied. A manual run can name a different commit; the same
commit is still the one CI checks and migrates.

The `migrate` and `verify` jobs only run on `main`
(`if: github.ref == 'refs/heads/main'`). A manual run from another branch
runs the CI but never touches the live database.

> **Race note:** Vercel builds from the push independently of this
> workflow. If Vercel finishes serving new code before the migrate job
> lands an additive migration, the old code keeps working throughout;
> if new code serves for a few minutes without its (additive) schema,
> reads of the new columns are the only risk. Keep migrations additive.

## Required GitHub settings

### `production` environment secret

| Name | Value |
| --- | --- |
| `PROD_DATABASE_URL` | The production Neon connection string the app serves with (the one used for the manual `migrate-*.mjs` runs). The `migrate` and `verify` jobs use it. |

### `production` environment variables

None required by the workflow itself. The production env vars the app
serves with live on the **Vercel project** (including
`BLOB_READ_WRITE_TOKEN`, injected by the linked Vercel Blob store, and
`STORAGE_DRIVER`/`NEXT_PUBLIC_STORAGE_DRIVER`).

The `production` **environment** scopes `PROD_DATABASE_URL` to the
migrate/verify jobs of the `main` workflow — the only place it is
released. A pull request can rewrite a workflow, so anything stored at
repository scope is readable by a pull request's own code. Scoping the
database credential to the environment keeps it out of reach of every pull
request workflow.

The environment also needs a **deployment branch rule**: Settings →
Environments → `production` → *Deployment branches and tags* → *Selected
branches and tags* → add `main`. Without it the environment's secrets are
released to a job that runs from any branch, which is exactly what the
environment is supposed to prevent.

The environment has no required reviewer, so a merge migrates and verifies
on its own. Add one (Settings → Environments → `production` → *Required
reviewers*) to make every production migration a manual step.

### Other secrets this repository already uses

<!-- coderabbit-ai-generated:v1 -->

<!-- coderabbit-ai-generated-section:v1:4c69199779f2544879fd2c41e35fb33314e6b0c72917dd370e4941e880111ddf -->

| Name | Scope | Used by |
| --- | --- | --- |
| `CRON_SECRET` | repository | `keep-alive.yml` — the hourly feed ingest |
| `E2E_OWNER_EMAIL`, `E2E_OWNER_PASSWORD`, `E2E_BETTER_AUTH_SECRET`, `E2E_SIGNUP_INVITE_CODE` | `e2e` | the Playwright job in `trusted-e2e.yml` |
| `NEON_API_KEY` | `e2e-db-management` only | creates and deletes temporary Neon branches |
| `E2E_DATABASE_URL` (optional) | `e2e-db-management` | uses a healthy test database instead of creating a branch |
| `E2E_DB_HANDOFF_KEY` | `e2e-db-management` and `e2e` | encrypts the database URL between jobs |

<!-- /coderabbit-ai-generated:v1 -->

## Manual rollback

**Vercel** keeps every deployment, so a rollback is a dashboard action:

1. Vercel → the project → **Deployments**.
2. Open the last deployment that was healthy.
3. **Promote to Production** (or Instant Rollback) — Vercel serves that
   commit again immediately.

A rollback does not go through GitHub Actions and does not re-run
migrations; database migrations are additive, so rolling code back over a
newer schema is safe. Rolling *forward* again is just a new merge/deploy.

## The retired Render deployment

The Render web service (`srv-dbrultd6e07s738ai8qg`) was suspended via the
Render API when serving moved to Vercel. It can be resumed from the Render
dashboard if ever needed; delete it there once the Vercel deployment has
soaked. The other services on that Render account (`online-resume-*`) are
unrelated projects and were not touched.

## Troubleshooting

### A pull request check is red

| Job | Common cause |
| --- | --- |
| `Static analysis & lint` | an ESLint error, a type error, or a dependency advisory that reached the blocking floor (`npm audit --audit-level=critical`) |
| `Unit & integration tests` | a failing vitest test |
| `Docker build & scan` | the image failed to build, or Trivy found a HIGH/CRITICAL vulnerability that has an upstream fix |
| `E2E against the production container` | the Neon API calls failed or the freshly created branch never became connectable — the job says so in its log |

The e2e job needs an approval on the protected `e2e` environment before it
runs; that approval is a separate step from the merge approval. A job that
sits in `waiting` for that approval is holding the Trusted E2E concurrency
lock — see [A superseded E2E run](#a-superseded-e2e-run).

### The verify job failed

The job's output names the missing tables/columns:

- `missing tables: …` / `missing columns: …` — the production schema is
  behind the code. Check the `migrate` job log: the pending `migrate-*.mjs`
  should have created them. If the migration script itself failed, fix it
  and re-run the workflow; tracked migrations retry until they succeed.
- A manual Neon branch reset or an out-of-band rollback can also leave the
  schema behind — re-running this workflow after the migrate job lands the
  pending scripts is the fix.

### Re-running the pipeline

**Actions → Deploy → Run workflow** re-runs the pipeline from the selected
branch. The optional *commit* input deploys a specific commit sha instead of
the branch head — useful for re-applying the migrations of the commit that
is already live.

### A superseded E2E run

A push to a pull request makes every Trusted E2E run for that pull request
obsolete: it tests a merge commit that no longer exists. `trusted-e2e.yml`
queues its runs behind the `trusted-e2e-database` concurrency lock, and a
run waiting for an approval on the protected `e2e` environment holds that
lock until it times out — so a stale run parked at that approval gate keeps
the run for the current head from starting at all. The `e2e` job in `ci.yml`
then polls for a trusted run that structurally cannot begin, and the pull
request stays red until the poll runs out.

`trusted-e2e-supersede.yml` cancels those obsolete runs on every push. It
runs on `pull_request_target`, so it executes the version of the file on
`main`, and it sits outside the concurrency group so it can start while the
run it cancels is still holding the lock. Cancelling is not abandoning: the
cancelled run's cleanup job still runs on `always()` and deletes the Neon
branch it provisioned, so the lock is only released after that branch is
gone.

If a run is still stuck — an approval nobody gave, or a run that predates
this workflow — cancel it by hand:

**Actions → Trusted E2E → the run → Cancel workflow**. Its cleanup job
deletes the branch it created, and the run for the current head starts as
soon as the lock is free. The `e2e` job in `ci.yml` then finds it and goes
green; if that job already timed out, re-run just that job.

<!-- coderabbit-ai-generated:v1 -->

<!-- coderabbit-ai-generated-section:v1:b00f335f20815727cefbde4ea8e2c90bf0f435eb0d2b8051fc16f08ed3b3f616 -->

### The e2e database

CI builds and scans the production image. For same-repository PRs to `main`,
the base workflow `trusted-e2e.yml` runs Playwright against the image for
the exact PR merge commit. The required E2E job in `ci.yml` waits for that
result. Keep the existing E2E check required.

#### One-time rollout

1. Create `e2e-db-management` and restrict deployment to the **branch** `main`
   only. Set `NEON_PROJECT_ID` and `NEON_PARENT_BRANCH_ID` as environment
   variables for an isolated Neon test project, with a parent the test
   runner can clone. Use a Neon key for that project. PR code receives the
   resulting database login, so the project and any optional URL must
   contain only disposable test data and must not share credentials with
   production.
2. Put `NEON_API_KEY` and the optional `E2E_DATABASE_URL` in
   `e2e-db-management` and remove them from `e2e` and other scopes
   accessible from PR workflows. Add the **same** fresh `E2E_DB_HANDOFF_KEY`
   to both environments; generate it with `openssl rand -hex 32`. Keep the
   Playwright reviewer on `e2e`. Cleanup must be able to run without another
   approval, so protect `e2e-db-management` by branch rather than requiring
   a reviewer on it.
3. Land `trusted-e2e.yml` and its scripts on `main` through a maintainer
   bootstrap change before switching the required job in `ci.yml` to wait
   for it. The PR copy cannot start a trusted run. Drain legacy database
   jobs before the switch, then update the PR to trigger both workflows. For
   a retry after cleanup, rerun **all jobs** in Trusted E2E so provisioning
   runs again, then rerun the required CI check if it already completed.

Provisioning reuses a healthy override; otherwise it creates a
run-specific branch, resets its schema, and passes only an encrypted
connection string to the Playwright job. The base checkout handles teardown
even if provisioning or testing fails, provided creation returned a branch
ID. If a runner is lost before cleanup, the next provisioner sweeps the
orphan. The workflow queues runs so the sweep cannot delete an active run's
branch.

<!-- /coderabbit-ai-generated:v1 -->
