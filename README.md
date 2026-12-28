# Nimbus 2K27 Backend

Node.js (ES modules), Express 5, PostgreSQL, Prisma 7.

## Setup

```bash
npm ci
cp .env.example .env        # set DATABASE_URL, QR_SIGNING_SECRET, JWT_ACCESS_SECRET, SEED_PASSWORD
npx prisma migrate deploy
npx prisma generate
npm run db:seed             # development data only
npm start
```

Tests: `npm test`. `npm run test:all` also runs the profile tests, which need `DATABASE_URL`
to point at a migrated database with "test" in its URL. They delete its data.

## Deployment

- Set `NODE_ENV=production`, both secrets, `SMTP_URL` and `MAIL_FROM`. If `NODE_ENV` is missing or
  anything other than `development` or `test`, the server will not start without them.
- Set `ADMIN_EMAIL` / `POINTS_ADMIN_EMAIL` before opening sign-up, then run `npm run seed:admin`.
- For the Play Store review, put the reviewer's test Gmail in `ALLOWED_EMAILS`. Remove it after the review.
- Run `npx prisma migrate deploy` before starting the new version.
- `GET /api/v1/health` answers 503 when the database is unreachable. Use it for health checks.
- Behind a proxy, set `TRUST_PROXY=true`, or all users share one rate limit.
- Rate limits, wrong-code counters and the short caches (accounts 5 s, students leaderboard 15 s)
  live in the memory of one process. Run one instance, or move them to shared storage first.
- Docker Compose opens the API to this computer only. Set `BACKEND_BIND=0.0.0.0` to reach it from
  a phone on the same Wi-Fi. Set `POSTGRES_PASSWORD` before the database is created.
- Expired sign-in tokens and codes are deleted once a day by the server itself.

## Conventions

- Routes call controllers, controllers call services; validate input in `src/validators`.
- Responses are `{ success, data }` or `{ success: false, code?, message }`.
- No database triggers. Never edit an applied migration.
- Work on a feature branch and merge through a reviewed pull request.

More: `docs/openapi.yaml`, `docs/flutter-integration.md`, `docs/database.md`.
