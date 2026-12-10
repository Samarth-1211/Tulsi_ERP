# Tulsi ERP — API Reference (Phase 1)

## 1. Purpose

REST API of `tulsi-erp-backend`, the multi-tenant ERP/CRM backend for wholesalers (first tenant: Tulsi Plywood). Phase 1 covers organizations and users, authentication and RBAC, employee management and attendance, lead ingestion (Click-to-WhatsApp, Meta Lead Forms, generic webhook, manual entry, Excel), round-robin allocation and lead management.

- Base URL: `http://localhost:3000` (no global prefix).
- Swagger UI: `/api/docs` (every route below is also described there, with request schemas).
- Database contract: `docs/PHASE1_DATABASE.md`.
- All IDs are UUIDs. All timestamps are ISO-8601 UTC. "Today" means the org-local day in India (IST).

## 2. Authentication

Every endpoint except `/auth/*` and `/webhooks/*` needs `Authorization: Bearer <accessToken>`.

| Method | Endpoint | Auth | Description |
|---|---|---|---|
| `POST` | `/auth/login` | Public | Single login for every role; returns an access + refresh token pair |
| `POST` | `/auth/refresh` | Refresh token | Rotates the refresh token and issues a new pair |
| `POST` | `/auth/logout` | Refresh token | Revokes the refresh token |
| `POST` | `/auth/verify-email` | Public | Consumes an emailed verification token |
| `POST` | `/auth/forgot-password` | Public | Emails a 6-digit OTP |
| `POST` | `/auth/reset-password` | Public | Resets the password with the OTP (revokes every session) |
| `POST` | `/auth/super-admin/login` | Public | Legacy RCRM portal login (SUPER_ADMIN only); `/auth/login` also accepts SUPER_ADMIN |

#### `POST /auth/login`

```json
{ "email": "caller@example.com", "password": "<password>" }
```

```json
{
  "accessToken": "<jwt>",
  "refreshToken": "<base64url-user-id>.<random>",
  "expiresIn": "15m",
  "user": { "id": "…", "email": "caller@example.com", "name": "Amit Caller", "role": "CALLER", "orgId": "…" }
}
```

The JWT carries `sub`, `email`, `role`, `orgId` (`null` for SUPER_ADMIN). Only `ACTIVE`, non-deleted, verified users can log in; wrong email and wrong password return the same `401`. `lastLoginAt` is stamped on success.

#### `POST /auth/refresh` / `POST /auth/logout`

```json
{ "refreshToken": "<opaque-refresh-token>" }
```

Refresh returns `{ accessToken, refreshToken, expiresIn }`; the used token is revoked (`revokedAt`). Logout returns `{ "success": true }`.

## 3. Roles and access

| Role | Purpose |
|---|---|
| `SUPER_ADMIN` | Platform owner: creates organizations and their ADMIN. Has no org. |
| `ADMIN` | Runs one organization. |
| `MANAGER` | Leads a team of callers / delivery partners / warehouse staff. |
| `CALLER` | Works assigned leads. |
| `DELIVERY_PARTNER` | Logs in and marks attendance (Phase 2 features). |
| `WAREHOUSE_STAFF` | Logs in and marks attendance (Phase 2 features). |

### 3.1 Who creates whom

| Creator | Can create | Endpoint |
|---|---|---|
| `SUPER_ADMIN` | Organization + its `ADMIN` | `POST /organizations`, `POST /organizations/:id/admin` |
| `ADMIN` | `MANAGER`, `CALLER`, `DELIVERY_PARTNER`, `WAREHOUSE_STAFF` (own org) | `POST /users` (any of these), `POST /managers` (managers) |
| `MANAGER` | `CALLER`, `DELIVERY_PARTNER`, `WAREHOUSE_STAFF` with `managerId = self` | `POST /users`, `POST /manager/team-members` |

Every created user gets an invite email with a verification link. With `AUTO_VERIFY_NEW_USERS=true` (testing without SMTP) users and orgs are created already verified; the email is still attempted and the response carries `emailDelivery: { sent, error? }`.

### 3.2 Lead RBAC

| Action | ADMIN | MANAGER | CALLER | DELIVERY / WAREHOUSE |
|---|---|---|---|---|
| List / view | all in org | own + team's | assigned to self | no access (403) |
| Create | yes | yes | yes | no |
| Update fields | all | own + team's | own | no |
| Change status | all | own + team's | own | no |
| Assign / reassign | anyone | self / own team | no | no |
| Delete (soft) | yes | no | no | no |

Every query is scoped by the caller's `orgId`; soft-deleted users and leads are excluded. A lead outside the caller's scope returns `404`, a role not allowed on the route returns `403`.

## 4. Conventions

- Validation errors: `400` with `{ "statusCode": 400, "message": ["…"], "error": "Bad Request" }`. Unknown body fields are rejected (`whitelist` + `forbidNonWhitelisted`), except on webhooks.
- Pagination (lists that page): `?page=1&pageSize=25` → `{ items, total, page, pageSize }`.
- Delete endpoints from RCRM require the typed confirmation body `{ "confirmation": "delete" }`.

## 5. Dashboard

| Method | Endpoint | Roles | Description |
|---|---|---|---|
| `GET` | `/dashboard/me` | All | Role-specific stats |

Response by role:

- `ADMIN`: `{ role, leads: { total, unassigned, newToday, byStatus, bySource }, users: { MANAGER: 2, CALLER: 4, … }, attendance: { checkedInToday } }`
- `MANAGER`: `{ role, leads: { total, followUpsToday, byStatus }, team: { size, checkedInToday, members: [{ id, name, role, attendance, checkInAt, checkOutAt }] }, attendance }`
- `CALLER`: `{ role, leads: { total, byStatus }, followUpsToday: [{ id, name, phone, status, nextFollowUpAt }], attendance }`
- `DELIVERY_PARTNER` / `WAREHOUSE_STAFF`: `{ role, attendance: { today, presentThisMonth } }`
- `SUPER_ADMIN`: `{ role, organizations, activeOrganizations, users }`

## 6. Organizations and users

### 6.1 Organizations (SUPER_ADMIN)

| Method | Endpoint | Description |
|---|---|---|
| `POST` | `/organizations` | Create an org with its first ADMIN (also creates its `OrgSettings`) |
| `GET` | `/organizations?status=ACTIVE\|SUSPENDED\|ARCHIVED&search=` | List |
| `GET` | `/organizations/:id` | One org |
| `PATCH` | `/organizations/:id` | Update name / contact / address |
| `POST` | `/organizations/:id/admin` | Add another ADMIN |
| `POST` | `/organizations/:id/resend-verification` | Re-send unverified admins' links |
| `PATCH` | `/organizations/:id/suspend` | `isActive=false`, users deactivated |
| `PATCH` | `/organizations/:id/reactivate` | `isActive=true` |
| `DELETE` | `/organizations/:id` | Archive (`archivedAt`), users deactivated |

#### `POST /organizations`

```json
{
  "name": "Tulsi Plywood",
  "email": "contact@tulsiplywood.com",
  "phone": "+91 98765 43210",
  "address": "Siyaganj, Indore",
  "gstin": "23AAAAA0000A1Z5",
  "city": "Indore",
  "state": "Madhya Pradesh",
  "admin": { "adminEmail": "owner@tulsiplywood.com", "adminPassword": "Temp@12345", "adminName": "Ramesh Kumar" }
}
```

### 6.2 Users

| Method | Endpoint | Roles | Description |
|---|---|---|---|
| `POST` | `/users` | ADMIN, MANAGER | Create a user per §3.1 |
| `GET` | `/users?deleted=true` | ADMIN, MANAGER | Org users (Manager: own team); `deleted` = archive (Admin) |
| `GET` | `/users/:id` | Authenticated, scoped | One user |
| `PATCH` | `/users/:id/deactivate` · `/reactivate` | ADMIN | `status` INACTIVE / ACTIVE |
| `GET` | `/users/:id/deletion-impact` | ADMIN | Open leads/tasks + who can take them |
| `DELETE` | `/users/:id` | ADMIN | Archive the account, hand over leads/tasks/team |

#### `POST /users`

```json
{
  "email": "neha@tulsiplywood.com",
  "password": "Temp@12345",
  "name": "Neha Sharma",
  "phone": "+919812345678",
  "role": "CALLER",
  "managerId": "<manager-user-id>"
}
```

`managerId` must be a MANAGER in the org (ignored when a Manager creates the user — always self). Response: the user without `passwordHash`, plus `emailDelivery`.

### 6.3 Managers (ADMIN) and manager team (MANAGER)

| Method | Endpoint | Description |
|---|---|---|
| `POST/GET` | `/managers`, `/managers/:id` | Admin creates / lists managers (invite email) |
| `PATCH` | `/managers/:id`, `/managers/:id/deactivate`, `/managers/:id/reactivate` | Update / status (email changes are refused here — use `/employees/:id/email/otp`) |
| `DELETE` | `/managers/:id` | Delete with handover |
| `POST/GET` | `/manager/team-members` | Manager creates / lists own CALLER, DELIVERY_PARTNER, WAREHOUSE_STAFF (`?role=&isActive=&page=&pageSize=`) |
| `GET/PATCH/DELETE` | `/manager/team-members/:id` | One member (name, phone, `isActive`) |
| `PATCH` | `/manager/leads/:leadId/assign` | Assign a lead to an own team member (`{ "userId": "…" }`) |
| `GET` | `/manager/peers` | Other active managers (names) |

## 7. Employee management and attendance

### 7.1 Attendance

| Method | Endpoint | Roles | Description |
|---|---|---|---|
| `POST` | `/attendance/check-in` | All except SUPER_ADMIN | Once per org-local day; second → `409` |
| `POST` | `/attendance/check-out` | All except SUPER_ADMIN | Requires a summary (min length from `OrgSettings.checkoutSummaryMinLength`, default 20) → else `400`; computes `workedMinutes` |
| `GET` | `/attendance/me?from&to` | Authenticated | Own rows (default: this month) |
| `GET` | `/attendance/today` | Authenticated | Own row for today, or `null` |
| `GET` | `/attendance?userId&from&to` | ADMIN (org), MANAGER (self + team) | Rows with `user { id, name, role, managerId }` |
| `GET` | `/attendance/team?date=` | MANAGER | Team for one day; no row = `ABSENT` (or `null` today) |
| `GET` | `/attendance/org?date=` | ADMIN | Every active user for one day |
| `GET` | `/attendance/:employeeId?from&to` | Self, their manager, ADMIN | One employee's rows |

```json
POST /attendance/check-in
{ "lat": 22.7196, "lng": 75.8577 }
```

```json
POST /attendance/check-out
{ "summary": "Called 12 leads, shared rate list on WhatsApp, 3 follow-ups booked.", "lat": 22.72, "lng": 75.86 }
```

Check-out response: the attendance row with `status: "CHECKED_OUT"`, `checkOutAt`, `workedMinutes`, `summary`. Check-in is refused (`400`) on an approved leave day. "Absent" is never stored — it is a day without a row.

### 7.2 Employees, reports, leave, targets, activities (RCRM, kept)

| Method | Endpoint | Roles | Description |
|---|---|---|---|
| `GET` | `/employees/:id/summary` | Self, their manager, ADMIN | `leadsAssigned`, `activeWorkload`, `totalConversions`, `statusBreakdown` |
| `GET` | `/employees/:id/profile` · `/overview` | Same | Profile; overview with leads, leave, target, team, tasks |
| `GET` | `/employees/team-summary` · `/team-rollup` | MANAGER | Team workload; today's attendance + lead snapshot + target |
| `PATCH` | `/employees/me/profile` · `/me/email` · `/me/password` | Self | Own profile |
| `PATCH` | `/employees/:id/employee-code` | MANAGER (team), ADMIN | Set employee code |
| `PATCH` | `/employees/:id` | ADMIN | Edit name / phone / employee code of any non-Admin employee in the org |
| `POST` | `/employees/:id/email/otp` | ADMIN | `{ newEmail }` → 6-digit OTP (10 min, 5 tries) emailed to the new address; nothing changes yet |
| `POST` | `/employees/:id/email/verify` | ADMIN | `{ otp }` → login email switches to the new address (marked verified) |
| `GET` | `/activities/report?employeeId&from&to` | Self, their manager, ADMIN | Day-by-day `{ present, attendance, activities }` + `summary { totalDays, presentDays, absentDays }` (weekly/monthly views roll up these days) |
| `POST/GET` | `/activities`, `/activities/me`, `/activities/team`, `/activities/org` | Various | Employee activity log |
| `POST/GET/PATCH` | `/leave/apply`, `/leave/me`, `/leave/team/pending`, `/leave/org`, `/leave/:id/approve`, `/leave/:id/reject` | Various | Leave requests |
| `PUT/GET` | `/targets`, `/targets/me`, `/targets/team` | Various | Monthly targets (CALLS / CONVERSIONS) |

## 8. Leads

| Method | Endpoint | Roles | Description |
|---|---|---|---|
| `POST` | `/leads` | ADMIN, MANAGER, CALLER | Manual entry through the ingestion service |
| `GET` | `/leads` | ADMIN, MANAGER, CALLER | Filtered, paginated list — `status, source, assignedToId, city, buyingFor, requirement, hasFeedback (true/false)`, `from/to` (the lead's date: when it came in), `search`; ADMIN also `adId` (or `none`) and `sort=ad`; `sort=newest\|oldest`. Non-admins never receive `attribution.adId` |
| `GET` | `/leads/filter-options` | ADMIN, MANAGER, CALLER | `{ buyingFor, requirement }` values in use with lead counts; ADMIN also `ads: [{ value, name, count }]` |
| `GET` | `/leads/:id` | ADMIN, MANAGER, CALLER | One lead |
| `PATCH` | `/leads/:id` | ADMIN, MANAGER, CALLER | Edit fields |
| `PATCH` | `/leads/:id/status` | ADMIN, MANAGER, CALLER | Status change |
| `PATCH` | `/leads/:id/assign` | ADMIN, MANAGER | Manual (re)assign |
| `POST` | `/leads/:id/follow-ups` | ADMIN, MANAGER, CALLER | Log a follow-up |
| `POST` | `/leads/:id/notes` | ADMIN, MANAGER, CALLER | Timeline note (notifies the assignee) |
| `GET` | `/leads/:id/activities` | ADMIN, MANAGER, CALLER | Timeline |
| `DELETE` | `/leads/:id` | ADMIN | Soft delete |
| `GET` | `/follow-ups/today` | ADMIN, MANAGER, CALLER | Follow-ups due today |
| `POST` | `/leads/bulk-assign` | ADMIN, MANAGER | Assign many to one person |
| `POST` | `/leads/bulk-delete` | ADMIN | Soft-delete many |
| `POST` | `/leads/lost/shuffle` | ADMIN, MANAGER | Hand LOST leads to someone else |
| `GET` | `/leads/team-performance` | ADMIN, MANAGER | Per-caller totals and conversion % |
| `GET` · `PATCH` | `/leads/unseen-count` · `/leads/seen` | ADMIN, MANAGER, CALLER | "New leads" dot |
| `POST` | `/leads/import/preview` · `/leads/import` | ADMIN, MANAGER | Excel/CSV upload (multipart `file`) |
| `GET` | `/leads/import/template` | ADMIN, MANAGER | Download the .xlsx template |
| `GET` | `/leads/imports`, `/leads/imports/:id`, `/leads/imports/:id/file` | ADMIN (Manager: own upload) | Upload history / progress / original file |
| `DELETE` | `/leads/imports/:id/leads` | ADMIN | Soft-delete one upload's leads |

### 8.1 `POST /leads`

```json
{
  "name": "Sharma Hardware",
  "phone": "9812345678",
  "source": "WALK_IN",
  "altPhone": "9812300000",
  "email": "sharma@example.com",
  "city": "Indore",
  "pincode": "452001",
  "address": "Siyaganj, Indore",
  "customerType": "DEALER",
  "requirementNotes": "18mm BWP 8x4, 50 sheets",
  "estimatedValue": 85000,
  "assignToId": "<user-id>"
}
```

- `source`: `MANUAL` (default) | `WALK_IN` | `REFERRAL` | `OTHER`. Phone in any format → stored as E.164 (`+919812345678`).
- Allocation: ADMIN → `assignToId` (any active user) else round robin; MANAGER → `assignToId` self/team else SELF; CALLER → always SELF (`assignToId` → `403`).
- If the phone already has an open lead, no lead is created: a `RE_ENQUIRY` activity is added to the existing one and it is returned with `"deduplicated": true`.

Response `201`: the lead + `deduplicated`.

### 8.2 `GET /leads`

Query: `status`, `source`, `customerType`, `assignedToId`, `city`, `from`, `to` (created date, inclusive days), `search` (name or phone; names also match across Hindi/English spellings — "ramesh" finds "रमेश", via the phonetic `searchKey` column kept by `PrismaService`), `page`, `pageSize` (≤ 200).

```json
{
  "items": [
    {
      "id": "…", "name": "Sharma Hardware", "phone": "+919000000010", "source": "WHATSAPP_CTWA",
      "status": "ASSIGNED", "customerType": "DEALER", "city": "Indore", "requirementNotes": "18mm BWP 8x4, 50 sheets",
      "assignedTo": { "id": "…", "name": "Rahul Manager", "email": "…", "role": "MANAGER", "managerId": null },
      "attribution": { "campaignName": null, "adName": null, "adId": "120200000000000", "formName": null, "ctwaClid": "seed_ctwa_0" },
      "nextFollowUpAt": null, "lastActivityAt": "…", "createdAt": "…"
    }
  ],
  "total": 12, "page": 1, "pageSize": 25
}
```

`GET /leads/:id` adds `createdBy`, `integration`, full `attribution`, `importBatch`, `adSource`, `previousLead`, the last 10 `followUps`, and `_count { whatsappMessages, followUps, activities }`.

### 8.3 `PATCH /leads/:id/status`

```json
{ "status": "CONVERTED", "note": "40 sheets BWP, advance paid" }
```

```json
{ "status": "LOST", "lostReason": "Price too high" }
```

- `CONVERTED` requires `note` and sets `convertedAt` (how a caller closes a deal).
- `LOST` requires `lostReason`. With `OrgSettings.autoReallocateLostLeads` the lead is immediately handed to someone else of the same role.
- Each change writes a `STATUS_CHANGED` activity with `meta { from, to }`. The assignee's first status change or activity sets `firstResponseAt`.

### 8.4 `PATCH /leads/:id/assign`

```json
{ "toUserId": "<user-id>", "reason": "Customer asked for a Hindi-speaking caller" }
```

ADMIN → anyone active in the org; MANAGER → only own/team leads, to self or own team (`403` otherwise). Writes a `LeadAssignment` (`MANUAL`), a `REASSIGNED` activity (`ASSIGNED` for an unowned lead) and notifies the new assignee. A `NEW` or `LOST` lead becomes `ASSIGNED`.

### 8.5 Follow-ups

```json
POST /leads/:id/follow-ups
{ "note": "Called, shared BWP rate list.", "outcome": "INTERESTED", "nextFollowUpAt": "2026-10-20T11:00:00+05:30" }
```

Closes earlier pending follow-ups of the lead, sets `lead.nextFollowUpAt` and `lastActivityAt`, writes a `FOLLOW_UP` activity, and moves an `ASSIGNED` lead to `IN_PROGRESS`.

`GET /follow-ups/today` → pending follow-ups due by the end of today (overdue included, flagged `overdue: true`) on open leads: Caller — own leads, Manager — own + team, Admin — org.

```json
[{ "id": "…", "note": "…", "nextFollowUpAt": "…", "overdue": false,
   "lead": { "id": "…", "name": "Raju Carpenter", "phone": "+91…", "status": "IN_PROGRESS", "city": "Dewas", "assignedTo": { "id": "…", "name": "…" } },
   "user": { "id": "…", "name": "…" } }]
```

### 8.6 Timeline and notes

`GET /leads/:id/activities` → `[{ id, type, message, meta, createdAt, user: { id, name, role } | null }]`, newest first. Types: `CREATED, ASSIGNED, REASSIGNED, STATUS_CHANGED, UPDATED, NOTE, CALL, WHATSAPP, FOLLOW_UP, RE_ENQUIRY, DELETED`.

`POST /leads/:id/notes` `{ "note": "Offer the Century rate." }` → `NOTE` activity; when written by someone other than the assignee (e.g. their manager) the assignee gets a notification.

### 8.7 Excel / CSV import

Template columns: Customer Name*, Mobile No.* (comma-separated → main + alternate), Email, City, Pincode, Address, Customer Type, Requirement, Estimated Value (₹), Remarks. Rows go through the ingestion service with source `CSV_IMPORT`; the uploader picks the split (`allocationMode`: `ALL_TEAMS`, `MANAGERS_AND_TEAMS`, `MANAGERS_ONLY`, `CUSTOM`). A phone with an open lead becomes a re-enquiry (counted as a duplicate in the report).

## 9. Allocation settings

| Method | Endpoint | Roles | Description |
|---|---|---|---|
| `GET` | `/settings/allocation` | ADMIN | Current settings |
| `PATCH` | `/settings/allocation` | ADMIN | Update |

```json
{ "allocationMode": "ROUND_ROBIN", "allocationTargetRole": "MANAGER", "allocateOnlyCheckedIn": false, "autoReallocateLostLeads": false }
```

Round robin: active, non-deleted users of `allocationTargetRole` (`MANAGER` or `CALLER`) in the org, not on approved leave (and, with `allocateOnlyCheckedIn`, with a `CHECKED_IN` attendance row today); the one with the oldest `lastLeadAssignedAt` (never-assigned first) wins, picked under a row lock so parallel webhooks never double-assign. No candidate → the lead stays `NEW` and the org's Admins get an "Action needed" notification. `MANUAL` mode leaves new leads unassigned.

### 9.1 Automated Task Allotment

| Method | Endpoint | Roles | Description |
|---|---|---|---|
| `GET` | `/task-allotment/me` | ADMIN, MANAGER, CALLER | Today's allotted old leads; builds the batch on first call once the day's work is done |
| `PATCH` | `/task-allotment/:id/skip` | ADMIN, MANAGER, CALLER | Skip one of today's allotted leads |
| `GET` | `/task-allotment/overview` | ADMIN, MANAGER | Per person: today's progress, and allotted / done / converted over the look-back window (Manager: self + team) |
| `GET` | `/settings/task-allotment` | ADMIN | Current settings |
| `PATCH` | `/settings/task-allotment` | ADMIN | Update |

```json
{ "autoAllotEnabled": true, "autoAllotBatchSize": 15, "autoAllotLookbackDays": 30, "autoAllotRestDays": 2, "autoAllotMinValue": null,
  "autoAllotIncludeLost": false, "autoAllotEligibility": "NOT_CONNECTED", "autoAllotPriority": "SMART", "autoAllotThenBy": "LONGEST_SILENT" }
```

"Day done" = the user holds no `NEW`/`ASSIGNED` leads and no pending follow-up due by tonight. Then their own leads qualify when they came in within `autoAllotLookbackDays` (rolling), are `IN_PROGRESS` (plus `LOST` with `autoAllotIncludeLost`), were contacted, have no pending follow-up, were last touched at least `autoAllotRestDays` ago, are worth at least `autoAllotMinValue` (when set), and — for `NOT_CONNECTED` — whose latest follow-up outcome is `NO_ANSWER` (`CONTACTED_OPEN`: any). Ranked by `autoAllotPriority`, ties by `autoAllotThenBy`: `SMART` (0.5 value + 0.3 silence + 0.2 few attempts, scaled within the set), `HIGHEST_VALUE`, `LONGEST_SILENT`, `NEWEST_ENQUIRY`, `OLDEST_ENQUIRY`, `FEWEST_ATTEMPTS`, `MOST_ENGAGED`. One batch per user per business day (`task_allotments`); a follow-up or status change on the lead marks its row `DONE`, untouched rows become `EXPIRED` the next day.

### 9.2 Trip planner

| Method | Endpoint | Roles | Description |
|---|---|---|---|
| `GET` | `/trips/places?q=` | ADMIN, MANAGER, CALLER | From / To / stop search: the org's located lead cities, then towns from OpenStreetMap (Photon) |
| `GET` | `/trips/cities?leadFilter=` | ADMIN, MANAGER, CALLER | Every located lead city with counts `{ total, open, converted, due, value }`; `notOnMap` lists cities not placed yet |
| `POST` | `/trips/plan` | ADMIN, MANAGER, CALLER | `{ stops: [{ name, lat, lng }…], corridorKm?, leadFilter?, includeLost? }` → road route (OSRM); lead `cities` within `corridorKm` in travel order (`alongKm`, `offKm`, `zone`: `start` / `route` / `end`); `detours` up to 120 km off the road with rough `extraKm` / `extraMin`, most leads per extra km first |
| `POST` | `/trips/optimise` | ADMIN, MANAGER, CALLER | `{ stops }` (2–25) → the same stops in the shortest driving order, first and last kept (OSRM trip service; nearest-next if unreachable), with `before` / `after` km and minutes |
| `POST` | `/trips/leads` | ADMIN, MANAGER, CALLER | `{ cityIds, leadFilter? }` → your leads grouped by city, in that order |
| `GET` | `/trips/share-candidates` | ADMIN, MANAGER, CALLER | Active people in the org a trip can be shared with |
| `GET/POST` | `/trips` | list: all roles · save: lead roles | Trips you planned or that were shared with you (Admin: all) / save one |
| `GET` | `/trips/:id`, `/trips/:id/leads` | planner, Admin, people it is shared with | The trip; its leads as the planner sees them |
| `PATCH/DELETE` | `/trips/:id` | planner or Admin | Change (new stops re-route) / delete (visit tasks stay) |
| `POST` | `/trips/:id/share` | planner or Admin | `{ userIds }` replaces the list; newly added people get `TRIP_SHARED` |
| `POST` | `/trips/:id/tasks` | planner, Admin, people it is shared with | `{ userId? }` → one `SITE_VISIT` task per lead, due 11:00 IST on the trip day; people it is shared with can only take it on themselves; repeats skip leads already tasked |
| `GET` | `/cities` | ADMIN | Lead cities with map location, `geoStatus`, `aliases`, lead count |
| `PATCH` | `/cities/:id` | ADMIN | `{ name?, lat?, lng? }` — rename and/or place by hand (`MANUAL`); renaming onto an existing city merges them |
| `POST` | `/cities/:id/locate` | ADMIN | Look it up again |

`leadFilter`: `OPEN` (default), `CONVERTED` (customers) or `ALL` (both); `includeLost: true` adds LOST leads (saved on the trip). Sharing a trip shows the people it is shared with the trip's leads (name, phone, address, requirement) as its planner sees them — delivery partners included — but opening a lead still follows the usual lead scope.

City locations: every 20 s `CityGeocodingService` takes a few `PENDING` cities (English-script names first) and (1) merges a city that sounds like one already located in the org (`phoneticKey`: "Devas" ≈ "Dewas" ≈ "देवास"), else (2) searches Nominatim for towns/villages in the org's state, then (3) sound-alike spelling variants (v↔w, ee↔i, doubled letters…). Matches more than 400 km from the org's base (the median of its located cities, or its own city) are ignored. A corrected spelling renames the city — or merges it into the existing one — keeps the typed spelling in `aliases`, and renames its leads; OSM's alternate names don't rename ("Mhow" stays Mhow). Three misses → `NOT_FOUND` for an Admin to place. Routing falls back to a straight line (`routeSource: "straight"`) when OSRM is unreachable. Base URLs: `NOMINATIM_URL`, `PHOTON_URL`, `OSRM_URL` (public OSM servers by default — fine for an office's use; host your own for heavy traffic).

> **No money in the API.** `estimatedValue` (leads), `price` / `costPrice` (products) and `autoAllotMinValue` (task allotment) stay in the database but are stripped from every response (`MoneyFieldsInterceptor`) and rejected in request bodies. Money columns in lead sheets / uploads (Value, Amount, Price, Budget…) are not kept.

## 10. Lead sources and webhooks

Every source calls `LeadIngestionService.ingest()` (DB doc §5): phone normalized to E.164 (default +91; invalid → rejected), open lead with the same phone → `RE_ENQUIRY`, else create lead + attribution + `CREATED` activity, then allocate (explicit → `MANUAL`, Caller/Manager creator → `SELF`, else round robin) and notify.

### 10.1 Integrations (ADMIN; MANAGER read-only without credentials)

| Method | Endpoint | Description |
|---|---|---|
| `POST` | `/platform-integrations` | Create; returns `webhookUrl`, `samplePayload` (and `metaWebhook` for Meta) |
| `GET` | `/platform-integrations`, `/platform-integrations/:id` | List / one |
| `POST` | `/platform-integrations/:id/reveal-secret` | Re-show URL, sample payload, verify token |
| `GET` | `/platform-integrations/google-sheet-setup` | `{ serviceAccountEmail }` — who to share private sheets with (`null` = only public-link sheets) |
| `POST` | `/platform-integrations/:id/sync` | `GOOGLE_SHEET` only: read the sheet now → `{ rows, newRows, created, reEnquiries, failed }` |
| `PATCH` | `/platform-integrations/:id` | Update name, status, page id, page token, form ids, field mapping, sheet link |
| `DELETE` | `/platform-integrations/:id` | Set `INACTIVE` |

```json
POST /platform-integrations
{
  "type": "META_LEAD_FORM",
  "name": "Meta Lead Forms — Tulsi page",
  "externalAccountId": "<facebook-page-id>",
  "pageAccessToken": "<page-access-token>",
  "formIds": ["120200000000004"],
  "fieldMapping": { "full_name": "name", "phone_number": "phone", "which_product_do_you_need": "requirementNotes" }
}
```

```json
{
  "id": "…", "type": "META_LEAD_FORM", "name": "…", "status": "ACTIVE", "externalAccountId": "…", "hasPageAccessToken": true,
  "webhookUrl": "https://api.example.com/webhooks/leads/<webhookToken>",
  "samplePayload": { "name": "Sharma Hardware", "phone": "+919812345678", "…": "…" },
  "metaWebhook": { "callbackUrl": "https://api.example.com/webhooks/meta/leadgen", "verifyToken": "<token>", "note": "…" }
}
```

`type`: `META_LEAD_FORM`, `WEBHOOK_GENERIC` or `GOOGLE_SHEET`. The page token is encrypted at rest and never returned.

**Google Sheet sources** (`type: GOOGLE_SHEET`, required `sheetUrl`; `#gid=` picks the tab). With `GOOGLE_SERVICE_ACCOUNT_EMAIL` / `_PRIVATE_KEY` set, the sheet is read through the Sheets API as that service account (share it with that email as Viewer — it can stay private); if the account may not open it, or none is configured, the public CSV export is used ("Anyone with the link can view"). The server reads the tab every 2 minutes (and right after create/update), reads it with the Excel-import header names (Name, Phone / Mobile No., Email, City, …) and ingests every row not seen before with source `GOOGLE_SHEET` (columns that aren't a lead field go to `customFields` under their header) — so all existing rows on connect, then new ones. Each row is a `WebhookEvent` keyed on its mobile number (+ a Timestamp / created_time column if present): editing or re-sorting the sheet doesn't re-import, a bad row is retried once fixed. More than 20 new rows in one read are ingested without per-lead notifications. A read failure (not shared, not found, no headers) sets `status: ERROR` and `config.lastSyncError`; the next good read clears it. `config` also carries `lastSyncedAt` and `rowCount`. The sheet link is a credential: Managers get `config` without `sheetUrl`/`spreadsheetId`.

### 10.2 Common lead URL — `POST /webhooks/leads/:webhookToken` (public)

For n8n / Pabbly / Zapier / Make relaying Meta form leads, and website forms. Only `name` and `phone` are required; unknown fields are ignored.

```json
{
  "name": "Sharma Hardware", "phone": "+919812345678", "email": "sharma@example.com",
  "city": "Indore", "pincode": "452001", "customerType": "DEALER", "requirement": "18mm BWP 8x4, 50 sheets",
  "campaign_id": "…", "campaign_name": "Plywood Leads Oct", "adset_id": "…", "adset_name": "…",
  "ad_id": "…", "ad_name": "…", "form_id": "…", "form_name": "Bulk Enquiry Form",
  "leadgen_id": "120200000000005",
  "extra": { "preferred_brand": "Century" }
}
```

| Response | Meaning |
|---|---|
| `200 { "status": "received", "eventId" }` | Stored as a `WebhookEvent`, processed right after the response |
| `200 { "status": "duplicate", "eventId" }` | Same `leadgen_id` already received — stored as a `DUPLICATE` event, no new lead |
| `400 { "message": [...], "eventId" }` | Invalid payload (event kept as `FAILED`) |
| `404` | Unknown or inactive token |

Source: `META_LEAD_FORM` for a Meta-form integration or when form/ad/leadgen ids are present, otherwise `WEBSITE`. `extra` → `customFields`; campaign/ad/form fields → `LeadAdAttribution`.

### 10.3 Native Meta Lead Ads — `/webhooks/meta/leadgen` (public)

- `GET ?hub.mode=subscribe&hub.verify_token=…&hub.challenge=…` → echoes the challenge when the token is `META_VERIFY_TOKEN` or an integration's `verifyToken`; else `403`.
- `POST` — must carry `X-Hub-Signature-256` signed with `META_APP_SECRET` (else `401`). Each `leadgen` change is routed by `page_id` → `Integration.externalAccountId`, stored as a `WebhookEvent` (`externalId = leadgen_id`), answered `200 { status, received, duplicates, unrouted }`, then processed: the lead's `field_data` is fetched from the Graph API with the integration's page token and mapped through `config.fieldMapping` (then Meta's standard keys); unmapped answers go to `customFields`.

### 10.4 WhatsApp Cloud API (RCRM module, unchanged)

| Method | Endpoint | Roles | Description |
|---|---|---|---|
| `GET` · `POST` | `/webhooks/whatsapp/:slug` | Public (Meta) | Verification handshake · signed message/status webhook |
| `POST/GET/PATCH/DELETE` | `/integrations/whatsapp` (+ `/enable`, `/reveal-verify-token`, `/permanent`) | ADMIN | Connect the WABA number |
| `GET` | `/whatsapp/inbox`, `/whatsapp/templates` | Lead-scoped | Inbox (chats of the leads the caller can see), approved templates |
| `GET` | `/leads/:leadId/whatsapp/messages`, `/leads/:leadId/whatsapp/messages/:messageId/media` | Lead-scoped | Chat history, media download |
| `POST` | `/leads/:leadId/whatsapp/messages`, `/media`, `/template`, `/read` | Lead-scoped | Send text / media / template, mark read (also sends WhatsApp read receipts to the customer). Text and media take an optional `replyToMessageId` (quoted reply). Media accepts image JPG/PNG ≤5 MB, video MP4/3GP ≤16 MB, audio MP3/M4A/AAC/AMR/OGG ≤16 MB, documents PDF/Word/Excel/PowerPoint/TXT/CSV ≤50 MB — only while the 24-hour window is open |
| `POST` | `/leads/:leadId/whatsapp/messages/:messageId/reaction` | Lead-scoped | Emoji reaction on a customer message (`{ emoji }`, empty clears); 24-hour window applies |
| `GET` | `/whatsapp/ad-sources` | ADMIN | Click-to-WhatsApp ads seen so far |
| — | `/whatsapp/debug/*` | ADMIN | Debug console |

A first message from a new number (or a fresh ad tap) goes through `ingest()`: with a `referral` → `WHATSAPP_CTWA` + `LeadAdAttribution` (ad id, `ctwa_clid`, headline, body, media, raw referral); without → `WHATSAPP_ORGANIC`. The conversation is the lead (messages carry `leadId`), so its assignee is the lead's assignee. Later messages from an open lead with a thread stay on that lead.

## 11. Notifications and tasks (RCRM, kept)

| Method | Endpoint | Description |
|---|---|---|
| `GET` | `/notifications`, `/notifications/unread-count` | Bell |
| `PATCH` | `/notifications/:id/read`, `/notifications/read-all` | Mark read |
| `GET/POST` | `/notifications/push/public-key`, `/push/subscribe`, `/push/unsubscribe`, `/push/test` | Web push |
| `GET/PATCH` | `/notifications/email-preference` | The caller's own email on/off (`{ enabled }`) |
| `GET/PATCH` | `/settings/notifications` | ADMIN: which types are emailed (`{ emailNotificationTypes: [...] }`; default `LEAD_ASSIGNED`, `TASK_ASSIGNED`, `TASK_REMINDER`, `TASK_ALLOTTED`) |
| `POST/GET/PATCH/DELETE` | `/tasks`, `/tasks/me`, `/tasks/assigned-by-me`, `/tasks/:id`, `/tasks/:id/complete` | Personal / assigned tasks with reminders |

Lead events are delivered the RCRM way — notification rows (bell) + web push, no socket: new lead → org Admins + the assignee's Manager (`LEAD_CAPTURED`) and the assignee (`LEAD_ASSIGNED`); reassignment → new assignee; field edits → Admins + assignee + their Manager (`LEAD_UPDATED`); re-enquiry and manager notes → assignee.

Email: every minute `EmailNotificationService` claims un-emailed notification rows (`emailedAt IS NULL`, `FOR UPDATE SKIP LOCKED`) and sends each active, verified user who keeps emails on one email for the types their org picked — the update itself, or a digest (up to 10 listed) when several arrived together. Rows older than 6 hours, or when SMTP isn't configured, are only marked. Links use the last `CORS_ORIGINS` entry as the frontend URL.

## 12. Inventory (products + stock)

Tables `products` and `stock_movements` (migration `inventory_products`). Read: every org role. Write: ADMIN, MANAGER, WAREHOUSE_STAFF. Delete: ADMIN, MANAGER.

| Method | Endpoint | Description |
|---|---|---|
| `GET` | `/inventory/products?search&category&lowStock=true&page&pageSize` | List, paginated `{ items, total, page, pageSize }`. `search` matches name/SKU/brand, and name/brand across Hindi/English spellings |
| `GET` | `/inventory/summary` | `{ totalProducts, totalUnits, stockValue, lowStock, outOfStock, byCategory }` |
| `GET` | `/inventory/products/:id` | One product + last 20 stock movements |
| `POST` | `/inventory/products` | Create (optional opening `stock` → `CREATED` movement) |
| `PATCH` | `/inventory/products/:id` | Edit details (not stock) |
| `PATCH` | `/inventory/products/:id/stock` | `{ change: ±n, reason: RECEIVED\|SOLD\|RETURNED\|DAMAGED\|CORRECTION, note? }` — stock never goes below 0 |
| `DELETE` | `/inventory/products/:id` | Soft delete, body `{ "confirmation": "delete" }` (frees the SKU) |
| `GET` | `/inventory/import/template` | Excel template |
| `POST` | `/inventory/import` | Multipart `file` (.xlsx/.csv, ≤ 5 MB) → `{ totalRows, created, updated, failed, issues[] }` — matched by SKU: new SKUs are created, existing ones updated |

```json
POST /inventory/products
{ "name": "Century Club Prime BWP 18mm", "sku": "CEN-BWP-18", "category": "PLYWOOD", "brand": "Century", "grade": "BWP",
  "thickness": "18mm", "size": "8x4 ft", "unit": "SHEET", "price": 3650, "costPrice": 3100, "stock": 120, "reorderLevel": 20 }
```

`category`: PLYWOOD, LAMINATE, BLOCKBOARD, MDF, HDHMR, VENEER, DOOR, HARDWARE, OTHER · `unit`: SHEET, PIECE, BOX, SQFT, KG.

## 13. Seeded accounts (`npx prisma db seed`)

The seed creates only the SUPER_ADMIN, from `SUPERADMIN_EMAIL` (default `superadmin@tulsi-erp.local`) and `SUPERADMIN_PASSWORD` (required, no default). Organizations, admins, managers and team members are all created by the Super Admin from the portal.
