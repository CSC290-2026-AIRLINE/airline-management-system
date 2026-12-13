# Database Conventions, Decisions & Maintenance

> **Status: COMMITTED SCHEMA.** See the [current schema snapshot](../docs.md#current-schema-snapshot) for the verified source commit and schema totals. Committed definitions do not prove deployment or completed application behavior.

## Conventions and enforcement boundaries

- Tables and columns use singular lowercase snake_case without feature prefixes. The exception is F14's `bi_` reporting tables, which use a prefix instead of a separate schema because Prisma would otherwise require `@@schema` on every model. Most IDs are UUIDs with gen_random_uuid(); natural-code and composite keys remain documented per table.
- Real audit/storage time uses created_at, updated_at and recorded_at (and F5's received_at). Business events use application-supplied simulation time; now() does not implement a simulation clock. updated_at defaults initialize inserts and do not automatically track later updates.
- Money uses NUMERIC in the configured base currency. Preserve explicit cost/fee currencies and the currency snapshots on F5 payments and vouchers and F17 bookings and claims. Percentages are whole percentages (15.00 means 15%).
- deleted_at represents soft deletion where present. Most Level 2 and Level 3 features never delete rows: records end in a status, and reference rows are retired with `is_active`. Pairings and draft-run cleanup have distinct hard-delete/FK behavior; do not assume every entity uses soft deletion.
- Business numbers (bag tags, case numbers, tickets, member and policy numbers, Air Waybills, receipts) come from named sequences and are formatted by the backend.
- Idempotency is enforced with unique keys where retries are expected: event receipts, `payment.purchase_ref`, `refund.source_key`, `finance_posting.posting_key`, `inbound_event (source, source_event_id)` and the promo redemption key.
- SQL-enforced rules include the documented CHECKs, FKs, indexes, exclusion constraints and triggers. SQL comments prescribing backend rules do not prove those rules exist in application code.
- Committed schema and migration presence do not prove a database is deployed, feature owners have approved all assumptions, or feature services are complete.

## Current decisions and remaining work

| Topic                    | Current evidence / remaining decision                                                                                                                                                              | Owner                       |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- |
| Current schema           | 172 tables / 1,609 columns across F1–F17 at the inspected dev SHA                                                                                                                                  | DB Leads                    |
| F1 baseline              | SQL still requests owner confirmation; last-admin protection is a backend requirement, not implemented here                                                                                        | F1 / Auth                   |
| Cross-feature FKs        | All in `schema.sql` Part 18 (Part 8 in the original Level 1 migration, Part 9 in the 28 Oct consolidation). F3 and F5 closed the booking and payment links F6, F7, F10, F12, F13 and F17 left open | DB Leads + feature owners   |
| F2 approvals             | Four tables and defaults committed; approver worker/state transitions remain application work                                                                                                      | F2                          |
| F2 aircraft requests     | `aircraft_request` committed with closing and `consumed` status; expiry and the request/offer/accept flow are backend work                                                                         | F2 / F9                     |
| Country codes            | Lowercase two-letter codes on airport, F6 and F8; existing data may need normalization before migration                                                                                            | F2 / F6 / F8 / DB Leads     |
| F7 screening             | `screening_check.pnr_id` is now an FK to F3 `booking`. Append-only services, queue/latest-review queries and F13 integration remain application work                                               | F7 / F3 / F13               |
| F4 finance               | Promo use is now counted per booking with release. Refund/pass-through semantics remain an assumption for F4/F5 confirmation                                                                       | F4 / F5                     |
| F9 maintenance           | Approval statuses committed. SQL now blocks flight assignment and ticket sales on aircraft in an `in_maintenance` window; error `aircraft_maintenance_unavailable` must be mapped by F2/F3 APIs    | F9 / F2 / F3                |
| F9 layouts               | SQL forbids in-place layout changes; use a new type code. F8 matches shared aircraft_type.model strings                                                                                            | F9 / F8                     |
| F12 defaults             | Four cabin defaults (now with complimentary snacks) remain provisional; product-sale cost snapshot timing remains open                                                                             | F12 / F4                    |
| F8 default rules         | Eleven crew_setting rows replace the proposed nullable legality_rule default. Country overrides use country_legality_rule                                                                          | F8                          |
| F8 cabin staffing        | Derive ceil(layout seats / seats_per_cabin_crew), default divisor 50; no new F9 column                                                                                                             | F8 / F9                     |
| F8 roster history        | One run per pairing enforced by unique run link; publish gate, published deletion policy and concurrent legality checks require backend code                                                       | F8                          |
| F8 external contracts    | F5 crew pay tables now price pairings (`payroll_line`); F6 boarding reads police assignments until F3 marks police seats; F13 roster notifications remain to implement                             | F3 / F5 / F6 / F13 / F8     |
| Seed-only reference data | airline_code, base_currency (THB), bag_tag_airline_number (999), gates, visa rules, station contacts, earn rules and crew pay rates exist only in seed.ts; production values need owners           | DB/Infra + owners           |
| Placeholder settings     | F5 capture_retry_limit and pay_run_override_limit, F12 cabin defaults and F17 settings are marked to confirm                                                                                       | F5 / F12 / F17              |
| Dev seed route           | `GET /api/dev/seed` is off by default but allowed in production for demos; keep it disabled in shared environments                                                                                 | Infrastructure Leads        |
| Auth status              | New staff sign-ins still default to the admin role; role-based guards are not assumed by this schema                                                                                               | Auth / Dev Leads            |
| CODEOWNERS               | The later `/apps/backend/` rule still overrides the earlier `/apps/backend/src/db/` rule; coordinate the ordering fix outside this docs folder                                                     | Infrastructure Leads        |
| Central database guide   | docs/database-structure.md no longer lists four scaffold models, but says the screening schema still has `flight_dep_at` and one review per check, which F7 Iteration-03 removed                   | Docs / Infrastructure Leads |

## Follow-up review requirements

- **Prior section 5 fixes:** [F8 section 5](./f8-crew-management-and-rostering.md#5-review-fixes-and-integration-status) records each earlier review issue as resolved in SQL, superseded by the committed design, or still requiring application/integration work.
- **DBML follow-up unresolved:** No DBML file is in this checkout, and the quoted “these 4” are unnamed. Missing external-diagram items cannot be confirmed without that source.
- **New feature dictionaries:** F3, F5, F6, F10, F11, F13, F14, F16 and F17 were documented from `schema.sql` and their migrations. Column meanings without SQL comments are descriptive; feature owners should review them against their owner docs in the repository `docs/` folder.

## Maintenance workflow

1. Compare the changed SQL, ordered migrations, Prisma models and seed.ts at a recorded commit.
2. Update affected dictionaries, shared counts, indexes, FK/deletion behavior and seeded/planned distinctions together.
3. Keep global counts and source provenance in docs.md under Current schema snapshot; feature guide headers link there. Update historical review notes only to mark them superseded.
4. Describe backend-only rules as requirements until matching implementation is verified.
5. Preserve applied migration history and generated code; fix documentation independently from schema changes.
6. Record the source commit, review date and verification limits. Running-database approval requires separate evidence.
7. Use a dedicated branch and the team's PR process. This update changes only Markdown under apps/backend/src/db/db_docs/.

## Change log

| Date       | Source                                                                | Documentation status                                                                                                                          |
| ---------- | --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| 2026-10-12 | PR #14 Level 1 baseline                                               | Historical 69-table schema; destructive scaffold replacement                                                                                  |
| 2026-10-21 | dev 752428e732 + supplied F8 Iteration-02 specification               | Historical review; F8 was a proposal at that snapshot                                                                                         |
| 2026-10-24 | dev a97740c646b2a6e82448243db4817a7a5822e14b, pulled into docs branch | Historical 84-table / 758-column dictionary; F2 approval additions, committed F8 design, defaults, seeds and enforcement boundaries updated   |
| 2026-10-28 | dev 46a7f55be46a2237545869cbec356cd61e5a31d6                          | F7 Iteration-03 dictionary and migration notes; 84 tables / 772 columns; resolved three docs conflicts and centralized snapshot metadata      |
| 2026-12-13 | dev 3f4a6844d2cca4aac910fbced57c2f1fcd7e383a                          | 172 tables / 1,609 columns; nine new feature dictionaries, F2/F4/F7/F9/F12 updates, Part 18 references, maintenance lock, rewritten seed docs |

## Approval checklist

- [x] Current SQL table/column coverage and types compared with dictionaries and Prisma model inventory.
- [x] All 23 migrations, Part 18 FKs and seed sources reviewed.
- [x] Earlier F8 proposal fixes tracked against the committed design in F8 section 5; external DBML follow-up remains unverified.
- [ ] Running-database migration state and runtime constraints independently verified.
- [ ] Feature owners confirm outstanding business assumptions, placeholder settings and integration contracts.
- [ ] Feature owners review generated column meanings for F3, F5, F6, F10, F11, F13, F14, F16 and F17.
- [ ] Complete reference bootstrap approved and verified.
- [ ] Central database guide and CODEOWNERS corrected by the responsible team.

**Maintenance responsibility:** Keep the Markdown consistent with committed sources; documentation is not executable migration SQL.

---

[← Database documentation home](../docs.md) · [Seed data](./seed-data.md) · [Relationships & migrations](./relationships-and-migrations.md) · [Decisions & maintenance](./decisions-and-maintenance.md)
