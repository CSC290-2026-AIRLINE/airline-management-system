# Staff passenger and customer profiles

This is the staff API contract retained from the merged branch. See [module README](README.md) for customer account APIs and the combined module registration.

Staff-facing read of passenger profiles, the staff identity correction, and creating a
passenger record.

`docs/backend-structure.md` names this module but specifies no endpoints for it.
This file is the contract; **the frontends and the Admin Console team treat it as
the source of truth for these routes.** Changing a shape here is a
cross-module contract change (backend rule 6), so discuss it before editing.

## Routes

All four sit behind the global `JwtAuthGuard`, so callers need a Bearer access
token. None is `@Public()`.

Paths follow the Feature 7 Artifact's route table, which mounts these under
`staff/`; the global `/api` prefix supplies the leading `/api`. Writes use
`POST` to create and `PUT` to update — the Artifact specifies no `PATCH`.

| Method | Path                                  | Purpose                                                |
| ------ | ------------------------------------- | ------------------------------------------------------ |
| `POST` | `/api/staff/passengers`               | Create a passenger with no account behind it           |
| `GET`  | `/api/staff/passengers`               | Search and page through passengers and account holders |
| `GET`  | `/api/staff/passengers/:id`           | One profile, with the links that belong to it          |
| `PUT`  | `/api/staff/passengers/:id/identity`  | Staff identity correction, with an audit trail         |
| `GET`  | `/api/staff/customers`                | Search and page through account holders                |
| `GET`  | `/api/staff/customers/:id`            | One account holder's profile                           |
| `POST` | `/api/staff/customers/:id/passengers` | Add a saved traveller to an account holder             |

The Artifact's route table mounts the account-holder reads under `staff/` alongside the
passenger ones. They are separate routes rather than a client-side filter, so the contract
lives in the API instead of only in the browser.

**Guard label.** The global JWT guard authenticates the caller. The F7 controller-scoped
`StaffProfilesGuard` requires an active staff account from the database: no deleted
staff/user or disabled user. Customer tokens receive `403 FORBIDDEN`; missing or invalid
tokens receive `401 UNAUTHORIZED`. Any active staff role is allowed here. The
Security-only checks on `/security/*` are unchanged.

### `POST /api/staff/passengers`

Body: `firstName` and `lastName` are required; `localFirstName`, `localLastName`,
`dateOfBirth`, `gender`, `nationality` and `passportNumber` are optional and recorded
as `null` when absent. Those two are the only `NOT NULL` columns on `passenger`, so
the required set follows the table rather than a house rule. Answers `201` with the
usual `PassengerSummary`, so the caller can render the row without a second request.

Input is normalised the same way the correction route normalises it: gender to
`M`/`F`/`X`, nationality to a lower-case two-letter code, passport to upper case
without spaces or dashes, date of birth to midnight UTC. DOB validation delegates to the shared `birthDateError(value, today)` helper used by the customer account DTOs. Staff Date/null payload behavior is preserved; no separate simulation clock is registered.

The normalisation lives in the
`@Transform` readers on `IdentityFieldsDto` in `dto/identity-fields.ts`, which both body
DTOs extend, because both routes write columns the database constrains with a `CHECK`,
and two copies of those rules would eventually disagree.

**This creates a passenger row and nothing else.** A `customer` requires a unique
`user_id` and a `passenger_id`, and an account that does not originate from a Clerk
sign-in could never authenticate — `AuthService` owns that path. So a passenger
created here has no `customer` row, which is exactly what `toSummary` reads to label
it `traveller`, and it therefore appears under the `traveller` filter in
`GET /api/staff/passengers` with a null email, phone and member-since. No frontend change
is needed for it to show up.

### `GET /api/staff/passengers`

Query: `q`, `type` (`all` \| `accountHolder` \| `traveller`), `page` (1-based),
`size` (1–100, default 20). Responds `{ items, total, page, size }`.

`q` is split on whitespace, and **every** term has to match something, so a full
name works: `Anabel Effertz` finds the row whose first name is one term and last
name the other. Each term matches any one of the fields below, so a single term
can bring back a person whose id carries it _and_ one whose passport does _and_
one born on that day, all from one query.

| Field                     | Matched as                                           |
| ------------------------- | ---------------------------------------------------- |
| Latin first / last name   | case-insensitive substring                           |
| Local (Thai) first / last | case-insensitive substring                           |
| Passport number           | case-insensitive substring, against the stored value |
| Account holder email      | case-insensitive substring, live accounts only       |
| Person id                 | substring of the uuid as text, or a whole uuid       |
| Date of birth             | a date range, or a day / month / year                |

A substring test includes every prefix match, so `A` surfaces `Anabel Effertz`
and `An` narrows further, while `ertz` still finds `Effertz` from the middle of a
surname.

### Two of those fields cannot be expressed in Prisma

Everything above is a column filter except two, and both come down to the column
type:

- `passenger.id` is a `@db.Uuid`, and the query builder has no `contains` for one.
- `passenger.date_of_birth` is a `@db.Date`, so a _complete_ date is a range but a
  day or a month alone is not expressible as one.

Those two are asked of Postgres as a small `SELECT id`:

```sql
SELECT id FROM passenger WHERE deleted_at IS NULL
  AND ((EXTRACT(DAY FROM date_of_birth) = $1) OR (EXTRACT(MONTH FROM date_of_birth) = $2) OR id::text ILIKE $3)
```

and the ids come back as one more alternative on the **same `OR`** as the text
columns. So a term still matches whichever field carries it, and paging, sorting,
the account-holder split and the count are still the one query the route makes —
nothing is filtered in the browser.

Every value is a bound parameter; a search term never reaches the statement as
text. The whole lookup is built from fragments in `planToken`, and a query of
plain names never triggers it — the search still costs the one transaction it
always did, plus the one statement below that reads who is flying.

**The placeholders are `$1`, `$2`, … and they have to be.** Fragments are written
with `?` and renumbered by `numbered()` once the statement is assembled, because
`$queryRawUnsafe` performs no translation of its own: unlike `Prisma.sql`, it hands
the statement and its values to the driver exactly as given, and the `pg` adapter
passes them to the server unchanged. A `?` that reached Postgres would be a syntax
error rather than a parameter, and every term that needs this lookup — which is
every numeric term, since digits are valid hex — would fail with a 500. The unit
tests mock `DbService` and so cannot see that failure; a test pins the numbering
explicitly for exactly that reason.

**When a term is tried against the id.** A whole uuid is matched as the id _alone_
and is not also run through the text columns: it cannot be a name, an email or a
passport (a passport has no dashes), so searching those would only risk matching a
name that happens to contain the digits. A _fragment_ is different — the results
table prints the whole uuid, so staff read `08` off it and expect to find the
person. Two rules keep that from costing a round trip on every keystroke: the term
must be hex digits and dashes only, and at least two characters with at least one
digit in them. `cafe` is hex-looking but carries no digit, and one character would
match nearly every uuid, so neither pays for the cast. Either way the text columns
are still searched as well — the cast is added to the term's alternatives, never
substituted for them.

### The order of the list

The list is ordered by **when each person has to check in**, not by surname:

1. the people who have a flight ahead of them come first, the earliest flight first;
2. two people on the same day are ordered by surname, A–Z;
3. everyone with no flight ahead of them follows, in the surname order the list has
   always used.

The check-in date is `flight.service_date` — the day the flight operates, in the
airport's own time, which is why it does not move with the server's timezone.
`flight.dep_at` decides whether the flight is still ahead of us, and a flight that is
cancelled, departed or arrived is not one to check in for whatever its timestamps say.

#### Where the flight comes from — and what it is not

The passenger-to-flight link is `screening_check`, the only foreign-key-backed one
in the schema: every check records the (passenger, flight) pair it was run against.

**This is the screening history, not the booked ticket.** Feature 3b's booking tables
are not in this schema yet — `product_order.booking_id` and
`product_order_line.booking_passenger_id` are ids held without a foreign key, and
nothing in the backend reads either table — so there is no booked-flight record to
order by. The consequence is honest and worth stating plainly:

- a passenger with a booked flight but no screening history is **not** in the first
  half of the list; they fall into the surname half with everyone else;
- a passenger whose flight was cancelled, or who was screened for a flight they later
  did not take, still carries that flight until the booking data replaces this.

What would fix it is F3b's `booking` and `booking_passenger` tables carrying
`passenger_id` and `flight_id`: the statement below is then joined to those instead,
and nothing else about the ordering moves. `BookingsPort.listUpcomingPassengerFlights`
is the module-level contract for the same list and is a stub that returns nothing
today. See _Blockers_ — needs another team_.

The order is the database's, not the browser's. One statement reads the people who
are flying, already ordered by check-in date and then by surname:

```sql
WITH earliest AS (
  SELECT DISTINCT ON (c.passenger_id)
         c.passenger_id, f.service_date, f.dep_at, f.flight_number
    FROM screening_check c
    JOIN flight f ON f.id = c.flight_id
   WHERE f.dep_at >= $1
     AND f.status NOT IN ('cancelled', 'departed', 'arrived')
   ORDER BY c.passenger_id, f.service_date ASC, f.dep_at ASC, f.id ASC
)
SELECT e.passenger_id AS id, e.service_date, e.flight_number
  FROM earliest e
  JOIN passenger p ON p.id = e.passenger_id
 WHERE p.deleted_at IS NULL
 ORDER BY e.service_date ASC, p.last_name ASC, p.first_name ASC, e.passenger_id ASC
```

Prisma cannot order a passenger by a field of one of its flights — `orderBy` on a
to-many relation only offers `_count` — so the ordering has to be asked of Postgres.
The search's own filter still decides which of those people match, and the page is
then cut across the two halves, so the order holds from the first page to the last.
`total` still counts everyone who matches, not only the people on this page.

Each row carries the flight it was ordered by:

| Field              | Meaning                                 |
| ------------------ | --------------------------------------- |
| `nextFlightDate`   | the day the person checks in, or `null` |
| `nextFlightNumber` | the number of that flight, or `null`    |

The staff UI does not display them — the results table shows NAME, DATE OF BIRTH,
NATIONALITY and ID — but they stay on the wire, because they are the key the order
was built from.

The `:id` detail routes do not carry them — a profile does not need to say when the
person checks in.

### Date formats `q` accepts

A staff member searching for a date copies what the screen shows, so every format the UI
produces is accepted, not just ISO:

| Typed                              | Matches                                                  |
| ---------------------------------- | -------------------------------------------------------- |
| `03 Sept 2012`                     | that day — `formatDateOfBirth`'s `en-GB` rendering       |
| `03 Aug 1992`                      | that day                                                 |
| `03 aug 1992`                      | the same; a month name is case-insensitive               |
| `Sept 03 2012`, `Sept 1992`        | that day, or the whole month                             |
| `03 Sep 2012`, `03 September 2012` | the same day — a month is matched by prefix              |
| `1992-08-03`                       | that day (ISO)                                           |
| `1992-08`, `1992`                  | the whole month, or the whole year                       |
| `03/08/1992`, `03-08-1992`         | that day, day first — the order the UI's date input uses |

**A date with no year is not a range.** The forms above all anchor to a year, so they
become one half-open range of days and stay on `passenger_dob_idx`. A term that names
only some of the parts cannot:

| Typed                | Matches                                               |
| -------------------- | ----------------------------------------------------- |
| `Sept`               | September, in any year                                |
| `03 Sept`, `Sept 03` | the third of September, in any year                   |
| `03 1992`            | the third of 1992                                     |
| `08`                 | the eighth day of any month, **or** any day in August |

A bare `08` is deliberately both readings at once rather than a coin toss: a staff
member typing it wants every plausible person, and the list carries each person's
date of birth to tell them apart. Extra rows are cheap in a search box; missing ones
are not. They are offered as two alternatives, never as a conjunction, so neither
reading rules out the other.

**The month abbreviation is not uniform.** `Intl`'s `en-GB` short month spells September
`Sept`, four letters, while every other month is three — so a parser written against
three-letter abbreviations silently finds nobody for anyone born in September, and it does
so only in September, which is the worst way for it to fail. Months are therefore matched as
a **prefix of the full name**, three letters minimum, which covers `Sep`, `Sept` and
`September` without a table that has to track the browser's ICU. Three letters is exactly
enough to stay unambiguous: no two months share a three-letter prefix, which is what keeps
`junk` from being read as June.

A date written in words has to stay **one term**, and so does a partial one. Every
whitespace-separated term has to match something, so splitting `03 Sept 2012` into
three — or `03 Sept` into two — would require `03` and `Sept` to match a name as well,
which nothing ever does, and the search returns nothing. The tokenizer tries the
longest span first, so a date is recognised before it is torn into words that cannot
match.

What is deliberately **not** a date: a bare `0`, `32` or `199`; a year outside
1900–2100; a month prefix shorter than three letters; and anything that is not a real
date, including a rolled-over `2023-02-30` and a misspelt `03 Junk 1992`. Each of those
falls through to being matched as text.

The twelve displayed forms are pinned by a test that builds them with the same `Intl`
configuration the UI uses, so a future CLDR change fails in CI rather than at a desk.

Matching every term means a query cannot widen the result set: `Anabel` matches one
column group, and adding `Effertz` intersects with a second.

### `GET /api/staff/customers` and `GET /api/staff/customers/:id`

The account-holder side. Both reuse `toSummary`, so **passport visibility follows the same role policy as
the passenger routes**, and both are audited the same way.

`GET /api/staff/customers` takes `q`, `page` and `size`, with `q` matched by the identical
rules described above — same tokenizer, same "every term must match", same date ranges. The
only difference is that the split is **fixed**: the query carries no `type` at all. There is
nothing for a caller to select and therefore nothing to send, which is why `SearchCustomersDto`
declares no `type` — a client that sends one has it dropped by `whitelist` rather than obeyed.
A type-aware DTO here would advertise a parameter the route ignores and silently return
account holders for `type=traveller`.

`GET /api/staff/customers/:id` takes the **passenger id** of the holder, the same id the
passenger routes use, rather than a `customer.id`. An account holder _is_ a passenger row that
also owns a `customer`, so reusing that id is what lets the client key a person by one id no
matter which route loaded the row. A traveller id is a `404` here: the route is the account
side, and answering it for a traveller would make the two routes indistinguishable.

That `404` is raised **before** the `view_sensitive` audit is written, so a rejected read
leaves no audit row — the same rule the not-found path on the passenger route follows.

### `POST /api/staff/customers/:id/passengers`

Book for customer uses this to save a traveller typed by staff to the chosen customer's
account. `:id` is the account-holder passenger id, as on `GET /api/staff/customers/:id`.
The body is `CreateSavedPassengerDto` (the same shape as `POST /api/customers/me/passengers`),
and the response is a `SavedPassengerResponse`, so the returned id can be booked straight
away. It creates the `passenger` row and its `customer_passenger` link in one transaction;
a missing, soft-deleted or non-account-holder id is `404`. The response follows the same
passport visibility rule as the other staff routes: security staff get the full passport,
others get it masked. The route requires `f03.book_for_customer`; the controller's
`f07.customer_search` permission still opens the account-holder reads but cannot save a
passenger. The same transaction records a `view_sensitive` audit row for the new passenger
with the signed-in staff user as the actor.

### `GET /api/staff/passengers/:id`

Responds a `PassengerProfile`: the summary fields plus `savedTravellers` for an
account holder, or `linkedAccounts` for a traveller. Both come from the same
`customer_passenger` rows, but from **opposite ends** of the table — it is
"who a customer books for" (`schema.sql`), so:

| Passenger      | Relation read                  | Answers                             |
| -------------- | ------------------------------ | ----------------------------------- |
| Account holder | `customer.customer_passenger`  | people this account has saved       |
| Traveller      | `passenger.customer_passenger` | accounts this passenger is saved on |

Both relations are selected in the one query rather than in a second round
trip; only the one that applies is used. Reading the passenger-level relation
for a holder is the bug this section exists to prevent: it lists the accounts
that saved _this_ passenger, so it is empty for every holder who is not
themselves saved on their own account, and the Customer Search detail screen
loses its Saved Travellers card.

An account holder is filtered out of their own `savedTravellers`, since a
holder is not one of their own travellers. A soft-deleted passenger or account
gives `404`; a link whose account is soft-deleted is dropped from
`linkedAccounts`.

**Passport visibility is enforced by the API.** The controller's staff guard reads
the current role from the database. Security staff receive full passport values;
other staff receive only the final four characters, such as `•••• 1234`. This
applies to passenger/account-holder lists and details, saved travellers, linked
accounts, and create/correction responses. Missing values remain null. The frontend
displays the authorized response without re-masking it. Query/body role claims do
not grant access. Internal service calls default to masked responses.

Search matching still uses the stored passport value. Audit snapshots remain masked
for every role, and Watchlist/Screening Review masking is unchanged.

**Opening a profile is audited.** The Artifact requires that "opening passenger
or customer detail is audited as `view_sensitive`", so this route writes an
`audit_log` row with `action = 'view_sensitive'` and `is_sensitive = true`. It is
written after the read and outside the read's transaction, so a `404` writes
nothing and a failed audit write does not turn a successful view into a `500`.

### `PUT /api/staff/passengers/:id/identity`

The "Correct identity" dialog. `schema.sql` notes that date of birth, gender and
nationality are set once and only a staff correction may change them, so **the
body carries only those three columns**, plus `reason` and `confirm: true`.
Names, local spellings and the passport number are not correctable through this
route and are not declared on the DTO: because the controller pipe runs with
`whitelist`, a client still sending the old full-record body has them dropped
rather than written. The update therefore touches only the three columns.

Input is normalised to the stored formats: gender to `M`/`F`/`X`, nationality to
a lower-case two-letter code, date of birth to midnight UTC and range-checked
(not before 1900, not in the future — see _Blockers_ for the simulation clock).

The update and the `audit_log` row are written in one `$transaction`, so a
passenger row can never change without its audit trail. Audit rows carry
`source_feature = 'passenger-profiles'`, `action = 'update'` and
`is_sensitive = true`. Both snapshots mask the passport, and `after` covers only
the three corrected columns.

**DOB is masked on a view but not on a correction.** The Artifact says "passport
and DOB are masked in audit entries", and the `view_sensitive` row does mask the
DOB — it records only that a profile was opened, so the exact birthday buys the
trail nothing. A correction is different: masking its `before`/`after` pair
would leave it reading `••••-••-03 → ••••-••-08` and stop recording what was
corrected, which is the one thing the row is for. The correction therefore keeps
the real date and **this departure from the Artifact is unresolved** — see
_Blockers_.

**On the audit `action` value.** The earlier code wrote
`passenger.identity_corrected`, which is not in the `audit_log.action` CHECK
enum, so the `INSERT` failed and — because the audit row shares the transaction
with the update — the whole correction rolled back with a `500`. The Artifact
says a correction is "logged in feature 15" but never names an action, so this
module uses `update`, the existing enum value that describes it. Widening the
shared enum is Feature 15's call, not this module's; see _Blockers_.

## Validation

All six routes are validated by a `ValidationPipe` applied with `@UsePipes` on
`PassengerProfilesController` and `CustomerProfilesController` — **not** by a global pipe,
because `main.ts` has none and shared configuration is not this module's to change. A
controller without its own `@UsePipes` is silently unvalidated, so any route added here needs
one too.

The pipe runs with `transform: true, whitelist: true`:

- **`transform`** — `class-validator` only checks a value, so normalisation lives in the
  `@Transform` readers on the DTOs. `'f'` is stored as `F`, `'TH'` as `th`, a passport is
  upper-cased and stripped of spaces and dashes, and a date of birth becomes midnight UTC.
  The service therefore receives already-normalised values.
- **`whitelist`** — properties a DTO does not declare are **dropped, not rejected**. A
  body carrying `actor_id` or `role` still returns `201`, and those fields never reach the
  database. This is why the correction route takes the actor from the bearer token, and
  why a name or passport sent to `.../identity` is discarded rather than written.
- A `400` body is Nest's standard shape, with `message` as an **array** of strings. The
  staff-web client reads `message[0]`.

`ParseUUIDPipe` guards the `:id` path parameter separately, so a non-UUID id is a `400`
rather than a Postgres cast failure.

## Deliberate deviations

- **The two cast lookups are unindexed and scale with the result set.** A term that
  matches "the 8th of any month, or any day in August" can match a large share of
  the table, and the ids come back as an `IN` list on the outer query. `passenger.id`
  is a bare `uuid` with no functional index, and `passenger_dob_idx` is a plain b-tree
  that an `EXTRACT` cannot use, so both predicates are a sequential scan — as the
  `ILIKE '%…%'` on the name columns already were. The difference is that the ids are
  materialised into the outer query, and Postgres caps a statement at 65535 bind
  parameters, so a table large enough for a common term to match tens of thousands of
  rows would fail rather than return a page. Fixing that properly needs an index on
  `id::text` and on `date_of_birth` as text — that is a shared schema change, so it is
  reported below rather than made here. The alternative, capping the id list, would
  truncate results silently, which is worse than failing.
- **Page pagination, not cursor.** `apps/backend/CLAUDE.md` prefers cursors for
  large lists. The staff-web results pager addresses pages by number, so a cursor
  would break the only client. Revisit together if that pager changes.
- **Nationality membership is not checked.** Only the `^[a-z]{2}$` format is
  enforced. No country-code list ships in this repository, and rejecting a valid
  code would be worse than accepting an unknown one. This needs the team's list.
- **The DOB upper bound uses the wall clock.** The Artifact says a date of birth
  must not be after "the simulation date", but no simulation clock exists anywhere
  in this repository — `schema.sql` marks the columns that are meant to read from
  one, but there is nothing to read. `readDateOfBirth` therefore rejects a future
  date against `Date.now()`. Swap it when a simulation clock lands.
- **The search reads the flight list on every request.** Ordering the list by
  check-in date needs a second read, because Prisma cannot order a passenger by a
  field of one of its flights. That statement is indexed on both sides
  (`flight.dep_at`, `screening_check.flight_id`) and answers with one row per
  passenger who has a flight ahead of them, so its cost scales with the number of
  departing passengers rather than with the size of the table.

## Blockers — needs another team

- **The id and date-part searches need an index this module must not add.**
  Matching a fragment of `passenger.id`, or the day or month of `date_of_birth`,
  means casting both columns in SQL; neither cast can use the indexes that exist.
  `date_of_birth` is already indexed b-tree (`passenger_dob_idx`), which is why a
  fully-specified date stays a range, but `id` has only its primary key. A functional
  index on `id::text` and one on `date_of_birth` cast to text would fix both, and
  would also let the cast be dropped for `id`. That is a shared schema change — see the
  deviation above for what happens without it.
- **Role-based passport visibility is implemented.** See the detail route policy above.
- **Widening `audit_log.action` is Feature 15's call.** A correction is logged as
  `update`. If Feature 15 wants a dedicated action, that is a migration on the
  shared enum.
- **Whether a correction's audit row may hold the real DOB is Feature 15's call.**
  The Artifact says passport and DOB are masked in audit entries. That is
  implemented for `view_sensitive`, but not for the correction's `before`/`after`
  pair, where masking would make the row unable to record the change it exists to
  record. `audit_log` is Feature 15's table and the Artifact never specifies a
  correction's columns, so the choice is theirs: mask it and accept an
  unreadable trail, or keep the real date and accept this documented deviation.
- **Re-screening after a correction is not implemented.** The Artifact says a
  correction "re-screens the passenger's upcoming flights" and that features 3b
  and 6 call `POST /screening/check`. Feature 7 owns the watchlist and matching
  rules but the screening service itself is not built, so there is no documented
  contract to call. This module writes the correction and its audit row; the
  re-screen is a reported dependency, not a silent omission.
- **The `S` staff guard is enforced.** See the note under _Routes_ and the controller authorization tests.
- **The seed data has no passport numbers or Thai names.** `src/db/seed.ts` populates the
  Latin names, date of birth, gender and nationality, but leaves `passport_number`,
  `local_first_name` and `local_last_name` null. Those three are searchable fields, and the
  Artifact's own matching keys on a passport, so on a freshly seeded database a search for
  either one returns nothing — the search is correct and the data is simply absent. Not
  changed here: `src/db/` is the Database Team's (see `apps/backend/CLAUDE.md`), and a seed
  that faked passports would also make review item 6's normalisation rule untestable against
  realistic values.
- **The check-in order is read from the screening history, because F3b's booking tables are
  not in the schema yet.** Ordering the list by check-in date needs a passenger-to-flight
  link, and the only one this schema carries with a foreign key is `screening_check` — every
  check records the (passenger, flight) pair it was run against.
  **This is a screening record, not a booked ticket.** A check row proves the passenger was
  screened for that flight; it carries no booking id, no check-in timestamp, and no way to
  tell a live booking from one that was later cancelled or changed. So:
  - on a database with no screening rows nobody has a flight ahead of them, and the list
    falls back to the surname order alone — correct, but only because there is nothing to
    sort by;
  - a passenger with a booked flight and no screening history sits in the surname half of
    the list, not the check-in half;
  - a passenger whose flight was cancelled still carries it until the booking data arrives.
    **What would resolve it:** F3b's `booking` and `booking_passenger` tables, carrying
    `passenger_id` and `flight_id` (and, if the check-in day differs from the flight's
    operating day, the check-in date itself). The lookup in _The order of the list_ is then
    joined to those tables instead, and the ordering itself does not change.
    `BookingsPort.listUpcomingPassengerFlights` is already the codebase's abstraction for
    "the passenger-flight pairs still ahead of us" — it is bound to a stub that returns
    nothing today, and the order does not read through it. Until that lands, the order is a
    proxy for the booked flight, and this entry is where that is recorded.

## Not in this module

- **Creating an account.** `POST /api/staff/passengers` deliberately stops at the passenger
  row; see the route notes above. The Artifact's `POST /staff/passengers` also links the
  new passenger to a customer when staff book on someone's behalf — that linking is **not**
  implemented here, because it belongs to the booking flow (feature 3b) and needs the
  customer id it does not currently accept.
- **Auditing creates.** The correction writes an `audit_log` row because it has a
  `before` state and a `reason` to justify it. A create has neither, so it writes
  none — worth confirming with the Admin Console team (Feature 15), which owns that
  surface, before it is relied on.
- **Reading audit rows** — the Admin Console team (Feature 15) owns that surface.

## F7 navigation capability

`GET /api/staff/access` returns `{ securityScreening: boolean }` for the current
active staff account. It reads the current database role and returns true only for
`security`. Customer, disabled and deleted accounts are forbidden; missing or invalid
JWTs are unauthorized. It does not read passenger/screening records or change the
shared authentication response. This additional F7 endpoint supports hiding the
Security Screening menu and gating direct URLs in staff-web; backend authorization
on Watchlist, queue and review remains authoritative.
