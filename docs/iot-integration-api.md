# Integration API for the IoT robot

Routes for the ESP32 bot (XiaoZhi). Two are read-only lookups: flights, and a boarding pass by the reference in its QR code. Three let the robot save each conversation it has, which staff read under Reports. All use an API key instead of a user login. The lookups change nothing: looking up a boarding pass does **not** count as boarding. The only thing the robot can write is its own conversation log.

Base URL: `http://localhost:8080/api` locally, and the deployed backend's `/api` otherwise.

## Authentication

Send the shared key in the `X-API-Key` header on every request. Ask the platform leads for the key; it is never committed to the repo and lives in the backend's `INTEGRATION_API_KEY` setting.

```http
GET /api/integrations/flights?flight_number=FY101
X-API-Key: <the key>
```

- No `Authorization` header or login is needed or used.
- The key opens these routes only. It does nothing on any other endpoint.
- If the backend has no key configured, every request is refused with `401`.

## Limits

Each client address may make **60 requests per minute** across all routes. Past that the answer is `429` with a `Retry-After` header (seconds). A request with a wrong key counts too.

## Conventions

- All times are UTC, ISO 8601 (`2026-12-13T03:00:00.000Z`). Bangkok is UTC+7, so that example is 10:00 in Bangkok. Convert on the device.
- Airports are 3-letter IATA codes.
- Errors are JSON: `{ "error": { "code": "NOT_FOUND", "message": "boarding pass not found" } }`. Branch on `code` (`BAD_REQUEST`, `UNAUTHORIZED`, `NOT_FOUND`, `CONFLICT`, `RATE_LIMITED`), not on the wording of `message`. A `400` for several bad fields also lists them in `error.details.problems`.

---

## `GET /api/integrations/flights`

Flights of one day, including departed, delayed and cancelled ones.

| Query | Required | Notes |
|---|---|---|
| `flight_number` | one of: this, **or** both `origin` and `destination` | Airline code and 1 to 4 digits, e.g. `FY101`. Case and spaces are ignored, so `fy 101` works. |
| `origin` | see above | IATA code, e.g. `BKK`. |
| `destination` | see above | IATA code, e.g. `CNX`. |
| `service_date` | no | `YYYY-MM-DD`, the **departure airport's local date**. Defaults to today in Asia/Bangkok. |

Up to 50 flights, earliest departure first. No match is `200` with an empty `flights` list, not a `404`.

### Sample request

```bash
curl -H "X-API-Key: $INTEGRATION_API_KEY" \
  "http://localhost:8080/api/integrations/flights?origin=BKK&destination=CNX&service_date=2026-12-13"
```

### Sample response

```json
{
  "service_date": "2026-12-13",
  "flights": [
    {
      "flight_number": "FY101",
      "origin": "BKK",
      "destination": "CNX",
      "diverted_to": null,
      "departure_time": "2026-12-13T03:00:00.000Z",
      "scheduled_departure_time": "2026-12-13T03:00:00.000Z",
      "gate": "A3",
      "status": "scheduled",
      "delay_minutes": 0
    },
    {
      "flight_number": "FY103",
      "origin": "BKK",
      "destination": "CNX",
      "diverted_to": null,
      "departure_time": "2026-12-13T05:15:00.000Z",
      "scheduled_departure_time": "2026-12-13T04:00:00.000Z",
      "gate": null,
      "status": "delayed",
      "delay_minutes": 75
    }
  ]
}
```

| Field | Meaning |
|---|---|
| `departure_time` | The current expected departure. A delay moves it. |
| `scheduled_departure_time` | The published timetable time. |
| `delay_minutes` | `departure_time` against `scheduled_departure_time`. `0` when on time. |
| `gate` | Gate code, or `null` while none is assigned. |
| `status` | `scheduled`, `delayed`, `holding`, `diverted`, `cancelled`, `departed` or `arrived`. |
| `diverted_to` | The airport a diverted flight went to, otherwise `null`. |

---

## `GET /api/integrations/boarding-passes/:reference`

Looks up a boarding pass by the 8-character reference in its QR code. Case and spaces are ignored.

### Sample request

```bash
curl -H "X-API-Key: $INTEGRATION_API_KEY" \
  "http://localhost:8080/api/integrations/boarding-passes/K7M2QX9P"
```

### Sample response

```json
{
  "reference": "K7M2QX9P",
  "flight_number": "FY101",
  "origin": "BKK",
  "destination": "CNX",
  "departure_time": "2026-12-13T03:00:00.000Z",
  "boarding_time": "2026-12-13T02:20:00.000Z",
  "gate": "A3",
  "seat": "14C",
  "boarding_group": 4,
  "pass_status": "checked_in",
  "flight_status": "scheduled",
  "delay_minutes": 0,
  "passenger_first_name": "Anna"
}
```

| Field | Meaning |
|---|---|
| `boarding_time` | Departure less the boarding lead staff have set (40 minutes by default). A delay moves it with the departure. |
| `boarding_group` | `1` (needs assistance), `2` (first, business, top tier), `3` (premium economy, other members), `4` (everyone else). |
| `pass_status` | See below. |
| `flight_status`, `delay_minutes`, `gate` | As for flights. |
| `passenger_first_name` | The only thing returned about the passenger. |

### `pass_status`

| Value | What the robot can say |
|---|---|
| `checked_in` | The pass is valid. |
| `boarded` | The passenger has already boarded. |
| `no_show` | The gate closed without this passenger. |
| `cancelled` | The pass no longer works: the flight, the booking or the check-in was cancelled. Say so. If the passenger rebooked, the new booking has a **new** reference. A seat change keeps the same reference. |
| `see_agent` | Send the passenger to a desk. The pass is held or not cleared, and the reason is not shared. |

A cancelled pass is still answered with `200`, so the robot can tell the passenger why. Only a reference that does not exist is a `404`.

---

## Saving a conversation

The robot saves a conversation as it happens: open a session, add each question with the answer it gave, then end the session. Staff see these under Reports → Robot reports. Send `Content-Type: application/json` on the two that take a body.

| Step | Request | Answer |
|---|---|---|
| 1. A passenger starts talking | `POST /api/integrations/sessions` (no body) | `201` `{ "id": "<uuid>", "started_at": "<UTC time>" }`. Keep the `id`. |
| 2. After each answer | `POST /api/integrations/sessions/:id/questions` | `201` `{ "seq": 1 }`, the question's number in the session. |
| 3. The conversation is over | `POST /api/integrations/sessions/:id/end` (no body) | `200` `{ "id": "<uuid>", "ended_at": "<UTC time>" }`. Sending it twice is fine and answers the same. |

Body of step 2:

```json
{ "question": "Where is Gate A1?", "answer": "Follow the signs for Concourse A." }
```

- `question` is required, at most 500 characters. Spaces at the ends are dropped.
- `answer` is optional, at most 2000 characters. Leave it out, or send `null` or blank, when the robot had no answer: staff see that question as **unanswered**.
- End the session when the passenger walks away. A session that is never ended (a power cut, a dropped connection) is closed by the backend within a minute of being **20 minutes old**, and its end time is set to 20 minutes after it started. That is a cap on the whole session, not on silence: a conversation still going after 20 minutes is cut, the next question answers `409`, and the robot should start a new session.
- Send the questions one after another. Two at the same moment can answer `409`; send that one again.
- Nothing here can read, change or delete a saved question.

---


## Errors

| Code | When |
|---|---|
| `400` | Neither `flight_number` nor both `origin` and `destination`; a bad flight number, airport code or date; an unknown query parameter; a reference that is not 8 letters or digits. `message` says which. |
| `401` | `X-API-Key` missing, empty, wrong or repeated; or no key is configured on the backend. |
| `400` (saving) | `question` missing, blank or over 500 characters; `answer` over 2000; a field that is not `question` or `answer`. |
| `404` | `GET /boarding-passes/:reference` and no pass has that reference; or a session `id` that does not exist. |
| `409` | A question for a session that has ended (start a new one), or two questions saved at the same moment. |
| `429` | More than 60 requests a minute. Wait `Retry-After` seconds. |
