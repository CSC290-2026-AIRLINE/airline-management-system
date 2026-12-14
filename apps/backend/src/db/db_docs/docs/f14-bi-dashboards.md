# F14 — Business intelligence dashboards

> **Status: COMMITTED SCHEMA.** See the [current schema snapshot](../docs.md#current-schema-snapshot) for the verified source commit and schema totals. Committed definitions do not prove deployment or completed application behavior.

**Tables (11):** [`bi_setting`](#table-bi_setting) · [`bi_route`](#table-bi_route) · [`bi_aircraft`](#table-bi_aircraft) · [`bi_aircraft_downtime`](#table-bi_aircraft_downtime) · [`bi_flight`](#table-bi_flight) · [`bi_flight_cabin`](#table-bi_flight_cabin) · [`bi_flight_delay`](#table-bi_flight_delay) · [`bi_booking_day`](#table-bi_booking_day) · [`bi_extra_revenue_day`](#table-bi_extra_revenue_day) · [`bi_metric_day`](#table-bi_metric_day) · [`bi_etl_run`](#table-bi_etl_run)

**Source:** `schema.sql` Part 16; migrations `20261106120700_feature14_bi_dashboards` and `20261122120000_feature14_bi_extra_data`. Owner doc: [docs/f14-g6.md](../../../../../../docs/f14-g6.md).

Feature 14 stores a **reporting copy** written only by its pipeline, plus the run log and one setting.

- **No cross-feature FKs:** each copied row keeps its source id as its key, so nothing in a source table can be blocked by the copy.
- **Public schema with a `bi_` prefix**, not a separate `bi` schema: a second schema makes Prisma reject every existing model without `@@schema`.
- **Rebuild in one transaction:** a run rebuilds every `bi_` table except `bi_etl_run` with DELETE and INSERT (never TRUNCATE), so dashboards keep reading the previous copy until commit and a failed run leaves it whole.
- **Dates:** `flight_date` is Feature 2's `service_date` (local date at origin); `booking_date` is the local date at the route's origin of the simulation-clock time. Money is NUMERIC in the base currency.
- **Not copied:** Feature 4's monthly finance; staff-web reads it through Feature 4's service.
- **Backend rules:** extract queries, roll-up maths, rates (computed from sums at read time), exports and stale-run cleanup.

## Data dictionary

<a id="table-bi_setting"></a>

### `bi_setting`

Feature 14 configuration (on-time threshold).

**Important behavior:** Closed list of keys, like crew_setting. 15 minutes is the industry's on-time limit (D15).

| Column       | SQL type      | Constraints / linkage                  | Meaning                                               |
| ------------ | ------------- | -------------------------------------- | ----------------------------------------------------- |
| `key`        | `TEXT`        | PK; required; Allowed: on_time_minutes | Configuration key.                                    |
| `value`      | `TEXT`        | required                               | Setting value, stored as text.                        |
| `updated_at` | `TIMESTAMPTZ` | required; default `now()`              | Last modification timestamp (application-maintained). |
| `updated_by` | `UUID`        | FK → `staff(id)`; nullable             | Staff member who last changed this record.            |

**Inserted rows:** see [Seed data](./seed-data.md).

<a id="table-bi_route"></a>

### `bi_route`

Reporting copy of Feature 2 routes.

**Important behavior:** Feature 2's routes, for the route filter.

| Column        | SQL type  | Constraints / linkage             | Meaning                                                 |
| ------------- | --------- | --------------------------------- | ------------------------------------------------------- |
| `route_id`    | `UUID`    | PK; required                      | Identifier of the related route (feature 2's route.id). |
| `origin`      | `TEXT`    | required                          | IATA codes.                                             |
| `destination` | `TEXT`    | required                          | Destination.                                            |
| `distance_km` | `INTEGER` | required; CHECK `distance_km > 0` | Distance in kilometres.                                 |

**Table-level SQL constraints:** `UNIQUE (origin, destination)`

<a id="table-bi_aircraft"></a>

### `bi_aircraft`

Reporting copy of Feature 9 aircraft.

**Important behavior:** One row per aircraft in feature 9, for the Aircraft use tab. A soft-deleted aircraft is copied only if a flight still points to it. No date CHECK here: feature 9 does not enforce retired_on >= entry_into_service_date, and a copy must never reject what its source accepts (one bad row would fail every refresh).

| Column            | SQL type | Constraints / linkage | Meaning                                                       |
| ----------------- | -------- | --------------------- | ------------------------------------------------------------- |
| `aircraft_id`     | `UUID`   | PK; required          | Identifier of the related aircraft (feature 9's aircraft.id). |
| `tail_number`     | `TEXT`   | required              | Tail number.                                                  |
| `type_code`       | `TEXT`   | required              | Type code (feature 9's aircraft_type.code).                   |
| `in_service_from` | `DATE`   | required              | In service from (aircraft.entry_into_service_date).           |
| `retired_on`      | `DATE`   | nullable              | Last day in the fleet; NULL = still flying.                   |

<a id="table-bi_aircraft_downtime"></a>

### `bi_aircraft_downtime`

Reporting copy of aircraft grounded or maintenance periods.

**Important behavior:** Days an aircraft could not fly: feature 9's live 'grounded' and 'in_maintenance' periods ('in_service' is left out). Only periods that started by "data as of". An open-ended or future end is cut off at the "data as of" date, so a day is never counted as "out" before it has happened.

| Column        | SQL type | Constraints / linkage                       | Meaning                                                                   |
| ------------- | -------- | ------------------------------------------- | ------------------------------------------------------------------------- |
| `period_id`   | `UUID`   | PK; required                                | Identifier of the related period (feature 9's aircraft_status_period.id). |
| `aircraft_id` | `UUID`   | FK → `bi_aircraft(aircraft_id)`; required   | Related `bi_aircraft` record.                                             |
| `status`      | `TEXT`   | required; Allowed: grounded, in_maintenance | Current lifecycle status.                                                 |
| `reason`      | `TEXT`   | nullable                                    | Maintenance_type (a_check, ...) or the period's reason.                   |
| `start_date`  | `DATE`   | required                                    | Date of start.                                                            |
| `end_date`    | `DATE`   | required                                    | Date of end (inclusive, same as feature 9).                               |

**Table-level SQL constraints:** `CHECK (end_date >= start_date)`

**Indexes:** `bi_aircraft_downtime_aircraft_idx` (index; `(aircraft_id, start_date)`).

<a id="table-bi_flight"></a>

### `bi_flight`

Reporting copy of each Feature 2 flight with departure, delay, revenue and no-show figures.

**Important behavior:** One row per feature 2 flight, cancelled ones included. actual_departure_at is the occurred_at of the flight's departed event (feature 2 has no actual-departure column); delay_minutes is how late that was against scheduled_dep_at, 0 when early. Revenue is the captured ticket money of the flight's coupons (feature 5's fare, award_fee and seat_fee lines) without the taxes and surcharges (feature 4's pass-through), so it means what feature 4's revenue means; refund_amount is the part of it refunded. Seats are in bi_flight_cabin, delays by cause in bi_flight_delay. aircraft_id is the aircraft that flies it now. block_minutes is gate to gate: from the flight's 'departed' event to its 'arrived' event (feature 2's simulation-clock job writes these at dep_at and arr_at, the timetable gate times); NULL until it has arrived. No-shows are counted only once the gate has closed (feature 6 flight_boarding.closed_at is set). All four counts are NULL before that, and for a cancelled flight, so the flight is left out of the no-show rate instead of counting as 0%. A flight that leaves without a gate close stays NULL. The counts are a snapshot of the coupons live when the gate closed, so a later cancel or refund does not change them:

- `booked_count`: = feature 3 booking_coupon rows on the flight that are 'confirmed', or 'cancelled' after closed_at

boarded_count = those coupons whose feature 6 check_in is 'boarded'

- `denied_count`: = those coupons whose feature 6 check_in is 'denied' (refused by feature 7 screening)

no_show_count = booked - boarded - denied (set by the refresh; boarded and denied are subsets of booked, so it cannot go below 0) The block_minutes and no-show CHECKs compare only columns the refresh fills from the same feature 2 flight row, so they cannot reject source data.

| Column                   | SQL type         | Constraints / linkage                                                                  | Meaning                                                   |
| ------------------------ | ---------------- | -------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| `flight_id`              | `UUID`           | PK; required                                                                           | Identifier of the related flight (feature 2's flight.id). |
| `route_id`               | `UUID`           | FK → `bi_route(route_id)`; required                                                    | Related `bi_route` record.                                |
| `flight_number`          | `TEXT`           | required                                                                               | Flight number.                                            |
| `flight_date`            | `DATE`           | required                                                                               | Feature 2 service_date (local date at origin).            |
| `status`                 | `TEXT`           | required; Allowed: scheduled, delayed, holding, diverted, cancelled, departed, arrived | Current lifecycle status.                                 |
| `scheduled_departure_at` | `TIMESTAMPTZ`    | required                                                                               | Time of scheduled departure.                              |
| `actual_departure_at`    | `TIMESTAMPTZ`    | nullable                                                                               | occurred_at of the flight's departed event.               |
| `delay_minutes`          | `INTEGER`        | nullable; CHECK `delay_minutes >= 0`                                                   | Minutes late against scheduled departure; 0 when early.   |
| `revenue_amount`         | `NUMERIC(12, 2)` | required; CHECK `revenue_amount >= 0`                                                  | Captured ticket revenue without pass-through taxes.       |
| `refund_amount`          | `NUMERIC(12, 2)` | required; CHECK `refund_amount >= 0`                                                   | Part of revenue_amount refunded.                          |
| `aircraft_id`            | `UUID`           | FK → `bi_aircraft(aircraft_id)`; required                                              | Related `bi_aircraft` record.                             |
| `block_minutes`          | `INTEGER`        | nullable; CHECK `block_minutes > 0`                                                    | Block in minutes.                                         |
| `booked_count`           | `INTEGER`        | nullable; CHECK `booked_count >= 0`                                                    | Number of booked.                                         |
| `boarded_count`          | `INTEGER`        | nullable; CHECK `boarded_count >= 0`                                                   | Number of boarded.                                        |
| `denied_count`           | `INTEGER`        | nullable; CHECK `denied_count >= 0`                                                    | Number of denied.                                         |
| `no_show_count`          | `INTEGER`        | nullable; CHECK `no_show_count >= 0`                                                   | Number of no show.                                        |

**Table-level SQL constraints:** `UNIQUE (flight_number, flight_date)` · `CHECK ((actual_departure_at IS NULL) = (delay_minutes IS NULL))` · `CHECK (status NOT IN ('departed', 'arrived') OR actual_departure_at IS NOT NULL)` · `CHECK (status NOT IN ('scheduled', 'delayed', 'cancelled') OR actual_departure_at IS NULL)` · `CHECK (refund_amount <= revenue_amount)` · `CONSTRAINT bi_flight_block_after_departure_ck CHECK (block_minutes IS NULL OR actual_departure_at IS NOT NULL)` · `CONSTRAINT bi_flight_boarding_counts_ck CHECK ( (booked_count IS NULL) = (boarded_count IS NULL) AND (boarded_count IS NULL) = (denied_count IS NULL) AND (denied_count IS NULL) = (no_show_count IS NULL))` · `CONSTRAINT bi_flight_boarding_not_cancelled_ck CHECK (status <> 'cancelled' OR booked_count IS NULL)`

**Indexes:** `bi_flight_route_date_idx` (index; `(route_id, flight_date)`); `bi_flight_date_idx` (index; `(flight_date)`); `bi_flight_aircraft_date_idx` (index; `(aircraft_id, flight_date)`).

<a id="table-bi_flight_cabin"></a>

### `bi_flight_cabin`

Seats available and sold per flight and cabin.

**Important behavior:** Seats per cabin, from feature 3's seat_inventory (capacity and sold_count, award seats included), so feature 9 is not read. Load factor per cabin sums these; the flight's total is their sum.

| Column           | SQL type  | Constraints / linkage                                        | Meaning                     |
| ---------------- | --------- | ------------------------------------------------------------ | --------------------------- |
| `flight_id`      | `UUID`    | FK → `bi_flight(flight_id)`; required                        | Related `bi_flight` record. |
| `cabin`          | `TEXT`    | required; Allowed: economy, premium_economy, business, first | Cabin.                      |
| `seat_available` | `INTEGER` | required; CHECK `seat_available >= 0`                        | Seat available.             |
| `seat_sold`      | `INTEGER` | required; CHECK `seat_sold >= 0`                             | Seat sold.                  |

**Table-level SQL constraints:** `PRIMARY KEY (flight_id, cabin)`

<a id="table-bi_flight_delay"></a>

### `bi_flight_delay`

Each delay event's minutes and cause category.

**Important behavior:** One row per feature 2 delayed event: the minutes it added and its reason, with the reason's category copied so the delay-cause chart never reads feature 2's disruption_reason. A delay with no reason counts as 'other'.

| Column          | SQL type  | Constraints / linkage                                                                                 | Meaning                                                        |
| --------------- | --------- | ----------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| `event_id`      | `UUID`    | PK; required                                                                                          | Identifier of the related event (feature 2's flight_event.id). |
| `flight_id`     | `UUID`    | FK → `bi_flight(flight_id)`; required                                                                 | Related `bi_flight` record.                                    |
| `reason_code`   | `TEXT`    | nullable                                                                                              | Reason code.                                                   |
| `category`      | `TEXT`    | required; Allowed: weather, technical, crew, air_traffic_control, security, airport_operations, other | Delay cause category copied from disruption_reason.            |
| `delay_minutes` | `INTEGER` | required; CHECK `delay_minutes > 0`                                                                   | Delay in minutes.                                              |

**Table-level SQL constraints:** `CHECK (reason_code IS NOT NULL OR category = 'other')`

**Indexes:** `bi_flight_delay_flight_idx` (index; `(flight_id)`).

<a id="table-bi_booking_day"></a>

### `bi_booking_day`

Coupons booked and cancelled per route and day.

**Important behavior:** Sales per route and day, counted in coupons (one passenger on one flight), from feature 3. A coupon counts as booked on its booking's confirmed_at (feature 3 has no confirm time per coupon) and as cancelled on its cancelled_at. A coupon cancelled because it was changed is in neither count, so a change is not a cancellation plus a new booking.

| Column               | SQL type  | Constraints / linkage                     | Meaning                                        |
| -------------------- | --------- | ----------------------------------------- | ---------------------------------------------- |
| `route_id`           | `UUID`    | FK → `bi_route(route_id)`; required       | Related `bi_route` record.                     |
| `booking_date`       | `DATE`    | required                                  | Local date at the route's origin.              |
| `booking_count`      | `INTEGER` | required; CHECK `booking_count >= 0`      | Coupons booked that day.                       |
| `cancellation_count` | `INTEGER` | required; CHECK `cancellation_count >= 0` | Coupons cancelled that day (changes excluded). |

**Table-level SQL constraints:** `PRIMARY KEY (route_id, booking_date)`

<a id="table-bi_extra_revenue_day"></a>

### `bi_extra_revenue_day`

Ancillary revenue and refunds per day and category.

**Important behavior:** Extra revenue: baggage, upgrade, onboard food and insurance on paid payments ('captured' or 'reversed', the same rule as the revenue on bi_flight). fare, award_fee and seat_fee stay in bi_flight's revenue, and cargo is left out, so nothing is counted twice. Refunds are the 'succeeded' refund_line amounts on those lines, the same rule as bi_flight. Grouped by the payment's captured date in Asia/Bangkok (the airline's home time zone); a refund stays on the date of the sale it refunds. No route: bags and insurance are not tied to one flight.

| Column          | SQL type         | Constraints / linkage                                         | Meaning                                       |
| --------------- | ---------------- | ------------------------------------------------------------- | --------------------------------------------- |
| `revenue_date`  | `DATE`           | required                                                      | Captured date in Asia/Bangkok.                |
| `line_type`     | `TEXT`           | required; Allowed: baggage, upgrade, onboard_order, insurance | baggage, upgrade, onboard_order or insurance. |
| `line_count`    | `INTEGER`        | required; CHECK `line_count > 0`                              | Number of line (how many were sold).          |
| `amount`        | `NUMERIC(14, 2)` | required; CHECK `amount >= 0`                                 | Amount.                                       |
| `refund_amount` | `NUMERIC(14, 2)` | required; CHECK `refund_amount >= 0`                          | Refund amount (base currency).                |

**Table-level SQL constraints:** `PRIMARY KEY (revenue_date, line_type)`

<a id="table-bi_metric_day"></a>

### `bi_metric_day`

Daily flight metric sums per route, from which dashboard rates are computed.

**Important behavior:** The flight metrics per route and flight date, summed from bi_flight, bi_flight_cabin and bi_flight_delay in the same transaction. Rates are computed from the sums at read time, and a week or month adds the days' sums (never averages the days' rates):

- `on-time %`: on_time_count / departed_count
- `load factor`: seat_sold / seat_available
- `revenue per seat`: (revenue_amount - refund_amount) / seat_available, or before refunds without refund_amount

Seats, revenue and on-time count only flights that departed, so today's and future flights do not drag the rates down. The four no-show counts are sums of the bi_flight counts over flights whose gate has closed (NULL counts add 0):

- `no-show rate`: no_show_count / booked_count

| Column            | SQL type         | Constraints / linkage                  | Meaning                                               |
| ----------------- | ---------------- | -------------------------------------- | ----------------------------------------------------- |
| `route_id`        | `UUID`           | FK → `bi_route(route_id)`; required    | Related `bi_route` record.                            |
| `flight_date`     | `DATE`           | required                               | Date of flight.                                       |
| `flight_count`    | `INTEGER`        | required; CHECK `flight_count > 0`     | Every flight that day, cancelled included.            |
| `cancelled_count` | `INTEGER`        | required; CHECK `cancelled_count >= 0` | Number of cancelled.                                  |
| `departed_count`  | `INTEGER`        | required; CHECK `departed_count >= 0`  | Number of departed.                                   |
| `on_time_count`   | `INTEGER`        | required; CHECK `on_time_count >= 0`   | Number of on time (delay_minutes <= on_time_minutes). |
| `delay_minutes`   | `INTEGER`        | required; CHECK `delay_minutes >= 0`   | Delay in minutes.                                     |
| `seat_available`  | `INTEGER`        | required; CHECK `seat_available >= 0`  | Seat available.                                       |
| `seat_sold`       | `INTEGER`        | required; CHECK `seat_sold >= 0`       | Seat sold.                                            |
| `revenue_amount`  | `NUMERIC(14, 2)` | required; CHECK `revenue_amount >= 0`  | Revenue amount (base currency).                       |
| `refund_amount`   | `NUMERIC(14, 2)` | required; CHECK `refund_amount >= 0`   | Refund amount (base currency).                        |
| `booked_count`    | `INTEGER`        | required; CHECK `booked_count >= 0`    | Number of booked.                                     |
| `boarded_count`   | `INTEGER`        | required; CHECK `boarded_count >= 0`   | Number of boarded.                                    |
| `denied_count`    | `INTEGER`        | required; CHECK `denied_count >= 0`    | Number of denied.                                     |
| `no_show_count`   | `INTEGER`        | required; CHECK `no_show_count >= 0`   | Number of no show.                                    |

**Table-level SQL constraints:** `PRIMARY KEY (route_id, flight_date)` · `CHECK (cancelled_count + departed_count <= flight_count)` · `CHECK (on_time_count <= departed_count)` · `CHECK (departed_count > 0 OR (delay_minutes = 0 AND seat_available = 0 AND seat_sold = 0 AND revenue_amount = 0))` · `CHECK (refund_amount <= revenue_amount)`

**Indexes:** `bi_metric_day_date_idx` (index; `(flight_date)`).

<a id="table-bi_etl_run"></a>

### `bi_etl_run`

Log of BI pipeline runs.

**Important behavior:** One row per pipeline run, written in its own short transaction before the rebuild and finished after it, so the page can show "refreshing". One run at a time: a second Refresh is refused by the unique index (RUN_IN_PROGRESS). On startup the backend fails any row still running (the process died during the run). data_as_of is the simulation-clock time the run read the sources at; the page shows the latest successful run's. started_at and finished_at are real time.

| Column                  | SQL type      | Constraints / linkage                                            | Meaning                                            |
| ----------------------- | ------------- | ---------------------------------------------------------------- | -------------------------------------------------- |
| `id`                    | `UUID`        | PK; required; default `gen_random_uuid()`                        | Unique identifier for this record.                 |
| `trigger`               | `TEXT`        | required; Allowed: scheduled, manual                             | What started the run.                              |
| `requested_by_staff_id` | `UUID`        | FK → `staff(id)`; nullable                                       | Related `staff` record.                            |
| `status`                | `TEXT`        | required; default `'running'`; Allowed: running, success, failed | Current lifecycle status.                          |
| `data_as_of`            | `TIMESTAMPTZ` | required                                                         | Simulation-clock time the run read its sources at. |
| `started_at`            | `TIMESTAMPTZ` | required; default `now()`                                        | Real time the run started.                         |
| `finished_at`           | `TIMESTAMPTZ` | nullable                                                         | Real time the run finished.                        |
| `row_count`             | `INTEGER`     | nullable; CHECK `row_count >= 0`                                 | Rows written by the run.                           |
| `error_message`         | `TEXT`        | nullable                                                         | Error message.                                     |

**Table-level SQL constraints:** `CHECK ((trigger = 'manual') = (requested_by_staff_id IS NOT NULL))` · `CHECK ((status = 'running') = (finished_at IS NULL))` · `CHECK (finished_at >= started_at)` · `CHECK ((status = 'success') = (row_count IS NOT NULL))` · `CHECK ((status = 'failed') = (error_message IS NOT NULL))`

**Indexes:** `bi_etl_run_one_running_uq` (unique; `(status) WHERE status = 'running'`); `bi_etl_run_success_idx` (index; `(started_at DESC) WHERE status = 'success'`).

---

[← Database documentation home](../docs.md) · [Seed data](./seed-data.md) · [Relationships & migrations](./relationships-and-migrations.md) · [Decisions & maintenance](./decisions-and-maintenance.md)
