# Cross-feature Relationships, Constraints & Migrations

> **Status: COMMITTED SCHEMA.** See the [current schema snapshot](../docs.md#current-schema-snapshot) for the verified source commit and schema totals. Committed definitions do not prove deployment or completed application behavior.

## Cross-feature relationships

Current `schema.sql` has 18 parts. Each feature's own tables are in its part. Cross-feature FKs are declared in two places:

- **Inline, inside the feature's own part.** These are hard dependencies: the table cannot be created without the target table, and they stay when Part 18 is removed. The [inline list](#inline-cross-feature-fks) below names them all.
- **Part 18**, which holds the optional and later-added cross-feature FKs, grouped by the feature that holds the id. `schema.sql` labels Part 18 optional (a feature still works without it, with the backend checking ids through the other feature's API instead), and each feature migration adds its own Part 18 statements. The constraints are committed in the migrations.

Removing Part 18 therefore does **not** remove every cross-module FK. The table lists both kinds; inline examples are marked "(inline)".

| Referencing feature | Target                              | Examples                                                                                                                                                                                                                                                                                   |
| ------------------- | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| F2                  | F9                                  | flight aircraft; flight-event old/new aircraft; schedule_approval and aircraft_request aircraft                                                                                                                                                                                            |
| F9                  | F2                                  | aircraft base airport; turnaround flight and airport                                                                                                                                                                                                                                       |
| F4                  | F2                                  | base fares / baggage rates → route; fare quotes → flight                                                                                                                                                                                                                                   |
| F7                  | F1 / F2 / F3                        | customer → `user(id, type)` (inline); screening_check.flight_id → flight; screening_check.pnr_id → booking                                                                                                                                                                                 |
| F12                 | F2 / F3 / F5 / F7 / F9              | menus, settings, warehouses, catering, transfers, stock → network/aircraft; product_order → booking_segment and payment; order lines → booking_coupon; product_sale → payment; product_order.customer_id → customer (inline)                                                               |
| F8                  | F2 / F1                             | crew/pairing/roster base_airport → airport; pairing_leg.flight_id → flight; staff FKs                                                                                                                                                                                                      |
| F6                  | F2 / F3 / F5 / F7                   | gate → airport; check_in → flight and `booking_coupon(booking_passenger_id, flight_id, passenger_id)`; checked_bag excess payment → payment; boarding rows → flight; check_in.passenger_id → passenger (inline)                                                                            |
| F10                 | F2 / F3 / F4 / F6 / F7              | station contacts, found bags, locations, delivery → airport; reports and found bags → flight; reports → booking_coupon; found_bag → checked_bag; lost_bag_report → passenger and customer, bag_cost → expense (inline)                                                                     |
| F13                 | F2 / F3 / F7 / F10 / F12            | complaint_case → lost_bag_report and booking_passenger; flight and food complaints → flight; food_complaint `(product_id, product_category)` → `product(id, category)` (inline); complaint_case, notification and notification_preference → passenger/customer (inline)                    |
| F3                  | F2 / F4 / F5 / F7                   | seat_inventory → flight; segment → `fare_class(id, cabin)`; coupon → fare_quote and partner_airline; flight_event_receipt → flight_event; seat_assignment → payment; booking → customer and booking_passenger → passenger (inline)                                                         |
| F11                 | F3 / F4 / F7 / F15                  | earn rules and ledger → fare_class; award release → seat_inventory; ledger and benefit uses → booking_coupon; insurance → `booking(id, customer_id)`; ledger → audit_log; loyalty_member → customer (inline)                                                                               |
| F17                 | F2 / F5 / F7                        | cargo_booking → customer, route, `flight(id, route_id)` and payment; shipment events → flight, airport, flight_event and refund                                                                                                                                                            |
| F5                  | F2 / F3 / F7 / F8 / F13 / F15 / F17 | payment → booking and cargo_booking; payment_line → `booking_coupon(id, booking_id)`; refund and voucher → case_compensation; refund and pay_run → audit_log; refund_event_receipt → flight_event; voucher and payment → customer, payroll_line → crew and pairing, payout → crew (inline) |
| F15                 | F1                                  | role_screen → role (inline)                                                                                                                                                                                                                                                                |

<a id="inline-cross-feature-fks"></a>

**Inline cross-feature FKs (declared in Parts 1–17, not Part 18).** Deleting Part 18 leaves all of these in place:

- **F1 actor and identity columns.** Every feature part except F15 and F16 declares `REFERENCES staff (id)` for who-did-it columns (`updated_by`, `created_by`, `*_by_staff_id`, `staff_id` and similar). Also: F7 `customer (user_id, user_type)` → `"user"(id, type)`, F3 `booking_change.requested_by_user_id` and F5 `refund.requested_by_user_id` → `"user"(id)`, F15 `role_screen.role_id` → `role(id)`.
- **F7 customer and passenger.** F3 `booking.customer_id` and `booking_passenger.passenger_id`; F5 `compensation_voucher.customer_id` and `payment.payer_customer_id`; F6 `check_in.passenger_id`; F10 `lost_bag_report.passenger_id` and `reported_by_customer_id`; F11 `loyalty_member.customer_id`; F12 `product_order.customer_id`; F13 `complaint_case.passenger_id` and `customer_id`, `notification_preference.customer_id`, `notification.customer_id`.
- **Other features.** F13 `food_complaint (product_id, product_category)` → F12 `product(id, category)`; F10 `bag_cost.expense_id` → F4 `expense(id)`; F5 `payroll_line.crew_id` and `pairing_id` → F8 `crew(id)` and `pairing(id)`; F5 `payout.crew_id` → F8 `crew(id)`.

**Membership keys added in Part 18.** Several features add a unique key to another feature's table so a composite FK can prove membership. None of these changes any row:

- `fare_class UNIQUE (id, cabin)`, so a booking segment proves its cabin.
- `booking UNIQUE (id, customer_id)`, so an insurance policy proves its member is the booker.
- `flight UNIQUE (id, route_id)`, so a cargo booking proves its flight is on its route.
- `booking_coupon UNIQUE (id, booking_id)`, so a payment line proves its coupon is on the payment's booking.

Part 18 also adds `flight_route_service_date_idx` for Feature 3 search.

F8 fleet/rating strings use **aircraft_type.model**, not aircraft_type.code. No SQL FK enforces that lookup. Country codes have a lowercase two-letter format check on airport, F6 visa and travel-document columns, and F8 country tables, without a canonical-country FK. Cabin count is derived from layout seats and crew_setting.seats_per_cabin_crew (default 50).

**Not SQL FK-enforced:**

- Polymorphic ids: `fare_quote_line.source_id`, `finance_posting.source_id` and `audit_log.entity_id`.
- Values that are not row keys: `screening_check.run_id`, `check_in.screening_run_id` and `inbound_event.source_event_id`, which is the sender's event id.
- User ids: `audit_log.actor_id` (the user id of whoever acted, or NULL for the system). `booking_change.requested_by_user_id` and `refund.requested_by_user_id` are FKs to `"user"(id)`; see the [inline list](#inline-cross-feature-fks).
- `promo_redemption.booking_ref`, which is text with no cross-module FK.
- Stripe ids on `payment_attempt` and `refund`.
- Every F14 `bi_` table, by design: each copied row keeps its source id as its key.

The F3 booking and F5 payment links that F7 and F12 previously held without FKs are now enforced.

F8 run ownership is enforced through roster_run_pairing: pairing_id is unique across runs, assignments reference that link and their own pairing leg, and rule breaks reference both the run/pairing and leg/pairing. See [F8](./f8-crew-management-and-rostering.md) for history/deletion boundaries.

<a id="maintenance-availability-lock"></a>

## Maintenance availability lock

Three migrations (`20261125120000`, `20261125130000`, `20261127120000`) make F9 maintenance block flights and ticket sales in SQL. The functions and triggers are at the end of `schema.sql`, after Part 18.

- `aircraft_maintenance` gains an approval step: `pending_approval` and `rejected` requests have no status period, and every other status links exactly one.
- `lock_aircraft_for_maintenance()` on `aircraft_status_period` takes a `FOR NO KEY UPDATE` lock on the aircraft row when a period is `in_maintenance`.
- `assert_aircraft_available_for_sale_or_schedule(aircraft, start, end)` takes a `FOR SHARE` lock on the aircraft and raises SQLSTATE 23514 with constraint name `aircraft_maintenance_unavailable` when a live `in_maintenance` period overlaps the flight's UTC dates.
- The check is called by three triggers: `flight_maintenance_availability` on flight insert or change of aircraft, times or status (for scheduled, delayed, holding or diverted flights); `booking_segment_maintenance_availability`; and `booking_coupon_maintenance_on_insert` / `_on_update` for held or confirmed coupons.
- A period blocks only from its `start_date` to its `end_date`; an overrun is handled by moving the end date, not by blocking the aircraft until sign-off.

## Migration history

| Migration                                                     | Effect                                                                                                                                                                                                                         |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `20260928160443`                                              | Original plural-table scaffold                                                                                                                                                                                                 |
| `20260928162047`                                              | Replaces plural tables with singular user, refresh_token, customer; reconnects staff                                                                                                                                           |
| `20261012150000_level1_schema`                                | Drops four scaffold tables with CASCADE, creates 69-table Level 1 schema and inserts admin role                                                                                                                                |
| `20261023130000_feature2_schedule_approval`                   | Adds four F2 tables, airport country CHECK, departed/arrived event values, two approval setting keys and inserted defaults                                                                                                     |
| `20261024120000_feature8_crew_rostering`                      | Adds eleven F8 tables, sequence, indexes, CHECKs, FKs and eleven inserted settings                                                                                                                                             |
| `20261025120000_feature7_screening_iteration_03`              | F7 Iteration-03: identity snapshot and `name_similarity` on screening_check, `entry_change` trigger point, drops `flight_dep_at`, `revision` on screening_review in place of one review per check, `gender` on watchlist_entry |
| `20261106120000_feature6_check_in_boarding`                   | Part 9: eleven F6 tables, `bag_tag_seq`, settings and carry-on defaults, append-only `boarding_event`; F6 cross-FKs                                                                                                            |
| `20261106120100_feature10_lost_and_found`                     | Part 10: eight F10 tables, `lost_bag_case_seq`, two settings, append-only `bag_location_event`; F10 cross-FKs                                                                                                                  |
| `20261106120200_feature13_customer_service`                   | Part 11: eleven F13 tables, `complaint_case_seq`, 14 notification types and their templates, append-only `case_event`, fixed-content `notification`; F13 cross-FKs                                                             |
| `20261106120300_feature3_search_booking_seats`                | Part 12: nine F3 tables, `ticket_number_seq`, oversell trigger; closes the FKs F6, F7, F10, F12 and F13 left open for bookings; adds `fare_class (id, cabin)` key and the flight search index                                  |
| `20261106120400_feature11_loyalty`                            | Part 13: nine F11 tables, member/policy sequences, ledger and balance-guard triggers, settings, tier rules and benefits; 3 notification types and templates; `booking (id, customer_id)` key                                   |
| `20261106120500_feature17_cargo`                              | Part 14: eleven F17 tables, `air_waybill_serial_seq`, settings, transitions, commodity types, rates, keywords and conflicts; `flight (id, route_id)` key                                                                       |
| `20261106120600_feature5_payments_finance`                    | Part 15: fifteen F5 tables, `receipt_number_seq`, settings, append-only `finance_posting`; 4 notification types and templates; closes the payment FKs F3, F6, F12 and F17 left open; `booking_coupon (id, booking_id)` key     |
| `20261106120700_feature14_bi_dashboards`                      | Part 16: eight F14 reporting tables and the on-time setting; no cross-feature FKs                                                                                                                                              |
| `20261111090000_promo_redemption_booking_ref`                 | F4 promo use counted once per booking: adds `booking_ref`, `status`, `released_at`; drops one-per-quote uniqueness                                                                                                             |
| `20261113120000_feature16_interaction_sessions`               | Part 17: two F16 tables                                                                                                                                                                                                        |
| `20261122120000_feature14_bi_extra_data`                      | Adds `bi_aircraft`, `bi_aircraft_downtime`, `bi_extra_revenue_day` and new `bi_flight` / `bi_metric_day` columns                                                                                                               |
| `20261124120000_feature13_booking_notifications`              | Inserts 5 Feature 3 booking notification types and their templates                                                                                                                                                             |
| `20261125120000_aircraft_maintenance_approval`                | F9 `pending_approval` / `rejected` statuses; `status_period_id` becomes nullable with a matching CHECK                                                                                                                         |
| `20261125130000_block_flights_and_tickets_during_maintenance` | Maintenance lock functions and triggers on aircraft_status_period, flight, booking_segment and booking_coupon                                                                                                                  |
| `20261127120000_maintenance_blocks_only_its_window`           | Replaces the availability check so a period blocks only its own date window                                                                                                                                                    |
| `20261129120000_f12_complimentary_snacks`                     | Adds `cabin_setting.snacks_complimentary`, required for network scope                                                                                                                                                          |
| `20261129130000_f12_product_category_fields`                  | Adds `product_premium_meal_only_check`                                                                                                                                                                                         |
| `20261206120000_feature2_aircraft_request`                    | Adds F2 `aircraft_request` with its aircraft cross-FKs                                                                                                                                                                         |
| `20261213120000_feature2_aircraft_request_closing`            | Adds `resulting_flight_id`, `closed_by`, `closed_at`, `updated_at` and the `consumed` status to `aircraft_request`                                                                                                             |

**Data preservation:**

- **Level 1** drops existing scaffold records.
- **F2:** the country CHECK can reject existing free-text or uppercase country values.
- **F7 screening:** the migration fills the snapshot of existing screening_check rows from today's passenger and watchlist values, and makes existing reviews revision 1.
- **F3 and F5:** both add FKs to existing F6, F7, F10, F12 and F13 tables. Any existing row whose booking, coupon or payment id does not match a real row makes the migration fail. Check dangling ids before deploying to a populated database.
- **Promo redemptions:** existing rows get `booking_ref = 'quote:<fare_quote_id>'`.
- **F14 extra data:** the migration deletes the contents of six `bi_` tables. They are a rebuildable copy, so the next pipeline run refills them.
- **F12 snacks:** network `cabin_setting` rows get `snacks_complimentary = false`.
- **F12 products:** `is_premium` is cleared on non-meal products, and `product_dietary` rows for duty-free products are deleted.

The new migrations use CREATE TABLE and INSERT statements without general rerun protection; let Prisma track migration application. No migration or reset was run for this docs update.

The original Level 1 migration has not been rewritten. Current schema.sql consolidates that baseline with every later addition; it is no longer identical to any historical migration. Run migration deployment through the Database Team rather than executing consolidated SQL over an existing database.

## SQL behavior Prisma does not fully express

Preserve these rules when introspecting or generating migrations:

- GiST exclusion constraints on aircraft flight schedules and status periods; btree_gist extension.
- Trigram/expression watchlist indexes, pg_trgm and name_key().
- Partial, expression and NULLS NOT DISTINCT uniqueness. Prisma represents some partial indexes, but not every SQL rule.
- CHECKs and composite FKs, including schedule approval state integrity, F8 run ownership, F3 coupon membership, F11 ledger shape, F17 event chaining and F5 payment and refund integrity.
- forbid_mutation() triggers on the append-only tables listed in [docs.md](../docs.md#reading-and-integration-notes); a separate trigger protects aircraft_type.layout, and `notification_content_fixed` limits notification updates.
- Business-logic triggers: `seat_inventory_no_oversell`, `loyalty_member_balance_guard`, `loyalty_transaction_apply` and the [maintenance availability lock](#maintenance-availability-lock).
- Generated identity sequences such as flight_event.seq and audit_log.seq; omit these on inserts. Allocation order does not guarantee commit order. Named sequences (`bag_tag_seq`, `lost_bag_case_seq`, `complaint_case_seq`, `ticket_number_seq`, `loyalty_member_number_seq`, `loyalty_policy_number_seq`, `air_waybill_serial_seq`, `receipt_number_seq`) are formatted into business numbers by the backend.
- F8 partial indexes prevent duplicate active crew/leg and pilot-seat assignments, but cross-flight overlap, rest/legality, publish gating and published-history policies require backend transactions.
- F7 screening snapshots, conditional entry-side NULL checks and UNIQUE (screening_check_id, revision) are SQL rules. Screening immutability, latest-review resolution and queue queries require application logic.
- The Prisma header requires list back-relations for user.customer, user.staff and fare_quote.promo_redemption after re-introspection. This is an ORM modeling adjustment, not permission to change SQL cardinality.

Design comments in SQL are requirements, not proof that workers, guards, audit masking or reference datasets are implemented. Verify a running database independently before recording deployment approval.

---

[← Database documentation home](../docs.md) · [Seed data](./seed-data.md) · [Relationships & migrations](./relationships-and-migrations.md) · [Decisions & maintenance](./decisions-and-maintenance.md)
