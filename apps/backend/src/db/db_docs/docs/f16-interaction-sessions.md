# F16 — IoT interaction sessions

> **Status: COMMITTED SCHEMA.** See the [current schema snapshot](../docs.md#current-schema-snapshot) for the verified source commit and schema totals. Committed definitions do not prove deployment or completed application behavior.

**Tables (2):** [`interaction_session`](#table-interaction_session) · [`session_detail`](#table-session_detail)

**Source:** `schema.sql` Part 17; migration `20261113120000_feature16_interaction_sessions`.

Feature 16 records conversations with the IoT robot: a session is one conversation, and each `session_detail` row is one question and its answer. There are no foreign keys to other features.

**Changes from the team's diagram** to match the rest of the schema: `id` is a UUID rather than an integer; `start_Time` / `end_Time` became `started_at` / `ended_at` (TIMESTAMPTZ); `order` became `seq` because ORDER is a reserved word. There is one robot, so a session does not record a device.

## Data dictionary

<a id="table-interaction_session"></a>

### `interaction_session`

One conversation with the IoT robot.

**Important behavior:** `ended_at` stays NULL while the session is open.

| Column       | SQL type      | Constraints / linkage                     | Meaning                                       |
| ------------ | ------------- | ----------------------------------------- | --------------------------------------------- |
| `id`         | `UUID`        | PK; required; default `gen_random_uuid()` | Unique identifier for this record.            |
| `started_at` | `TIMESTAMPTZ` | required                                  | Time the conversation started.                |
| `ended_at`   | `TIMESTAMPTZ` | nullable                                  | Time the conversation ended; NULL while open. |

**Table-level SQL constraints:** `CHECK (ended_at IS NULL OR ended_at >= started_at)`

<a id="table-session_detail"></a>

### `session_detail`

One question and answer within a robot session.

**Important behavior:** seq numbers the questions 1, 2, 3 ... within the session. answer is NULL until there is one.

| Column       | SQL type  | Constraints / linkage                    | Meaning                                           |
| ------------ | --------- | ---------------------------------------- | ------------------------------------------------- |
| `session_id` | `UUID`    | FK → `interaction_session(id)`; required | Related `interaction_session` record.             |
| `seq`        | `INTEGER` | required; CHECK `seq > 0`                | Question number within the session (1, 2, 3 ...). |
| `question`   | `TEXT`    | required                                 | Question asked.                                   |
| `answer`     | `TEXT`    | nullable                                 | Answer given; NULL until there is one.            |

**Table-level SQL constraints:** `PRIMARY KEY (session_id, seq)`

---

[← Database documentation home](../docs.md) · [Seed data](./seed-data.md) · [Relationships & migrations](./relationships-and-migrations.md) · [Decisions & maintenance](./decisions-and-maintenance.md)
