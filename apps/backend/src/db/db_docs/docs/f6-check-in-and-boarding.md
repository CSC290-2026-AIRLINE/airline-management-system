# F6 — Check-in, seat and boarding

> **Status: COMMITTED SCHEMA.** See the [current schema snapshot](../docs.md#current-schema-snapshot) for the verified source commit and schema totals. Committed definitions do not prove deployment or completed application behavior.

**Tables (11):** [`check_in_setting`](#table-check_in_setting) · [`carry_on_allowance`](#table-carry_on_allowance) · [`visa_requirement`](#table-visa_requirement) · [`gate`](#table-gate) · [`check_in`](#table-check_in) · [`travel_document`](#table-travel_document) · [`checked_bag`](#table-checked_bag) · [`carry_on_check`](#table-carry_on_check) · [`flight_boarding`](#table-flight_boarding) · [`boarding_pass`](#table-boarding_pass) · [`boarding_event`](#table-boarding_event)

**Source:** `schema.sql` Part 9; migration `20261106120000_feature6_check_in_boarding`. Owner doc: [docs/f6-g07.md](../../../../../../docs/f6-g07.md).

Feature 6 owns check-in, travel documents, checked and carry-on bags, gates, boarding passes and gate scans. Feature 3 owns seats and seat holds, so Feature 6 has no seat table; Feature 7 remains the source of truth for screening.

- **Backend rules:** MRZ check digits, the check-in window, passport expiry and visa checks, seat rules, excess-fee maths, boarding order and the head-count comparison.
- **No stored boarding times:** the check-in window and boarding start are computed from `flight.dep_at` and `check_in_setting`, so a Feature 2 delay moves them without updates.
- **Append-only gate log:** `boarding_event` blocks UPDATE, DELETE and TRUNCATE.
- **Time:** `checked_in_at`, `weighed_at`, `checked_at`, `printed_at`, `closed_at` and `occurred_at` come from the simulation clock and have no default. The backend sets `updated_at`.
- **Country codes** use the team format (two lowercase letters), matching `passenger.nationality` and `airport.country`.
- **Sequence:** `bag_tag_seq` (max 999999) supplies the last six digits of bag tag numbers.

## Data dictionary

<a id="table-check_in_setting"></a>

### `check_in_setting`

Feature 6 configuration: check-in window, boarding start, checked-bag size limit and bag-tag airline number.

**Important behavior:** Feature 6 keeps its own settings, like features 2, 4, 8, 9 and 12. Values are validated by the backend. Check-in opens check_in_opens_hours and closes check_in_closes_minutes before the flight's current departure (flight.dep_at), and boarding starts boarding_starts_minutes before it, so a feature 2 delay moves all three with no stored time to update. A checked bag's length + width + height may not exceed checked_bag_max_linear_cm. bag_tag_airline_number is the airline's 3-digit number in bag tag numbers, seeded per airline like flight_setting's airline_code.

| Column       | SQL type      | Constraints / linkage                                                                                                                            | Meaning                                               |
| ------------ | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------- |
| `key`        | `TEXT`        | PK; required; Allowed: check_in_opens_hours, check_in_closes_minutes, boarding_starts_minutes, checked_bag_max_linear_cm, bag_tag_airline_number | Configuration key.                                    |
| `value`      | `TEXT`        | required                                                                                                                                         | Setting value, stored as text.                        |
| `updated_at` | `TIMESTAMPTZ` | required; default `now()`                                                                                                                        | Last modification timestamp (application-maintained). |
| `updated_by` | `UUID`        | FK → `staff(id)`; nullable                                                                                                                       | Staff member who last changed this record.            |

**Inserted rows:** see [Seed data](./seed-data.md).

<a id="table-carry_on_allowance"></a>

### `carry_on_allowance`

Carry-on weight and size limits per cabin.

**Important behavior:** Carry-on only. The checked allowance, per-kg fee and max bag weight come from feature 4's overweight_baggage_rate (per fare class, optionally per route).

| Column          | SQL type        | Constraints / linkage                                            | Meaning                                               |
| --------------- | --------------- | ---------------------------------------------------------------- | ----------------------------------------------------- |
| `cabin`         | `TEXT`          | PK; required; Allowed: economy, premium_economy, business, first | Cabin the allowance applies to.                       |
| `max_kg`        | `NUMERIC(5, 1)` | required; CHECK `max_kg > 0`                                     | Maximum carry-on weight in kilograms.                 |
| `max_length_cm` | `INTEGER`       | required; CHECK `max_length_cm > 0`                              | Maximum length in centimetres.                        |
| `max_width_cm`  | `INTEGER`       | required; CHECK `max_width_cm > 0`                               | Maximum width in centimetres.                         |
| `max_height_cm` | `INTEGER`       | required; CHECK `max_height_cm > 0`                              | Maximum height in centimetres.                        |
| `updated_at`    | `TIMESTAMPTZ`   | required; default `now()`                                        | Last modification timestamp (application-maintained). |
| `updated_by`    | `UUID`          | FK → `staff(id)`; nullable                                       | Staff member who last changed this record.            |

**Inserted rows:** see [Seed data](./seed-data.md).

<a id="table-visa_requirement"></a>

### `visa_requirement`

Staff-maintained visa rule per passport nationality and destination country.

**Important behavior:** No row means no visa is needed. destination_country is airport.country of the flight's destination (or of flight.actual_destination after a diversion). Rows are edited by staff.

| Column                | SQL type      | Constraints / linkage                                | Meaning                                                     |
| --------------------- | ------------- | ---------------------------------------------------- | ----------------------------------------------------------- |
| `nationality`         | `TEXT`        | required; CHECK `nationality ~ '^[a-z]{2}$'`         | Passport nationality (two lowercase letters).               |
| `destination_country` | `TEXT`        | required; CHECK `destination_country ~ '^[a-z]{2}$'` | Destination country (two lowercase letters).                |
| `visa_required`       | `BOOLEAN`     | required                                             | Whether this nationality needs a visa for this destination. |
| `updated_at`          | `TIMESTAMPTZ` | required; default `now()`                            | Last modification timestamp (application-maintained).       |
| `updated_by`          | `UUID`        | FK → `staff(id)`; nullable                           | Staff member who last changed this record.                  |

**Table-level SQL constraints:** `PRIMARY KEY (nationality, destination_country)` · `CHECK (nationality <> destination_country)`

<a id="table-gate"></a>

### `gate`

Departure gates per airport.

**Important behavior:** A gate belongs to an airport, so 'A1' can exist at BKK and at HKT. Feature 16 uses the same codes. Gates are never deleted; is_active takes one out of use. Whether a gate is boarding is a per-flight fact (flight_boarding), not a property of the gate.

| Column         | SQL type      | Constraints / linkage                      | Meaning                                               |
| -------------- | ------------- | ------------------------------------------ | ----------------------------------------------------- |
| `id`           | `UUID`        | PK; required; default `gen_random_uuid()`  | Unique identifier for this record.                    |
| `airport_code` | `TEXT`        | cross-FK → `airport(iata_code)`; required  | Airport code; owned by feature 2.                     |
| `code`         | `TEXT`        | required; CHECK `code ~ '^[A-Z0-9]{1,4}$'` | Code ('A1', 'A2').                                    |
| `is_active`    | `BOOLEAN`     | required; default `true`                   | Whether the gate is in use; gates are never deleted.  |
| `created_at`   | `TIMESTAMPTZ` | required; default `now()`                  | Actual database creation timestamp.                   |
| `updated_at`   | `TIMESTAMPTZ` | required; default `now()`                  | Last modification timestamp (application-maintained). |

**Table-level SQL constraints:** `UNIQUE (airport_code, code)`

**Cross-feature linkage (Part 18):** `airport_code` → `airport(iata_code)`.

<a id="table-check_in"></a>

### `check_in`

One check-in per booked passenger per flight, with its screening and boarding status.

**Important behavior:** One per booked passenger per flight, created when check-in starts and never deleted.

- `started`: passport or screening not done yet
- `on_hold`: feature 7's screening held the passenger, at check-in or later (a new or edited watchlist entry, or an identity change, re-screens)
- `denied`: feature 7's security confirmed the match
- `checked_in`: boarding pass issued
- `boarded, no_show`: set at the gate (no_show also when a hold is still open as check-in closes)
- `cancelled`: the flight or the booking was cancelled; tagged bags are offloaded

on_hold and denied mirror feature 7's screening_check and its latest screening_review revision, which stay the source of truth: a corrected review can move denied back. screening_run_id finds feature 7's rows for the review screen. declared_bags is what the passenger declared online (NULL = not declared yet); the counter weighs what arrives.

| Column                 | SQL type      | Constraints / linkage                                                                                     | Meaning                                                                       |
| ---------------------- | ------------- | --------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `id`                   | `UUID`        | PK; required; default `gen_random_uuid()`                                                                 | Unique identifier for this record.                                            |
| `booking_passenger_id` | `UUID`        | required                                                                                                  | Identifier of the related booking passenger; owned by feature 3b.             |
| `passenger_id`         | `UUID`        | FK → `passenger(id)`; required                                                                            | Related `passenger` record.                                                   |
| `flight_id`            | `UUID`        | cross-FK → `flight(id)`; required                                                                         | Identifier of the related flight; owned by feature 2.                         |
| `status`               | `TEXT`        | required; default `'started'`; Allowed: started, on_hold, denied, checked_in, boarded, no_show, cancelled | Current lifecycle status.                                                     |
| `declared_bags`        | `SMALLINT`    | nullable; CHECK `declared_bags >= 0`                                                                      | Bags declared online; NULL = not declared yet.                                |
| `screening_run_id`     | `UUID`        | nullable                                                                                                  | Identifier of the related screening run (feature 7's screening_check.run_id). |
| `checked_in_at`        | `TIMESTAMPTZ` | nullable                                                                                                  | Simulation clock; set when the boarding pass is issued.                       |
| `created_at`           | `TIMESTAMPTZ` | required; default `now()`                                                                                 | Actual database creation timestamp.                                           |
| `updated_at`           | `TIMESTAMPTZ` | required; default `now()`                                                                                 | Last modification timestamp (application-maintained).                         |

**Table-level SQL constraints:** `CHECK (status NOT IN ('checked_in', 'boarded') OR checked_in_at IS NOT NULL)` · `CHECK (status <> 'started' OR checked_in_at IS NULL)` · `CHECK (status NOT IN ('on_hold', 'denied') OR screening_run_id IS NOT NULL)`

**Indexes:** `check_in_once_uq` (unique; `(booking_passenger_id, flight_id) WHERE status <> 'cancelled'`); `check_in_flight_idx` (index; `(flight_id, status)`); `check_in_passenger_idx` (index; `(passenger_id)`).

**Cross-feature linkage (Part 18):** `flight_id` → `flight(id)`; `(booking_passenger_id, flight_id, passenger_id)` → `booking_coupon(booking_passenger_id,flight_id,passenger_id)`.

<a id="table-travel_document"></a>

### `travel_document`

Passport details captured for a check-in, with differences from the passenger profile.

**Important behavior:** The passport used for this check-in. Name, number, birth date, gender and nationality go to feature 7's passenger row; the backend fills empty fields only, and lists each field that differs in profile_differences instead of overwriting it. Only the last 4 characters of the number are kept here, so a later renewal on the passenger row cannot pair this check-in's expiry date with another passport's number. The MRZ lines are never stored or logged. nationality is the passport's, which the visa rule uses (the profile can say something else). It is NULL only when the MRZ code has no alpha-2 code (stateless, refugee and similar documents), and then nationality_unmapped is listed. visa_number is stored only when visa_requirement asks for one, and staff then check it (visa_checked_by). A name mismatch and profile differences are flagged, not blocked; staff clear them from the issue list. A new scan replaces the row's values and clears what staff had cleared.

| Column                           | SQL type      | Constraints / linkage                            | Meaning                                                                                    |
| -------------------------------- | ------------- | ------------------------------------------------ | ------------------------------------------------------------------------------------------ |
| `id`                             | `UUID`        | PK; required; default `gen_random_uuid()`        | Unique identifier for this record.                                                         |
| `check_in_id`                    | `UUID`        | FK → `check_in(id)`; required; unique            | Related `check_in` record.                                                                 |
| `doc_type`                       | `TEXT`        | required; default `'P'`; Allowed: P              | Doc type (passport only for now).                                                          |
| `number_last4`                   | `TEXT`        | required; CHECK `number_last4 ~ '^[A-Z0-9]{4}$'` | Last four characters of the passport number only.                                          |
| `issuing_country`                | `TEXT`        | required; CHECK `issuing_country ~ '^[a-z]{2}$'` | Country that issued the passport.                                                          |
| `nationality`                    | `TEXT`        | nullable; CHECK `nationality ~ '^[a-z]{2}$'`     | Nationality on the passport, used by the visa rule; NULL when the MRZ has no alpha-2 code. |
| `expiry_date`                    | `DATE`        | required                                         | Passport expiry date.                                                                      |
| `visa_number`                    | `TEXT`        | nullable                                         | Visa number recorded when a visa is required.                                              |
| `visa_checked_by`                | `UUID`        | FK → `staff(id)`; nullable                       | Staff member who checked the visa.                                                         |
| `visa_checked_at`                | `TIMESTAMPTZ` | nullable                                         | Time it was visa checked (simulation clock).                                               |
| `name_mismatch`                  | `BOOLEAN`     | required; default `false`                        | Whether the passport name differs from the booking name.                                   |
| `name_mismatch_cleared_by`       | `UUID`        | FK → `staff(id)`; nullable                       | Staff member who cleared the name mismatch.                                                |
| `name_mismatch_cleared_at`       | `TIMESTAMPTZ` | nullable                                         | Time it was name mismatch cleared (simulation clock).                                      |
| `profile_differences`            | `TEXT[]`      | required; default `'{}'`; CHECK                  | Fields that differ from the passenger profile (not overwritten).                           |
| `profile_differences_cleared_by` | `UUID`        | FK → `staff(id)`; nullable                       | Staff member who reviewed the profile differences.                                         |
| `profile_differences_cleared_at` | `TIMESTAMPTZ` | nullable                                         | Time it was profile differences cleared (simulation clock).                                |
| `created_at`                     | `TIMESTAMPTZ` | required; default `now()`                        | Actual database creation timestamp.                                                        |
| `updated_at`                     | `TIMESTAMPTZ` | required; default `now()`                        | Last modification timestamp (application-maintained).                                      |

**Table-level SQL constraints:** `CHECK ((name_mismatch_cleared_by IS NULL) = (name_mismatch_cleared_at IS NULL))` · `CHECK (name_mismatch OR name_mismatch_cleared_at IS NULL)` · `CHECK ((visa_checked_by IS NULL) = (visa_checked_at IS NULL))` · `CHECK (visa_number IS NOT NULL OR visa_checked_at IS NULL)` · `CHECK ((profile_differences_cleared_by IS NULL) = (profile_differences_cleared_at IS NULL))` · `CHECK (cardinality(profile_differences) > 0 OR profile_differences_cleared_at IS NULL)` · `CHECK ((nationality IS NULL) = ('nationality_unmapped' = ANY (profile_differences)))`

<a id="table-checked_bag"></a>

### `checked_bag`

Bags weighed at check-in, with tag number, excess weight and excess fee.

**Important behavior:** tag_number: 10 digits, IATA style: '0' (a normal tag), check_in_setting's bag_tag_airline_number, then bag_tag_seq padded to 6 digits. Made once any excess fee is paid; a tag written by hand after a printer failure carries the same number. Feature 10 looks bags up by it. Excess is per passenger: the bags' weights together against feature 4's free_allowance_kg (plus any feature 11 bonus). Each bag carries the excess it added when it was weighed (the first bags use up the allowance), and rate_per_kg is copied from feature 4's overweight_baggage_rate at weighing. Removing a bag weighed by mistake works the unpaid bags out again. A bag over feature 4's max_bag_kg or over checked_bag_max_linear_cm is refused and never stored. Bags paid together share one excess_payment_id. deleted_at removes a bag weighed by mistake; a tagged bag is never deleted, because feature 10 links its on-hand bags to it.

| Column              | SQL type         | Constraints / linkage                                              | Meaning                                                              |
| ------------------- | ---------------- | ------------------------------------------------------------------ | -------------------------------------------------------------------- |
| `id`                | `UUID`           | PK; required; default `gen_random_uuid()`                          | Unique identifier for this record.                                   |
| `check_in_id`       | `UUID`           | FK → `check_in(id)`; required                                      | Related `check_in` record.                                           |
| `tag_number`        | `TEXT`           | nullable; unique; CHECK `tag_number ~ '^0[0-9]{9}$'`               | 10-digit IATA-style bag tag number; set once any excess fee is paid. |
| `weight_kg`         | `NUMERIC(5, 1)`  | required; CHECK `weight_kg > 0`                                    | Weight in kilograms.                                                 |
| `excess_kg`         | `NUMERIC(5, 1)`  | required; default `0`; CHECK `excess_kg >= 0`                      | Excess weight this bag added beyond the passenger's allowance.       |
| `rate_per_kg`       | `NUMERIC(12, 2)` | required; default `0`; CHECK `rate_per_kg >= 0`                    | Rate per kilogram (base currency).                                   |
| `excess_fee`        | `NUMERIC(12, 2)` | required; default `0`                                              | Excess fee for this bag: round(excess_kg x rate_per_kg, 2).          |
| `excess_payment_id` | `UUID`           | cross-FK → `payment(id)`; nullable                                 | Identifier of the related excess payment; owned by feature 5.        |
| `status`            | `TEXT`           | required; default `'weighed'`; Allowed: weighed, tagged, offloaded | Current lifecycle status.                                            |
| `weighed_by`        | `UUID`           | FK → `staff(id)`; required                                         | Staff member who weighed the bag.                                    |
| `weighed_at`        | `TIMESTAMPTZ`    | required                                                           | Time it was weighed (simulation clock).                              |
| `created_at`        | `TIMESTAMPTZ`    | required; default `now()`                                          | Actual database creation timestamp.                                  |
| `updated_at`        | `TIMESTAMPTZ`    | required; default `now()`                                          | Last modification timestamp (application-maintained).                |
| `deleted_at`        | `TIMESTAMPTZ`    | nullable                                                           | Soft-delete timestamp; NULL means not deleted.                       |

**Table-level SQL constraints:** `CHECK (excess_kg <= weight_kg)` · `CHECK (excess_fee = round(excess_kg * rate_per_kg, 2))` · `CHECK (status = 'weighed' OR tag_number IS NOT NULL)` · `CHECK (status = 'weighed' OR excess_fee = 0 OR excess_payment_id IS NOT NULL)` · `CHECK (deleted_at IS NULL OR status = 'weighed')`

**Indexes:** `checked_bag_check_in_idx` (index; `(check_in_id) WHERE deleted_at IS NULL`); `checked_bag_unpaid_idx` (index; `(check_in_id) WHERE excess_fee > 0 AND excess_payment_id IS NULL AND deleted_at IS NULL`).

**Cross-feature linkage (Part 18):** `excess_payment_id` → `payment(id)`.

<a id="table-carry_on_check"></a>

### `carry_on_check`

Gate or counter check of a carry-on against the cabin allowance.

**Important behavior:** A carry-on that is too big must be checked in; the agent then weighs it as a checked_bag.

| Column        | SQL type        | Constraints / linkage                     | Meaning                                            |
| ------------- | --------------- | ----------------------------------------- | -------------------------------------------------- |
| `id`          | `UUID`          | PK; required; default `gen_random_uuid()` | Unique identifier for this record.                 |
| `check_in_id` | `UUID`          | FK → `check_in(id)`; required             | Related `check_in` record.                         |
| `weight_kg`   | `NUMERIC(5, 1)` | required; CHECK `weight_kg > 0`           | Weight in kilograms.                               |
| `within_size` | `BOOLEAN`       | required                                  | Whether the carry-on fits the cabin's size limits. |
| `result`      | `TEXT`          | required; Allowed: ok, must_check         | ok, or must_check when it must go in the hold.     |
| `staff_id`    | `UUID`          | FK → `staff(id)`; required                | Related `staff` record.                            |
| `checked_at`  | `TIMESTAMPTZ`   | required                                  | Time it was checked (simulation clock).            |
| `created_at`  | `TIMESTAMPTZ`   | required; default `now()`                 | Actual database creation timestamp.                |

**Table-level SQL constraints:** `CHECK (within_size OR result = 'must_check')`

**Indexes:** `carry_on_check_check_in_idx` (index; `(check_in_id)`).

<a id="table-flight_boarding"></a>

### `flight_boarding`

Per-flight gate assignment, boarding status and gate-close head count.

**Important behavior:** One row per flight once feature 6 gives it a gate. Feature 6 owns gates and gate changes (feature 2 has none this iteration): a gate change updates gate_id, notifies feature 13 and is recorded in feature 15's audit log. Boarding passes store neither the gate nor the boarding time, so a gate change or a feature 2 delay updates nothing else: a pass shows this row's gate and flight.dep_at minus boarding_starts_minutes. Closing the gate freezes boarded_count and needs a sensor or a manual count. A mismatch is shown to the agent, who confirms it by closing (closed_by). A scan after closed_at is rejected with GATE_CLOSED.

| Column          | SQL type      | Constraints / linkage                 | Meaning                                               |
| --------------- | ------------- | ------------------------------------- | ----------------------------------------------------- |
| `flight_id`     | `UUID`        | PK; cross-FK → `flight(id)`; required | Identifier of the related flight; owned by feature 2. |
| `gate_id`       | `UUID`        | FK → `gate(id)`; required             | Related `gate` record.                                |
| `sensor_count`  | `INTEGER`     | nullable; CHECK `sensor_count >= 0`   | Number of sensor; owned by feature 16.                |
| `manual_count`  | `INTEGER`     | nullable; CHECK `manual_count >= 0`   | Manual head count entered at gate close.              |
| `boarded_count` | `INTEGER`     | nullable; CHECK `boarded_count >= 0`  | Number of boarded (frozen when the gate closes).      |
| `closed_at`     | `TIMESTAMPTZ` | nullable                              | Time it was closed (simulation clock).                |
| `closed_by`     | `UUID`        | FK → `staff(id)`; nullable            | Staff member who closed the gate.                     |
| `created_at`    | `TIMESTAMPTZ` | required; default `now()`             | Actual database creation timestamp.                   |
| `updated_at`    | `TIMESTAMPTZ` | required; default `now()`             | Last modification timestamp (application-maintained). |

**Table-level SQL constraints:** `CHECK ((closed_at IS NULL) = (closed_by IS NULL))` · `CHECK ((closed_at IS NULL) = (boarded_count IS NULL))` · `CHECK (closed_at IS NULL OR sensor_count IS NOT NULL OR manual_count IS NOT NULL)`

**Indexes:** `flight_boarding_gate_idx` (index; `(gate_id)`).

**Cross-feature linkage (Part 18):** `flight_id` → `flight(id)`.

<a id="table-boarding_pass"></a>

### `boarding_pass`

Boarding pass issued when check-in completes, identified by an unguessable QR reference.

**Important behavior:** One per check-in, issued when check-in completes. reference is the only thing in the QR; the backend makes it random and unguessable, so nobody can make a pass from another passenger's details. A seat change updates seat_code in place and keeps the reference, so a printed copy still scans and the gate list shows the current seat. Police board first. Feature 3 will mark police seats; until then the gate list reads feature 8's police assignments for the flight (pairing_leg_assignment.role = 'police').

| Column           | SQL type      | Constraints / linkage                              | Meaning                                               |
| ---------------- | ------------- | -------------------------------------------------- | ----------------------------------------------------- |
| `id`             | `UUID`        | PK; required; default `gen_random_uuid()`          | Unique identifier for this record.                    |
| `check_in_id`    | `UUID`        | FK → `check_in(id)`; required; unique              | Related `check_in` record.                            |
| `reference`      | `TEXT`        | required; unique                                   | Random, unguessable reference held in the QR code.    |
| `seat_code`      | `TEXT`        | required; CHECK `seat_code ~ '^[1-9][0-9]?[A-Z]$'` | Seat code ('12A', copied from feature 3).             |
| `boarding_group` | `SMALLINT`    | required; CHECK `boarding_group BETWEEN 1 AND 4`   | Boarding group shown on the pass.                     |
| `printed_at`     | `TIMESTAMPTZ` | nullable                                           | Time it was printed (simulation clock).               |
| `created_at`     | `TIMESTAMPTZ` | required; default `now()`                          | Actual database creation timestamp.                   |
| `updated_at`     | `TIMESTAMPTZ` | required; default `now()`                          | Last modification timestamp (application-maintained). |

<a id="table-boarding_event"></a>

### `boarding_event`

Append-only log of gate scans and gate-close no-shows.

**Important behavior:** Every gate scan, plus the no-shows marked when the gate closes. Append-only through the shared forbid_mutation() trigger. flight_id is the flight the gate was boarding, and reason uses the API's error codes. CANCELLED is a pass whose check-in was cancelled (a rebooking on the same flight gets a new check-in and a new pass). A pass boards or becomes a no-show once (boarding_event_final_uq): the second of two simultaneous scans fails and is saved as ALREADY_BOARDED in a new transaction, because the failed insert ends the first one.

| Column              | SQL type      | Constraints / linkage                                                                                    | Meaning                                                   |
| ------------------- | ------------- | -------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| `id`                | `UUID`        | PK; required; default `gen_random_uuid()`                                                                | Unique identifier for this record.                        |
| `flight_id`         | `UUID`        | cross-FK → `flight(id)`; required                                                                        | Identifier of the related flight; owned by feature 2.     |
| `gate_id`           | `UUID`        | FK → `gate(id)`; required                                                                                | Related `gate` record.                                    |
| `boarding_pass_id`  | `UUID`        | FK → `boarding_pass(id)`; nullable                                                                       | NULL when the QR matched no pass.                         |
| `scanned_reference` | `TEXT`        | nullable                                                                                                 | Scanned reference (what the QR held; NULL for a no-show). |
| `event`             | `TEXT`        | required; Allowed: boarded, rejected, no_show                                                            | Scan result: boarded, rejected or no_show.                |
| `reason`            | `TEXT`        | nullable; Allowed: WRONG_GATE, WRONG_FLIGHT, ALREADY_BOARDED, NOT_FOUND, GATE_CLOSED, ON_HOLD, CANCELLED | Human-readable cause or explanation.                      |
| `staff_id`          | `UUID`        | FK → `staff(id)`; nullable                                                                               | NULL = system (gate close marks no-shows)                 |
| `occurred_at`       | `TIMESTAMPTZ` | required                                                                                                 | Time it was occurred (simulation clock).                  |
| `created_at`        | `TIMESTAMPTZ` | required; default `now()`                                                                                | Actual database creation timestamp.                       |

**Table-level SQL constraints:** `CHECK ((event = 'rejected') = (reason IS NOT NULL))` · `CHECK ((boarding_pass_id IS NULL) = (reason IS NOT DISTINCT FROM 'NOT_FOUND'))` · `CHECK ((event = 'no_show') = (staff_id IS NULL))` · `CHECK ((event = 'no_show') = (scanned_reference IS NULL))`

**Indexes:** `boarding_event_final_uq` (unique; `(boarding_pass_id) WHERE event IN ('boarded', 'no_show')`); `boarding_event_pass_idx` (index; `(boarding_pass_id, occurred_at)`); `boarding_event_flight_idx` (index; `(flight_id, event)`).

**Cross-feature linkage (Part 18):** `flight_id` → `flight(id)`.

**Triggers:** `boarding_event_append_only` (BEFORE UPDATE OR DELETE ON boarding_event); `boarding_event_no_truncate` (BEFORE TRUNCATE ON boarding_event).

---

[← Database documentation home](../docs.md) · [Seed data](./seed-data.md) · [Relationships & migrations](./relationships-and-migrations.md) · [Decisions & maintenance](./decisions-and-maintenance.md)
