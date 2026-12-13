# F5 — Checkout, payments, refunds, finance journal and crew pay

> **Status: COMMITTED SCHEMA.** See the [current schema snapshot](../docs.md#current-schema-snapshot) for the verified source commit and schema totals. Committed definitions do not prove deployment or completed application behavior.

**Tables (15):** [`payment_setting`](#table-payment_setting) · [`compensation_voucher`](#table-compensation_voucher) · [`payment`](#table-payment) · [`payment_line`](#table-payment_line) · [`payment_attempt`](#table-payment_attempt) · [`payment_event_receipt`](#table-payment_event_receipt) · [`refund`](#table-refund) · [`refund_line`](#table-refund_line) · [`refund_event_receipt`](#table-refund_event_receipt) · [`receipt`](#table-receipt) · [`finance_posting`](#table-finance_posting) · [`crew_pay_rate`](#table-crew_pay_rate) · [`pay_run`](#table-pay_run) · [`payroll_line`](#table-payroll_line) · [`payout`](#table-payout)

**Source:** `schema.sql` Part 15; migration `20261106120600_feature5_payments_finance`. Owner doc: [docs/f5-g5.md](../../../../../../docs/f5-g5.md).

Feature 5 has three areas: **5a** checkout and payment, **5b** refunds and vouchers, and **5c** the finance journal and crew pay. Selling features (3b bookings and seats, 6 excess baggage, 12 onboard orders, 17 cargo) hand Feature 5 the lines, amount and deadline; Feature 5 never prices.

- **Idempotency is in SQL:** `payment.purchase_ref`, `refund.source_key`, `finance_posting.posting_key`, webhook receipts and event receipts make retries no-ops.
- **One live payment per purchase:** a partial unique index allows at most one open, paid or reversed payment per `purchase_ref`.
- **Append-only journal:** `finance_posting` blocks UPDATE, DELETE and TRUNCATE through `forbid_mutation()`.
- **Provider:** `PAYMENT_PROVIDER` selects `fake` (default) or Stripe test mode; only the Stripe provider converts to minor units.
- **Backend rules:** state moves, hold and deadline checks, refund policy, pro-rata split, line totals and pay maths inputs.
- **Time and money:** business timestamps come from the simulation clock; `created_at`, `updated_at` and `received_at` are real time. Money is NUMERIC in the base currency, with a currency snapshot on payments and vouchers. Rows are never deleted.
- **Sequence:** `receipt_number_seq` numbers receipts, invoices and credit notes.

## Data dictionary

<a id="table-payment_setting"></a>

### `payment_setting`

Feature 5 configuration keys.

**Important behavior:** Closed list of keys, like crew_setting and cargo_setting. Values are validated by the backend. capture_retry_limit and pay_run_override_limit (base currency) are placeholders to confirm.

| Column       | SQL type      | Constraints / linkage                                                                                                                                     | Meaning                                               |
| ------------ | ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| `key`        | `TEXT`        | PK; required; Allowed: min_hold_minutes, capture_retry_limit, voucher_valid_months, overtime_threshold_hours, overtime_multiplier, pay_run_override_limit | Configuration key.                                    |
| `value`      | `TEXT`        | required                                                                                                                                                  | Setting value, stored as text.                        |
| `updated_at` | `TIMESTAMPTZ` | required; default `now()`                                                                                                                                 | Last modification timestamp (application-maintained). |
| `updated_by` | `UUID`        | FK → `staff(id)`; nullable                                                                                                                                | Staff member who last changed this record.            |

**Inserted rows:** see [Seed data](./seed-data.md).

<a id="table-compensation_voucher"></a>

### `compensation_voucher`

Single-use customer credit from a compensation decision or a refund.

**Important behavior:** Single-use credit for one customer, redeemed whole. Issued for one feature 13 compensation decision, or for the voucher share of one refund (a mixed payment, or a refund made as a voucher). A payment names the voucher it uses (payment.voucher_id), so the voucher is reserved while that payment is open and used once it is captured.

| Column                 | SQL type         | Constraints / linkage                                                       | Meaning                                                               |
| ---------------------- | ---------------- | --------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| `id`                   | `UUID`           | PK; required; default `gen_random_uuid()`                                   | Unique identifier for this record.                                    |
| `code`                 | `TEXT`           | required; unique; CHECK `code ~ '^[A-HJ-NP-Z2-9]{10}$'`                     | Voucher code the customer enters.                                     |
| `customer_id`          | `UUID`           | FK → `customer(id)`; required                                               | Related `customer` record.                                            |
| `amount`               | `NUMERIC(12, 2)` | required; CHECK `amount > 0`                                                | Amount.                                                               |
| `currency`             | `TEXT`           | required                                                                    | Currency of the amounts on this row (base currency when issued).      |
| `status`               | `TEXT`           | required; default `'active'`; Allowed: active, redeemed, expired, cancelled | Current lifecycle status.                                             |
| `case_compensation_id` | `UUID`           | cross-FK → `case_compensation(id)`; nullable; unique                        | Identifier of the related case compensation; owned by feature 13.     |
| `refund_id`            | `UUID`           | cross-FK → `refund(id)`; nullable; unique                                   | Identifier of the related refund (the refund whose share it returns). |
| `issued_at`            | `TIMESTAMPTZ`    | required                                                                    | Time it was issued.                                                   |
| `expires_at`           | `TIMESTAMPTZ`    | required                                                                    | Expiry time (issued_at + voucher_valid_months).                       |
| `redeemed_at`          | `TIMESTAMPTZ`    | nullable                                                                    | Time it was redeemed.                                                 |
| `cancel_reason`        | `TEXT`           | nullable; CHECK `btrim(cancel_reason) <> ''`                                | Cancel reason.                                                        |
| `created_at`           | `TIMESTAMPTZ`    | required; default `now()`                                                   | Actual database creation timestamp.                                   |
| `updated_at`           | `TIMESTAMPTZ`    | required; default `now()`                                                   | Last modification timestamp (application-maintained).                 |

**Table-level SQL constraints:** `UNIQUE (id, customer_id)` · `CHECK (num_nonnulls(case_compensation_id, refund_id) = 1)` · `CHECK (expires_at > issued_at)` · `CHECK ((status = 'redeemed') = (redeemed_at IS NOT NULL))` · `CHECK ((status = 'cancelled') = (cancel_reason IS NOT NULL))`

**Indexes:** `compensation_voucher_customer_idx` (index; `(customer_id, status)`); `compensation_voucher_expiry_idx` (index; `(expires_at) WHERE status = 'active'`).

**Cross-feature linkage (Part 18):** `refund_id` → `refund(id)`; `case_compensation_id` → `case_compensation(id)`.

<a id="table-payment"></a>

### `payment`

One attempt to collect money for one purchase from a selling feature.

**Important behavior:** One attempt to collect money for one purchase. The selling feature (3b, 6, 12 or 17) gives the lines, the amount, the deadline (expires_at) and purchase_ref, its own key for what is bought: 'booking:<id>', 'seat_assignment:<id>', 'check_in:<id>:bags:<n>', 'product_order:<id>', 'cargo_booking:<id>', 'cargo_reweigh:<id>'. 5a never prices. A purchase has at most one payment that is open, paid or refunded in full (reversed), so two tabs or a double click cannot pay twice, and a refund that fails late can always move a reversed payment back to captured. A payment that ended unpaid (failed, voided, expired) frees the purchase_ref; buying again after a full refund uses a new one. booking_id is set for every purchase on a booking, cargo_booking_id for feature 17. A sale on board (feature 12's product_sale) has neither and no payer, and runs on the fake provider. voucher_id is the customer's own voucher (composite foreign key); a voucher is on one payment at a time. Zero-cash payment: an award booking with no taxes due is a payment of 0.00 on provider 'none'. 5a calls feature 3b's confirm, then moves it created -> captured with authorised_at = captured_at and issues a 0.00 receipt ("Paid with N miles"). Only source_feature 3 may be 0.00. Status: created -> authorised, captured (zero-cash only), failed or expired; authorised -> captured or voided; captured -> reversed (every line refunded in full). A late refund failure is the only way back from reversed. capture_stalled_at: the seller confirmed, but capture failed capture_retry_limit times. The payment stays authorised and is on the staff exception list; staff retry the capture, or cancel the booking in 3b (3b asks 5a to void).

| Column               | SQL type         | Constraints / linkage                                                                                    | Meaning                                                           |
| -------------------- | ---------------- | -------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| `id`                 | `UUID`           | PK; required; default `gen_random_uuid()`                                                                | Unique identifier for this record.                                |
| `source_feature`     | `SMALLINT`       | required; CHECK `source_feature IN (3, 6, 12, 17)`                                                       | Selling feature number (3, 6, 12 or 17).                          |
| `purchase_ref`       | `TEXT`           | required                                                                                                 | Selling feature's key for what is bought, such as 'booking:<id>'. |
| `payer_customer_id`  | `UUID`           | FK → `customer(id)`; nullable                                                                            | Related `customer` record.                                        |
| `booking_id`         | `UUID`           | cross-FK → `booking(id)`; nullable                                                                       | Identifier of the related booking; owned by feature 3b.           |
| `cargo_booking_id`   | `UUID`           | cross-FK → `cargo_booking(id)`; nullable                                                                 | Identifier of the related cargo booking; owned by feature 17.     |
| `voucher_id`         | `UUID`           | nullable                                                                                                 | Voucher used by this payment; reserved while the payment is open. |
| `idempotency_key`    | `TEXT`           | required                                                                                                 | The Idempotency-Key header of POST /checkout.                     |
| `status`             | `TEXT`           | required; default `'created'`; Allowed: created, authorised, captured, failed, voided, expired, reversed | Current lifecycle status.                                         |
| `provider`           | `TEXT`           | required; Allowed: stripe, fake, none                                                                    | Provider (none = nothing on the card).                            |
| `currency`           | `TEXT`           | required                                                                                                 | Currency of the amounts on this row (base currency when started). |
| `amount_total`       | `NUMERIC(12, 2)` | required; CHECK `amount_total >= 0`                                                                      | Amount total.                                                     |
| `voucher_amount`     | `NUMERIC(12, 2)` | required; default `0`; CHECK `voucher_amount >= 0`                                                       | Part of the total paid by voucher.                                |
| `card_amount`        | `NUMERIC(12, 2)` | required; CHECK `card_amount >= 0`                                                                       | Part of the total paid by card.                                   |
| `provider_fee`       | `NUMERIC(12, 2)` | nullable; CHECK `provider_fee >= 0`                                                                      | Stripe's fee from the capture's balance transaction.              |
| `capture_attempts`   | `SMALLINT`       | required; default `0`; CHECK `capture_attempts >= 0`                                                     | Number of capture tries.                                          |
| `last_error`         | `TEXT`           | nullable                                                                                                 | Last error.                                                       |
| `started_at`         | `TIMESTAMPTZ`    | required                                                                                                 | Time it was started.                                              |
| `expires_at`         | `TIMESTAMPTZ`    | required                                                                                                 | The booking's hold end, or the selling feature's deadline.        |
| `authorised_at`      | `TIMESTAMPTZ`    | nullable                                                                                                 | Time it was authorised.                                           |
| `captured_at`        | `TIMESTAMPTZ`    | nullable                                                                                                 | Time it was captured.                                             |
| `voided_at`          | `TIMESTAMPTZ`    | nullable                                                                                                 | Time it was voided.                                               |
| `capture_stalled_at` | `TIMESTAMPTZ`    | nullable                                                                                                 | Time capture retries were exhausted.                              |
| `created_at`         | `TIMESTAMPTZ`    | required; default `now()`                                                                                | Actual database creation timestamp.                               |
| `updated_at`         | `TIMESTAMPTZ`    | required; default `now()`                                                                                | Last modification timestamp (application-maintained).             |

**Table-level SQL constraints:** `UNIQUE NULLS NOT DISTINCT (payer_customer_id, idempotency_key)` · `UNIQUE (id, booking_id)` · `UNIQUE (id, cargo_booking_id)` · `FOREIGN KEY (voucher_id, payer_customer_id) REFERENCES compensation_voucher (id, customer_id)` · `CHECK (amount_total = voucher_amount + card_amount)` · `CHECK ((voucher_id IS NULL) = (voucher_amount = 0))` · `CHECK ((provider = 'none') = (card_amount = 0))` · `CHECK (num_nonnulls(booking_id, cargo_booking_id) <= 1)` · `CHECK ((source_feature = 17) = (cargo_booking_id IS NOT NULL))` · `CHECK (source_feature NOT IN (3, 6) OR booking_id IS NOT NULL)` · `CHECK (payer_customer_id IS NOT NULL OR (source_feature = 12 AND booking_id IS NULL AND voucher_id IS NULL))` · `CHECK (expires_at > started_at)` · `CHECK ((status IN ('authorised', 'captured', 'voided', 'reversed')) = (authorised_at IS NOT NULL))` · `CHECK ((status IN ('captured', 'reversed')) = (captured_at IS NOT NULL))` · `CHECK ((status = 'voided') = (voided_at IS NOT NULL))` · `CHECK (amount_total > 0 OR source_feature = 3)` · `CHECK (capture_stalled_at IS NULL OR status = 'authorised')`

**Indexes:** `payment_one_live_per_purchase_uq` (unique; `(source_feature, purchase_ref) WHERE status IN ('created', 'authorised', 'captured', 'reversed')`); `payment_voucher_uq` (unique; `(voucher_id, payer_customer_id) WHERE voucher_id IS NOT NULL AND status IN ('created', 'authorised', 'captured', 'reversed')`); `payment_booking_idx` (index; `(booking_id) WHERE booking_id IS NOT NULL`); `payment_cargo_booking_idx` (index; `(cargo_booking_id) WHERE cargo_booking_id IS NOT NULL`); `payment_customer_idx` (index; `(payer_customer_id, started_at DESC)`); `payment_reconcile_idx` (index; `(updated_at) WHERE status IN ('created', 'authorised')`); `payment_capture_stalled_idx` (index; `(capture_stalled_at) WHERE capture_stalled_at IS NOT NULL`).

**Cross-feature linkage (Part 18):** `booking_id` → `booking(id)`; `cargo_booking_id` → `cargo_booking(id)`.

<a id="table-payment_line"></a>

### `payment_line`

One charge inside a payment, copied from the selling feature.

**Important behavior:** One charge inside a payment, copied from the selling feature and never recomputed. A coupon line is the coupon's price_total: the fare quote's total (fare, seat chosen while booking, taxes, promo) for a cash coupon, the taxes and carrier charges for an award coupon (0.00 when none are due). seat_fee is a seat bought after booking. insurance is feature 11's policy bought at the member price with the booking, one per payment, for the whole booking. The coupon belongs to the payment's booking (composite foreign keys). refunded_amount counts the refunds that are not rejected or failed, so a line can never be refunded beyond what it charged. The lines add up to amount_total (backend).

| Column              | SQL type         | Constraints / linkage                                                                                                    | Meaning                                                        |
| ------------------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------- |
| `id`                | `UUID`           | PK; required; default `gen_random_uuid()`                                                                                | Unique identifier for this record.                             |
| `payment_id`        | `UUID`           | FK → `payment(id)`; required                                                                                             | Related `payment` record.                                      |
| `booking_id`        | `UUID`           | nullable                                                                                                                 | Identifier of the related booking.                             |
| `booking_coupon_id` | `UUID`           | nullable                                                                                                                 | Identifier of the related booking coupon; owned by feature 3b. |
| `line_type`         | `TEXT`           | required; Allowed: fare, award_fee, seat_fee, baggage, upgrade, onboard_order, insurance, cargo_freight, cargo_surcharge | Kind of charge.                                                |
| `source_ref`        | `TEXT`           | nullable                                                                                                                 | What the line charges for, once per payment (below)            |
| `description`       | `TEXT`           | required                                                                                                                 | Description.                                                   |
| `amount`            | `NUMERIC(12, 2)` | required; CHECK `amount >= 0`                                                                                            | Amount.                                                        |
| `refunded_amount`   | `NUMERIC(12, 2)` | required; default `0`; CHECK `refunded_amount >= 0`                                                                      | Sum of refunds on this line that were not rejected or failed.  |
| `created_at`        | `TIMESTAMPTZ`    | required; default `now()`                                                                                                | Actual database creation timestamp.                            |

**Table-level SQL constraints:** `UNIQUE (id, payment_id)` · `FOREIGN KEY (payment_id, booking_id) REFERENCES payment (id, booking_id)` · `CHECK (refunded_amount <= amount)` · `CHECK (line_type NOT IN ('fare', 'award_fee', 'seat_fee') OR booking_coupon_id IS NOT NULL)` · `CHECK (booking_coupon_id IS NULL OR booking_id IS NOT NULL)` · `CHECK (line_type <> 'insurance' OR (booking_id IS NOT NULL AND booking_coupon_id IS NULL AND source_ref IS NOT DISTINCT FROM ('insurance:' \|\| booking_id)))`

**Indexes:** `payment_line_coupon_once_uq` (unique; `(payment_id, line_type, booking_coupon_id) WHERE line_type IN ('fare', 'award_fee', 'seat_fee')`); `payment_line_item_once_uq` (unique; `(payment_id, source_ref) WHERE source_ref IS NOT NULL`); `payment_line_payment_idx` (index; `(payment_id)`); `payment_line_coupon_idx` (index; `(booking_coupon_id) WHERE booking_coupon_id IS NOT NULL`).

**Cross-feature linkage (Part 18):** `(booking_coupon_id, booking_id)` → `booking_coupon(id,booking_id)`.

<a id="table-payment_attempt"></a>

### `payment_attempt`

One Stripe Checkout Session for a payment.

**Important behavior:** One Stripe Checkout Session. A decline leaves it open (Stripe lets the customer try again on the same page), with the last failure_code; a new attempt is made only after 5a has expired the old session through Stripe. One attempt is open, and one is authorised, per payment.

| Column                | SQL type      | Constraints / linkage                                                             | Meaning                                                                            |
| --------------------- | ------------- | --------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `id`                  | `UUID`        | PK; required; default `gen_random_uuid()`                                         | Unique identifier for this record.                                                 |
| `payment_id`          | `UUID`        | FK → `payment(id)`; required                                                      | Related `payment` record.                                                          |
| `provider_session_id` | `TEXT`        | required; unique                                                                  | Stripe Checkout Session id.                                                        |
| `provider_intent_id`  | `TEXT`        | nullable; unique                                                                  | Identifier of the related provider intent (known once the customer starts paying). |
| `status`              | `TEXT`        | required; default `'open'`; Allowed: open, authorised, failed, expired, cancelled | Current lifecycle status.                                                          |
| `failure_code`        | `TEXT`        | nullable                                                                          | Last decline code from the provider.                                               |
| `card_brand`          | `TEXT`        | nullable                                                                          | Card brand.                                                                        |
| `card_last4`          | `TEXT`        | nullable; CHECK `card_last4 ~ '^[0-9]{4}$'`                                       | Card last4 (the last four only, never the number).                                 |
| `created_at`          | `TIMESTAMPTZ` | required; default `now()`                                                         | Actual database creation timestamp.                                                |
| `updated_at`          | `TIMESTAMPTZ` | required; default `now()`                                                         | Last modification timestamp (application-maintained).                              |

**Indexes:** `payment_attempt_live_uq` (unique; `(payment_id, status) WHERE status IN ('open', 'authorised')`).

<a id="table-payment_event_receipt"></a>

### `payment_event_receipt`

Verified Stripe webhook events, recorded before they are applied.

**Important behavior:** One row per verified Stripe webhook, written before the event is applied. A repeat is skipped only when its row has processed_at set; a row with processed_at NULL is applied again by the reconcile job, so an event is never lost.

| Column              | SQL type      | Constraints / linkage        | Meaning                            |
| ------------------- | ------------- | ---------------------------- | ---------------------------------- |
| `provider_event_id` | `TEXT`        | PK; required                 | Stripe evt_...                     |
| `event_type`        | `TEXT`        | required                     | Event type.                        |
| `payment_id`        | `UUID`        | FK → `payment(id)`; nullable | Related `payment` record.          |
| `received_at`       | `TIMESTAMPTZ` | required; default `now()`    | Time it was received (real clock). |
| `processed_at`      | `TIMESTAMPTZ` | nullable                     | Time it was processed.             |

**Indexes:** `payment_event_receipt_unprocessed_idx` (index; `(received_at) WHERE processed_at IS NULL`).

<a id="table-refund"></a>

### `refund`

One refund request, idempotent by source key.

**Important behavior:** One refund request. source_key makes it idempotent: 'customer_cancel:<booking id>', 'flight_cancelled:<flight event id>:<payment id>', 'cargo_rejected:<cargo booking id>', 'reissue:<refund id>'. voucher_amount is the share returned as a new voucher (all of it when method is voucher); the rest goes back to the card through Stripe. fee_withheld is the cancellation fee kept, from the fare quote's fare_rule_snapshot. A compensation refund pays one feature 13 decision. A refund outside policy waits in pending_approval until an admin approves it; the approval is written to feature 15's audit_log in the same transaction (audit_log_id). Status: requested or pending_approval -> approved or rejected; approved -> processing -> succeeded or failed.

| Column                 | SQL type         | Constraints / linkage                                                                                                                                                  | Meaning                                                                           |
| ---------------------- | ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| `id`                   | `UUID`           | PK; required; default `gen_random_uuid()`                                                                                                                              | Unique identifier for this record.                                                |
| `payment_id`           | `UUID`           | FK → `payment(id)`; required                                                                                                                                           | Related `payment` record.                                                         |
| `source_key`           | `TEXT`           | required; unique                                                                                                                                                       | Idempotency key such as 'customer_cancel:<booking id>'.                           |
| `reason`               | `TEXT`           | required; Allowed: customer_cancel, flight_cancelled, rebook_difference, customer_request, staff_adjustment, compensation, cargo_cancel, cargo_rejected, cargo_reweigh | Human-readable cause or explanation.                                              |
| `method`               | `TEXT`           | required; default `'original'`; Allowed: original, voucher                                                                                                             | original (back to the card, with any voucher share in voucher_amount) or voucher. |
| `status`               | `TEXT`           | required; default `'requested'`; Allowed: requested, pending_approval, approved, processing, succeeded, failed, rejected                                               | Current lifecycle status.                                                         |
| `amount`               | `NUMERIC(12, 2)` | required; CHECK `amount > 0`                                                                                                                                           | Amount.                                                                           |
| `voucher_amount`       | `NUMERIC(12, 2)` | required; default `0`; CHECK `voucher_amount >= 0`                                                                                                                     | Share returned as a new voucher.                                                  |
| `fee_withheld`         | `NUMERIC(12, 2)` | required; default `0`; CHECK `fee_withheld >= 0`                                                                                                                       | Cancellation fee kept, from the fare rule snapshot.                               |
| `provider_refund_id`   | `TEXT`           | nullable; unique                                                                                                                                                       | Stripe re_...                                                                     |
| `requested_by_user_id` | `UUID`           | nullable                                                                                                                                                               | NULL for a system refund.                                                         |
| `case_compensation_id` | `UUID`           | cross-FK → `case_compensation(id)`; nullable; unique                                                                                                                   | Identifier of the related case compensation; owned by feature 13.                 |
| `audit_log_id`         | `UUID`           | cross-FK → `audit_log(id)`; nullable                                                                                                                                   | Identifier of the related audit log; owned by feature 15.                         |
| `decision_note`        | `TEXT`           | nullable; CHECK `btrim(decision_note) <> ''`                                                                                                                           | Decision note.                                                                    |
| `failure_reason`       | `TEXT`           | nullable                                                                                                                                                               | Failure reason.                                                                   |
| `requested_at`         | `TIMESTAMPTZ`    | required                                                                                                                                                               | Time it was requested.                                                            |
| `completed_at`         | `TIMESTAMPTZ`    | nullable                                                                                                                                                               | Time it was completed.                                                            |
| `created_at`           | `TIMESTAMPTZ`    | required; default `now()`                                                                                                                                              | Actual database creation timestamp.                                               |
| `updated_at`           | `TIMESTAMPTZ`    | required; default `now()`                                                                                                                                              | Last modification timestamp (application-maintained).                             |

**Table-level SQL constraints:** `UNIQUE (id, payment_id)` · `CHECK (voucher_amount <= amount)` · `CHECK (method = 'original' OR voucher_amount = amount)` · `CHECK (provider_refund_id IS NULL OR voucher_amount < amount)` · `CHECK ((reason = 'compensation') = (case_compensation_id IS NOT NULL))` · `CHECK (status <> 'rejected' OR decision_note IS NOT NULL)` · `CHECK (status <> 'failed' OR failure_reason IS NOT NULL)` · `CHECK ((status = 'succeeded') = (completed_at IS NOT NULL))`

**Indexes:** `refund_payment_idx` (index; `(payment_id)`); `refund_queue_idx` (index; `(requested_at) WHERE status IN ('requested', 'pending_approval', 'failed')`); `refund_processing_idx` (index; `(updated_at) WHERE status = 'processing'`).

**Cross-feature linkage (Part 18):** `case_compensation_id` → `case_compensation(id)`; `audit_log_id` → `audit_log(id)`.

<a id="table-refund_line"></a>

### `refund_line`

How a refund is split across the lines of its payment.

**Important behavior:** How a refund splits across the lines of its own payment.

| Column            | SQL type         | Constraints / linkage                     | Meaning                                 |
| ----------------- | ---------------- | ----------------------------------------- | --------------------------------------- |
| `id`              | `UUID`           | PK; required; default `gen_random_uuid()` | Unique identifier for this record.      |
| `refund_id`       | `UUID`           | required                                  | Identifier of the related refund.       |
| `payment_id`      | `UUID`           | required                                  | Identifier of the related payment.      |
| `payment_line_id` | `UUID`           | required                                  | Identifier of the related payment line. |
| `amount`          | `NUMERIC(12, 2)` | required; CHECK `amount > 0`              | Amount.                                 |

**Table-level SQL constraints:** `UNIQUE (refund_id, payment_line_id)` · `FOREIGN KEY (refund_id, payment_id) REFERENCES refund (id, payment_id)` · `FOREIGN KEY (payment_line_id, payment_id) REFERENCES payment_line (id, payment_id)`

**Indexes:** `refund_line_payment_line_idx` (index; `(payment_line_id)`).

<a id="table-refund_event_receipt"></a>

### `refund_event_receipt`

Feature 2 cancellation events that Feature 5b has already handled.

**Important behavior:** Feature 2's flight events that 5b has handled (cancelled with resolution refund). A repeat finds its row and is skipped. On startup the backend handles, in seq order, every such flight_event without a row here.

| Column         | SQL type      | Constraints / linkage                       | Meaning                                              |
| -------------- | ------------- | ------------------------------------------- | ---------------------------------------------------- |
| `event_id`     | `UUID`        | PK; cross-FK → `flight_event(id)`; required | Identifier of the related event; owned by feature 2. |
| `processed_at` | `TIMESTAMPTZ` | required                                    | Time it was processed.                               |

**Cross-feature linkage (Part 18):** `event_id` → `flight_event(id)`.

<a id="table-receipt"></a>

### `receipt`

Receipt, invoice or credit note generated from finalised payment and refund rows.

**Important behavior:** A receipt (tickets and purchases) or an invoice (cargo) once per captured payment, and a credit note per succeeded refund of that payment. Built from the finalised rows, never from the request, and never edited. A receipt may be 0.00 (a zero-cash award booking, "Paid with N miles"); an invoice or a credit note is above 0. document_number is formatted by the backend from receipt_number_seq.

| Column            | SQL type         | Constraints / linkage                            | Meaning                                            |
| ----------------- | ---------------- | ------------------------------------------------ | -------------------------------------------------- |
| `id`              | `UUID`           | PK; required; default `gen_random_uuid()`        | Unique identifier for this record.                 |
| `payment_id`      | `UUID`           | FK → `payment(id)`; required                     | Related `payment` record.                          |
| `refund_id`       | `UUID`           | nullable                                         | Identifier of the related refund.                  |
| `document_type`   | `TEXT`           | required; Allowed: receipt, invoice, credit_note | receipt, invoice or credit_note.                   |
| `document_number` | `TEXT`           | required; unique                                 | Document number formatted from receipt_number_seq. |
| `amount`          | `NUMERIC(12, 2)` | required; CHECK `amount >= 0`                    | Amount.                                            |
| `billing_name`    | `TEXT`           | nullable                                         | Billing name.                                      |
| `issued_at`       | `TIMESTAMPTZ`    | required                                         | Time it was issued.                                |
| `created_at`      | `TIMESTAMPTZ`    | required; default `now()`                        | Actual database creation timestamp.                |

**Table-level SQL constraints:** `UNIQUE (refund_id, payment_id)` · `FOREIGN KEY (refund_id, payment_id) REFERENCES refund (id, payment_id)` · `CHECK ((document_type = 'credit_note') = (refund_id IS NOT NULL))` · `CHECK (amount > 0 OR document_type = 'receipt')`

**Indexes:** `receipt_one_per_payment_uq` (unique; `(payment_id) WHERE refund_id IS NULL`).

<a id="table-finance_posting"></a>

### `finance_posting`

Append-only finance journal of every money movement.

**Important behavior:** Append-only record of every money movement, written in the same transaction as the movement. The finance module and feature 4's monthly summary read it in-process, in seq order; nothing is sent and nothing waits for them. posting_key makes a repeat a no-op (INSERT ... ON CONFLICT (posting_key) DO NOTHING). Amounts in payload are positive and in the posting's currency; posting_type gives the direction. No account codes.

| Column         | SQL type      | Constraints / linkage                                                                                                                                                                               | Meaning                                                                             |
| -------------- | ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `id`           | `UUID`        | PK; required; default `gen_random_uuid()`                                                                                                                                                           | Unique identifier for this record.                                                  |
| `seq`          | `BIGINT`      | required; generated identity; unique                                                                                                                                                                | Journal order; readers process rows in seq order.                                   |
| `posting_key`  | `TEXT`        | required; unique                                                                                                                                                                                    | Posting key (e.g. 'payment_captured:<payment id>').                                 |
| `posting_type` | `TEXT`        | required; Allowed: payment_captured, payment_provider_fee, refund_succeeded, refund_reversed, voucher_issued, voucher_redeemed, voucher_expired, compensation_paid, crew_pay_accrued, crew_pay_paid | Kind and direction of the money movement.                                           |
| `source_type`  | `TEXT`        | required; Allowed: payment, refund, compensation_voucher, payroll_line, pay_run                                                                                                                     | Kind of source row: payment, refund, compensation_voucher, payroll_line or pay_run. |
| `source_id`    | `UUID`        | required                                                                                                                                                                                            | Id of the source row.                                                               |
| `currency`     | `TEXT`        | required                                                                                                                                                                                            | Currency of the amounts on this row.                                                |
| `payload`      | `JSONB`       | required                                                                                                                                                                                            | {"lines": [{"category": "fare", "amount": "120.50"}], ...}.                         |
| `occurred_at`  | `TIMESTAMPTZ` | required                                                                                                                                                                                            | Time it was occurred.                                                               |
| `created_at`   | `TIMESTAMPTZ` | required; default `now()`                                                                                                                                                                           | Actual database creation timestamp.                                                 |

**Indexes:** `finance_posting_occurred_idx` (index; `(occurred_at)`); `finance_posting_source_idx` (index; `(source_type, source_id)`).

**Triggers:** `finance_posting_append_only` (BEFORE UPDATE OR DELETE ON finance_posting); `finance_posting_no_truncate` (BEFORE TRUNCATE ON finance_posting).

<a id="table-crew_pay_rate"></a>

### `crew_pay_rate`

Pay rates per Feature 8 crew role.

**Important behavior:** Pay per feature 8 crew role (captain, first_officer, cabin_crew, police), in the base currency. The rows are placeholders for seed.ts (dev and CI), like feature 4's fare classes; staff maintain them.

| Column        | SQL type         | Constraints / linkage                                             | Meaning                                               |
| ------------- | ---------------- | ----------------------------------------------------------------- | ----------------------------------------------------- |
| `crew_role`   | `TEXT`           | PK; required; Allowed: captain, first_officer, cabin_crew, police | captain, first_officer, cabin_crew or police.         |
| `hourly_rate` | `NUMERIC(10, 2)` | required; CHECK `hourly_rate > 0`                                 | Hourly rate.                                          |
| `per_diem`    | `NUMERIC(10, 2)` | required; CHECK `per_diem >= 0`                                   | Per diem (per overnight away from base).              |
| `updated_at`  | `TIMESTAMPTZ`    | required; default `now()`                                         | Last modification timestamp (application-maintained). |
| `updated_by`  | `UUID`           | FK → `staff(id)`; nullable                                        | Staff member who last changed this record.            |

<a id="table-pay_run"></a>

### `pay_run`

One approved batch of crew pay.

**Important behavior:** One batch of crew pay. A different staff member approves it (the creator cannot); a run above pay_run_override_limit, or with an adjustment, also needs an admin's audit entry (audit_log_id).

| Column                 | SQL type      | Constraints / linkage                                                  | Meaning                                                   |
| ---------------------- | ------------- | ---------------------------------------------------------------------- | --------------------------------------------------------- |
| `id`                   | `UUID`        | PK; required; default `gen_random_uuid()`                              | Unique identifier for this record.                        |
| `period_start`         | `DATE`        | required                                                               | Period start.                                             |
| `period_end`           | `DATE`        | required                                                               | Period end.                                               |
| `status`               | `TEXT`        | required; default `'draft'`; Allowed: draft, approved, paid, cancelled | Current lifecycle status.                                 |
| `created_by_staff_id`  | `UUID`        | FK → `staff(id)`; required                                             | Related `staff` record.                                   |
| `approved_by_staff_id` | `UUID`        | FK → `staff(id)`; nullable                                             | Related `staff` record.                                   |
| `audit_log_id`         | `UUID`        | cross-FK → `audit_log(id)`; nullable                                   | Identifier of the related audit log; owned by feature 15. |
| `paid_at`              | `TIMESTAMPTZ` | nullable                                                               | Time it was paid.                                         |
| `created_at`           | `TIMESTAMPTZ` | required; default `now()`                                              | Actual database creation timestamp.                       |
| `updated_at`           | `TIMESTAMPTZ` | required; default `now()`                                              | Last modification timestamp (application-maintained).     |

**Table-level SQL constraints:** `CHECK (period_end >= period_start)` · `CHECK (approved_by_staff_id <> created_by_staff_id)` · `CHECK (status NOT IN ('approved', 'paid') OR approved_by_staff_id IS NOT NULL)` · `CHECK ((status = 'paid') = (paid_at IS NOT NULL))`

**Cross-feature linkage (Part 18):** `audit_log_id` → `audit_log(id)`.

<a id="table-payroll_line"></a>

### `payroll_line`

One component of a crew member's pay for a pairing, or an adjustment.

**Important behavior:** One part of a crew member's pay. The unit is one crew member on one feature 8 pairing, priced by a job once the pairing's last leg has arrived: base (flight hours x hourly rate), overtime (duty hours over the threshold, summed over the pairing's duty days, x rate x multiplier) and per_diem (overnights x per diem). Each priced line keeps its inputs, and its amount is round(quantity x rate x multiplier, 2), half up, so a rate change never rewrites it. A pairing is priced once per line type. An adjustment (a staff entry or a correction to a paid pairing) may be negative and joins the next run. earned_on is the local date the pairing ended; a run pays the accrued lines up to its period_end.

| Column        | SQL type         | Constraints / linkage                                                    | Meaning                                                              |
| ------------- | ---------------- | ------------------------------------------------------------------------ | -------------------------------------------------------------------- |
| `id`          | `UUID`           | PK; required; default `gen_random_uuid()`                                | Unique identifier for this record.                                   |
| `crew_id`     | `UUID`           | FK → `crew(id)`; required                                                | Related `crew` record.                                               |
| `pairing_id`  | `UUID`           | FK → `pairing(id)`; nullable                                             | Related `pairing` record.                                            |
| `line_type`   | `TEXT`           | required; Allowed: base, overtime, per_diem, adjustment                  | base, overtime, per_diem or adjustment.                              |
| `quantity`    | `NUMERIC(6, 2)`  | nullable; CHECK `quantity > 0`                                           | Quantity (hours, or overnights for per_diem).                        |
| `rate`        | `NUMERIC(10, 2)` | nullable; CHECK `rate > 0`                                               | Rate.                                                                |
| `multiplier`  | `NUMERIC(3, 2)`  | nullable; CHECK `multiplier >= 1`                                        | Multiplier.                                                          |
| `amount`      | `NUMERIC(12, 2)` | required                                                                 | round(quantity x rate x multiplier, 2); adjustments may be negative. |
| `description` | `TEXT`           | required; CHECK `btrim(description) <> ''`                               | Description (the reason, for an adjustment).                         |
| `earned_on`   | `DATE`           | required                                                                 | Date the pay was earned.                                             |
| `status`      | `TEXT`           | required; default `'accrued'`; Allowed: accrued, in_run, paid, cancelled | Current lifecycle status.                                            |
| `pay_run_id`  | `UUID`           | FK → `pay_run(id)`; nullable                                             | Related `pay_run` record.                                            |
| `created_at`  | `TIMESTAMPTZ`    | required; default `now()`                                                | Actual database creation timestamp.                                  |

**Table-level SQL constraints:** `CHECK ((line_type = 'adjustment') = (quantity IS NULL))` · `CHECK (num_nonnulls(quantity, rate, multiplier) IN (0, 3))` · `CHECK (line_type = 'adjustment' OR (pairing_id IS NOT NULL AND amount = round(quantity * rate * multiplier, 2)))` · `CHECK (line_type <> 'adjustment' OR amount <> 0)` · `CHECK ((status IN ('in_run', 'paid')) = (pay_run_id IS NOT NULL))`

**Indexes:** `payroll_line_priced_uq` (unique; `(crew_id, pairing_id, line_type) WHERE line_type <> 'adjustment'`); `payroll_line_accrued_idx` (index; `(earned_on) WHERE status = 'accrued'`); `payroll_line_crew_idx` (index; `(crew_id, earned_on DESC)`); `payroll_line_run_idx` (index; `(pay_run_id) WHERE pay_run_id IS NOT NULL`).

<a id="table-payout"></a>

### `payout`

One payment to one crew member within a pay run.

**Important behavior:** One payment to one crew member in a run: the sum of that person's lines in it. Provider is fake in this iteration.

| Column           | SQL type         | Constraints / linkage                                         | Meaning                                   |
| ---------------- | ---------------- | ------------------------------------------------------------- | ----------------------------------------- |
| `id`             | `UUID`           | PK; required; default `gen_random_uuid()`                     | Unique identifier for this record.        |
| `pay_run_id`     | `UUID`           | FK → `pay_run(id)`; required                                  | Related `pay_run` record.                 |
| `crew_id`        | `UUID`           | FK → `crew(id)`; required                                     | Related `crew` record.                    |
| `amount`         | `NUMERIC(12, 2)` | required; CHECK `amount > 0`                                  | Amount.                                   |
| `provider`       | `TEXT`           | required; default `'fake'`; CHECK `provider = 'fake'`         | Payout provider (fake in this iteration). |
| `status`         | `TEXT`           | required; default `'pending'`; Allowed: pending, paid, failed | Current lifecycle status.                 |
| `reference`      | `TEXT`           | nullable                                                      | Provider reference for the payout.        |
| `failure_reason` | `TEXT`           | nullable                                                      | Failure reason.                           |
| `paid_at`        | `TIMESTAMPTZ`    | nullable                                                      | Time it was paid.                         |
| `created_at`     | `TIMESTAMPTZ`    | required; default `now()`                                     | Actual database creation timestamp.       |

**Table-level SQL constraints:** `UNIQUE (pay_run_id, crew_id)` · `CHECK ((status = 'paid') = (paid_at IS NOT NULL))` · `CHECK ((status = 'failed') = (failure_reason IS NOT NULL))`

**Indexes:** `payout_crew_idx` (index; `(crew_id)`).

---

[← Database documentation home](../docs.md) · [Seed data](./seed-data.md) · [Relationships & migrations](./relationships-and-migrations.md) · [Decisions & maintenance](./decisions-and-maintenance.md)
