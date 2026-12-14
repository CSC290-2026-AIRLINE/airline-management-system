# F11 — Loyalty programme

> **Status: COMMITTED SCHEMA.** See the [current schema snapshot](../docs.md#current-schema-snapshot) for the verified source commit and schema totals. Committed definitions do not prove deployment or completed application behavior.

**Tables (9):** [`loyalty_setting`](#table-loyalty_setting) · [`loyalty_tier_rule`](#table-loyalty_tier_rule) · [`loyalty_earn_rule`](#table-loyalty_earn_rule) · [`loyalty_member`](#table-loyalty_member) · [`loyalty_award_release`](#table-loyalty_award_release) · [`loyalty_transaction`](#table-loyalty_transaction) · [`loyalty_tier_benefit`](#table-loyalty_tier_benefit) · [`loyalty_benefit_use`](#table-loyalty_benefit_use) · [`loyalty_insurance_policy`](#table-loyalty_insurance_policy)

**Source:** `schema.sql` Part 13; migration `20261106120400_feature11_loyalty`. Owner doc: [docs/f11-g9.md](../../../../../../docs/f11-g9.md).

Feature 11 holds members, tiers and their benefits, earn rules, award-seat releases, the miles ledger, benefit uses and basic travel insurance. Earn, redeem and benefit rows point at Feature 3's `booking_coupon`; insurance policies point at `booking`; award seats are counted in Feature 3's `seat_inventory`. The migration also adds three message types and templates to Feature 13's notification tables.

- **Balance kept in SQL:** the `loyalty_transaction_apply` trigger updates `loyalty_member.miles_balance`, writes `balance_after` and numbers the member's rows; `loyalty_member_balance_guard` stops direct balance edits, and a CHECK rejects a negative balance.
- **Append-only:** `loyalty_transaction` and `loyalty_benefit_use` cannot be updated or deleted; mistakes are fixed with a new ledger row.
- **Backend rules:** tier evaluation, expiry allocation, the return-to-cash job, sales windows, and who may earn or use a benefit.
- **Time and money:** business timestamps come from the simulation clock; money is NUMERIC in the base currency. Rows are never deleted.
- **Sequences:** `loyalty_member_number_seq` and `loyalty_policy_number_seq` (both start 10000001) number members and insurance policies.

## Data dictionary

<a id="table-loyalty_setting"></a>

### `loyalty_setting`

Feature 11 configuration keys, including the award cut-off shared with Feature 3b.

**Important behavior:** Closed list of keys, like crew_setting and check_in_setting. Values are validated by the backend and read at job time. award_cutoff_hours is also read by feature 3b, which stops miles bookings at the same moment.

| Column       | SQL type      | Constraints / linkage                                                                   | Meaning                                               |
| ------------ | ------------- | --------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| `key`        | `TEXT`        | PK; required; Allowed: miles_retention_months, expiry_reminder_days, award_cutoff_hours | Configuration key.                                    |
| `value`      | `TEXT`        | required                                                                                | Setting value, stored as text.                        |
| `updated_at` | `TIMESTAMPTZ` | required; default `now()`                                                               | Last modification timestamp (application-maintained). |
| `updated_by` | `UUID`        | FK → `staff(id)`; nullable                                                              | Staff member who last changed this record.            |

**Inserted rows:** see [Seed data](./seed-data.md).

<a id="table-loyalty_tier_rule"></a>

### `loyalty_tier_rule`

Qualification thresholds per tier.

**Important behavior:** One row per tier, keyed by the code that features 6 and 12 name. The rows come with the migration; staff edit the numbers only. A member qualifies on miles OR flights in the rolling 12 months, so a threshold of 0 would give the tier to everyone. What a tier gets is in loyalty_tier_benefit.

| Column                | SQL type      | Constraints / linkage                            | Meaning                                               |
| --------------------- | ------------- | ------------------------------------------------ | ----------------------------------------------------- |
| `code`                | `TEXT`        | PK; required                                     | Tier code named by Features 6 and 12.                 |
| `name`                | `TEXT`        | required                                         | Name.                                                 |
| `rank`                | `SMALLINT`    | required; unique; CHECK `rank > 0`               | Rank (higher = better tier).                          |
| `min_miles`           | `INTEGER`     | required; CHECK `min_miles > 0`                  | Miles in the rolling 12 months needed to qualify.     |
| `min_flights`         | `INTEGER`     | required; CHECK `min_flights > 0`                | Flights in the rolling 12 months needed to qualify.   |
| `valid_months`        | `SMALLINT`    | required; default `12`; CHECK `valid_months > 0` | Months the tier lasts once qualified.                 |
| `updated_by_staff_id` | `UUID`        | FK → `staff(id)`; nullable                       | Related `staff` record.                               |
| `created_at`          | `TIMESTAMPTZ` | required; default `now()`                        | Actual database creation timestamp.                   |
| `updated_at`          | `TIMESTAMPTZ` | required; default `now()`                        | Last modification timestamp (application-maintained). |

**Inserted rows:** see [Seed data](./seed-data.md).

<a id="table-loyalty_earn_rule"></a>

### `loyalty_earn_rule`

Miles multiplier per Feature 4 fare class.

**Important behavior:** Miles multiplier per feature 4 fare class: miles = round(distance_km * multiplier). A class with no row, or with multiplier 0, earns nothing. Award seats have no fare class, so they never earn. No rows here: the key is a fare class id, which exists only once fare classes are created, so seed.ts adds placeholder rules for dev and CI.

| Column                | SQL type        | Constraints / linkage                     | Meaning                                                   |
| --------------------- | --------------- | ----------------------------------------- | --------------------------------------------------------- |
| `fare_class_id`       | `UUID`          | PK; cross-FK → `fare_class(id)`; required | Identifier of the related fare class; owned by feature 4. |
| `multiplier`          | `NUMERIC(4, 2)` | required; CHECK `multiplier >= 0`         | Miles per kilometre flown for this fare class.            |
| `updated_by_staff_id` | `UUID`          | FK → `staff(id)`; nullable                | Related `staff` record.                                   |
| `created_at`          | `TIMESTAMPTZ`   | required; default `now()`                 | Actual database creation timestamp.                       |
| `updated_at`          | `TIMESTAMPTZ`   | required; default `now()`                 | Last modification timestamp (application-maintained).     |

**Cross-feature linkage (Part 18):** `fare_class_id` → `fare_class(id)`.

<a id="table-loyalty_member"></a>

### `loyalty_member`

One loyalty member per customer, with miles balance and current tier.

**Important behavior:** One member per customer. miles_balance is written only by the ledger trigger below, so it always equals the sum of the member's ledger rows; the CHECK makes a spend that would go below 0 fail. The tier columns are all set or all NULL (NULL = no tier); an expired tier counts as no tier even before the tier job clears it. UNIQUE (id, customer_id) lets an insurance policy prove its member is the booking's customer.

| Column              | SQL type      | Constraints / linkage                             | Meaning                                               |
| ------------------- | ------------- | ------------------------------------------------- | ----------------------------------------------------- |
| `id`                | `UUID`        | PK; required; default `gen_random_uuid()`         | Unique identifier for this record.                    |
| `customer_id`       | `UUID`        | FK → `customer(id)`; required; unique             | Related `customer` record.                            |
| `member_number`     | `TEXT`        | required; default `('FL'`; unique                 | Member number from loyalty_member_number_seq.         |
| `miles_balance`     | `INTEGER`     | required; default `0`; CHECK `miles_balance >= 0` | Current balance; written only by the ledger trigger.  |
| `tier_code`         | `TEXT`        | FK → `loyalty_tier_rule(code)`; nullable          | Current tier; NULL = no tier.                         |
| `tier_qualified_at` | `TIMESTAMPTZ` | nullable                                          | Time it was tier qualified.                           |
| `tier_expires_at`   | `TIMESTAMPTZ` | nullable                                          | Time the tier expires.                                |
| `joined_at`         | `TIMESTAMPTZ` | required                                          | Time it was joined.                                   |
| `created_at`        | `TIMESTAMPTZ` | required; default `now()`                         | Actual database creation timestamp.                   |
| `updated_at`        | `TIMESTAMPTZ` | required; default `now()`                         | Last modification timestamp (application-maintained). |

**Table-level SQL constraints:** `UNIQUE (id, customer_id)` · `CHECK (num_nonnulls(tier_code, tier_qualified_at, tier_expires_at) IN (0, 3))` · `CHECK (tier_expires_at > tier_qualified_at)`

**Indexes:** `loyalty_member_tier_expiry_idx` (index; `(tier_expires_at) WHERE tier_code IS NOT NULL`).

**Triggers:** `loyalty_member_balance_guard` (BEFORE INSERT OR UPDATE ON loyalty_member).

<a id="table-loyalty_award_release"></a>

### `loyalty_award_release`

Miles price of award seats released on one flight and cabin.

**Important behavior:** The miles price of award seats on one flight and cabin. The seats themselves are feature 3's: seat_inventory's award_limit is how many are set aside for miles, and award_held_count and award_sold_count how many are taken, so the last seat, cash or miles, is settled by that one row lock. Releasing seats writes this row and raises award_limit in one transaction; returning them to cash lowers award_limit only.

| Column                 | SQL type      | Constraints / linkage            | Meaning                                               |
| ---------------------- | ------------- | -------------------------------- | ----------------------------------------------------- |
| `flight_id`            | `UUID`        | required                         | Identifier of the related flight.                     |
| `cabin`                | `TEXT`        | required                         | Cabin.                                                |
| `miles_cost`           | `INTEGER`     | required; CHECK `miles_cost > 0` | Miles cost (per seat).                                |
| `released_by_staff_id` | `UUID`        | FK → `staff(id)`; required       | Related `staff` record.                               |
| `created_at`           | `TIMESTAMPTZ` | required; default `now()`        | Actual database creation timestamp.                   |
| `updated_at`           | `TIMESTAMPTZ` | required; default `now()`        | Last modification timestamp (application-maintained). |

**Table-level SQL constraints:** `PRIMARY KEY (flight_id, cabin)`

**Cross-feature linkage (Part 18):** `(flight_id, cabin)` → `seat_inventory(flight_id,cabin)`.

<a id="table-loyalty_transaction"></a>

### `loyalty_transaction`

Append-only miles ledger that maintains each member's balance.

**Important behavior:** Append-only miles ledger. Sign follows type:

- `earn` (+): one per boarded, paying passenger on a flight (booking_coupon_id), credited to the member who booked. distance_km, fare_class_id and multiplier are copied, so a rule change never rewrites it.
- `redeem` (-): one per award coupon (booking_coupon_id), the award release's miles_cost when it was held.
- `redeem_reversal` (+): gives back one redeem row (reversed_transaction_id) when feature 3b expires or cancels the coupon.
- `expire` (-): takes what is left of one earn or positive adjust row (expired_transaction_id) past expires_at.
- `adjust` (+/-): staff, with a reason and a feature 15 audit entry.

expires_at is set on every credit that can expire (earn and positive adjust). The trigger below keeps the member's miles_balance, writes balance_after (the Statement's "balance after" column) and numbers the member's rows in that order (seq). A row is expired or reversed at most once, and only by a row of the same member.

| Column                    | SQL type        | Constraints / linkage                                            | Meaning                                                        |
| ------------------------- | --------------- | ---------------------------------------------------------------- | -------------------------------------------------------------- |
| `id`                      | `UUID`          | PK; required; default `gen_random_uuid()`                        | Unique identifier for this record.                             |
| `seq`                     | `BIGINT`        | required; generated identity; unique                             | Per-member row order, set by the ledger trigger.               |
| `member_id`               | `UUID`          | FK → `loyalty_member(id)`; required                              | Related `loyalty_member` record.                               |
| `type`                    | `TEXT`          | required; Allowed: earn, redeem, redeem_reversal, expire, adjust | earn, redeem, redeem_reversal, expire or adjust.               |
| `miles`                   | `INTEGER`       | required; CHECK `miles <> 0`                                     | Signed miles amount for this row.                              |
| `balance_after`           | `INTEGER`       | required; default `0`                                            | Balance after (set by the trigger).                            |
| `booking_coupon_id`       | `UUID`          | cross-FK → `booking_coupon(id)`; nullable                        | Identifier of the related booking coupon; owned by feature 3b. |
| `distance_km`             | `INTEGER`       | nullable; CHECK `distance_km > 0`                                | Distance in kilometres.                                        |
| `fare_class_id`           | `UUID`          | cross-FK → `fare_class(id)`; nullable                            | Identifier of the related fare class; owned by feature 4.      |
| `multiplier`              | `NUMERIC(4, 2)` | nullable                                                         | Multiplier.                                                    |
| `expires_at`              | `TIMESTAMPTZ`   | nullable                                                         | Expiry of an earn or positive adjust credit.                   |
| `expired_transaction_id`  | `UUID`          | nullable                                                         | Credit row that this expire row takes from.                    |
| `reversed_transaction_id` | `UUID`          | nullable                                                         | Redeem row that this reversal gives back.                      |
| `reason`                  | `TEXT`          | nullable; CHECK `btrim(reason) <> ''`                            | Human-readable cause or explanation.                           |
| `audit_log_id`            | `UUID`          | cross-FK → `audit_log(id)`; nullable                             | Identifier of the related audit log; owned by feature 15.      |
| `created_by_staff_id`     | `UUID`          | FK → `staff(id)`; nullable                                       | Related `staff` record.                                        |
| `occurred_at`             | `TIMESTAMPTZ`   | required                                                         | Time it was occurred.                                          |
| `created_at`              | `TIMESTAMPTZ`   | required; default `now()`                                        | Actual database creation timestamp.                            |

**Table-level SQL constraints:** `UNIQUE (id, member_id)` · `UNIQUE (expired_transaction_id, member_id)` · `UNIQUE (reversed_transaction_id, member_id)` · `FOREIGN KEY (expired_transaction_id, member_id) REFERENCES loyalty_transaction (id, member_id)` · `FOREIGN KEY (reversed_transaction_id, member_id) REFERENCES loyalty_transaction (id, member_id)` · `CHECK ((type IN ('earn', 'redeem_reversal') AND miles > 0) OR (type IN ('redeem', 'expire') AND miles < 0) OR type = 'adjust')` · `CHECK ((type IN ('earn', 'redeem')) = (booking_coupon_id IS NOT NULL))` · `CHECK (num_nonnulls(distance_km, fare_class_id, multiplier) = CASE WHEN type = 'earn' THEN 3 ELSE 0 END)` · `CHECK (type <> 'earn' OR miles = round(distance_km * multiplier))` · `CHECK ((expires_at IS NOT NULL) = (type = 'earn' OR (type = 'adjust' AND miles > 0)))` · `CHECK ((type = 'expire') = (expired_transaction_id IS NOT NULL))` · `CHECK ((type = 'redeem_reversal') = (reversed_transaction_id IS NOT NULL))` · `CHECK (num_nonnulls(reason, audit_log_id, created_by_staff_id) = CASE WHEN type = 'adjust' THEN 3 ELSE 0 END)`

**Indexes:** `loyalty_transaction_coupon_uq` (unique; `(booking_coupon_id, type) WHERE booking_coupon_id IS NOT NULL`); `loyalty_transaction_member_idx` (index; `(member_id, seq DESC)`); `loyalty_transaction_expiry_idx` (index; `(expires_at) WHERE expires_at IS NOT NULL`).

**Cross-feature linkage (Part 18):** `booking_coupon_id` → `booking_coupon(id)`; `fare_class_id` → `fare_class(id)`; `audit_log_id` → `audit_log(id)`.

**Triggers:** `loyalty_transaction_apply` (BEFORE INSERT ON loyalty_transaction); `loyalty_transaction_append_only` (BEFORE UPDATE OR DELETE ON loyalty_transaction); `loyalty_transaction_no_truncate` (BEFORE TRUNCATE ON loyalty_transaction).

<a id="table-loyalty_tier_benefit"></a>

### `loyalty_tier_benefit`

Benefits granted by each tier.

**Important behavior:** What each tier gets, one row per tier, read when a benefit is used and returned by tierForPassenger. The rows come with the migration; staff edit them through feature 15. lounge_guests is NULL when the tier has no lounge access and 0 for the member only. extra_baggage_kg is added by feature 6 to feature 4's free_allowance_kg. insurance_price is the member price of the basic policy: NULL when not offered, 0 when included. Feature 12's onboard benefit is decided from the tier code, so it has no column here.

| Column                | SQL type         | Constraints / linkage                                | Meaning                                                            |
| --------------------- | ---------------- | ---------------------------------------------------- | ------------------------------------------------------------------ |
| `tier_code`           | `TEXT`           | PK; FK → `loyalty_tier_rule(code)`; required         | Tier code.                                                         |
| `lounge_guests`       | `SMALLINT`       | nullable; CHECK `lounge_guests >= 0`                 | Lounge guests allowed; NULL = no lounge, 0 = member only.          |
| `extra_baggage_kg`    | `NUMERIC(5, 1)`  | required; default `0`; CHECK `extra_baggage_kg >= 0` | Extra checked baggage added to the Feature 4 allowance.            |
| `priority_checkin`    | `BOOLEAN`        | required; default `false`                            | Priority checkin.                                                  |
| `priority_boarding`   | `BOOLEAN`        | required; default `false`                            | Priority boarding.                                                 |
| `upgrade_eligible`    | `BOOLEAN`        | required; default `false`                            | Upgrade eligible.                                                  |
| `insurance_price`     | `NUMERIC(12, 2)` | nullable; CHECK `insurance_price >= 0`               | Member price of basic insurance; NULL = not offered, 0 = included. |
| `updated_by_staff_id` | `UUID`           | FK → `staff(id)`; nullable                           | Related `staff` record.                                            |
| `created_at`          | `TIMESTAMPTZ`    | required; default `now()`                            | Actual database creation timestamp.                                |
| `updated_at`          | `TIMESTAMPTZ`    | required; default `now()`                            | Last modification timestamp (application-maintained).              |

**Inserted rows:** see [Seed data](./seed-data.md).

<a id="table-loyalty_benefit_use"></a>

### `loyalty_benefit_use`

Append-only record of each lounge visit or upgrade used.

**Important behavior:** Each use of a benefit, never updated or deleted:

- `lounge_visit`: one per member per flight, admitted by a lounge desk agent (staff_id), guests up to lounge_guests
- `upgrade`: one per coupon, by the upgrade job, free: from the coupon's cabin to a higher one (the backend takes the next cabin the flight has)

The member is the one whose own passenger (customer.passenger_id) is the coupon's, and an upgrade is only for a confirmed, cash-paid coupon of a passenger who takes a seat (backend). The composite foreign key to feature 3's booking_coupon proves the coupon is on that flight.

| Column              | SQL type      | Constraints / linkage                      | Meaning                                                        |
| ------------------- | ------------- | ------------------------------------------ | -------------------------------------------------------------- |
| `id`                | `UUID`        | PK; required; default `gen_random_uuid()`  | Unique identifier for this record.                             |
| `member_id`         | `UUID`        | FK → `loyalty_member(id)`; required        | Related `loyalty_member` record.                               |
| `benefit_type`      | `TEXT`        | required; Allowed: lounge_visit, upgrade   | lounge_visit or upgrade.                                       |
| `booking_coupon_id` | `UUID`        | required                                   | Identifier of the related booking coupon; owned by feature 3b. |
| `flight_id`         | `UUID`        | required                                   | Identifier of the related flight (the coupon's flight).        |
| `from_cabin`        | `TEXT`        | nullable                                   | From cabin.                                                    |
| `to_cabin`          | `TEXT`        | nullable                                   | To cabin.                                                      |
| `guests`            | `SMALLINT`    | required; default `0`; CHECK `guests >= 0` | Guests.                                                        |
| `staff_id`          | `UUID`        | FK → `staff(id)`; nullable                 | Related `staff` record (the lounge desk agent).                |
| `used_at`           | `TIMESTAMPTZ` | required                                   | Time it was used.                                              |
| `created_at`        | `TIMESTAMPTZ` | required; default `now()`                  | Actual database creation timestamp.                            |

**Table-level SQL constraints:** `CHECK (num_nonnulls(from_cabin, to_cabin) = CASE WHEN benefit_type = 'upgrade' THEN 2 ELSE 0 END)` · `CHECK ((from_cabin, to_cabin) IN ( ('economy', 'premium_economy'), ('economy', 'business'), ('economy', 'first'), ('premium_economy', 'business'), ('premium_economy', 'first'), ('business', 'first')))` · `CHECK ((benefit_type = 'lounge_visit') = (staff_id IS NOT NULL))` · `CHECK (benefit_type = 'lounge_visit' OR guests = 0)`

**Indexes:** `loyalty_benefit_lounge_once_uq` (unique; `(member_id, flight_id) WHERE benefit_type = 'lounge_visit'`); `loyalty_benefit_upgrade_once_uq` (unique; `(booking_coupon_id, benefit_type) WHERE benefit_type = 'upgrade'`); `loyalty_benefit_use_member_idx` (index; `(member_id, used_at DESC)`).

**Cross-feature linkage (Part 18):** `(booking_coupon_id, flight_id)` → `booking_coupon(id,flight_id)`.

**Triggers:** `loyalty_benefit_use_append_only` (BEFORE UPDATE OR DELETE ON loyalty_benefit_use).

<a id="table-loyalty_insurance_policy"></a>

### `loyalty_insurance_policy`

Basic travel insurance policy recorded on a booking.

**Important behavior:** A basic travel insurance policy on a booking, covering every passenger on it. A record only; no real insurer is called. Written active when feature 3b confirms a booking whose booker's tier includes it (price 0) or whose payment has an 'insurance' line (feature 5a), whose amount is the price. Cancelled with the booking; feature 5b refunds a paid price. The member is the booking's customer: customer_id is held to both by composite foreign keys.

| Column          | SQL type         | Constraints / linkage                                                       | Meaning                                                          |
| --------------- | ---------------- | --------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| `id`            | `UUID`           | PK; required; default `gen_random_uuid()`                                   | Unique identifier for this record.                               |
| `member_id`     | `UUID`           | required                                                                    | Identifier of the related member.                                |
| `customer_id`   | `UUID`           | required                                                                    | Identifier of the related customer.                              |
| `booking_id`    | `UUID`           | required                                                                    | Identifier of the related booking; owned by feature 3b.          |
| `policy_number` | `TEXT`           | required; default `('FLI'`; unique; CHECK `policy_number ~ '^FLI[0-9]{8}$'` | FLI followed by 8 digits from loyalty_policy_number_seq.         |
| `cover_type`    | `TEXT`           | required; default `'basic'`; CHECK `cover_type = 'basic'`                   | Cover level; only 'basic' this iteration.                        |
| `price`         | `NUMERIC(12, 2)` | required; CHECK `price >= 0`                                                | Price.                                                           |
| `currency`      | `TEXT`           | required                                                                    | Currency of the amounts on this row (base currency when issued). |
| `status`        | `TEXT`           | required; default `'active'`; Allowed: active, cancelled                    | Current lifecycle status.                                        |
| `issued_at`     | `TIMESTAMPTZ`    | required                                                                    | Time it was issued.                                              |
| `cancelled_at`  | `TIMESTAMPTZ`    | nullable                                                                    | Time it was cancelled.                                           |
| `created_at`    | `TIMESTAMPTZ`    | required; default `now()`                                                   | Actual database creation timestamp.                              |
| `updated_at`    | `TIMESTAMPTZ`    | required; default `now()`                                                   | Last modification timestamp (application-maintained).            |

**Table-level SQL constraints:** `FOREIGN KEY (member_id, customer_id) REFERENCES loyalty_member (id, customer_id)` · `CHECK ((status = 'cancelled') = (cancelled_at IS NOT NULL))` · `CHECK (cancelled_at >= issued_at)`

**Indexes:** `loyalty_insurance_active_uq` (unique; `(booking_id, status) WHERE status = 'active'`); `loyalty_insurance_member_idx` (index; `(member_id, issued_at DESC)`).

**Cross-feature linkage (Part 18):** `(booking_id, customer_id)` → `booking(id,customer_id)`.

---

[← Database documentation home](../docs.md) · [Seed data](./seed-data.md) · [Relationships & migrations](./relationships-and-migrations.md) · [Decisions & maintenance](./decisions-and-maintenance.md)
