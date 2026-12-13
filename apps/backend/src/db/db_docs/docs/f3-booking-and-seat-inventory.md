# F3 — Search, booking and seat inventory

> **Status: COMMITTED SCHEMA.** See the [current schema snapshot](../docs.md#current-schema-snapshot) for the verified source commit and schema totals. Committed definitions do not prove deployment or completed application behavior.

**Tables (9):** [`seat_inventory`](#table-seat_inventory) · [`booking`](#table-booking) · [`booking_passenger`](#table-booking_passenger) · [`booking_segment`](#table-booking_segment) · [`booking_coupon`](#table-booking_coupon) · [`seat_assignment`](#table-seat_assignment) · [`booking_service_request`](#table-booking_service_request) · [`flight_event_receipt`](#table-flight_event_receipt) · [`booking_change`](#table-booking_change)

**Source:** `schema.sql` Part 12; migration `20261106120300_feature3_search_booking_seats`. Owner doc: [docs/f3-g13.md](../../../../../../docs/f3-g13.md).

Feature 3 (3b in the SQL comments) owns bookings (PNRs), passengers on a booking, segments, coupons (tickets), seat inventory and seat assignments. Other features point at its rows: Feature 6 check-ins, Feature 7 screening, Feature 10 lost-bag reports, Feature 11 miles, Feature 12 orders, Feature 13 complaints and Feature 5 payments all reference `booking`, `booking_passenger`, `booking_segment` or `booking_coupon`.

- **Seat inventory guards overselling in SQL:** the `seat_inventory_no_oversell` trigger rejects an insert, or an update that increases taken seats, when held + sold + unused award seats would exceed capacity. A flight with no `seat_inventory` row cannot be sold.
- **Composite keys prove membership:** coupons are held to their segment and passenger, and other features use `booking_coupon` composite FKs to prove a passenger is booked on a flight.
- **Backend rules:** party rules, quote validity, sales and cancellation windows, seat rules (cabin, exit row, infants), assistance lead times and status steps.
- **Time and money:** business timestamps come from the simulation clock and have no default; `created_at` / `updated_at` are real time and the backend sets `updated_at`. Money is NUMERIC in the base currency. Rows are never deleted; a booking ends in a status.
- **Maintenance lock:** `booking_segment` and `booking_coupon` inserts call `assert_aircraft_available_for_sale_or_schedule()`, so seats cannot be sold on a flight whose aircraft has an `in_maintenance` status period overlapping the flight dates (see [Relationships & migrations](./relationships-and-migrations.md#maintenance-availability-lock)).
- **Sequence:** `ticket_number_seq` (max 9999999999) numbers tickets after the airline's 3-digit prefix.

## Data dictionary

<a id="table-seat_inventory"></a>

### `seat_inventory`

Sellable seats per flight and cabin, with held, sold and award-seat counters.

**Important behavior:** One row per flight and cabin, created from feature 9's layout when feature 2 publishes the flight. A flight with no row is not for sale: booking_segment has a foreign key to it. capacity is the cabin's sellable seats (blocked seats left out). award_limit is the seats feature 11 may sell for miles, set aside from cash sales; award_held_count and award_sold_count are the part of held_count and sold_count paid with miles. Returning award seats to cash 72 hours before departure lowers award_limit to the award seats already used. Taken seats = held + sold + award seats not yet used. A sale can never push taken above capacity (trigger below). Only an aircraft change can leave a cabin over capacity, and feature 2's impact preview shows it. Every change is one UPDATE of this row, so two buyers of the last seat queue on the row lock and the second one fails.

| Column             | SQL type      | Constraints / linkage                                        | Meaning                                               |
| ------------------ | ------------- | ------------------------------------------------------------ | ----------------------------------------------------- |
| `flight_id`        | `UUID`        | cross-FK → `flight(id)`; required                            | Identifier of the related flight; owned by feature 2. |
| `cabin`            | `TEXT`        | required; Allowed: economy, premium_economy, business, first | Cabin.                                                |
| `capacity`         | `INTEGER`     | required; CHECK `capacity >= 0`                              | Sellable seats in the cabin (blocked seats excluded). |
| `held_count`       | `INTEGER`     | required; default `0`; CHECK `held_count >= 0`               | Seats held by unpaid bookings.                        |
| `sold_count`       | `INTEGER`     | required; default `0`; CHECK `sold_count >= 0`               | Seats sold.                                           |
| `award_limit`      | `INTEGER`     | required; default `0`; CHECK `award_limit >= 0`              | Seats set aside for miles (Feature 11).               |
| `award_held_count` | `INTEGER`     | required; default `0`; CHECK `award_held_count >= 0`         | Part of held_count paid with miles.                   |
| `award_sold_count` | `INTEGER`     | required; default `0`; CHECK `award_sold_count >= 0`         | Part of sold_count paid with miles.                   |
| `created_at`       | `TIMESTAMPTZ` | required; default `now()`                                    | Actual database creation timestamp.                   |
| `updated_at`       | `TIMESTAMPTZ` | required; default `now()`                                    | Last modification timestamp (application-maintained). |

**Table-level SQL constraints:** `PRIMARY KEY (flight_id, cabin)` · `CHECK (award_held_count <= held_count AND award_sold_count <= sold_count)` · `CHECK (award_held_count + award_sold_count <= award_limit)`

**Cross-feature linkage (Part 18):** `flight_id` → `flight(id)`.

**Triggers:** `seat_inventory_no_oversell` (BEFORE INSERT OR UPDATE ON seat_inventory).

<a id="table-booking"></a>

### `booking`

One booking (PNR), with its booker, payment type and lifecycle status.

**Important behavior:** One row per booking (a PNR). booked_by_staff_id is the agent who booked for the customer; NULL means the customer booked it. payment_type 'miles' means every segment is an award seat redeemed through feature 11 (backend rule). Status: held -> confirmed or expired; confirmed -> cancelled; expired -> confirmed only when a late payment finds the seats still free. A held booking that is given up or loses a flight expires, so a cancelled booking was confirmed. The total is the sum of the coupons' prices; it is not stored.

| Column               | SQL type      | Constraints / linkage                                                    | Meaning                                                          |
| -------------------- | ------------- | ------------------------------------------------------------------------ | ---------------------------------------------------------------- |
| `id`                 | `UUID`        | PK; required; default `gen_random_uuid()`                                | Unique identifier for this record.                               |
| `booking_reference`  | `TEXT`        | required; unique; CHECK `booking_reference ~ '^[A-HJ-NP-Z2-9]{6}$'`      | Booking reference (PNR) given to the customer.                   |
| `customer_id`        | `UUID`        | FK → `customer(id)`; required                                            | Related `customer` record.                                       |
| `booked_by_staff_id` | `UUID`        | FK → `staff(id)`; nullable                                               | Related `staff` record.                                          |
| `trip_type`          | `TEXT`        | required; Allowed: one_way, return, multi_city                           | one_way, return or multi_city.                                   |
| `status`             | `TEXT`        | required; default `'held'`; Allowed: held, confirmed, cancelled, expired | Current lifecycle status.                                        |
| `payment_type`       | `TEXT`        | required; default `'cash'`; Allowed: cash, miles                         | cash, or miles when every segment is an award seat.              |
| `currency`           | `TEXT`        | required                                                                 | Currency of the amounts on this row (base currency when booked). |
| `contact_email`      | `TEXT`        | required                                                                 | Contact email.                                                   |
| `contact_phone`      | `TEXT`        | nullable                                                                 | Contact phone.                                                   |
| `idempotency_key`    | `TEXT`        | required                                                                 | The Idempotency-Key header of POST /bookings.                    |
| `booked_at`          | `TIMESTAMPTZ` | required                                                                 | Time it was booked.                                              |
| `hold_expires_at`    | `TIMESTAMPTZ` | required                                                                 | Time an unpaid hold expires.                                     |
| `confirmed_at`       | `TIMESTAMPTZ` | nullable                                                                 | Time it was confirmed.                                           |
| `cancelled_at`       | `TIMESTAMPTZ` | nullable                                                                 | Time it was cancelled.                                           |
| `created_at`         | `TIMESTAMPTZ` | required; default `now()`                                                | Actual database creation timestamp.                              |
| `updated_at`         | `TIMESTAMPTZ` | required; default `now()`                                                | Last modification timestamp (application-maintained).            |

**Table-level SQL constraints:** `UNIQUE (customer_id, idempotency_key)` · `CHECK (hold_expires_at > booked_at)` · `CHECK ((status IN ('confirmed', 'cancelled')) = (confirmed_at IS NOT NULL))` · `CHECK ((status = 'cancelled') = (cancelled_at IS NOT NULL))`

**Indexes:** `booking_customer_idx` (index; `(customer_id, booked_at DESC)`); `booking_booked_by_idx` (index; `(booked_by_staff_id) WHERE booked_by_staff_id IS NOT NULL`); `booking_hold_expiry_idx` (index; `(hold_expires_at) WHERE status = 'held'`).

**Cross-feature linkage (Part 18):** `booking_id_customer_key` UNIQUE (id, customer_id); `booking_id_customer_key` UNIQUE (id, customer_id).

<a id="table-booking_passenger"></a>

### `booking_passenger`

One person on a booking, with passenger type and lap-infant link.

**Important behavior:** One row per person on the booking. Names, date of birth and passport stay in feature 7. passenger_type comes from the date of birth on the first departure date. An infant travels on the lap of one adult on the same booking (lap_of_id), and an adult takes at most one infant, so there are never more infants than adults.

| Column           | SQL type      | Constraints / linkage                     | Meaning                                                                |
| ---------------- | ------------- | ----------------------------------------- | ---------------------------------------------------------------------- |
| `id`             | `UUID`        | PK; required; default `gen_random_uuid()` | Unique identifier for this record.                                     |
| `booking_id`     | `UUID`        | FK → `booking(id)`; required              | Related `booking` record.                                              |
| `passenger_id`   | `UUID`        | FK → `passenger(id)`; required            | Related `passenger` record.                                            |
| `passenger_type` | `TEXT`        | required; Allowed: adult, child, infant   | adult, child or infant, from date of birth on the first departure.     |
| `lap_of_id`      | `UUID`        | nullable                                  | Identifier of the related lap of (the adult this infant travels with). |
| `created_at`     | `TIMESTAMPTZ` | required; default `now()`                 | Actual database creation timestamp.                                    |

**Table-level SQL constraints:** `UNIQUE (booking_id, passenger_id)` · `UNIQUE (id, booking_id)` · `UNIQUE (id, booking_id, passenger_id)` · `UNIQUE (lap_of_id, booking_id)` · `FOREIGN KEY (lap_of_id, booking_id) REFERENCES booking_passenger (id, booking_id)` · `CHECK ((passenger_type = 'infant') = (lap_of_id IS NOT NULL))` · `CHECK (lap_of_id <> id)`

**Indexes:** `booking_passenger_passenger_idx` (index; `(passenger_id)`).

<a id="table-booking_segment"></a>

### `booking_segment`

One flight within a booking, with its cabin and fare class.

**Important behavior:** One flight in the booking; segment_order 1 is the first leg. A change (stretch) adds the new segment with the order of the one it replaces, so the order is not unique. fare_class_id NULL means award seats paid with miles: feature 4 has no award fare class. The cabin is the fare class's cabin, and the flight must have seat inventory for it.

| Column          | SQL type      | Constraints / linkage                           | Meaning                                                                       |
| --------------- | ------------- | ----------------------------------------------- | ----------------------------------------------------------------------------- |
| `id`            | `UUID`        | PK; required; default `gen_random_uuid()`       | Unique identifier for this record.                                            |
| `booking_id`    | `UUID`        | FK → `booking(id)`; required                    | Related `booking` record.                                                     |
| `flight_id`     | `UUID`        | required                                        | Feature 2's flight, through seat_inventory.                                   |
| `segment_order` | `SMALLINT`    | required; CHECK `segment_order BETWEEN 1 AND 5` | Leg order; 1 is the first leg (not unique after a change).                    |
| `cabin`         | `TEXT`        | required                                        | Cabin booked; must match the fare class cabin.                                |
| `fare_class_id` | `UUID`        | nullable                                        | Identifier of the related fare class (feature 4's fare_class ; NULL = award). |
| `created_at`    | `TIMESTAMPTZ` | required; default `now()`                       | Actual database creation timestamp.                                           |

**Table-level SQL constraints:** `UNIQUE (booking_id, flight_id)` · `UNIQUE (id, booking_id)` · `UNIQUE (id, booking_id, flight_id)` · `FOREIGN KEY (flight_id, cabin) REFERENCES seat_inventory (flight_id, cabin)`

**Indexes:** `booking_segment_flight_idx` (index; `(flight_id, cabin)`).

**Cross-feature linkage (Part 18):** `(fare_class_id, cabin)` → `fare_class(id,cabin)`.

**Triggers:** `booking_segment_maintenance_availability` (BEFORE INSERT OR UPDATE OF flight_id ON booking_segment).

<a id="table-booking_coupon"></a>

### `booking_coupon`

One passenger on one segment: the sale, its price and the ticket number.

**Important behavior:** One passenger on one segment: the sale, its price and the ticket. Check-in, boarding and no-show are feature 6's (check_in); this status is only the sale, and all coupons of a segment move together. booking_id, flight_id and passenger_id are copies held to the segment and the passenger by composite foreign keys, so a coupon cannot join two bookings and the one-ticket-per-person index cannot be bypassed. price_total is the cash the coupon costs, which feature 5a collects. A cash coupon has feature 4's quote and its total. An award coupon (miles) has no quote, and its price is the taxes and carrier charges from feature 4's award fee quote. A lap infant has no quote and pays 0 until feature 4 prices infants. ticket_number is issued at confirm: the airline's 3-digit number (the one feature 6 seeds as bag_tag_airline_number) followed by ticket_number_seq padded to 10 digits. A coupon rebooked on a partner names the partner airline.

| Column                 | SQL type         | Constraints / linkage                                                                           | Meaning                                                   |
| ---------------------- | ---------------- | ----------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| `id`                   | `UUID`           | PK; required; default `gen_random_uuid()`                                                       | Unique identifier for this record.                        |
| `booking_id`           | `UUID`           | required                                                                                        | Identifier of the related booking.                        |
| `booking_segment_id`   | `UUID`           | required                                                                                        | Identifier of the related booking segment.                |
| `booking_passenger_id` | `UUID`           | required                                                                                        | Identifier of the related booking passenger.              |
| `flight_id`            | `UUID`           | required                                                                                        | Identifier of the related flight.                         |
| `passenger_id`         | `UUID`           | required                                                                                        | Identifier of the related passenger.                      |
| `fare_quote_id`        | `UUID`           | cross-FK → `fare_quote(id)`; nullable                                                           | Identifier of the related fare quote; owned by feature 4. |
| `price_total`          | `NUMERIC(12, 2)` | required; CHECK `price_total >= 0`                                                              | Cash price of the coupon that Feature 5a collects.        |
| `ticket_number`        | `TEXT`           | nullable; unique; CHECK `ticket_number ~ '^[0-9]{13}$'`                                         | 13-digit ticket number issued at confirmation.            |
| `status`               | `TEXT`           | required; default `'held'`; Allowed: held, confirmed, cancelled, expired                        | Current lifecycle status.                                 |
| `cancel_reason`        | `TEXT`           | nullable; Allowed: customer_request, staff_request, flight_cancelled, rebooked_partner, changed | Why the coupon was cancelled.                             |
| `partner_airline`      | `TEXT`           | cross-FK → `partner_airline(code)`; nullable                                                    | Partner airline; owned by feature 2.                      |
| `cancelled_at`         | `TIMESTAMPTZ`    | nullable                                                                                        | Time it was cancelled.                                    |
| `created_at`           | `TIMESTAMPTZ`    | required; default `now()`                                                                       | Actual database creation timestamp.                       |
| `updated_at`           | `TIMESTAMPTZ`    | required; default `now()`                                                                       | Last modification timestamp (application-maintained).     |

**Table-level SQL constraints:** `UNIQUE (booking_segment_id, booking_passenger_id)` · `UNIQUE (booking_passenger_id, flight_id)` · `UNIQUE (booking_passenger_id, flight_id, passenger_id)` · `UNIQUE (id, flight_id)` · `FOREIGN KEY (booking_segment_id, booking_id, flight_id) REFERENCES booking_segment (id, booking_id, flight_id)` · `FOREIGN KEY (booking_passenger_id, booking_id, passenger_id) REFERENCES booking_passenger (id, booking_id, passenger_id)` · `CHECK ((status IN ('confirmed', 'cancelled')) = (ticket_number IS NOT NULL))` · `CHECK ((status = 'cancelled') = (cancel_reason IS NOT NULL))` · `CHECK ((status = 'cancelled') = (cancelled_at IS NOT NULL))` · `CHECK ((cancel_reason IS NOT DISTINCT FROM 'rebooked_partner') = (partner_airline IS NOT NULL))`

**Indexes:** `booking_coupon_person_uq` (unique; `(flight_id, passenger_id) WHERE status IN ('held', 'confirmed')`); `booking_coupon_booking_idx` (index; `(booking_id)`); `booking_coupon_passenger_idx` (index; `(passenger_id)`); `booking_coupon_fare_quote_idx` (index; `(fare_quote_id) WHERE fare_quote_id IS NOT NULL`).

**Cross-feature linkage (Part 18):** `fare_quote_id` → `fare_quote(id)`; `partner_airline` → `partner_airline(code)`; `booking_coupon_id_booking_key` UNIQUE (id, booking_id); `booking_coupon_id_booking_key` UNIQUE (id, booking_id).

**Triggers:** `booking_coupon_maintenance_on_insert` (BEFORE INSERT ON booking_coupon); `booking_coupon_maintenance_on_update` (BEFORE UPDATE OF status, flight_id ON booking_coupon).

<a id="table-seat_assignment"></a>

### `seat_assignment`

Seat holds and assignments for coupons, kept as history once released.

**Important behavior:** Seats taken by coupons, including feature 6's short holds at check-in and paid seats waiting for feature 5a.

- `held`: kept until hold_expires_at while the passenger pays a seat fee or confirms the change
- `assigned`: the coupon's seat
- `released`: history: the seat was changed, the hold lapsed, or the booking or flight ended

One index covers holds and assigned seats, so a seat can never be held for one passenger and assigned to another. A coupon has at most one assigned seat and one held seat (its next seat) at a time. Infants take no seat (backend). fee_amount is a seat fee paid after booking (feature 4's seat_fee, through feature 5a). A seat chosen while booking is priced in the fare quote, so its fee_amount is 0. assigned_by_staff_id is set when an agent forces a seat (logged in feature 15 with a reason).

| Column                 | SQL type         | Constraints / linkage                              | Meaning                                                                  |
| ---------------------- | ---------------- | -------------------------------------------------- | ------------------------------------------------------------------------ |
| `id`                   | `UUID`           | PK; required; default `gen_random_uuid()`          | Unique identifier for this record.                                       |
| `booking_coupon_id`    | `UUID`           | required                                           | Identifier of the related booking coupon.                                |
| `flight_id`            | `UUID`           | required                                           | Identifier of the related flight.                                        |
| `seat_code`            | `TEXT`           | required; CHECK `seat_code ~ '^[1-9][0-9]?[A-Z]$'` | Seat code ('12A', the format of feature 6's pass).                       |
| `status`               | `TEXT`           | required; Allowed: held, assigned, released        | Current lifecycle status.                                                |
| `hold_expires_at`      | `TIMESTAMPTZ`    | nullable                                           | Time the hold expires.                                                   |
| `fee_amount`           | `NUMERIC(12, 2)` | required; default `0`; CHECK `fee_amount >= 0`     | Seat fee for a seat bought after booking; 0 when chosen while booking.   |
| `payment_id`           | `UUID`           | cross-FK → `payment(id)`; nullable                 | Identifier of the related payment (feature 5a; set when a fee was paid). |
| `assigned_by_staff_id` | `UUID`           | FK → `staff(id)`; nullable                         | Related `staff` record.                                                  |
| `assigned_at`          | `TIMESTAMPTZ`    | nullable                                           | Time it was assigned.                                                    |
| `released_at`          | `TIMESTAMPTZ`    | nullable                                           | Time it was released.                                                    |
| `created_at`           | `TIMESTAMPTZ`    | required; default `now()`                          | Actual database creation timestamp.                                      |
| `updated_at`           | `TIMESTAMPTZ`    | required; default `now()`                          | Last modification timestamp (application-maintained).                    |

**Table-level SQL constraints:** `FOREIGN KEY (booking_coupon_id, flight_id) REFERENCES booking_coupon (id, flight_id)` · `CHECK (status <> 'held' OR hold_expires_at IS NOT NULL)` · `CHECK (status <> 'assigned' OR assigned_at IS NOT NULL)` · `CHECK ((status = 'released') = (released_at IS NOT NULL))` · `CHECK (status <> 'assigned' OR fee_amount = 0 OR payment_id IS NOT NULL)`

**Indexes:** `seat_assignment_seat_uq` (unique; `(flight_id, seat_code) WHERE status <> 'released'`); `seat_assignment_live_uq` (unique; `(booking_coupon_id, status) WHERE status IN ('held', 'assigned')`); `seat_assignment_coupon_idx` (index; `(booking_coupon_id, flight_id)`); `seat_assignment_hold_expiry_idx` (index; `(hold_expires_at) WHERE status = 'held'`).

**Cross-feature linkage (Part 18):** `payment_id` → `payment(id)`.

<a id="table-booking_service_request"></a>

### `booking_service_request`

Special-assistance request on a booking, by structured code.

**Important behavior:** A structured code, never free text; features 6, 10 and 13 read the same value. A NULL segment means every segment. requested -> accepted or rejected; accepted -> completed. handled_by_staff_id and handled_at are the last staff step.

| Column                 | SQL type      | Constraints / linkage                                                              | Meaning                                               |
| ---------------------- | ------------- | ---------------------------------------------------------------------------------- | ----------------------------------------------------- |
| `id`                   | `UUID`        | PK; required; default `gen_random_uuid()`                                          | Unique identifier for this record.                    |
| `booking_id`           | `UUID`        | required                                                                           | Identifier of the related booking.                    |
| `booking_passenger_id` | `UUID`        | required                                                                           | Identifier of the related booking passenger.          |
| `booking_segment_id`   | `UUID`        | nullable                                                                           | Segment the request applies to; NULL = every segment. |
| `service_code`         | `TEXT`        | required; Allowed: WCHR, WCHS, WCHC, UMNR, MEDA                                    | Structured special-assistance code.                   |
| `status`               | `TEXT`        | required; default `'requested'`; Allowed: requested, accepted, rejected, completed | Current lifecycle status.                             |
| `note`                 | `TEXT`        | nullable                                                                           | Required for UMNR (guardian contact) and MEDA.        |
| `decision_note`        | `TEXT`        | nullable                                                                           | Decision note (why a request was rejected).           |
| `requested_at`         | `TIMESTAMPTZ` | required                                                                           | Time it was requested.                                |
| `handled_by_staff_id`  | `UUID`        | FK → `staff(id)`; nullable                                                         | Related `staff` record.                               |
| `handled_at`           | `TIMESTAMPTZ` | nullable                                                                           | Time it was handled.                                  |
| `created_at`           | `TIMESTAMPTZ` | required; default `now()`                                                          | Actual database creation timestamp.                   |
| `updated_at`           | `TIMESTAMPTZ` | required; default `now()`                                                          | Last modification timestamp (application-maintained). |

**Table-level SQL constraints:** `FOREIGN KEY (booking_passenger_id, booking_id) REFERENCES booking_passenger (id, booking_id)` · `FOREIGN KEY (booking_segment_id, booking_id) REFERENCES booking_segment (id, booking_id)` · `CHECK (service_code NOT IN ('UMNR', 'MEDA') OR note IS NOT NULL)` · `CHECK (status <> 'rejected' OR decision_note IS NOT NULL)` · `CHECK ((status = 'requested') = (handled_by_staff_id IS NULL))` · `CHECK ((status = 'requested') = (handled_at IS NULL))`

**Indexes:** `booking_service_request_live_uq` (unique; `(booking_passenger_id, booking_segment_id, service_code) NULLS NOT DISTINCT WHERE status IN ('requested', 'accepted')`); `booking_service_request_queue_idx` (index; `(requested_at) WHERE status = 'requested'`); `booking_service_request_booking_idx` (index; `(booking_id)`); `booking_service_request_segment_idx` (index; `(booking_segment_id) WHERE booking_segment_id IS NOT NULL`).

<a id="table-flight_event_receipt"></a>

### `flight_event_receipt`

Feature 2 flight events that Feature 3b has already handled.

**Important behavior:** Feature 2's flight events that feature 3b has handled (created, aircraft_changed, cancelled). A repeat finds its row and is skipped. On startup the backend handles, in seq order, every such flight_event without a row here, so a missed event is caught up without a replay from feature 2's outbox (which tracks one published_at for all subscribers).

| Column         | SQL type      | Constraints / linkage                       | Meaning                                              |
| -------------- | ------------- | ------------------------------------------- | ---------------------------------------------------- |
| `event_id`     | `UUID`        | PK; cross-FK → `flight_event(id)`; required | Identifier of the related event; owned by feature 2. |
| `processed_at` | `TIMESTAMPTZ` | required                                    | Time it was processed.                               |

**Cross-feature linkage (Part 18):** `event_id` → `flight_event(id)`.

<a id="table-booking_change"></a>

### `booking_change`

A stretch-goal booking change, linking the old and new segments.

**Important behavior:** The new segment is held first; the old one is cancelled (reason 'changed') when the change completes.

| Column                 | SQL type         | Constraints / linkage                                               | Meaning                                               |
| ---------------------- | ---------------- | ------------------------------------------------------------------- | ----------------------------------------------------- |
| `id`                   | `UUID`           | PK; required; default `gen_random_uuid()`                           | Unique identifier for this record.                    |
| `booking_id`           | `UUID`           | required                                                            | Identifier of the related booking.                    |
| `old_segment_id`       | `UUID`           | required                                                            | Segment being replaced.                               |
| `new_segment_id`       | `UUID`           | required                                                            | Replacement segment, held first.                      |
| `fare_difference`      | `NUMERIC(12, 2)` | required                                                            | Fare difference (negative means a refund is due).     |
| `change_fee`           | `NUMERIC(12, 2)` | required; default `0`; CHECK `change_fee >= 0`                      | Fee charged for the change.                           |
| `status`               | `TEXT`           | required; default `'pending'`; Allowed: pending, completed, expired | Current lifecycle status.                             |
| `requested_by_user_id` | `UUID`           | FK → `user(id)`; required                                           | User who requested the change.                        |
| `requested_at`         | `TIMESTAMPTZ`    | required                                                            | Time it was requested.                                |
| `completed_at`         | `TIMESTAMPTZ`    | nullable                                                            | Time it was completed.                                |
| `created_at`           | `TIMESTAMPTZ`    | required; default `now()`                                           | Actual database creation timestamp.                   |
| `updated_at`           | `TIMESTAMPTZ`    | required; default `now()`                                           | Last modification timestamp (application-maintained). |

**Table-level SQL constraints:** `UNIQUE (new_segment_id, booking_id)` · `FOREIGN KEY (old_segment_id, booking_id) REFERENCES booking_segment (id, booking_id)` · `FOREIGN KEY (new_segment_id, booking_id) REFERENCES booking_segment (id, booking_id)` · `CHECK (new_segment_id <> old_segment_id)` · `CHECK ((status = 'completed') = (completed_at IS NOT NULL))`

**Indexes:** `booking_change_one_pending_uq` (unique; `(booking_id) WHERE status = 'pending'`); `booking_change_old_segment_idx` (index; `(old_segment_id)`).

---

[← Database documentation home](../docs.md) · [Seed data](./seed-data.md) · [Relationships & migrations](./relationships-and-migrations.md) · [Decisions & maintenance](./decisions-and-maintenance.md)
