# F10 — Lost and found baggage

> **Status: COMMITTED SCHEMA.** See the [current schema snapshot](../docs.md#current-schema-snapshot) for the verified source commit and schema totals. Committed definitions do not prove deployment or completed application behavior.

**Tables (8):** [`baggage_setting`](#table-baggage_setting) · [`station_contact`](#table-station_contact) · [`lost_bag_report`](#table-lost_bag_report) · [`found_bag`](#table-found_bag) · [`bag_match`](#table-bag_match) · [`bag_location_event`](#table-bag_location_event) · [`bag_delivery`](#table-bag_delivery) · [`bag_cost`](#table-bag_cost)

**Source:** `schema.sql` Part 10; migration `20261106120100_feature10_lost_and_found`. Owner doc: [docs/f10-g04.md](../../../../../../docs/f10-g04.md).

Feature 10 tracks passenger lost-bag reports, bags the airline holds (on-hand or found bags), matches between them, bag movements, delivery and costs.

- **Backend rules:** matching, the lost and unclaimed jobs, tag ownership, delivery choice rules and the status changes that follow a match or delivery.
- **Tag numbers** are Feature 6's `checked_bag.tag_number` (10 digits starting with 0) with the same CHECK.
- **Closed lists:** `bag_type` and `colour` use one closed list for reports and found bags, so "same type and colour" is an exact match.
- **Append-only tracking:** `bag_location_event` blocks UPDATE, DELETE and TRUNCATE.
- **Costs** live only in Feature 4's `expense` rows; `bag_cost` links each expense to its case.
- **Photos:** optional report photos use the SeaweedFS S3 settings (`S3_ENDPOINT`, `S3_ACCESS_KEY`, `S3_SECRET_KEY`); the database stores only references.
- **Time:** business timestamps come from the simulation clock; the backend sets `updated_at`.
- **Sequence:** `lost_bag_case_seq` (max 999999) numbers cases `LB-<year>-NNNNNN`.

## Data dictionary

<a id="table-baggage_setting"></a>

### `baggage_setting`

Feature 10 configuration: days before a report becomes lost and a found bag becomes unclaimed.

**Important behavior:** lost_after_days: a report with no confirmed match this many days after reported_at becomes lost. unclaimed_after_days: a held found bag with no confirmed match this many days after found_at becomes unclaimed and can no longer be matched or delivered. Values are validated by the backend.

| Column       | SQL type      | Constraints / linkage                                        | Meaning                                               |
| ------------ | ------------- | ------------------------------------------------------------ | ----------------------------------------------------- |
| `key`        | `TEXT`        | PK; required; Allowed: lost_after_days, unclaimed_after_days | Configuration key.                                    |
| `value`      | `TEXT`        | required                                                     | Setting value, stored as text.                        |
| `updated_at` | `TIMESTAMPTZ` | required; default `now()`                                    | Last modification timestamp (application-maintained). |
| `updated_by` | `UUID`        | FK → `staff(id)`; nullable                                   | Staff member who last changed this record.            |

**Inserted rows:** see [Seed data](./seed-data.md).

<a id="table-station_contact"></a>

### `station_contact`

Baggage desk contact details per airport.

**Important behavior:** The baggage desk at each airport, so staff can call the station holding a bag.

| Column         | SQL type      | Constraints / linkage                         | Meaning                                               |
| -------------- | ------------- | --------------------------------------------- | ----------------------------------------------------- |
| `airport_code` | `TEXT`        | PK; cross-FK → `airport(iata_code)`; required | Airport code; owned by feature 2.                     |
| `desk_name`    | `TEXT`        | required                                      | Desk name.                                            |
| `phone`        | `TEXT`        | required                                      | Phone.                                                |
| `email`        | `TEXT`        | nullable                                      | Email.                                                |
| `updated_at`   | `TIMESTAMPTZ` | required; default `now()`                     | Last modification timestamp (application-maintained). |
| `updated_by`   | `UUID`        | FK → `staff(id)`; nullable                    | Staff member who last changed this record.            |

**Cross-feature linkage (Part 18):** `airport_code` → `airport(iata_code)`.

<a id="table-lost_bag_report"></a>

### `lost_bag_report`

A passenger's lost-bag case (case number LB-YYYY-NNNNNN).

**Important behavior:** The passenger's case. Who and which booking come from features 3b and 7, so no names are copied here. case_number is 'LB-', the simulated year, '-' and lost_bag_case_seq padded to 6 digits, built by the backend. It is shown to the passenger but is never a credential: passenger routes need the booking reference and surname every time. A report is filed by a signed-in customer, by a passenger with booking reference and surname (both reporter columns NULL), or by baggage staff at an airport desk or for the owner of a tagged on-hand bag. lost: no confirmed match lost_after_days after reported_at; feature 13 opens the compensation case. A lost case stays matchable, so a bag that turns up later can still be confirmed and delivered (lost_at keeps when it was declared).

| Column                    | SQL type      | Constraints / linkage                                                                                      | Meaning                                                                      |
| ------------------------- | ------------- | ---------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `id`                      | `UUID`        | PK; required; default `gen_random_uuid()`                                                                  | Unique identifier for this record.                                           |
| `case_number`             | `TEXT`        | required; unique; CHECK `case_number ~ '^LB-[0-9]{4}-[0-9]{6}$'`                                           | Case number LB-<year>-NNNNNN, shown to the passenger but never a credential. |
| `booking_passenger_id`    | `UUID`        | required                                                                                                   | Identifier of the related booking passenger; owned by feature 3b.            |
| `passenger_id`            | `UUID`        | FK → `passenger(id)`; required                                                                             | Related `passenger` record.                                                  |
| `flight_id`               | `UUID`        | cross-FK → `flight(id)`; required                                                                          | Identifier of the related flight; owned by feature 2.                        |
| `reported_by_customer_id` | `UUID`        | FK → `customer(id)`; nullable                                                                              | Related `customer` record.                                                   |
| `reported_by_staff_id`    | `UUID`        | FK → `staff(id)`; nullable                                                                                 | Related `staff` record.                                                      |
| `tag_number`              | `TEXT`        | nullable; CHECK `tag_number ~ '^0[0-9]{9}$'`                                                               | Bag tag number, if known.                                                    |
| `bag_type`                | `TEXT`        | required; Allowed: suitcase, backpack, duffel, box, garment_bag, sports_equipment, stroller, other         | Bag type.                                                                    |
| `colour`                  | `TEXT`        | required; Allowed: black, white, grey, blue, red, green, yellow, orange, pink, purple, brown, beige, multi | Colour.                                                                      |
| `brand`                   | `TEXT`        | nullable                                                                                                   | Brand.                                                                       |
| `description`             | `TEXT`        | nullable                                                                                                   | Description.                                                                 |
| `photo_url`               | `TEXT`        | nullable                                                                                                   | Optional reference to a bag photo in object storage.                         |
| `contact_email`           | `TEXT`        | nullable                                                                                                   | Contact email.                                                               |
| `contact_phone`           | `TEXT`        | nullable                                                                                                   | Contact phone.                                                               |
| `status`                  | `TEXT`        | required; default `'open'`; Allowed: open, matched, delivering, lost, closed, cancelled                    | Current lifecycle status.                                                    |
| `reported_at`             | `TIMESTAMPTZ` | required                                                                                                   | Time it was reported (simulation clock).                                     |
| `lost_at`                 | `TIMESTAMPTZ` | nullable                                                                                                   | Time it was lost (simulation clock).                                         |
| `closed_at`               | `TIMESTAMPTZ` | nullable                                                                                                   | Time it was closed (simulation clock).                                       |
| `created_at`              | `TIMESTAMPTZ` | required; default `now()`                                                                                  | Actual database creation timestamp.                                          |
| `updated_at`              | `TIMESTAMPTZ` | required; default `now()`                                                                                  | Last modification timestamp (application-maintained).                        |

**Table-level SQL constraints:** `CHECK (contact_email IS NOT NULL OR contact_phone IS NOT NULL)` · `CHECK (reported_by_customer_id IS NULL OR reported_by_staff_id IS NULL)` · `CHECK (status <> 'lost' OR lost_at IS NOT NULL)` · `CHECK ((status IN ('closed', 'cancelled')) = (closed_at IS NOT NULL))`

**Indexes:** `lost_bag_report_open_tag_uq` (unique; `(tag_number) WHERE tag_number IS NOT NULL AND status IN ('open', 'matched', 'delivering', 'lost')`); `lost_bag_report_flight_idx` (index; `(flight_id)`); `lost_bag_report_booking_passenger_idx` (index; `(booking_passenger_id)`); `lost_bag_report_customer_idx` (index; `(reported_by_customer_id) WHERE reported_by_customer_id IS NOT NULL`); `lost_bag_report_open_idx` (index; `(reported_at) WHERE status = 'open'`).

**Cross-feature linkage (Part 18):** `flight_id` → `flight(id)`; `(booking_passenger_id, flight_id, passenger_id)` → `booking_coupon(booking_passenger_id,flight_id,passenger_id)`.

<a id="table-found_bag"></a>

### `found_bag`

An on-hand bag held by the airline and not yet with its owner.

**Important behavior:** An on-hand bag: one the airline holds that is not with its owner. Staff record every bag nobody collected; when feature 2 reports a diversion, the system adds one row per checked bag on the flight (source diverted_flight), and staff add the type and colour when they check it. Only those rows can be continued_with_flight: the bag went on with the flight. unclaimed: held unclaimed_after_days with no confirmed match; the row stays, but it can no longer be matched or delivered. checked_bag_id is feature 6's bag with the same tag, looked up when the bag is recorded. It names the owner, so a tagged bag gets a strong match even when the report has no tag, and staff can open a case for an owner who has not reported yet. One on-hand row per checked bag, not counting continued_with_flight rows, so a bag that went on with a diverted flight can still be recorded if it goes missing later. flight_id is the flight the bag came off, when known; possible matches need it.

| Column           | SQL type      | Constraints / linkage                                                                                      | Meaning                                                                    |
| ---------------- | ------------- | ---------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| `id`             | `UUID`        | PK; required; default `gen_random_uuid()`                                                                  | Unique identifier for this record.                                         |
| `checked_bag_id` | `UUID`        | cross-FK → `checked_bag(id)`; nullable                                                                     | Identifier of the related checked bag; owned by feature 6.                 |
| `tag_number`     | `TEXT`        | nullable; CHECK `tag_number ~ '^0[0-9]{9}$'`                                                               | Tag number.                                                                |
| `flight_id`      | `UUID`        | cross-FK → `flight(id)`; nullable                                                                          | Identifier of the related flight; owned by feature 2.                      |
| `bag_type`       | `TEXT`        | nullable; Allowed: suitcase, backpack, duffel, box, garment_bag, sports_equipment, stroller, other         | Bag type.                                                                  |
| `colour`         | `TEXT`        | nullable; Allowed: black, white, grey, blue, red, green, yellow, orange, pink, purple, brown, beige, multi | Colour.                                                                    |
| `brand`          | `TEXT`        | nullable                                                                                                   | Brand.                                                                     |
| `description`    | `TEXT`        | nullable                                                                                                   | Description.                                                               |
| `found_airport`  | `TEXT`        | cross-FK → `airport(iata_code)`; required                                                                  | Found airport; owned by feature 2.                                         |
| `found_at`       | `TIMESTAMPTZ` | required                                                                                                   | Time it was found (simulation clock).                                      |
| `source`         | `TEXT`        | required; default `'staff'`; Allowed: staff, diverted_flight                                               | How the bag was recorded (for example by staff or from a diverted flight). |
| `status`         | `TEXT`        | required; default `'held'`; Allowed: held, matched, sent, delivered, unclaimed, continued_with_flight      | Current lifecycle status.                                                  |
| `recorded_by`    | `UUID`        | FK → `staff(id)`; nullable                                                                                 | NULL for a diverted-flight row.                                            |
| `created_at`     | `TIMESTAMPTZ` | required; default `now()`                                                                                  | Actual database creation timestamp.                                        |
| `updated_at`     | `TIMESTAMPTZ` | required; default `now()`                                                                                  | Last modification timestamp (application-maintained).                      |

**Table-level SQL constraints:** `CHECK ((source = 'staff') = (recorded_by IS NOT NULL))` · `CHECK (source = 'diverted_flight' OR (bag_type IS NOT NULL AND colour IS NOT NULL))` · `CHECK (source = 'staff' OR (checked_bag_id IS NOT NULL AND flight_id IS NOT NULL))` · `CHECK (checked_bag_id IS NULL OR tag_number IS NOT NULL)` · `CHECK (status <> 'continued_with_flight' OR source = 'diverted_flight')`

**Indexes:** `found_bag_checked_bag_uq` (unique; `(checked_bag_id) WHERE status <> 'continued_with_flight'`); `found_bag_tag_idx` (index; `(tag_number) WHERE tag_number IS NOT NULL`); `found_bag_flight_idx` (index; `(flight_id) WHERE flight_id IS NOT NULL`); `found_bag_held_idx` (index; `(found_airport) WHERE status = 'held'`); `found_bag_held_since_idx` (index; `(found_at) WHERE status = 'held'`).

**Cross-feature linkage (Part 18):** `checked_bag_id` → `checked_bag(id)`; `flight_id` → `flight(id)`; `found_airport` → `airport(iata_code)`.

<a id="table-bag_match"></a>

### `bag_match`

Suggested, manual or confirmed link between a lost-bag report and a found bag.

**Important behavior:** strong: same tag, or the found bag's feature 6 bag belongs to the report's booking passenger. possible: same flight, bag type and colour. manual: linked by staff (linked_by). The system only suggests; staff confirm the owner with a note before a bag moves, and a report and a found bag each have one confirmed match at most.

| Column         | SQL type      | Constraints / linkage                                                                  | Meaning                                               |
| -------------- | ------------- | -------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| `id`           | `UUID`        | PK; required; default `gen_random_uuid()`                                              | Unique identifier for this record.                    |
| `report_id`    | `UUID`        | FK → `lost_bag_report(id)`; required                                                   | Related `lost_bag_report` record.                     |
| `found_bag_id` | `UUID`        | FK → `found_bag(id)`; required                                                         | Related `found_bag` record.                           |
| `match_level`  | `TEXT`        | required; Allowed: strong, possible, manual                                            | strong, possible or manual.                           |
| `status`       | `TEXT`        | required; default `'suggested'`; Allowed: suggested, under_review, confirmed, rejected | Current lifecycle status.                             |
| `linked_by`    | `UUID`        | FK → `staff(id)`; nullable                                                             | Staff member who linked a manual match.               |
| `reviewed_by`  | `UUID`        | FK → `staff(id)`; nullable                                                             | Staff member who confirmed or rejected the match.     |
| `review_note`  | `TEXT`        | nullable                                                                               | Note recorded when confirming or rejecting.           |
| `suggested_at` | `TIMESTAMPTZ` | required                                                                               | Time it was suggested (simulation clock).             |
| `reviewed_at`  | `TIMESTAMPTZ` | nullable                                                                               | Time it was reviewed (simulation clock).              |
| `created_at`   | `TIMESTAMPTZ` | required; default `now()`                                                              | Actual database creation timestamp.                   |
| `updated_at`   | `TIMESTAMPTZ` | required; default `now()`                                                              | Last modification timestamp (application-maintained). |

**Table-level SQL constraints:** `UNIQUE (report_id, found_bag_id)` · `CHECK ((match_level = 'manual') = (linked_by IS NOT NULL))` · `CHECK ((status IN ('confirmed', 'rejected')) = (reviewed_by IS NOT NULL))` · `CHECK ((reviewed_by IS NULL) = (reviewed_at IS NULL))` · `CHECK (status <> 'confirmed' OR review_note IS NOT NULL)`

**Indexes:** `bag_match_report_confirmed_uq` (unique; `(report_id, status) WHERE status = 'confirmed'`); `bag_match_bag_confirmed_uq` (unique; `(found_bag_id, status) WHERE status = 'confirmed'`); `bag_match_found_bag_idx` (index; `(found_bag_id)`).

<a id="table-bag_location_event"></a>

### `bag_location_event`

Append-only tracking history of where a found bag has been.

**Important behavior:** Where a bag has been; its current place is its latest event. Append-only through the shared forbid_mutation() trigger. airport_code is where the bag is, or the station that dispatched it for out_for_delivery and delivered. A sent event names where the bag went (to_airport) and, if it flew, the flight, so a misrouted bag can be traced. Only the diversion job writes without staff.

| Column              | SQL type      | Constraints / linkage                                                                           | Meaning                                                       |
| ------------------- | ------------- | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| `id`                | `UUID`        | PK; required; default `gen_random_uuid()`                                                       | Unique identifier for this record.                            |
| `found_bag_id`      | `UUID`        | FK → `found_bag(id)`; required                                                                  | Related `found_bag` record.                                   |
| `airport_code`      | `TEXT`        | cross-FK → `airport(iata_code)`; required                                                       | Airport code; owned by feature 2.                             |
| `action`            | `TEXT`        | required; Allowed: found, held, sent, arrived, at_diverted_airport, out_for_delivery, delivered | What happened to the bag at this step.                        |
| `to_airport`        | `TEXT`        | cross-FK → `airport(iata_code)`; nullable                                                       | To airport; owned by feature 2.                               |
| `sent_on_flight_id` | `UUID`        | cross-FK → `flight(id)`; nullable                                                               | Identifier of the related sent on flight; owned by feature 2. |
| `note`              | `TEXT`        | nullable                                                                                        | Note.                                                         |
| `staff_id`          | `UUID`        | FK → `staff(id)`; nullable                                                                      | NULL = system (diverted flight)                               |
| `occurred_at`       | `TIMESTAMPTZ` | required                                                                                        | Time it was occurred (simulation clock).                      |
| `created_at`        | `TIMESTAMPTZ` | required; default `now()`                                                                       | Actual database creation timestamp.                           |

**Table-level SQL constraints:** `CHECK ((action = 'sent') = (to_airport IS NOT NULL))` · `CHECK (to_airport IS DISTINCT FROM airport_code)` · `CHECK (action = 'sent' OR sent_on_flight_id IS NULL)` · `CHECK (staff_id IS NOT NULL OR action = 'at_diverted_airport')`

**Indexes:** `bag_location_event_bag_idx` (index; `(found_bag_id, occurred_at)`).

**Cross-feature linkage (Part 18):** `airport_code` → `airport(iata_code)`; `to_airport` → `airport(iata_code)`; `sent_on_flight_id` → `flight(id)`.

**Triggers:** `bag_location_event_append_only` (BEFORE UPDATE OR DELETE ON bag_location_event); `bag_location_event_no_truncate` (BEFORE TRUNCATE ON bag_location_event).

<a id="table-bag_delivery"></a>

### `bag_delivery`

Delivery or pickup choice for a confirmed lost-bag case.

**Important behavior:** One per confirmed case. other_address is the passenger's current destination when it is not a home or a hotel. The passenger can change the choice until the bag is in transit (ALREADY_SENT, backend).

| Column           | SQL type      | Constraints / linkage                                                                                             | Meaning                                               |
| ---------------- | ------------- | ----------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| `id`             | `UUID`        | PK; required; default `gen_random_uuid()`                                                                         | Unique identifier for this record.                    |
| `report_id`      | `UUID`        | FK → `lost_bag_report(id)`; required; unique                                                                      | Related `lost_bag_report` record.                     |
| `delivery_type`  | `TEXT`        | nullable; Allowed: home, hotel, other_address, airport_pickup                                                     | NULL until chosen.                                    |
| `address`        | `TEXT`        | nullable                                                                                                          | Delivery address.                                     |
| `pickup_airport` | `TEXT`        | cross-FK → `airport(iata_code)`; nullable                                                                         | Pickup airport; owned by feature 2.                   |
| `status`         | `TEXT`        | required; default `'waiting_choice'`; Allowed: waiting_choice, preparing, in_transit, ready_for_pickup, delivered | Current lifecycle status.                             |
| `delivered_at`   | `TIMESTAMPTZ` | nullable                                                                                                          | Time it was delivered (simulation clock).             |
| `created_at`     | `TIMESTAMPTZ` | required; default `now()`                                                                                         | Actual database creation timestamp.                   |
| `updated_at`     | `TIMESTAMPTZ` | required; default `now()`                                                                                         | Last modification timestamp (application-maintained). |

**Table-level SQL constraints:** `CHECK ((status = 'waiting_choice') = (delivery_type IS NULL))` · `CHECK (delivery_type IS NOT NULL OR (address IS NULL AND pickup_airport IS NULL))` · `CHECK (delivery_type IS DISTINCT FROM 'airport_pickup' OR (pickup_airport IS NOT NULL AND address IS NULL))` · `CHECK (delivery_type IS NULL OR delivery_type = 'airport_pickup' OR (address IS NOT NULL AND pickup_airport IS NULL))` · `CHECK (status <> 'ready_for_pickup' OR delivery_type = 'airport_pickup')` · `CHECK ((status = 'delivered') = (delivered_at IS NOT NULL))`

**Cross-feature linkage (Part 18):** `pickup_airport` → `airport(iata_code)`.

<a id="table-bag_cost"></a>

### `bag_cost`

Link from a lost-bag case to each Feature 4 expense incurred for recovery or delivery.

**Important behavior:** Every recovery and delivery cost of a case. The amount lives only in feature 4's expense row (category 'other'), which this row ties to the case, so the two cannot disagree. A step that costs nothing, such as an airport pickup, has no row.

| Column       | SQL type      | Constraints / linkage                                   | Meaning                                                |
| ------------ | ------------- | ------------------------------------------------------- | ------------------------------------------------------ |
| `id`         | `UUID`        | PK; required; default `gen_random_uuid()`               | Unique identifier for this record.                     |
| `report_id`  | `UUID`        | FK → `lost_bag_report(id)`; required                    | Related `lost_bag_report` record.                      |
| `expense_id` | `UUID`        | FK → `expense(id)`; required; unique                    | Related `expense` record.                              |
| `kind`       | `TEXT`        | required; Allowed: forwarding, delivery, storage, other | Cost category: forwarding, delivery, storage or other. |
| `created_at` | `TIMESTAMPTZ` | required; default `now()`                               | Actual database creation timestamp.                    |

**Indexes:** `bag_cost_report_idx` (index; `(report_id)`).

---

[← Database documentation home](../docs.md) · [Seed data](./seed-data.md) · [Relationships & migrations](./relationships-and-migrations.md) · [Decisions & maintenance](./decisions-and-maintenance.md)
