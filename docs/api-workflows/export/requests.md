[Financial exports](README.md) / [API guides](../README.md)

# Create and track exports

- [Request an export](#request-an-export)
- [List requests](#list-requests)
- [Poll status](#poll-status)

## Request an export

Reference EXPORT-01

`POST /api/export`

Allows authenticated users to export their financial data (expenses, income, budgets, or all domains) in CSV or JSON format. Features intelligent routing based on candidate row counts: datasets under 5,000 rows stream immediately in the HTTP response, while large datasets (up to 200,000 rows) are queued for background generation.

### Route & Method

| Attribute | Specification |
|---|---|
| **Method** | `POST` |
| **Path** | `/api/export` |
| **Mount** | `app.use("/api", apiLimiter, apiRouter)` in `backend/app.js` |
| **Route Declaration** | `router.post('/export', verifyToken, createExport)` in `backend/Routes/api.routes.js` |
| **Middleware Chain** | `requestIdMiddleware` → `requestMetricsMiddleware` → `helmet` → `cors` → `apiLimiter` → `verifyToken` → `createExport` |
| **Authentication** | Required — Bearer JWT in `Authorization` header (`req.userId`) |
| **Request Content-Type**| `application/json` |
| **Response Modes** | Direct attachment (`200 OK`, `mode: "sync"`) OR Queued status (`202 Accepted`, `mode: "queued"`) |

### Execution Sequence

#### Stage 1: Client Submission & Mutation Hook
1. In `DataExport.js`, the user selects:
   - **Domain:** `expenses`, `income`, `budgets`, or `all`.
   - **Format:** `csv` or `json`. (Selecting `all` automatically forces and locks the format to `json`).
   - **Date Range:** `dateFrom` and `dateTo` (mandatory for `expenses`, `income`, and `all`; omitted for `budgets`).
2. `useCreateExportMutation` triggers `createExport({ domain, format, dateFrom, dateTo })` from `frontend/src/api/exportApi.js`.
3. Axios sends `POST /api/export` with `responseType: "blob"` and Bearer JWT in `Authorization` header.

#### Stage 2: Security & Input Validation
4. Express evaluates `apiLimiter` (150 req / 15 min per IP) and `verifyToken` (sets `req.userId`).
5. `createExport` controller validates:
   - `domain` and `format` must be present.
   - `domain` must be one of `expenses`, `income`, `budgets`, `all`.
   - `format` must be one of `csv`, `json`.
   - Domain `all` with `csv` is rejected with `400 INVALID_COMBINATION`.
   - For non-budget exports, `dateFrom` and `dateTo` must be valid dates and `dateFrom <= dateTo`.

#### Stage 3: Pre-Flight Row Count & Route Decision
6. Calls `countExportRows({ userId, domain, dateFrom, dateTo })`:
   - Runs `countDocuments()` queries against MongoDB (`ExpenseModel`, `IncomeModel`, and/or `BudgetModel`).
   - Does **not** load documents into memory.
7. Evaluates ceilings:
   - **If `rowCount > 200,000` (MAX_EXPORT_ROWS):** Throws `TOO_MANY_ROWS` → Returns `400 Bad Request`.
   - **If `rowCount < 5,000` (SYNC_ROW_LIMIT):** Enters **Synchronous Path** (Stage 4A).
   - **If `5,000 <= rowCount <= 200,000`:** Enters **Queued Path** (Stage 4B).

#### Stage 4A: Synchronous Path (< 5,000 Rows)
8. Calls `generateExportPayload({ userId, domain, format, dateFrom, dateTo })`:
   - Fetches matching documents.
   - Formats rupee amounts using authoritative paise arithmetic (`formatMoneyField`).
   - Sanitizes formula trigger characters (`=`, `+`, `-`, `@`, `\t`, `\r`, `\n`) with leading single quotes.
9. Creates an `ExportRequest` document with `status: "ready"`, `rowCount`, and `sizeBytes` for user audit history.
10. Sets HTTP headers:
    - `Content-Type: text/csv` or `application/json`
    - `Content-Disposition: attachment; filename="balensia-export-<domain>-<timestamp>.<format>"`
11. Returns `200 OK` with raw file content. Browser immediately downloads file.

#### Stage 4B: Queued Path (5,000 to 200,000 Rows)
12. Generates a 48-character hex `downloadToken` via `crypto.randomBytes(24).toString("hex")`.
13. Creates an `ExportRequest` document with `status: "queued"`, `userId`, `domain`, `format`, `dateFrom`, `dateTo`.
14. Returns `202 Accepted` with:
    ```json
    {
      "message": "Export queued",
      "success": true,
      "data": {
        "id": "673f...",
        "status": "queued",
        "domain": "expenses",
        "format": "csv",
        "expiresAt": null
      }
    }
    ```
15. Client displays `exportQueuedToast()` and begins polling `useExportRequestsQuery`.

### HTTP API Specification

#### Request
```http
POST /api/export HTTP/1.1
Host: api.balenisa.com
Authorization: Bearer <jwt_token>
Content-Type: application/json

{
  "domain": "expenses",
  "format": "csv",
  "dateFrom": "2026-01-01",
  "dateTo": "2026-10-31"
}
```

#### Response 200 OK (Synchronous Small Export)
```http
HTTP/1.1 200 OK
Content-Type: text/csv; charset=utf-8
Content-Disposition: attachment; filename="balensia-export-expenses-20261108-180000Z.csv"

date,name,category,amount,description
2026-10-24,Grocery Store,Groceries,1250.00,Weekly essentials
2026-10-25,Coffee Shop,Food & Drink,180.00,Latte
```

#### Response 202 Accepted (Queued Large Export)
```http
HTTP/1.1 202 Accepted
Content-Type: application/json

{
  "message": "Export queued",
  "success": true,
  "data": {
    "id": "672e819b1b81324422bb91f2",
    "status": "queued",
    "domain": "expenses",
    "format": "csv",
    "expiresAt": null
  }
}
```

#### Error Responses
- **400 MISSING_FIELDS:** `{ "message": "domain and format are required", "errorCode": "MISSING_FIELDS", "success": false }`
- **400 MISSING_DATES:** `{ "message": "Start date and end date are required", "errorCode": "MISSING_DATES", "success": false }`
- **400 INVALID_DATE_RANGE:** `{ "message": "Start date cannot be after end date", "errorCode": "INVALID_DATE_RANGE", "success": false }`
- **400 INVALID_COMBINATION:** `{ "message": "domain \"all\" can only be exported as json", "errorCode": "INVALID_COMBINATION", "success": false }`
- **400 TOO_MANY_ROWS:** `{ "message": "Requested export exceeds the maximum of 200000 rows. Narrow the date range and try again.", "errorCode": "TOO_MANY_ROWS", "success": false }`
- **401 Unauthorized:** Bearer token invalid or expired.
- **429 Too Many Requests:** IP rate limit exceeded (>150 req / 15 min).
- **500 Internal Server Error:** Unexpected database or generation error.

### Exceptions & Invariants

| Code | Invariant / Boundary | Source | Handling |
|---|---|---|---|
| **E1** | **429 Rate Limiter** | `apiLimiter` | Blocks IP after 150 requests per 15 minutes. |
| **E2** | **401 Unauthorized** | `verifyToken` | Missing/invalid JWT triggers re-authentication. |
| **E3** | **Date Validation** | `parseOptionalDate()` | `dateFrom` and `dateTo` required for expenses/income/all. Start date must be `<= end date`. |
| **E4** | **Schema Combination Guard** | `isDomainFormatCombinationValid()` | Multi-table exports (`all`) only support hierarchical JSON structures. |
| **E5** | **Pre-flight Row Ceiling** | `MAX_EXPORT_ROWS = 200,000` | Count check aborts before loading records, preventing node memory exhaustion. |
| **E6** | **CSV Formula Guard** | `sanitizeCsvCell()` | Formula trigger characters (`=`, `+`, `-`, `@`, `\t`, `\r`, `\n`) prepended with `'`. |

## List requests

Reference EXPORT-02

`GET /api/export`

Traced directly to `backend/Controllers/Export/list.js` and `backend/Services/ExportServices/exportRequestService.js`.

Retrieves the authenticated user's past and active financial export requests, ordered newest first (`createdAt: -1`). Powers the export history table in `DataExport.js`, enabling users to monitor queued progress, download completed files, or delete export records.

### Route & Method

| Attribute | Specification |
|---|---|
| **Method** | `GET` |
| **Path** | `/api/export` |
| **Mount** | `app.use("/api", apiLimiter, apiRouter)` in `backend/app.js` |
| **Route Declaration** | `router.get('/export', verifyToken, listExports)` in `backend/Routes/api.routes.js` |
| **Middleware Chain** | `requestIdMiddleware` → `requestMetricsMiddleware` → `helmet` → `cors` → `apiLimiter` → `verifyToken` → `listExports` |
| **Authentication** | Required — Bearer JWT in `Authorization` header (`req.userId`) |
| **Database Index** | Compound index on `{ userId: 1, createdAt: -1 }` on `ExportRequest` collection |

### Execution Sequence

#### Stage 1: Component Mount & Polling Setup
1. `DataExport.js` mounts in settings.
2. `useExportRequestsQuery` invokes `listExportRequests(signal)` from `frontend/src/api/exportApi.js`.
3. If any job in the list has status `queued` or `processing`, the query enables auto-polling (`refetchInterval: 3000`), automatically stopping once all jobs reach a terminal state (`ready`, `failed`, or `expired`).
4. Axios sends `GET /api/export` with Bearer token.

#### Stage 2: Security & Service Invocation
5. `apiLimiter` checks IP request quota (150 req / 15 min).
6. `verifyToken` decodes JWT and binds `req.userId`.
7. `listExports` controller delegates to `listExportRequests({ userId: req.userId })`.

#### Stage 3: Database Query & Projection
8. Queries MongoDB:
   ```javascript
   const docs = await ExportRequest.find({ userId }).sort({ createdAt: -1 }).lean();
   ```
9. Maps documents through `toSafeShape(doc)`:
   - Exposes safe fields: `id`, `domain`, `format`, `dateFrom`, `dateTo`, `status`, `rowCount`, `sizeBytes`, `fileName`, `errorMessage`, `readyAt`, `expiresAt`, `createdAt`.
   - **Internal Masking:** Server `filePath` and the raw `downloadToken` are strictly excluded from the payload.
   - **Synthesized Download Link:** `downloadUrl` is set to `/api/export/download/${doc.downloadToken}` **only** when `doc.status === "ready"`; otherwise set to `null`.

#### Stage 4: Response & UI Render
10. Controller returns `200 OK` with `{ message: "Success", success: true, data: [...] }`.
11. UI updates TanStack cache under key `queryKeys.exportRequests.all`.
12. `DataExport.js` renders the table with color-coded status badges and action menus (Download, Delete).

### HTTP API Specification

#### Request
```http
GET /api/export HTTP/1.1
Host: api.balenisa.com
Authorization: Bearer <jwt_token>
Accept: application/json
```

#### Response 200 OK
```json
{
  "message": "Success",
  "success": true,
  "data": [
    {
      "id": "672e819b1b81324422bb91f2",
      "domain": "expenses",
      "format": "csv",
      "dateFrom": "2026-01-01T00:00:00.000Z",
      "dateTo": "2026-10-31T23:59:59.999Z",
      "status": "ready",
      "rowCount": 1420,
      "sizeBytes": 84120,
      "fileName": "balensia-export-expenses-20261108-180000Z.csv",
      "errorMessage": null,
      "readyAt": "2026-11-08T18:00:05.120Z",
      "expiresAt": "2026-11-09T18:00:05.120Z",
      "createdAt": "2026-11-08T18:00:00.000Z",
      "downloadUrl": "/api/export/download/a1b2c3d4e5f60718293a4b5c6d7e8f901234567890abcdef"
    },
    {
      "id": "672e80551b81324422bb91e8",
      "domain": "all",
      "format": "json",
      "dateFrom": "2026-01-01T00:00:00.000Z",
      "dateTo": "2026-10-31T23:59:59.999Z",
      "status": "queued",
      "rowCount": null,
      "sizeBytes": null,
      "fileName": null,
      "errorMessage": null,
      "readyAt": null,
      "expiresAt": null,
      "createdAt": "2026-11-08T17:55:01.000Z",
      "downloadUrl": null
    }
  ]
}
```

### Exceptions & Invariants

| Code | Invariant / Boundary | Source | Handling |
|---|---|---|---|
| **E1** | **429 Rate Limiter** | `apiLimiter` | Standard authenticated rate limit applies. |
| **E2** | **401 Unauthorized** | `verifyToken` | Missing/expired JWT triggers login redirect. |
| **E3** | **Empty History** | `ExportRequest.find()` | Users with no export records receive `[]`; UI renders empty state. |
| **E4** | **Internal Path Masking** | `toSafeShape()` | File paths on server disk are never exposed over the wire. |
| **E5** | **Download URL Guard** | `toSafeShape()` | Download URLs are suppressed until status transitions to `ready`. |
| **E6** | **Auto-Polling** | `useExportRequestsQuery` | Polls while jobs are active (`queued` or `processing`), auto-stops when complete. |

## Poll status

Reference EXPORT-03

`GET /api/export/:id/status`

Traced directly to `backend/Controllers/Export/status.js` and `backend/Services/ExportServices/exportRequestService.js`.

Allows polling the status, metadata, and ready state of a single export request. Used by automated workers, web clients, or mobile devices to track progress when an export is queued for asynchronous generation.

### Route & Method

| Attribute | Specification |
|---|---|
| **Method** | `GET` |
| **Path** | `/api/export/:id/status` |
| **Mount** | `app.use("/api", apiLimiter, apiRouter)` in `backend/app.js` |
| **Route Declaration** | `router.get('/export/:id/status', verifyToken, getExportStatus)` in `backend/Routes/api.routes.js` |
| **Middleware Chain** | `requestIdMiddleware` → `requestMetricsMiddleware` → `helmet` → `cors` → `apiLimiter` → `verifyToken` → `getExportStatus` |
| **Authentication** | Required — Bearer JWT in `Authorization` header (`req.userId`) |
| **Path Parameter** | `:id` — MongoDB ObjectId string of the `ExportRequest` document |
| **Tenant Scoping** | Atomic filter `{ _id: id, userId: req.userId }` |

### Execution Sequence

#### Stage 1: Client Request & Parameter Extraction
1. The client issues a status query for an active export via `GET /api/export/:id/status`.
2. Axios passes the bearer token in the `Authorization` header.
3. Express routes through `apiLimiter` and `verifyToken`, populating `req.userId`.

#### Stage 2: Pre-Flight Syntax Check & Tenant Query
4. Controller checks ObjectId validity:
   ```javascript
   if (!mongoose.Types.ObjectId.isValid(id)) {
     return res.status(404).json({ message: "Export request not found", success: false });
   }
   ```
   *Syntactically invalid ObjectIds return `404 Not Found` immediately, avoiding database round trips or cast exceptions.*
5. Service executes atomic tenant-scoped read:
   ```javascript
   const doc = await ExportRequest.findOne({ _id: id, userId }).lean();
   ```
6. **Information-Leakage Defense:** If the document does not exist, **or** if it exists but belongs to a different user, both cases return `null` and map to `404 Export request not found`.

#### Stage 3: Projection & State Resolution
7. Passes document to `toSafeShape(doc)`:
   - Sets `downloadUrl` only when `status === "ready"`.
   - Strips internal `filePath` and raw `downloadToken`.
   - If `status === "failed"`, includes sanitized `errorMessage`.
8. Returns `200 OK` with `{ message: "Success", success: true, data: { ... } }`.
9. Client updates UI status badge and enables the Download button upon reaching `ready`.

### HTTP API Specification

#### Request
```http
GET /api/export/672e819b1b81324422bb91f2/status HTTP/1.1
Host: api.balenisa.com
Authorization: Bearer <jwt_token>
Accept: application/json
```

#### Response 200 OK (Status: Ready)
```json
{
  "message": "Success",
  "success": true,
  "data": {
    "id": "672e819b1b81324422bb91f2",
    "domain": "expenses",
    "format": "csv",
    "dateFrom": "2026-01-01T00:00:00.000Z",
    "dateTo": "2026-10-31T23:59:59.999Z",
    "status": "ready",
    "rowCount": 1420,
    "sizeBytes": 84120,
    "fileName": "balensia-export-expenses-20261108-180000Z.csv",
    "errorMessage": null,
    "readyAt": "2026-11-08T18:00:05.120Z",
    "expiresAt": "2026-11-09T18:00:05.120Z",
    "createdAt": "2026-11-08T18:00:00.000Z",
    "downloadUrl": "/api/export/download/a1b2c3d4e5f60718293a4b5c6d7e8f901234567890abcdef"
  }
}
```

#### Response 200 OK (Status: Processing)
```json
{
  "message": "Success",
  "success": true,
  "data": {
    "id": "672e819b1b81324422bb91f2",
    "domain": "expenses",
    "format": "csv",
    "dateFrom": "2026-01-01T00:00:00.000Z",
    "dateTo": "2026-10-31T23:59:59.999Z",
    "status": "processing",
    "rowCount": null,
    "sizeBytes": null,
    "fileName": null,
    "errorMessage": null,
    "readyAt": null,
    "expiresAt": null,
    "createdAt": "2026-11-08T18:00:00.000Z",
    "downloadUrl": null
  }
}
```

#### Response 404 Not Found
```json
{
  "message": "Export request not found",
  "success": false
}
```

### Exceptions & Invariants

| Code | Invariant / Boundary | Source | Handling |
|---|---|---|---|
| **E1** | **429 Rate Limiter** | `apiLimiter` | Blocks excessive polling rates (>150 req / 15 min). |
| **E2** | **401 Unauthorized** | `verifyToken` | Missing/expired JWT triggers immediate rejection. |
| **E3** | **Malformed ObjectId Guard** | `ObjectId.isValid(id)` | Invalid ID syntax returns 404 without querying Mongo. |
| **E4** | **Foreign Request Defense** | `findOne({ _id, userId })` | Documents belonging to other tenants return identical 404. |
| **E5** | **Nonexistent ID** | `findOne({ _id, userId })` | Unknown ID returns identical 404. |
| **E6** | **Sanitized Failure Message** | `toSafeShape()` | Failed jobs hide raw backend exceptions behind generic messages. |
