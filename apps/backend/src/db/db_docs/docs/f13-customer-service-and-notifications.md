# F13 — Customer service, complaints and notifications

> **Status: COMMITTED SCHEMA.** See the [current schema snapshot](../docs.md#current-schema-snapshot) for the verified source commit and schema totals. Committed definitions do not prove deployment or completed application behavior.

**Tables (11):** [`complaint_case`](#table-complaint_case) · [`employee_complaint`](#table-employee_complaint) · [`flight_complaint`](#table-flight_complaint) · [`food_complaint`](#table-food_complaint) · [`case_event`](#table-case_event) · [`case_compensation`](#table-case_compensation) · [`notification_type`](#table-notification_type) · [`notification_template`](#table-notification_template) · [`notification_preference`](#table-notification_preference) · [`inbound_event`](#table-inbound_event) · [`notification`](#table-notification)

**Source:** `schema.sql` Part 11; migrations `20261106120200_feature13_customer_service` and `20261124120000_feature13_booking_notifications`. Owner doc: [docs/f13-g16.md](../../../../../../docs/f13-g16.md).

Feature 13 has two areas: **complaint cases** (one shared case table, a details table per complaint type, an append-only history and compensation decisions) and **notifications** (types, templates, preferences, an inbound event inbox and the delivery log).

- **Backend rules:** complaint status steps, the 7-day reopen window, recipients, preferences, template rendering and retries.
- **Append-only history:** `case_event` blocks UPDATE, DELETE and TRUNCATE. `notification` rows cannot be deleted, and the `notification_content_fixed` trigger stops changes to a message's content once rendered.
- **Compensation** is paid only through Feature 5B, using the `case_compensation.id` as the idempotency key.
- **Seeded rows:** migrations insert 26 notification types and 74 default templates (one per type and channel): 14 types from the F13 migration, 5 Feature 3 booking types from `20261124120000_feature13_booking_notifications`, 3 from the F11 migration and 4 from the F5 migration. The `cs-agent` and `cs-supervisor` roles are in `seed.ts`.
- **Time and money:** business timestamps come from the simulation clock; money is in the base currency.
- **Sequence:** `complaint_case_seq` (max 999999) numbers cases `CS-<year>-NNNNNN`.

## Data dictionary

<a id="table-complaint_case"></a>

### `complaint_case`

Common record for every complaint (case number CS-YYYY-NNNNNN), shared by the three complaint types.

**Important behavior:** What every complaint has, so one queue and one history cover the three types; each type's details are in its own table, as Ajarn asked. case_number is 'CS-', the simulated year, '-' and complaint_case_seq padded to 6 digits, built by the backend. It is shown to the complainant but is never a credential. passenger_id is who complained (feature 7), so no names are copied here. A signed-in customer is reached through the account and a feature 10 case through its report; anyone else leaves an email or a phone. Status: with_supervisor (no owner) -> assigned -> resolved -> closed. A reopened case goes back to with_supervisor and loses its owner and resolution. A duplicate is resolved with duplicate_of_case_id set, and the charts leave it out.

| Column                 | SQL type      | Constraints / linkage                                                                       | Meaning                                                                                  |
| ---------------------- | ------------- | ------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `id`                   | `UUID`        | PK; required; default `gen_random_uuid()`                                                   | Unique identifier for this record.                                                       |
| `case_number`          | `TEXT`        | required; unique; CHECK `case_number ~ '^CS-[0-9]{4}-[0-9]{6}$'`                            | Case number CS-<year>-NNNNNN, shown to the complainant but never a credential.           |
| `type`                 | `TEXT`        | required; Allowed: employee, flight, food                                                   | Complaint type; details are in the matching type table.                                  |
| `passenger_id`         | `UUID`        | FK → `passenger(id)`; required                                                              | Related `passenger` record.                                                              |
| `customer_id`          | `UUID`        | FK → `customer(id)`; nullable                                                               | NULL for a passenger without an account.                                                 |
| `booking_passenger_id` | `UUID`        | cross-FK → `booking_passenger(id)`; nullable                                                | Identifier of the related booking passenger (feature 3b ; the booking that was checked). |
| `contact_email`        | `TEXT`        | nullable                                                                                    | Contact email.                                                                           |
| `contact_phone`        | `TEXT`        | nullable                                                                                    | Contact phone.                                                                           |
| `status`               | `TEXT`        | required; default `'with_supervisor'`; Allowed: with_supervisor, assigned, resolved, closed | Current lifecycle status.                                                                |
| `owner_staff_id`       | `UUID`        | FK → `staff(id)`; nullable                                                                  | Related `staff` record.                                                                  |
| `source`               | `TEXT`        | required; default `'complainant'`; Allowed: complainant, feature_10                         | Who opened the case: the complainant, or Feature 10 from a lost-bag report.              |
| `lost_bag_report_id`   | `UUID`        | cross-FK → `lost_bag_report(id)`; nullable; unique                                          | Identifier of the related lost bag report (feature 10 ; one case per lost report).       |
| `duplicate_of_case_id` | `UUID`        | FK → `complaint_case(id)`; nullable                                                         | Related `complaint_case` record.                                                         |
| `opened_at`            | `TIMESTAMPTZ` | required                                                                                    | Time it was opened (simulation clock).                                                   |
| `resolved_at`          | `TIMESTAMPTZ` | nullable                                                                                    | Time it was resolved (simulation clock).                                                 |
| `closed_at`            | `TIMESTAMPTZ` | nullable                                                                                    | Simulation clock; reopen allowed for 7 days after this.                                  |
| `created_at`           | `TIMESTAMPTZ` | required; default `now()`                                                                   | Actual database creation timestamp.                                                      |
| `updated_at`           | `TIMESTAMPTZ` | required; default `now()`                                                                   | Last modification timestamp (application-maintained).                                    |

**Table-level SQL constraints:** `UNIQUE (id, type)` · `CHECK (customer_id IS NOT NULL OR booking_passenger_id IS NOT NULL)` · `CHECK (customer_id IS NOT NULL OR lost_bag_report_id IS NOT NULL OR contact_email IS NOT NULL OR contact_phone IS NOT NULL)` · `CHECK ((source = 'feature_10') = (lost_bag_report_id IS NOT NULL))` · `CHECK (source = 'complainant' OR type = 'flight')` · `CHECK ((status = 'with_supervisor') = (owner_staff_id IS NULL))` · `CHECK ((status IN ('resolved', 'closed')) = (resolved_at IS NOT NULL))` · `CHECK ((status = 'closed') = (closed_at IS NOT NULL))` · `CHECK (duplicate_of_case_id IS NULL OR (duplicate_of_case_id <> id AND status IN ('resolved', 'closed')))`

**Indexes:** `complaint_case_queue_idx` (index; `(status, opened_at) WHERE status IN ('with_supervisor', 'assigned')`); `complaint_case_chart_idx` (index; `(type, opened_at) WHERE duplicate_of_case_id IS NULL`); `complaint_case_passenger_idx` (index; `(passenger_id)`); `complaint_case_customer_idx` (index; `(customer_id) WHERE customer_id IS NOT NULL`); `complaint_case_booking_passenger_idx` (index; `(booking_passenger_id) WHERE booking_passenger_id IS NOT NULL`); `complaint_case_owner_idx` (index; `(owner_staff_id) WHERE owner_staff_id IS NOT NULL`); `complaint_case_duplicate_idx` (index; `(duplicate_of_case_id) WHERE duplicate_of_case_id IS NOT NULL`).

**Cross-feature linkage (Part 18):** `lost_bag_report_id` → `lost_bag_report(id)`; `booking_passenger_id` → `booking_passenger(id)`.

<a id="table-employee_complaint"></a>

### `employee_complaint`

Details of a complaint about a staff member.

**Important behavior:** Each detail table pins its type in the foreign key, so a case has details in its own type's table only. The backend writes the case and its details in one transaction. The key is (case_id, case_type): case_type is fixed per table, so it is still one row per case, and Prisma's db pull reads a one-to-one relation that needs no hand edit.

| Column            | SQL type | Constraints / linkage                                          | Meaning                                          |
| ----------------- | -------- | -------------------------------------------------------------- | ------------------------------------------------ |
| `case_id`         | `UUID`   | required                                                       | The complaint case these details belong to.      |
| `case_type`       | `TEXT`   | required; default `'employee'`; CHECK `case_type = 'employee'` | Pinned complaint type for this detail table.     |
| `location`        | `TEXT`   | required; Allowed: check_in, gate, onboard, call_centre, other | Location.                                        |
| `staff_name`      | `TEXT`   | nullable                                                       | Staff name (free text from the complainant).     |
| `linked_staff_id` | `UUID`   | FK → `staff(id)`; nullable                                     | Related `staff` record (set by the agent later). |
| `description`     | `TEXT`   | required                                                       | Description.                                     |

**Table-level SQL constraints:** `PRIMARY KEY (case_id, case_type)` · `FOREIGN KEY (case_id, case_type) REFERENCES complaint_case (id, type)`

<a id="table-flight_complaint"></a>

### `flight_complaint`

Details of a complaint about a flight, including lost-bag cases from Feature 10.

**Important behavior:** The complainant types a flight number and date; the backend finds the flight (flight_number + service_date is unique in feature 2) and checks it is on the booking (FLIGHT_NOT_ON_BOOKING). lost_bag is only for feature 10 cases.

| Column      | SQL type | Constraints / linkage                                                      | Meaning                                               |
| ----------- | -------- | -------------------------------------------------------------------------- | ----------------------------------------------------- |
| `case_id`   | `UUID`   | required                                                                   | The complaint case these details belong to.           |
| `case_type` | `TEXT`   | required; default `'flight'`; CHECK `case_type = 'flight'`                 | Pinned complaint type for this detail table.          |
| `flight_id` | `UUID`   | cross-FK → `flight(id)`; required                                          | Identifier of the related flight; owned by feature 2. |
| `issue`     | `TEXT`   | required; Allowed: delay, cancellation, seat, cleanliness, lost_bag, other | Issue.                                                |
| `details`   | `TEXT`   | required                                                                   | Details.                                              |

**Table-level SQL constraints:** `PRIMARY KEY (case_id, case_type)` · `FOREIGN KEY (case_id, case_type) REFERENCES complaint_case (id, type)`

**Indexes:** `flight_complaint_flight_idx` (index; `(flight_id)`).

**Cross-feature linkage (Part 18):** `flight_id` → `flight(id)`.

<a id="table-food_complaint"></a>

### `food_complaint`

Details of a complaint about onboard food or drink.

**Important behavior:** product_id is the meal (or snack or drink) from feature 12, if known: the passenger's meal line on the booking, or the flight's default meal for a passenger who ordered none. Duty-free is not food, and the pinned category keeps it out.

| Column             | SQL type | Constraints / linkage                                           | Meaning                                                   |
| ------------------ | -------- | --------------------------------------------------------------- | --------------------------------------------------------- |
| `case_id`          | `UUID`   | required                                                        | The complaint case these details belong to.               |
| `case_type`        | `TEXT`   | required; default `'food'`; CHECK `case_type = 'food'`          | Pinned complaint type for this detail table.              |
| `flight_id`        | `UUID`   | cross-FK → `flight(id)`; required                               | Identifier of the related flight; owned by feature 2.     |
| `product_id`       | `UUID`   | nullable                                                        | Feature 12 product (meal, snack or drink), if known.      |
| `product_category` | `TEXT`   | nullable; Allowed: meal, snack, beverage                        | Product category, pinned so duty-free items are excluded. |
| `issue`            | `TEXT`   | required; Allowed: wrong_meal, quality, allergy, missing, other | Issue.                                                    |
| `details`          | `TEXT`   | required                                                        | Details.                                                  |

**Table-level SQL constraints:** `PRIMARY KEY (case_id, case_type)` · `FOREIGN KEY (case_id, case_type) REFERENCES complaint_case (id, type)` · `FOREIGN KEY (product_id, product_category) REFERENCES product (id, category)` · `CHECK ((product_id IS NULL) = (product_category IS NULL))`

**Indexes:** `food_complaint_flight_idx` (index; `(flight_id)`); `food_complaint_product_idx` (index; `(product_id) WHERE product_id IS NOT NULL`).

**Cross-feature linkage (Part 18):** `flight_id` → `flight(id)`.

<a id="table-case_event"></a>

### `case_event`

Append-only case history, with public and internal entries.

**Important behavior:** Case history (the record Ajarn asked for). Append-only through the shared forbid_mutation() trigger. The complainant sees the events that are not internal; staff notes are always internal.

| Column           | SQL type      | Constraints / linkage                                                                                                                                                 | Meaning                                            |
| ---------------- | ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| `id`             | `UUID`        | PK; required; default `gen_random_uuid()`                                                                                                                             | Unique identifier for this record.                 |
| `case_id`        | `UUID`        | FK → `complaint_case(id)`; required                                                                                                                                   | Related `complaint_case` record.                   |
| `event_type`     | `TEXT`        | required; Allowed: created, routed_to_supervisor, assigned, status_changed, note_added, marked_duplicate, compensation_decided, compensation_result, closed, reopened | Kind of history entry.                             |
| `actor_type`     | `TEXT`        | required; Allowed: staff, complainant, system                                                                                                                         | Who made the change: staff, complainant or system. |
| `actor_staff_id` | `UUID`        | FK → `staff(id)`; nullable                                                                                                                                            | Related `staff` record.                            |
| `from_value`     | `TEXT`        | nullable                                                                                                                                                              | Value before the change.                           |
| `to_value`       | `TEXT`        | nullable                                                                                                                                                              | Value after the change.                            |
| `note`           | `TEXT`        | nullable                                                                                                                                                              | Note.                                              |
| `is_internal`    | `BOOLEAN`     | required; default `false`                                                                                                                                             | Whether the entry is hidden from the complainant.  |
| `occurred_at`    | `TIMESTAMPTZ` | required                                                                                                                                                              | Time it was occurred (simulation clock).           |
| `created_at`     | `TIMESTAMPTZ` | required; default `now()`                                                                                                                                             | Actual database creation timestamp.                |

**Table-level SQL constraints:** `CHECK ((actor_type = 'staff') = (actor_staff_id IS NOT NULL))` · `CHECK (event_type <> 'note_added' OR (note IS NOT NULL AND actor_type = 'staff' AND is_internal))`

**Indexes:** `case_event_case_idx` (index; `(case_id, occurred_at)`).

**Triggers:** `case_event_append_only` (BEFORE UPDATE OR DELETE ON case_event); `case_event_no_truncate` (BEFORE TRUNCATE ON case_event).

<a id="table-case_compensation"></a>

### `case_compensation`

Compensation decision on a case, paid only through Feature 5B.

**Important behavior:** Compensation is paid only through feature 5B. A case has one live decision (pending or paid); a decision feature 5B rejected stays as history, and staff may decide again. The request to feature 5B uses this row's id as the idempotency key, so a retry of the same decision is never paid twice, while a new decision is a new request.

| Column                | SQL type         | Constraints / linkage                                         | Meaning                                               |
| --------------------- | ---------------- | ------------------------------------------------------------- | ----------------------------------------------------- |
| `id`                  | `UUID`           | PK; required; default `gen_random_uuid()`                     | Unique identifier for this record.                    |
| `case_id`             | `UUID`           | FK → `complaint_case(id)`; required                           | Related `complaint_case` record.                      |
| `decided_by_staff_id` | `UUID`           | FK → `staff(id)`; required                                    | Related `staff` record.                               |
| `type`                | `TEXT`           | required; Allowed: voucher, refund                            | Kind of compensation decided.                         |
| `amount`              | `NUMERIC(12, 2)` | required; CHECK `amount > 0`                                  | Amount (base currency).                               |
| `reason`              | `TEXT`           | required                                                      | Human-readable cause or explanation.                  |
| `status`              | `TEXT`           | required; default `'pending'`; Allowed: pending, paid, failed | Current lifecycle status.                             |
| `payout_ref`          | `TEXT`           | nullable                                                      | Payout ref (from feature 5B).                         |
| `failure_reason`      | `TEXT`           | nullable                                                      | Failure reason (from feature 5B).                     |
| `decided_at`          | `TIMESTAMPTZ`    | required                                                      | Time it was decided (simulation clock).               |
| `result_at`           | `TIMESTAMPTZ`    | nullable                                                      | Simulation clock; when feature 5B answered.           |
| `created_at`          | `TIMESTAMPTZ`    | required; default `now()`                                     | Actual database creation timestamp.                   |
| `updated_at`          | `TIMESTAMPTZ`    | required; default `now()`                                     | Last modification timestamp (application-maintained). |

**Table-level SQL constraints:** `CHECK (status <> 'paid' OR payout_ref IS NOT NULL)` · `CHECK ((status = 'failed') = (failure_reason IS NOT NULL))` · `CHECK ((status = 'pending') = (result_at IS NULL))`

**Indexes:** `case_compensation_live_uq` (unique; `(case_id) WHERE status <> 'failed'`).

<a id="table-notification_type"></a>

### `notification_type`

Catalogue of message kinds shared by templates, preferences and the delivery log.

**Important behavior:** Every kind of message, so templates, preferences and the delivery log share one list. is_mandatory types always go out on at least one channel (email when the customer turned every channel off). security_alert and security_alert_withdrawn go by email to the authority address in the backend's config (mocked), never to a customer: feature 7 sends the first when its security staff confirm a watchlist match, and the second when a later review corrects that decision. The delivery log and the preferences page leave both out.

| Column           | SQL type  | Constraints / linkage     | Meaning                                                      |
| ---------------- | --------- | ------------------------- | ------------------------------------------------------------ |
| `code`           | `TEXT`    | PK; required              | Stable code for the message kind.                            |
| `source_feature` | `TEXT`    | required                  | Source feature ('2', '6', '7', '10', '13').                  |
| `name`           | `TEXT`    | required                  | Name.                                                        |
| `is_mandatory`   | `BOOLEAN` | required; default `false` | Whether the message always goes out on at least one channel. |

**Inserted rows:** see [Seed data](./seed-data.md).

<a id="table-notification_template"></a>

### `notification_template`

Editable message wording per notification type and channel.

**Important behavior:** An email has a subject and an SMS does not; a push may have a title. The rows below are the defaults, so every message can go out after `migrate deploy`; the supervisor edits the wording through the template routes. The backend fills these placeholders: {{passenger_name}}, {{flight_number}}, {{service_date}}, {{new_departure}}, {{diverted_to}}, {{seat}}, {{gate}}, {{boarding_time}}, {{case_number}}, {{status}}, {{delivery_status}} and {{reference}} (feature 7's reference for a security alert).

| Column             | SQL type      | Constraints / linkage                     | Meaning                                               |
| ------------------ | ------------- | ----------------------------------------- | ----------------------------------------------------- |
| `id`               | `UUID`        | PK; required; default `gen_random_uuid()` | Unique identifier for this record.                    |
| `type_code`        | `TEXT`        | FK → `notification_type(code)`; required  | Type code.                                            |
| `channel`          | `TEXT`        | required; Allowed: email, sms, push       | Channel.                                              |
| `subject_template` | `TEXT`        | nullable                                  | Email subject or push title template; NULL for SMS.   |
| `body_template`    | `TEXT`        | required                                  | Body template (placeholders like {{flight_number}}).  |
| `is_active`        | `BOOLEAN`     | required; default `true`                  | Whether this template is the one in use.              |
| `created_at`       | `TIMESTAMPTZ` | required; default `now()`                 | Actual database creation timestamp.                   |
| `updated_at`       | `TIMESTAMPTZ` | required; default `now()`                 | Last modification timestamp (application-maintained). |
| `updated_by`       | `UUID`        | FK → `staff(id)`; nullable                | Staff member who last changed this record.            |

**Table-level SQL constraints:** `UNIQUE (type_code, channel)` · `CHECK (channel <> 'email' OR subject_template IS NOT NULL)` · `CHECK (channel <> 'sms' OR subject_template IS NULL)`

**Inserted rows:** see [Seed data](./seed-data.md).

<a id="table-notification_preference"></a>

### `notification_preference`

A customer's channel choice per notification type.

**Important behavior:** No row = email on, SMS and push off.

| Column        | SQL type      | Constraints / linkage                    | Meaning                                                  |
| ------------- | ------------- | ---------------------------------------- | -------------------------------------------------------- |
| `customer_id` | `UUID`        | FK → `customer(id)`; required            | Related `customer` record.                               |
| `type_code`   | `TEXT`        | FK → `notification_type(code)`; required | Type code.                                               |
| `channel`     | `TEXT`        | required; Allowed: email, sms, push      | Channel.                                                 |
| `is_enabled`  | `BOOLEAN`     | required                                 | Whether the customer receives this type on this channel. |
| `updated_at`  | `TIMESTAMPTZ` | required; default `now()`                | Last modification timestamp (application-maintained).    |

**Table-level SQL constraints:** `PRIMARY KEY (customer_id, type_code, channel)`

<a id="table-inbound_event"></a>

### `inbound_event`

Idempotent inbox of events from other features that trigger messages.

**Important behavior:** Events from other features, and feature 13's own case events (source '13'), so every message comes from an event. source_event_id is the sender's id (feature 2's flight_event.id, feature 13's case_event.id); the unique key makes a repeated event a no-op.

| Column            | SQL type      | Constraints / linkage                          | Meaning                                                           |
| ----------------- | ------------- | ---------------------------------------------- | ----------------------------------------------------------------- |
| `id`              | `UUID`        | PK; required; default `gen_random_uuid()`      | Unique identifier for this record.                                |
| `source`          | `TEXT`        | required; CHECK `source ~ '^[0-9]{1,2}[ab]?$'` | Source ('2', '3b', '6', '7', '10', '13').                         |
| `source_event_id` | `TEXT`        | required                                       | Sender's own event id; unique per source, so a repeat is a no-op. |
| `event_type`      | `TEXT`        | required                                       | Event type.                                                       |
| `payload`         | `JSONB`       | required                                       | Event data used to render messages.                               |
| `received_at`     | `TIMESTAMPTZ` | required                                       | Time it was received (simulation clock).                          |
| `processed_at`    | `TIMESTAMPTZ` | nullable                                       | Time it was processed (simulation clock).                         |

**Table-level SQL constraints:** `UNIQUE (source, source_event_id)`

**Indexes:** `inbound_event_pending_idx` (index; `(received_at) WHERE processed_at IS NULL`).

<a id="table-notification"></a>

### `notification`

Delivery log: one row per message, recipient and channel.

**Important behavior:** One row per message: one per event, recipient and channel. body is NULL only when the message failed before it could be rendered (no active template). After insert only status, attempts, sent_at and error change, plus subject and body while they are still NULL (a retry after the template is fixed); rows are never deleted.

| Column             | SQL type      | Constraints / linkage                                       | Meaning                                                                                  |
| ------------------ | ------------- | ----------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `id`               | `UUID`        | PK; required; default `gen_random_uuid()`                   | Unique identifier for this record.                                                       |
| `inbound_event_id` | `UUID`        | FK → `inbound_event(id)`; required                          | Related `inbound_event` record.                                                          |
| `type_code`        | `TEXT`        | FK → `notification_type(code)`; required                    | Type code.                                                                               |
| `channel`          | `TEXT`        | required; Allowed: email, sms, push                         | Channel.                                                                                 |
| `recipient`        | `TEXT`        | required                                                    | Email, phone, or the customer id for push; the authority's email for the security types. |
| `customer_id`      | `UUID`        | FK → `customer(id)`; nullable                               | Related `customer` record.                                                               |
| `case_id`          | `UUID`        | FK → `complaint_case(id)`; nullable                         | Related `complaint_case` record.                                                         |
| `subject`          | `TEXT`        | nullable                                                    | Subject.                                                                                 |
| `body`             | `TEXT`        | nullable                                                    | Body (rendered text, as sent).                                                           |
| `status`           | `TEXT`        | required; default `'queued'`; Allowed: queued, sent, failed | Current lifecycle status.                                                                |
| `attempts`         | `INTEGER`     | required; default `0`; CHECK `attempts >= 0`                | Number of send attempts.                                                                 |
| `error`            | `TEXT`        | nullable                                                    | Last delivery error, if any.                                                             |
| `queued_at`        | `TIMESTAMPTZ` | required                                                    | Time it was queued (simulation clock).                                                   |
| `sent_at`          | `TIMESTAMPTZ` | nullable                                                    | Time it was sent (simulation clock).                                                     |
| `created_at`       | `TIMESTAMPTZ` | required; default `now()`                                   | Actual database creation timestamp.                                                      |

**Table-level SQL constraints:** `UNIQUE (inbound_event_id, recipient, channel)` · `CHECK ((status = 'sent') = (sent_at IS NOT NULL))` · `CHECK (status <> 'failed' OR error IS NOT NULL)` · `CHECK (status = 'failed' OR body IS NOT NULL)` · `CHECK (channel <> 'push' OR customer_id IS NOT NULL)`

**Indexes:** `notification_customer_idx` (index; `(customer_id, queued_at DESC) WHERE customer_id IS NOT NULL`); `notification_case_idx` (index; `(case_id) WHERE case_id IS NOT NULL`); `notification_queued_idx` (index; `(queued_at) WHERE status = 'queued'`).

**Triggers:** `notification_content_fixed` (BEFORE UPDATE ON notification); `notification_no_delete` (BEFORE DELETE ON notification); `notification_no_truncate` (BEFORE TRUNCATE ON notification).

---

[← Database documentation home](../docs.md) · [Seed data](./seed-data.md) · [Relationships & migrations](./relationships-and-migrations.md) · [Decisions & maintenance](./decisions-and-maintenance.md)
