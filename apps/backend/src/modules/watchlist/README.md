# Watchlist API (Feature 7)

All routes start with `/api/security/watchlist`. They require the existing backend JWT authentication and an enabled, non-deleted staff account whose role is `security`. An `admin` role alone does not grant access. Actor IDs are taken from the authenticated user and database, never from request bodies.

| Method | Route            | Purpose                                                 |
| ------ | ---------------- | ------------------------------------------------------- |
| GET    | `/`              | Search and filter masked entries                        |
| GET    | `/nationalities` | Supported ISO 3166-1 alpha-2 country codes              |
| GET    | `/:id`           | Read one entry, including its full passport for editing |
| POST   | `/`              | Add an active entry                                     |
| PUT    | `/:id`           | Edit, clear or reactivate an entry                      |

## Requests

List query parameters: `search`, `status` (`active`, `cleared`, `all`; default `active`), `listType` (`wanted`, `travel_ban`, `no_fly`, `all`; default `all`), `limit` (1–100; default 20), and `cursor` (the previous response's `nextCursor`). Entries are sorted by listed date descending, then ID descending. The response is `{ items, nextCursor }`. Active filtering returns active records only.

Create body:

```json
{
  "firstName": "SOMSAK",
  "lastName": "JAIDEE",
  "gender": "M",
  "dateOfBirth": "1985-07-02",
  "nationality": "th",
  "passportNumber": "AA1239037",
  "listType": "wanted",
  "issuingAuthority": "Example authority",
  "reason": "Example reason"
}
```

Names, list type, and issuing authority are required. Gender (M, F or X), date of birth, nationality, passport, and reason are optional at the API boundary; the staff form requires gender selection. For optional fields, blank strings become `null`. Dates must be valid `YYYY-MM-DD` values and cannot be in the future. Names use Latin characters and are normalized to uppercase. Nationalities use lowercase alpha-2 codes. Passports are uppercase alphanumeric values (maximum 20 characters); spaces and hyphens are removed. Submit the full passport, not masking dots.

PUT accepts the same fields independently. Omitted fields remain unchanged; optional fields can be cleared with `null`. Empty updates and unknown fields are rejected. Timestamps and staff IDs cannot be supplied by callers.

Clear with PUT: `{ "status": "cleared", "clearReason": "Reason for clearing" }`. The clearing reason is separate from the entry's case notes (`reason`). Clearing preserves the record, stores the authenticated staff ID and timestamp, and changes status to `cleared`. Clearing an already cleared entry returns 409. Reactivate with the same PUT route: `{ "status": "active" }`. Reactivation clears the current clearing metadata; the previous decision remains in the audit log. Omit `status` to edit fields without changing the current status. `clearReason` is accepted only with `status: "cleared"`. There are no PATCH, separate clear, or delete endpoints.

## Privacy and audit

List responses expose `passportLast4` and `passportMasked`, never the full passport. Detail and write responses include `passportNumber` for the authorized editing flow. Sensitive reads and writes append to the existing `audit_log`; writes and audit inserts share a database transaction. Audit snapshots contain limited metadata and passport last four characters, not full passport numbers or full identity snapshots. The audit actor is the user ID; creation and clearing staff references use the staff ID.

## Time and integrations

`WatchlistClock` is the injection point for business time. `SystemWatchlistClock` currently returns real UTC time for listed, cleared, and audit occurrence timestamps. Replace its module binding when the shared simulation clock becomes available. Database record timestamps continue using real time.

Upcoming-flight re-screening triggers are wired transactionally through ScreeningModule. Its booking adapter reads F3's live booking coupons on upcoming flights, so create and update of an active entry return `screeningStatus: "completed"` after every booked passenger who could match the entry has been screened. Clearing an entry runs no screening and returns `screeningStatus: "not_connected"`. The authenticated staff page at `/security-screening/watchlist` calls these APIs through the shared authentication provider.

No Prisma schema changes, migrations, or database resets are included.

## Local development and verification

Use Node.js 24 or newer. From the repository root, start the existing database with `npm run db:up`, then run `npm run start:dev -w apps/backend`. Existing environment configuration is required. Open Prisma Studio with `npm run db:studio`. Do not reset or seed an existing database just to use this module.

Run module tests with `npm run test -w apps/backend -- --runInBand modules/watchlist`, or all backend tests with `npm run test -w apps/backend -- --runInBand`. Tests use mocked database and token verification; they do not verify a live PostgreSQL transaction rollback or real Clerk authentication.

## Local security role seed

Infra approved a module-local seed for the security test role. From the repository root, create the reference role without changing any staff account:

```powershell
npm run db:seed:security
```

To assign an existing test account, supply its actual staff sign-in email:

```powershell
npm exec -w apps/backend -- tsx -r tsconfig-paths/register src/modules/watchlist/seed.ts --email YOUR_STAFF_EMAIL
```

The helper uses the existing DbService and local database configuration. It upserts `{ code: 'security', name: 'Security', is_admin: false }` without duplicating or overwriting an existing role. Assignment requires exactly one enabled, non-deleted staff account linked to Clerk. Only that account's role reference and update timestamp change. Role creation and assignment share a transaction. This helper refuses production and non-loopback database hosts. It does not create Clerk accounts, tokens, fixture passengers, or watchlist entries, and it never runs the shared database seed.

After assignment, verify the staff row's `role_id` points to the `security` role. Existing backend tokens identify the user; Watchlist reads the current role from the database on each request. Use the authenticated API testing steps in TESTING.md to verify real writes. The authenticated frontend reads persisted API data.

## Error responses

This module's controllers use the controller-scoped F7 exception filter. Errors
follow `{ error: { code, message, details? } }` with the existing HTTP status.
Validation details use `details.fields: [{ field, message }]`. See the Passenger
Profiles README's F7 error contract for codes and scope. No global filter is installed.
