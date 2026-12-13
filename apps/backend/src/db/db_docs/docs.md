# Airline Management System — Database Documentation

> **Status: COMMITTED SCHEMA.** Repository source reviewed; running-database deployment and completed feature behavior require separate verification.

**Maintained by:** Database Team — Docs + Maintain.

**Scope:** every feature with committed tables (F1–F17). Level 1 (F2, F4, F7, F8, F9, F12, F15 and the F1 baseline) is joined by Level 2 (F3, F6, F10, F11, F13, F17) and Level 3 (F5, F14, F16). Current total: **172 tables / 1,609 columns**.

## Current schema snapshot

**Verified:** 13 Dec 2026 against `dev` commit `3f4a6844d2cca4aac910fbced57c2f1fcd7e383a`.

**Inventory:** 172 SQL tables / 1,609 columns, 172 Prisma models and 217 explicitly named indexes. `schema.sql` now has 18 parts; optional and later-added cross-feature FKs are in **Part 18**, and the rest are declared inline in the feature parts (see [inline cross-feature FKs](docs/relationships-and-migrations.md#inline-cross-feature-fks)).

**Latest migration:** `20261213120000_feature2_aircraft_request_closing` (23 migrations in total).

Since the 28 Oct snapshot (84 tables / 772 columns), 19 migrations added 88 tables and changed six existing ones: nine new feature schemas (F3, F5, F6, F10, F11, F13, F14, F16, F17), F2 aircraft requests, the F4 promo-per-booking change, F9 maintenance approval with an SQL availability lock on flights and ticket sales, and F12 complimentary snacks and premium-meal rules. F3 and F5 also closed the booking and payment FKs that F7 and F12 had left open. [Current verification notes](./REVIEW_NOTES_2026-12-13.md).

## Data dictionaries

| Feature   | Coverage                                                                          | Tables  | Guide                                                                    |
| --------- | --------------------------------------------------------------------------------- | ------- | ------------------------------------------------------------------------ |
| F1        | Roles, users, staff and refresh tokens                                            | 4       | [Baseline](./docs/f1-baseline.md)                                        |
| F2        | Network, flights, disruptions, partners, schedule approvals and aircraft requests | 17      | [Flight scheduling](./docs/f2-flight-scheduling.md)                      |
| F3        | Seat inventory, bookings, passengers, segments, coupons and seats                 | 9       | [Booking & seat inventory](./docs/f3-booking-and-seat-inventory.md)      |
| F4        | Fares, pricing, quotes, promotions and finance                                    | 15      | [Pricing & finance](./docs/f4-pricing-finance.md)                        |
| F5        | Payments, refunds, vouchers, receipts, finance journal and crew pay               | 15      | [Payments, refunds & finance](./docs/f5-payments-refunds-and-finance.md) |
| F6        | Check-in, travel documents, bags, gates and boarding                              | 11      | [Check-in & boarding](./docs/f6-check-in-and-boarding.md)                |
| F7        | Passengers, customers, watchlists and screening                                   | 6       | [Profiles & screening](./docs/f7-profiles-screening.md)                  |
| F8        | Crew, country rules, pairings, roster runs and violations                         | 11      | [Crew & rostering](./docs/f8-crew-management-and-rostering.md)           |
| F9        | Aircraft, availability, maintenance and turnaround                                | 8       | [Aircraft](./docs/f9-aircraft-management.md)                             |
| F10       | Lost-bag reports, found bags, matches, tracking, delivery and costs               | 8       | [Lost & found baggage](./docs/f10-lost-and-found-baggage.md)             |
| F11       | Members, tiers, earn rules, award seats, miles ledger and insurance               | 9       | [Loyalty](./docs/f11-loyalty.md)                                         |
| F12       | Products, menus and passenger orders                                              | 7       | [Catalogue & orders](./docs/f12-catalog-and-orders.md)                   |
| F12       | Warehouses, batches, catering, transfers, sales and stock ledger                  | 14      | [Inventory & catering](./docs/f12-inventory-and-catering.md)             |
| F13       | Complaint cases and notifications                                                 | 11      | [Customer service](./docs/f13-customer-service-and-notifications.md)     |
| F14       | BI reporting copy, metric roll-ups and run log                                    | 11      | [BI dashboards](./docs/f14-bi-dashboards.md)                             |
| F15       | Screens, role permissions and audit history                                       | 3       | [Administration & audit](./docs/f15-admin-audit.md)                      |
| F16       | IoT robot interaction sessions                                                    | 2       | [Interaction sessions](./docs/f16-interaction-sessions.md)               |
| F17       | Cargo types, rates, bookings, shipment events, claims and notices                 | 11      | [Cargo](./docs/f17-cargo.md)                                             |
| **Total** |                                                                                   | **172** |                                                                          |

## Shared guides

- [Relationships & migrations](./docs/relationships-and-migrations.md): cross-feature FKs, SQL-only constraints, the maintenance availability lock and migration history.
- [Seed data](./docs/seed-data.md): migration reference rows, the rewritten deterministic `seed.ts` and extra seed scripts.
- [Decisions & maintenance](./docs/decisions-and-maintenance.md): conventions, remaining decisions and update workflow.
- [Verification notes, 13 Dec](./REVIEW_NOTES_2026-12-13.md): current schema comparison.
- [Historical verification, 28 Oct](./REVIEW_NOTES_2026-10-28.md): F7 Iteration-03 snapshot (84 tables).
- [Historical verification, 24 Oct](./REVIEW_NOTES_2026-10-24.md): F2/F8 snapshot before the F7 update.
- [Historical verification, 21 Oct](./REVIEW_NOTES_2026-10-21.md): previous baseline snapshot, superseded for current counts and F8 status.

## Repository sources

All paths below are relative to `apps/backend/src/db/`.

| File                                                                   | Purpose                                                                            |
| ---------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| [`schema.sql`](../schema.sql)                                          | Consolidated DDL in 18 parts: tables, indexes, CHECKs, triggers, reference rows    |
| [`prisma/schema.prisma`](../prisma/schema.prisma)                      | ORM models, generated with `prisma db pull`; SQL keeps rules Prisma cannot express |
| [`prisma/migrations/`](../prisma/migrations/)                          | Ordered history: scaffold, Level 1, then each feature and follow-up change         |
| [`seed.ts`](../seed.ts)                                                | Deterministic demo data for F1–F17 (development and CI only)                       |
| [`seed-f12-booking.ts`](../seed-f12-booking.ts)                        | Adds a test booking (FTEST2) for one signed-in customer to try F12 orders          |
| [`smoke-f12.ts`](../smoke-f12.ts)                                      | End-to-end F12 API smoke test; not a seed                                          |
| [`db.module.ts`](../db.module.ts), [`db.service.ts`](../db.service.ts) | NestJS database injection and connection lifecycle                                 |
| [Central database guide](../../../../../docs/database-structure.md)    | Ownership and workflow                                                             |

**Actual repository technology:** PostgreSQL 16, Prisma 7 with `@prisma/adapter-pg`, and NestJS. Configuration comes from `apps/backend/prisma.config.ts` and backend configuration; do not copy credentials into docs.

## Reading and integration notes

- PK = primary key; FK = SQL-enforced foreign key; cross-FK = a cross-feature FK declared in `schema.sql` **Part 18**; inline cross-feature FKs are shown as plain FK in the column tables. The original Level 1 migration used Part 8 for that section, and the 28 Oct consolidation used Part 9.
- Required means SQL NOT NULL, primary key or generated identity; nullable means SQL permits NULL, possibly subject to conditional CHECKs.
- Uniqueness can be compound, partial, expression-based or `NULLS NOT DISTINCT`; read each index definition. Several features add `UNIQUE (id, other_column)` keys only so another table can prove membership through a composite FK.
- `created_at` / `updated_at` use real time; business timestamps have no default and come from the application simulation clock. Nothing updates `updated_at` automatically (no trigger, no `@updatedAt`), so the backend sets it on every update.
- Money is NUMERIC in the base currency (`pricing_setting.base_currency`, seeded as THB); F5 payments and vouchers and F17 bookings and claims keep a currency snapshot.
- Append-only tables use the shared `forbid_mutation()` trigger: `flight_event`, `audit_log`, `stock_movement`, `boarding_event`, `bag_location_event`, `case_event`, `loyalty_transaction`, `loyalty_benefit_use`, `cargo_shipment_event` and `finance_posting`. `notification` rows cannot be deleted and their content is fixed once rendered.
- Committed tables do not establish complete feature services. Backend modules now exist for most features under `src/modules/`, but these docs describe the schema; they do not verify application behavior.
- Existing migrations are append-only; do not reset a populated/shared database to make docs match. Several migrations update existing rows (see [migration history](./docs/relationships-and-migrations.md#migration-history)).
- `schema.sql` is a consolidated schema, not a copy of any single migration. Apply migrations in order to upgrade a database.
- Repository source was inspected; no running database deployment or runtime constraints were verified.

Documentation maintenance is limited to this folder. Schema, migration and seed files brought in from dev are upstream changes, not documentation edits.
