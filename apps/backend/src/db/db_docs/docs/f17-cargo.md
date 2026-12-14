# F17 — Cargo and air freight

> **Status: COMMITTED SCHEMA.** See the [current schema snapshot](../docs.md#current-schema-snapshot) for the verified source commit and schema totals. Committed definitions do not prove deployment or completed application behavior.

**Tables (11):** [`cargo_setting`](#table-cargo_setting) · [`cargo_status_transition`](#table-cargo_status_transition) · [`cargo_commodity_type`](#table-cargo_commodity_type) · [`cargo_prohibited_item`](#table-cargo_prohibited_item) · [`cargo_rate`](#table-cargo_rate) · [`cargo_booking`](#table-cargo_booking) · [`cargo_shipment_event`](#table-cargo_shipment_event) · [`cargo_claim`](#table-cargo_claim) · [`cargo_claim_decision`](#table-cargo_claim_decision) · [`cargo_notice`](#table-cargo_notice) · [`cargo_handling_conflict`](#table-cargo_handling_conflict)

**Source:** `schema.sql` Part 14; migration `20261106120500_feature17_cargo`. Owner doc: [docs/f17-g8.md](../../../../../../docs/f17-g8.md).

Feature 17 holds commodity types and rates, prohibited keywords, cargo bookings with their Air Waybill, a chained shipment-event history, claims and decisions, and in-app notices. It also adds `UNIQUE (id, route_id)` on Feature 2's `flight`, so a cargo booking can prove its flight is on its route.

- **Status machine in SQL:** every `cargo_shipment_event` must be an allowed move in `cargo_status_transition`, and each event names the one before it, so two concurrent moves from the same status cannot both be stored.
- **Append-only history:** `cargo_shipment_event` blocks UPDATE, DELETE and TRUNCATE.
- **Backend rules:** flight assignment, capacity, regulation keywords, the hold timer, weight tolerance, the claim window and refund calls.
- **Time and money:** business timestamps come from the simulation clock; money is NUMERIC in the base currency, with a currency snapshot on bookings and claims. Rows are never deleted; types, rates and keywords are retired with `is_active`.
- **Sequence:** `air_waybill_serial_seq` (1000000–9999999, no cycle) supplies the 7-digit Air Waybill serial.

## Data dictionary

<a id="table-cargo_setting"></a>

### `cargo_setting`

Feature 17 configuration keys.

**Important behavior:** Closed list of keys; values are validated by the backend. The Air Waybill prefix is the airline's 3-digit number, which feature 6 already keeps as check_in_setting 'bag_tag_airline_number' (also used for feature 3's tickets).

| Column       | SQL type      | Constraints / linkage                                                                                                                                                                                              | Meaning                                               |
| ------------ | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------- |
| `key`        | `TEXT`        | PK; required; Allowed: volumetric_kg_per_m3, baggage_reserve_kg_per_passenger, baggage_reserve_floor_percent, booking_cutoff_hours, hold_minutes, weight_tolerance_percent, claim_window_days, request_window_days | Configuration key.                                    |
| `value`      | `TEXT`        | required                                                                                                                                                                                                           | Setting value, stored as text.                        |
| `updated_at` | `TIMESTAMPTZ` | required; default `now()`                                                                                                                                                                                          | Last modification timestamp (application-maintained). |
| `updated_by` | `UUID`        | FK → `staff(id)`; nullable                                                                                                                                                                                         | Staff member who last changed this record.            |

**Inserted rows:** see [Seed data](./seed-data.md).

<a id="table-cargo_status_transition"></a>

### `cargo_status_transition`

Allowed shipment status moves and the actor permitted to make each.

**Important behavior:** The doc's transition table: every shipment event must be one of these moves, made by that actor. The first event of a booking ('held', by the customer) has no status before it and is checked on cargo_shipment_event itself.

| Column          | SQL type | Constraints / linkage                      | Meaning                      |
| --------------- | -------- | ------------------------------------------ | ---------------------------- |
| `status_before` | `TEXT`   | required                                   | Status the move starts from. |
| `event_type`    | `TEXT`   | required                                   | Event type.                  |
| `status_after`  | `TEXT`   | required                                   | Status the move ends in.     |
| `actor_type`    | `TEXT`   | required; Allowed: customer, staff, system | Who may make the move.       |

**Table-level SQL constraints:** `PRIMARY KEY (status_before, event_type, status_after, actor_type)`

**Inserted rows:** see [Seed data](./seed-data.md).

<a id="table-cargo_commodity_type"></a>

### `cargo_commodity_type`

Goods types a shipper can choose, with regulation limits and handling class.

**Important behavior:** The goods types a shipper picks from, each with its regulation limits.

| Column                | SQL type         | Constraints / linkage                                          | Meaning                                               |
| --------------------- | ---------------- | -------------------------------------------------------------- | ----------------------------------------------------- |
| `id`                  | `UUID`           | PK; required; default `gen_random_uuid()`                      | Unique identifier for this record.                    |
| `code`                | `TEXT`           | required; unique                                               | Code (e.g. 'GEN').                                    |
| `name`                | `TEXT`           | required                                                       | Name.                                                 |
| `handling_class`      | `TEXT`           | required; Allowed: general, perishable, dangerous, live_animal | general, perishable, dangerous or live_animal.        |
| `min_weight_kg`       | `NUMERIC(10, 1)` | required; default `1`; CHECK `min_weight_kg > 0`               | Minimum weight in kilograms.                          |
| `max_weight_kg`       | `NUMERIC(10, 1)` | required                                                       | Maximum weight in kilograms.                          |
| `max_piece_weight_kg` | `NUMERIC(10, 1)` | required; CHECK `max_piece_weight_kg > 0`                      | Maximum piece weight in kilograms.                    |
| `is_active`           | `BOOLEAN`        | required; default `true`                                       | Whether it is in use; retired rows are kept.          |
| `created_at`          | `TIMESTAMPTZ`    | required; default `now()`                                      | Actual database creation timestamp.                   |
| `updated_at`          | `TIMESTAMPTZ`    | required; default `now()`                                      | Last modification timestamp (application-maintained). |

**Table-level SQL constraints:** `UNIQUE (id, handling_class)` · `CHECK (max_weight_kg >= min_weight_kg)` · `CHECK (max_piece_weight_kg <= max_weight_kg)`

**Inserted rows:** see [Seed data](./seed-data.md).

<a id="table-cargo_prohibited_item"></a>

### `cargo_prohibited_item`

Keywords that cause a cargo booking to be refused.

**Important behavior:** A booking is refused when its goods description contains an active keyword, matched in lower case.

| Column       | SQL type      | Constraints / linkage                     | Meaning                                               |
| ------------ | ------------- | ----------------------------------------- | ----------------------------------------------------- |
| `id`         | `UUID`        | PK; required; default `gen_random_uuid()` | Unique identifier for this record.                    |
| `keyword`    | `TEXT`        | required; unique; CHECK                   | Lower-case keyword matched in goods descriptions.     |
| `reason`     | `TEXT`        | required                                  | Human-readable cause or explanation.                  |
| `is_active`  | `BOOLEAN`     | required; default `true`                  | Whether it is in use; retired rows are kept.          |
| `created_at` | `TIMESTAMPTZ` | required; default `now()`                 | Actual database creation timestamp.                   |
| `updated_at` | `TIMESTAMPTZ` | required; default `now()`                 | Last modification timestamp (application-maintained). |

**Inserted rows:** see [Seed data](./seed-data.md).

<a id="table-cargo_rate"></a>

### `cargo_rate`

Rate per kilogram and minimum charge per commodity and distance band.

**Important behavior:** One rate per commodity and distance band, min_distance_km <= distance < max_distance_km; NULL max = no upper limit. Priced in the base currency, like feature 12's products. Bookings copy rate_per_kg and min_charge, so a row may be edited in place.

| Column              | SQL type         | Constraints / linkage                               | Meaning                                                  |
| ------------------- | ---------------- | --------------------------------------------------- | -------------------------------------------------------- |
| `id`                | `UUID`           | PK; required; default `gen_random_uuid()`           | Unique identifier for this record.                       |
| `commodity_type_id` | `UUID`           | FK → `cargo_commodity_type(id)`; required           | Related `cargo_commodity_type` record.                   |
| `min_distance_km`   | `INTEGER`        | required; CHECK `min_distance_km >= 0`              | Minimum distance in kilometres.                          |
| `max_distance_km`   | `INTEGER`        | nullable; CHECK `max_distance_km > min_distance_km` | Upper distance bound (exclusive); NULL = no upper limit. |
| `rate_per_kg`       | `NUMERIC(10, 2)` | required; CHECK `rate_per_kg > 0`                   | Rate per kilogram.                                       |
| `min_charge`        | `NUMERIC(10, 2)` | required; default `0`; CHECK `min_charge >= 0`      | Minimum charge.                                          |
| `is_active`         | `BOOLEAN`        | required; default `true`                            | Whether it is in use; retired rows are kept.             |
| `created_at`        | `TIMESTAMPTZ`    | required; default `now()`                           | Actual database creation timestamp.                      |
| `updated_at`        | `TIMESTAMPTZ`    | required; default `now()`                           | Last modification timestamp (application-maintained).    |

**Table-level SQL constraints:** `CONSTRAINT cargo_rate_no_overlap EXCLUDE USING gist ( commodity_type_id WITH =, int4range(min_distance_km, max_distance_km, '[)') WITH && ) WHERE (is_active)`

**Inserted rows:** see [Seed data](./seed-data.md).

<a id="table-cargo_booking"></a>

### `cargo_booking`

One cargo shipment booked on one flight of its route, with its quote and Air Waybill.

**Important behavior:** One booking is one flight of its route; the backend assigns flight_id and changes it only when staff move the booking, always to a flight of the same route. Status is the latest shipment event (cargo_booking_current). handling_class is the commodity type's, held to it by the foreign key, so a dangerous goods booking needs a UN number. The quote columns are written once at the hold: the charge is the chargeable weight (at least the declared weight, in steps of 0.5 kg) times the copied rate, but never less than the copied minimum charge. The Air Waybill is issued when feature 5a captures the payment: payment_id, awb_number and awb_issued_at are set together and never change. awb_number is the airline's 3-digit number, a 7-digit serial from air_waybill_serial_seq and a check digit equal to the serial modulo 7.

| Column                 | SQL type         | Constraints / linkage                        | Meaning                                                                    |
| ---------------------- | ---------------- | -------------------------------------------- | -------------------------------------------------------------------------- |
| `id`                   | `UUID`           | PK; required; default `gen_random_uuid()`    | Unique identifier for this record.                                         |
| `booking_ref`          | `TEXT`           | required; unique                             | Booking ref (e.g. CG-7K3M9Q).                                              |
| `customer_id`          | `UUID`           | cross-FK → `customer(id)`; required          | Identifier of the related customer; owned by feature 7.                    |
| `route_id`             | `UUID`           | cross-FK → `route(id)`; required             | Identifier of the related route; owned by feature 2.                       |
| `flight_id`            | `UUID`           | required                                     | Identifier of the related flight (feature 2's flight of that route).       |
| `ship_date`            | `DATE`           | required                                     | The day chosen, equal to the flight's service_date.                        |
| `commodity_type_id`    | `UUID`           | required                                     | Identifier of the related commodity type.                                  |
| `handling_class`       | `TEXT`           | required                                     | Copied from the commodity type and held to it by FK.                       |
| `goods_description`    | `TEXT`           | required                                     | Goods description.                                                         |
| `un_number`            | `TEXT`           | nullable; CHECK `un_number ~ '^UN[0-9]{4}$'` | UN number; required for dangerous goods.                                   |
| `pieces`               | `INTEGER`        | required; CHECK `pieces > 0`                 | Pieces.                                                                    |
| `declared_weight_kg`   | `NUMERIC(10, 1)` | required; CHECK `declared_weight_kg > 0`     | Declared weight in kilograms.                                              |
| `declared_volume_m3`   | `NUMERIC(8, 3)`  | required; CHECK `declared_volume_m3 > 0`     | Declared volume in cubic metres.                                           |
| `shipper_name`         | `TEXT`           | required                                     | Shipper name.                                                              |
| `shipper_phone`        | `TEXT`           | nullable                                     | Shipper phone.                                                             |
| `consignee_name`       | `TEXT`           | required                                     | Consignee name.                                                            |
| `consignee_address`    | `TEXT`           | required                                     | Consignee address.                                                         |
| `consignee_phone`      | `TEXT`           | nullable                                     | Consignee phone.                                                           |
| `distance_km`          | `INTEGER`        | required; CHECK `distance_km > 0`            | Distance in kilometres (the route's distance when quoted).                 |
| `quoted_chargeable_kg` | `NUMERIC(10, 1)` | required                                     | Chargeable weight at the hold (at least declared weight, in 0.5 kg steps). |
| `quoted_rate_id`       | `UUID`           | FK → `cargo_rate(id)`; required              | Related `cargo_rate` record.                                               |
| `rate_per_kg`          | `NUMERIC(10, 2)` | required; CHECK `rate_per_kg > 0`            | Rate copied from cargo_rate at the hold.                                   |
| `min_charge`           | `NUMERIC(10, 2)` | required; CHECK `min_charge >= 0`            | Minimum charge copied from cargo_rate at the hold.                         |
| `quoted_charge`        | `NUMERIC(12, 2)` | required                                     | The amount due and, once paid, the amount kept.                            |
| `currency`             | `TEXT`           | required                                     | Currency of the amounts on this row (base currency when booked).           |
| `booked_at`            | `TIMESTAMPTZ`    | required                                     | Time it was booked.                                                        |
| `hold_expires_at`      | `TIMESTAMPTZ`    | required                                     | Time the hold expires.                                                     |
| `payment_id`           | `UUID`           | cross-FK → `payment(id)`; nullable; unique   | Identifier of the related payment; owned by feature 5a.                    |
| `awb_number`           | `TEXT`           | nullable; unique; CHECK                      | Air Waybill number, issued when payment is captured.                       |
| `awb_issued_at`        | `TIMESTAMPTZ`    | nullable                                     | Time the Air Waybill was issued (set with payment_id and awb_number).      |
| `created_at`           | `TIMESTAMPTZ`    | required; default `now()`                    | Actual database creation timestamp.                                        |
| `updated_at`           | `TIMESTAMPTZ`    | required; default `now()`                    | Last modification timestamp (application-maintained).                      |

**Table-level SQL constraints:** `FOREIGN KEY (commodity_type_id, handling_class) REFERENCES cargo_commodity_type (id, handling_class)` · `CHECK (handling_class <> 'dangerous' OR un_number IS NOT NULL)` · `CHECK (quoted_chargeable_kg >= declared_weight_kg AND quoted_chargeable_kg * 2 = trunc(quoted_chargeable_kg * 2))` · `CHECK (quoted_charge = round(greatest(quoted_chargeable_kg * rate_per_kg, min_charge), 2))` · `CHECK (hold_expires_at > booked_at)` · `CHECK (num_nonnulls(payment_id, awb_number, awb_issued_at) IN (0, 3))`

**Indexes:** `cargo_booking_customer_idx` (index; `(customer_id, booked_at DESC)`); `cargo_booking_flight_idx` (index; `(flight_id)`).

**Cross-feature linkage (Part 18):** `customer_id` → `customer(id)`; `route_id` → `route(id)`; `payment_id` → `payment(id)`; `(flight_id, route_id)` → `flight(id,route_id)`.

<a id="table-cargo_shipment_event"></a>

### `cargo_shipment_event`

Append-only, chained shipment status history.

**Important behavior:** Append-only history. Each event names the event before it (previous_event_id) and that event's status (status_before), and an event can be followed only once, so two moves made at the same time from the same status cannot both be stored: the second insert fails and the backend reloads the booking. The move itself must be in cargo_status_transition. The latest row (by seq, which follows the chain) is the current status. flight_id is the flight the booking was on when it happened, so a moved booking keeps the history of both flights. System rows from feature 2 carry its flight_event_id, so a repeated event is a no-op. accepted and rejected rows carry the measured values; cancelled and rejected rows carry feature 5b's refund_id when money went back.

| Column                   | SQL type         | Constraints / linkage                                                                                                                                                   | Meaning                                                     |
| ------------------------ | ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| `seq`                    | `BIGINT`         | required; generated identity; unique                                                                                                                                    | Order of events; the latest is the current status.          |
| `id`                     | `UUID`           | PK; required; default `gen_random_uuid()`                                                                                                                               | Unique identifier for this record.                          |
| `cargo_booking_id`       | `UUID`           | FK → `cargo_booking(id)`; required                                                                                                                                      | Related `cargo_booking` record.                             |
| `previous_event_id`      | `UUID`           | nullable                                                                                                                                                                | Event this one follows; each event can be followed once.    |
| `status_before`          | `TEXT`           | nullable                                                                                                                                                                | Status before.                                              |
| `event_type`             | `TEXT`           | required; Allowed: held, confirmed, expired, accepted, rejected, cancelled, loaded, departed, arrived, diverted, delivered, offloaded, flight_cancelled, flight_changed | Event type.                                                 |
| `status_after`           | `TEXT`           | required                                                                                                                                                                | Status after.                                               |
| `flight_id`              | `UUID`           | cross-FK → `flight(id)`; required                                                                                                                                       | Identifier of the related flight; owned by feature 2.       |
| `airport_code`           | `TEXT`           | cross-FK → `airport(iata_code)`; nullable                                                                                                                               | Airport code; owned by feature 2.                           |
| `note`                   | `TEXT`           | nullable; CHECK `btrim(note) <> ''`                                                                                                                                     | Note.                                                       |
| `actor_type`             | `TEXT`           | required; Allowed: customer, staff, system                                                                                                                              | Actor type.                                                 |
| `recorded_by_staff_id`   | `UUID`           | FK → `staff(id)`; nullable                                                                                                                                              | Related `staff` record.                                     |
| `flight_event_id`        | `UUID`           | cross-FK → `flight_event(id)`; nullable                                                                                                                                 | Identifier of the related flight event; owned by feature 2. |
| `refund_id`              | `UUID`           | cross-FK → `refund(id)`; nullable                                                                                                                                       | Identifier of the related refund; owned by feature 5b.      |
| `measured_weight_kg`     | `NUMERIC(10, 1)` | nullable; CHECK `measured_weight_kg > 0`                                                                                                                                | Measured weight recorded with this event.                   |
| `measured_volume_m3`     | `NUMERIC(8, 3)`  | nullable; CHECK `measured_volume_m3 > 0`                                                                                                                                | Measured volume recorded with this event.                   |
| `measured_chargeable_kg` | `NUMERIC(10, 1)` | nullable                                                                                                                                                                | Chargeable weight from the measurement.                     |
| `occurred_at`            | `TIMESTAMPTZ`    | required                                                                                                                                                                | Time it was occurred.                                       |
| `created_at`             | `TIMESTAMPTZ`    | required; default `now()`                                                                                                                                               | Actual database creation timestamp.                         |

**Table-level SQL constraints:** `UNIQUE (id, cargo_booking_id)` · `UNIQUE (id, cargo_booking_id, status_after)` · `CONSTRAINT cargo_shipment_event_followed_once UNIQUE (previous_event_id, cargo_booking_id, status_before)` · `CONSTRAINT cargo_shipment_event_previous_fk FOREIGN KEY (previous_event_id, cargo_booking_id, status_before) REFERENCES cargo_shipment_event (id, cargo_booking_id, status_after)` · `CONSTRAINT cargo_shipment_event_transition_fk FOREIGN KEY (status_before, event_type, status_after, actor_type) REFERENCES cargo_status_transition (status_before, event_type, status_after, actor_type)` · `CHECK ((previous_event_id IS NULL) = (status_before IS NULL))` · `CHECK ((previous_event_id IS NULL) = (event_type = 'held'))` · `CHECK (event_type <> 'held' OR (status_after = 'held' AND actor_type = 'customer'))` · `CHECK ((actor_type = 'staff') = (recorded_by_staff_id IS NOT NULL))` · `CHECK (flight_event_id IS NULL OR actor_type = 'system')` · `CHECK (num_nonnulls(measured_weight_kg, measured_volume_m3, measured_chargeable_kg) = CASE WHEN event_type IN ('accepted', 'rejected') THEN 3 ELSE 0 END)` · `CHECK (measured_chargeable_kg >= measured_weight_kg AND measured_chargeable_kg * 2 = trunc(measured_chargeable_kg * 2))` · `CHECK (refund_id IS NULL OR event_type IN ('cancelled', 'rejected'))` · `CHECK (event_type <> 'rejected' OR (refund_id IS NOT NULL AND note IS NOT NULL))` · `CHECK (NOT (event_type = 'cancelled' AND actor_type = 'staff') OR note IS NOT NULL)`

**Indexes:** `cargo_shipment_event_first_uq` (unique; `(cargo_booking_id) WHERE previous_event_id IS NULL`); `cargo_shipment_event_flight_event_uq` (unique; `(cargo_booking_id, flight_event_id) WHERE flight_event_id IS NOT NULL`); `cargo_shipment_event_accepted_uq` (unique; `(cargo_booking_id, event_type) WHERE event_type = 'accepted'`); `cargo_shipment_event_booking_idx` (index; `(cargo_booking_id, seq DESC)`); `cargo_shipment_event_flight_idx` (index; `(flight_id)`).

**Cross-feature linkage (Part 18):** `flight_id` → `flight(id)`; `airport_code` → `airport(iata_code)`; `flight_event_id` → `flight_event(id)`; `refund_id` → `refund(id)`.

**Triggers:** `cargo_shipment_event_append_only` (BEFORE UPDATE OR DELETE ON cargo_shipment_event); `cargo_shipment_event_no_truncate` (BEFORE TRUNCATE ON cargo_shipment_event).

<a id="table-cargo_claim"></a>

### `cargo_claim`

Damage or loss claim on a delivered cargo booking.

**Important behavior:** One damage or loss claim per delivered booking, filed by the booking's customer. Never updated.

| Column             | SQL type         | Constraints / linkage                      | Meaning                                                    |
| ------------------ | ---------------- | ------------------------------------------ | ---------------------------------------------------------- |
| `id`               | `UUID`           | PK; required; default `gen_random_uuid()`  | Unique identifier for this record.                         |
| `claim_ref`        | `TEXT`           | required; unique                           | Claim ref (e.g. CL-4F8N2D).                                |
| `cargo_booking_id` | `UUID`           | FK → `cargo_booking(id)`; required; unique | Related `cargo_booking` record.                            |
| `claim_type`       | `TEXT`           | required; Allowed: damage, loss            | Claim type.                                                |
| `pieces_affected`  | `INTEGER`        | required; CHECK `pieces_affected > 0`      | Pieces affected (backend: not above the booking's pieces). |
| `description`      | `TEXT`           | required; CHECK `btrim(description) <> ''` | Description.                                               |
| `claimed_amount`   | `NUMERIC(12, 2)` | required; CHECK `claimed_amount > 0`       | Claimed amount (base currency).                            |
| `currency`         | `TEXT`           | required                                   | Currency of the amounts on this row.                       |
| `filed_at`         | `TIMESTAMPTZ`    | required                                   | Time it was filed.                                         |
| `created_at`       | `TIMESTAMPTZ`    | required; default `now()`                  | Actual database creation timestamp.                        |

**Table-level SQL constraints:** `UNIQUE (id, cargo_booking_id)`

<a id="table-cargo_claim_decision"></a>

### `cargo_claim_decision`

Staff decision on a cargo claim (record only, no payout).

**Important behavior:** Written once by staff; a claim with no row here is open. Record only: no payout is made.

| Column                | SQL type         | Constraints / linkage                     | Meaning                                                              |
| --------------------- | ---------------- | ----------------------------------------- | -------------------------------------------------------------------- |
| `id`                  | `UUID`           | PK; required; default `gen_random_uuid()` | Unique identifier for this record.                                   |
| `cargo_claim_id`      | `UUID`           | FK → `cargo_claim(id)`; required; unique  | Related `cargo_claim` record.                                        |
| `decision`            | `TEXT`           | required; Allowed: approved, rejected     | approved or rejected.                                                |
| `approved_amount`     | `NUMERIC(12, 2)` | nullable; CHECK `approved_amount > 0`     | Approved amount (base currency) (backend: not above claimed_amount). |
| `note`                | `TEXT`           | required; CHECK `btrim(note) <> ''`       | Note.                                                                |
| `decided_by_staff_id` | `UUID`           | FK → `staff(id)`; required                | Related `staff` record.                                              |
| `decided_at`          | `TIMESTAMPTZ`    | required                                  | Time it was decided.                                                 |
| `created_at`          | `TIMESTAMPTZ`    | required; default `now()`                 | Actual database creation timestamp.                                  |

**Table-level SQL constraints:** `CHECK ((decision = 'approved') = (approved_amount IS NOT NULL))`

<a id="table-cargo_notice"></a>

### `cargo_notice`

In-app notice to the shipper about a shipment event or claim decision.

**Important behavior:** In-app message to the booking's customer, written in the same transaction as the event or claim decision it reports, at most once for each. The event or claim belongs to the same booking. Only read_at is ever updated.

| Column                    | SQL type      | Constraints / linkage                     | Meaning                                                       |
| ------------------------- | ------------- | ----------------------------------------- | ------------------------------------------------------------- |
| `id`                      | `UUID`        | PK; required; default `gen_random_uuid()` | Unique identifier for this record.                            |
| `cargo_booking_id`        | `UUID`        | FK → `cargo_booking(id)`; required        | Related `cargo_booking` record.                               |
| `cargo_shipment_event_id` | `UUID`        | nullable                                  | Identifier of the related cargo shipment event.               |
| `cargo_claim_id`          | `UUID`        | nullable                                  | Identifier of the related cargo claim (the claim's decision). |
| `title`                   | `TEXT`        | required                                  | Title (e.g. 'Cargo sent').                                    |
| `message`                 | `TEXT`        | required                                  | Message.                                                      |
| `notified_at`             | `TIMESTAMPTZ` | required                                  | Time it was notified.                                         |
| `read_at`                 | `TIMESTAMPTZ` | nullable                                  | NULL = unread.                                                |
| `created_at`              | `TIMESTAMPTZ` | required; default `now()`                 | Actual database creation timestamp.                           |

**Table-level SQL constraints:** `UNIQUE (cargo_shipment_event_id, cargo_booking_id)` · `UNIQUE (cargo_claim_id, cargo_booking_id)` · `FOREIGN KEY (cargo_shipment_event_id, cargo_booking_id) REFERENCES cargo_shipment_event (id, cargo_booking_id)` · `FOREIGN KEY (cargo_claim_id, cargo_booking_id) REFERENCES cargo_claim (id, cargo_booking_id)` · `CHECK (num_nonnulls(cargo_shipment_event_id, cargo_claim_id) = 1)` · `CHECK (read_at >= notified_at)`

**Indexes:** `cargo_notice_booking_idx` (index; `(cargo_booking_id, notified_at DESC)`); `cargo_notice_unread_idx` (index; `(cargo_booking_id) WHERE read_at IS NULL`).

<a id="table-cargo_handling_conflict"></a>

### `cargo_handling_conflict`

Stretch goal: pairs of handling classes that may not share a flight.

| Column             | SQL type | Constraints / linkage                                          | Meaning                              |
| ------------------ | -------- | -------------------------------------------------------------- | ------------------------------------ |
| `handling_class_a` | `TEXT`   | required; Allowed: general, perishable, dangerous, live_animal | First handling class (sorted lower). |
| `handling_class_b` | `TEXT`   | required; Allowed: general, perishable, dangerous, live_animal | Second handling class.               |
| `reason`           | `TEXT`   | required                                                       | Human-readable cause or explanation. |

**Table-level SQL constraints:** `PRIMARY KEY (handling_class_a, handling_class_b)` · `CHECK (handling_class_a < handling_class_b)`

**Inserted rows:** see [Seed data](./seed-data.md).

---

[← Database documentation home](../docs.md) · [Seed data](./seed-data.md) · [Relationships & migrations](./relationships-and-migrations.md) · [Decisions & maintenance](./decisions-and-maintenance.md)
