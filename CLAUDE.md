# Harbour

Harbour is a multi-tenant SaaS for vehicle import, registration and transportation desks: a staff app and an owner portal. It runs at https://harbour.weareimpakt.com on the Netcup server, with a staging copy at https://harbour.staging.weareimpakt.com. The README is the full reference, and `docs/adr/` holds the architecture decisions.

## Stack

A pnpm workspace with a React, Vite, Tailwind, Zustand and TanStack Query web app (`apps/web`), a NestJS REST API (`apps/api`), PostgreSQL with Prisma, and shared domain types in `packages/shared` (`@vip/shared`). Every tenant's data shares one schema, isolated by `organisationId`.

## Commands

| Task                                             | Command                                                     |
| ------------------------------------------------ | ----------------------------------------------------------- |
| Install                                          | `pnpm install`                                              |
| Run both apps                                    | `pnpm dev`, or `pnpm dev:api` and `pnpm dev:web` separately |
| Lint and formatting                              | `pnpm lint`                                                 |
| Types                                            | `pnpm typecheck`                                            |
| Tests                                            | `pnpm test`                                                 |
| Build                                            | `pnpm build`                                                |
| Apply the migrations                             | `pnpm db:deploy`                                            |
| Check the schema, migrations and snapshots agree | `pnpm db:check-migrations`                                  |
| Seed the demo workspaces                         | `pnpm db:seed`                                              |

## Checks before a pull request

GitHub CI runs on every pull request. It checks that released migrations were not changed, then runs lint, the type check, `db:check-migrations`, the tests including the database specs against a throwaway PostGIS, the build, and the images. Merge only when its checks have passed; pending is not passed.

Run these locally before pushing, because `pnpm typecheck` does not type-check the API's test files and CI does:

```bash
cd /Users/matthewhill/WebstormProjects/Harbour/apps/api && npx tsc -p tsconfig.json --noEmit --incremental false --lib es2022
```

```bash
cd /Users/matthewhill/WebstormProjects/Harbour/apps/web && npx tsc -b
```

On this Mac, the repository's Compose Postgres image has no arm64 build. For database work, start the existing `harbour-scratch-db` container (postgres:16, port 5433), read its credentials with `docker inspect`, run `pnpm db:deploy`, `pnpm db:snapshot` and `pnpm db:check-migrations` against it, and run the `*.db.spec.ts` files with `TEST_DATABASE_URL` set to a scratch database made in it. Drop that database and stop the container afterwards.

## Rules for this repository

- Every query is scoped to the tenant's `organisationId`. The first business is a tenant of the platform, not its owner (ADR-003).
- Customers never see internal costs, suppliers or private notes. Keep that boundary in the API, not only in the web app.
- The database changes only through migrations in `apps/api/prisma/migrations`. Never edit a released migration; CI refuses it. Follow `apps/api/prisma/README.md` for schema changes.
- Keep the full web UI. Never re-apply the "slim the web UI to the V1 product surface" commit, which is deliberately left off `main`.
- Harbour is hosted only on the Netcup server. Never deploy it to Vercel or Fly.
- Use Prettier from each package's folder so it picks up that package's config: single quotes everywhere, and width 160 in `apps/web`.
- Name branches by what they change, such as `fix/fleet-map-jump` or `tracker-qr-scan`. Never use a `cursor/` prefix.
- Other sessions share this checkout. Check the branch before committing, and commit, push and open pull requests by explicit branch name.

## Releasing

Releases go through `impkt-hosting`, staging first, from images CI built and checked on `main`:

```bash
cd /Users/matthewhill/WebstormProjects/Impkt/impkt-hosting && python3 bin/release.py harbour-staging from-github <12-character sha>
```

Then run `check` and `release` for `harbour-staging`, run the end-to-end suite with `STAGE=staging bin/release-tools.sh e2e full harbour`, and then run `check` and `release` for `harbour`. The end-to-end project is `harbour` in `impkt-e2e`. Uploads to the server only run when the Mac is on Wi-Fi.
