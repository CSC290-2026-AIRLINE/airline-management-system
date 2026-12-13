# Database documentation verification — 13 Dec 2026

**Source:** origin/dev at `3f4a6844d2cca4aac910fbced57c2f1fcd7e383a` (PR #83, F2 aircraft request table), merged into the docs branch. See [current snapshot](./docs.md#current-schema-snapshot).

## Update scope

The schema grew from 84 tables / 772 columns to **172 tables / 1,609 columns** through 19 migrations dated 6 Nov to 13 Dec 2026. Only Markdown under `db_docs` was edited; `schema.sql`, `schema.prisma`, the migrations and the seed files are unchanged from dev.

- **New dictionaries (87 tables):** [F3](./docs/f3-booking-and-seat-inventory.md) (9), [F5](./docs/f5-payments-refunds-and-finance.md) (15), [F6](./docs/f6-check-in-and-boarding.md) (11), [F10](./docs/f10-lost-and-found-baggage.md) (8), [F11](./docs/f11-loyalty.md) (9), [F13](./docs/f13-customer-service-and-notifications.md) (11), [F14](./docs/f14-bi-dashboards.md) (11), [F16](./docs/f16-interaction-sessions.md) (2) and [F17](./docs/f17-cargo.md) (11). Column tables were generated from `schema.sql`, and the purpose lines, behavior notes and missing column meanings were written by hand. Behavior notes come from the SQL comments.
- **F2:** new `aircraft_request` table (22 columns); `flight` gains the Part 18 `UNIQUE (id, route_id)` key, the `flight_route_service_date_idx` search index and the maintenance availability trigger.
- **F4:** `fare_class` gains the `UNIQUE (id, cabin)` key; `promo_redemption` counts a use per booking (`booking_ref`, `status`, `released_at`) instead of once per quote.
- **F7:** `screening_check.pnr_id` is now an FK to F3 `booking`.
- **F9:** `aircraft_maintenance` gains `pending_approval` / `rejected` and a nullable `status_period_id`; `aircraft_status_period` gains the maintenance lock trigger.
- **F12:** `cabin_setting.snacks_complimentary`, `product_premium_meal_only_check`, and enforced FKs from orders, order lines and sales to F3 and F5.
- **F8 / F15:** integration and seed statements updated; F15 notes the new audit_log FKs and seeded screen catalogue.
- **Shared guides:** all "Part 9" cross-FK references now say Part 18. The relationships guide gains a maintenance-lock section and the full migration history with data-preservation notes. The seed guide covers every migration reference row and the rewritten `seed.ts`, the extra seed scripts and the dev seed route.
- **Review correction:** Part 18 holds only the optional and later-added cross-feature FKs. 93 other cross-feature FKs are declared inline in Parts 1–17 (mostly `staff`, `"user"`, `customer` and `passenger`, plus F13 → F12 `product`, F10 → F4 `expense` and F5 → F8 `crew`/`pairing`) and survive removing Part 18. The relationships guide now lists them, and `booking_change.requested_by_user_id` and `refund.requested_by_user_id` are documented as FKs to `"user"(id)`.

## Verification and limits

Passed source checks:

- All 172 SQL tables are documented exactly once.
- All 1,609 column names and SQL types match `schema.sql`.
- Required/nullable flags match NOT NULL, primary key and generated identity.
- 172 Prisma models and 217 named indexes match the inventory.
- Every relative file and anchor link in this folder resolves.
- Markdown is formatted with Prettier.

The parser that produced the counts reproduces the 28 Oct figures exactly (84 / 772 / 98) on the previous `schema.sql`.

Column meanings for columns without SQL comments were written from names, CHECK values and table comments. Feature owners should review them. No running-database deployment, migration execution, seed run or runtime business behavior was verified.

Open items outside this folder:

- `docs/database-structure.md` still says the screening schema keeps `flight_dep_at` and one review per check.
- The CODEOWNERS ordering lets `/apps/backend/` override the database path rule.
- New staff sign-ins still default to the admin role.
- The external DBML's four unnamed items remain unverified.
