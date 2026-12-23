# Database Guide (`nimbus_backend`)

PostgreSQL schema, migrations, seeding, and local reset runbook for `nimbus_backend` (Prisma 7, config in `prisma7.config.ts`).

## Entity-Relationship Diagram

![Nimbus 2K27 ERD](./erd/nimbus-erd.png)

* **Source canvas:** [Nimbus 2K27 ERD (db_schema_setup)(Figma)] (https://www.figma.com/board/nBYLsfROTIw7C3owGPOekd/Nimbus-2K27-ERD--db_schema_setup-?node-id=0-1&p=f&t=UVg8fO1rwbiLHu3T-0) — export updated frames into `docs/erd/` whenever schema changes are made so the repo always reflects the latest migrations.
* **Synced through migration:** `20261222125226_email_auth_and_event_club_rankings`

## Core Data Model

### Identity & Auth
* **`users`**: Core account table. Uses email-password sign-in (`email` unique & required, `password_hash` nullable for future OAuth compatibility). `google_sub` is nullable and unique while Google OAuth is disabled.
* **`student_profiles`**: 1:1 extension of `users` holding `roll_number` (unique), `department`, `year_of_study`, and `verification_status`.
* **`refresh_tokens`**: Hashed refresh tokens (`token_hash` unique) with expiry, revocation timestamp, and user-agent tracking.

### Clubs & Events
* **`clubs`**: Registered clubs (`name` unique) with soft-delete support (`deleted_at`).
* **`club_memberships`**: Many-to-many join between `clubs` and `users` (`@@unique([club_id, user_id])`), tracking `status` and `member_role` (`member` / `lead`).
* **`events`**: Event records (`title`, `type`, `venue`, time window, attendance window, `points`, `status`). Events are **cancelled, never deleted** (no `deleted_at`).
* **`event_organizers`**: Composite PK `[event_id, user_id]` tracking assigned organizers per event.

### Attendance & QR
* **`qr_sessions`**: Short-lived, hashed QR tokens (`token_hash` unique) scoped to an event with expiry and revocation metadata.
* **`attendance`**: One row per student per event (`@@unique([event_id, user_id])`), linked to `qr_sessions`, with optional `device_hash` for duplicate-device checks.

### Leaderboards (Separate Systems)
* **Student Leaderboard — `points_ledger` (append-only):**
  * Student-only (`user_id NOT NULL`; `club_id` and `points_ledger_recipient_chk` were removed).
  * Never `UPDATE` or `DELETE` rows—corrections and reversals are new negative rows referencing `reverses_entry_id`.
  * `idempotency_key` prevents duplicate awards on retries.
* **Club Leaderboard — `event_club_rankings` (per-event, ranking only):**
  * No overall club leaderboard and **no numeric points** for clubs—only `rank` per event.
  * `@@unique([event_id, club_id])`: a club can appear at most once per event.
  * `@@unique([event_id, rank])`: no two clubs can share the same rank in an event.
  * Raw SQL `CHECK` constraint: `event_club_rankings_rank_positive_chk` (`"rank" >= 1`).
  * `updated_by_id` records the admin who set or updated the standing.

## Access Control for Points & Club Rankings

There is no separate admin panel for updating points or club rankings. Write access is gated to a single authorized email configured via `.env`:

```env
POINTS_ADMIN_EMAIL="your-admin-email@example.com"
```

Seeded dev accounts use the password in `SEED_PASSWORD` (required, 12+ characters). `db:seed` refuses to run when `NODE_ENV=production`.

Create the real admin (or reset its password) with `ADMIN_EMAIL=you@example.com ADMIN_PASSWORD='12+ characters' npm run seed:admin`. `POINTS_ADMIN_EMAIL` and `ADMIN_EMAIL` are reserved: public sign-up (`/auth/register`) refuses them, so nobody can claim an admin address first.

## Migrations Applied

1. `20261219074415_init_nimbus_schema` — initial schema and enums
2. `20261221160000_attendance_points_and_device_guard` — attendance/points and device guard updates
3. `20261222125226_email_auth_and_event_club_rankings` — added `password_hash`, made `google_sub` nullable, removed `club_id` from `points_ledger`, added `event_club_rankings` with `rank >= 1` check constraint
4. `20261222150000_seniors_point_system`
5. `20261222160000_club_leaderboard_admin`
6. `20261223120000_email_codes_and_token_rotation` — `email_codes`, `refresh_tokens.rotated_at`; ends sessions of unverified accounts

> **Rule:** Never edit a migration that has already been applied. Always create a new migration with `npx prisma migrate dev --name <change>` (or `--create-only` when adding raw SQL `CHECK` constraints).

## Local Development Runbook

Run all commands from `nimbus_backend/`:

```bash
# Check migration status against local PostgreSQL (nimbus_dev)
npx prisma migrate status

# Validate schema syntax and regenerate Prisma Client (src/generated/prisma)
npx prisma validate
npx prisma generate

# Seed the database (idempotent — safe to run repeatedly)
npm run db:seed
# or via Prisma CLI (configured in prisma7.config.ts):
npx prisma db seed

# Full reset: wipe nimbus_dev, re-apply all migrations, and seed
npm run db:reset
```

### Seeded Dev Fixtures (`prisma/seed.js`)
| Role | Email | Notes |
| --- | --- | --- |
| `ADMIN` | `$POINTS_ADMIN_EMAIL` (fallback: `admin@nimbus.local`) | Authorized for points & club ranking updates |
| `ORGANIZER` | `organizer@nimbus.local` | Lead of Robotics Club; organizer of seeded event |
| `STUDENT` | `student1@nimbus.local` | Verified profile (`24BCE001`, CSE), 50 pts |
| `STUDENT` | `student2@nimbus.local` | Pending profile (`24BEC014`, ECE), 25 pts |

Also seeds 3 clubs (`Robotics Club`, `AI & ML Club`, `Design Collective`), 1 published event (`Nimbus Flagship Hackathon`), student `points_ledger` entries, and per-event `event_club_rankings` (ranks 1–3).

## Troubleshooting

* **Drift / modified migration error:** If a migration file was edited after being applied locally, run `npm run db:reset` on `nimbus_dev` to rebuild cleanly.
* **`libssl/openssl` warning on Fedora:** Prisma may log a warning defaulting to `openssl-1.1.x`. Migrations, client generation, and seeding still succeed normally.
