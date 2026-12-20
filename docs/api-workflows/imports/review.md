[CSV imports](README.md) / [API guides](../README.md)

# Find sessions and review rows

- [List sessions](#list-sessions)
- [Read a session](#read-a-session)
- [Resolve a row](#resolve-a-row)

## List sessions

Reference IMPORT-03

`GET /api/imports/sessions`

Traced directly to `backend/Controllers/ImportControllers/listSessions.js` and `backend/Services/ImportServices/importSessionService.js`.

Retrieves the authenticated user's past and in-flight CSV import sessions, sorted newest first (`createdAt: -1`). Employs a lightweight projection (`toSafeListShape`) that strips the heavy 5,000-row `rows` array and computes a top-level `rowCount`, allowing users to resume in-flight preview sessions or review past import audit logs.

### Route & Method

| Attribute | Specification |
|---|---|
| **Method** | `GET` |
| **Path** | `/api/imports/sessions` |
| **Mount** | `app.use("/api", apiLimiter, apiRouter)` in `backend/app.js` |
| **Route Declaration** | `router.get('/imports/sessions', verifyToken, listImportSessionsController)` in `backend/Routes/api.routes.js` |
| **Middleware Chain** | `requestIdMiddleware` → `requestMetricsMiddleware` → `helmet` → `cors` → `apiLimiter` → `verifyToken` → `listImportSessionsController` |
| **Authentication** | Required — Bearer JWT in `Authorization` header (`req.userId`) |
| **Database Index** | Compound index on `{ userId: 1, createdAt: -1 }` on `ImportSession` collection |
| **Query Limit** | Capped at 50 sessions (`.limit(50)`) |

### Execution Sequence

#### Stage 1: Component Mount & Network Request
1. In `ImportHistory.js` or the Import modal history tab, the client requests the user's past imports.
2. `listImportSessions()` in `frontend/src/api/importsApi.js` executes:
   ```javascript
   const { data } = await api.get("/api/imports/sessions", { signal });
   ```
3. Axios attaches the bearer JWT token in the `Authorization` header.

#### Stage 2: Security & Controller Delegation
4. Express evaluates `apiLimiter` and `verifyToken`, setting `req.userId`.
5. `listImportSessionsController` calls `listImportSessionsSafeShape({ userId: req.userId })`.

#### Stage 3: Database Query & Lightweight Projection
6. Queries MongoDB:
   ```javascript
   const docs = await ImportSession.find({ userId }).sort({ createdAt: -1 }).limit(50);
   ```
7. Maps each document through `toSafeListShape(sessionDoc)`:
   - Strips the full `rows` array.
   - Calculates `rowCount = sessionDoc.rows.length`.
   - Exposes safe fields: `id`, `originalFilename`, `columnMapping`, `status`, `committedAt`, `committedCount`, `skippedCount`, `createdAt`, `rowCount`.

#### Stage 4: Response & UI Render
8. Controller returns `200 OK` with `{ success: true, data: [...] }`.
9. UI renders history cards with color-coded status badges:
   - `previewing`: Yellow / Amber (Clicking resumes review in `ImportWizard`).
   - `committing`: Blue spinner.
   - `committed`: Green badge with `committedCount` / `skippedCount`.
   - `expired`: Gray badge (abandoned sessions cleaned by retention sweep).

### HTTP API Specification

#### Request
```http
GET /api/imports/sessions HTTP/1.1
Host: api.balenisa.com
Authorization: Bearer <jwt_token>
Accept: application/json
```

#### Response 200 OK
```json
{
  "success": true,
  "data": [
    {
      "id": "672e85001b81324422bb9210",
      "originalFilename": "october_transactions.csv",
      "columnMapping": {
        "date": "Date",
        "amount": "Amount",
        "merchant": "Payee",
        "category": "Category"
      },
      "status": "committed",
      "committedAt": "2026-11-08T18:20:00.000Z",
      "committedCount": 42,
      "skippedCount": 3,
      "createdAt": "2026-11-08T18:15:00.000Z",
      "rowCount": 45
    },
    {
      "id": "672e87501b81324422bb9230",
      "originalFilename": "november_statement.csv",
      "columnMapping": {
        "date": "TxnDate",
        "amount": "Debit",
        "merchant": "Narration"
      },
      "status": "previewing",
      "committedAt": null,
      "committedCount": 0,
      "skippedCount": 0,
      "createdAt": "2026-11-08T18:30:00.000Z",
      "rowCount": 18
    }
  ]
}
```

### Exceptions & Invariants

| Code | Invariant / Boundary | Source | Handling |
|---|---|---|---|
| **E1** | **429 Rate Limiter** | `apiLimiter` | Standard authenticated rate limiting. |
| **E2** | **401 Unauthorized** | `verifyToken` | Missing token rejects before database query. |
| **E3** | **Empty History** | `ImportSession.find()` | Users with no past imports receive `[]`; UI renders empty state. |
| **E4** | **Heavy Payload Stripping** | `toSafeListShape()` | Rows array is excluded, preserving bandwidth and client memory. |
| **E5** | **Resume Preview Sessions** | UI state | Clicking a `previewing` session reopens it directly in Step 3. |
| **E6** | **50-Session Limit** | `.limit(50)` | Caps query results to the newest 50 sessions. |

## Read a session

Reference IMPORT-04

`GET /api/imports/sessions/:id`

Traced directly to `backend/Controllers/ImportControllers/getSession.js` and `backend/Services/ImportServices/importSessionService.js`.

Retrieves the complete data payload of a single import session, including all original and mapped row fields, validation errors, duplicate candidate links, and category suggestions. Powers Step 3 (Review & Edit) of the import wizard.

### Route & Method

| Attribute | Specification |
|---|---|
| **Method** | `GET` |
| **Path** | `/api/imports/sessions/:id` |
| **Mount** | `app.use("/api", apiLimiter, apiRouter)` in `backend/app.js` |
| **Route Declaration** | `router.get('/imports/sessions/:id', verifyToken, getImportSessionController)` in `backend/Routes/api.routes.js` |
| **Middleware Chain** | `requestIdMiddleware` → `requestMetricsMiddleware` → `helmet` → `cors` → `apiLimiter` → `verifyToken` → `getImportSessionController` |
| **Authentication** | Required — Bearer JWT in `Authorization` header (`req.userId`) |
| **Path Parameter** | `:id` — MongoDB ObjectId string of the `ImportSession` document |
| **Tenant Scoping** | Atomic filter `{ _id: id, userId: req.userId }` |

### Execution Sequence

#### Stage 1: Wizard Mount / Resume & Query
1. In `ImportWizard.js`, the wizard mounts with an active `sessionId` (or resumes an existing session from history).
2. `useImportSessionQuery(id)` executes `getImportSession(id)` in `frontend/src/api/importsApi.js`.
3. Axios issues `GET /api/imports/sessions/:id` with Bearer token.

#### Stage 2: Security & ObjectId Pre-Validation
4. Express evaluates `apiLimiter` and `verifyToken`, populating `req.userId`.
5. `getImportSessionController` verifies ObjectId format:
   ```javascript
   if (!mongoose.Types.ObjectId.isValid(id)) {
     return res.status(404).json(NOT_FOUND_RESPONSE);
   }
   ```
   *Syntactically invalid ObjectIds return `404 Not Found` immediately.*

#### Stage 3: Tenant-Scoped Query & Projection
6. Calls `getImportSessionSafeShape({ userId: req.userId, sessionId: id })`:
   ```javascript
   const doc = await ImportSession.findOne({ _id: sessionId, userId });
   ```
7. **Cross-Tenant Information Guard:** If the document does not exist, or exists under a different `userId`, returns `null` and controller returns `404 Import session not found.`.
8. Maps document to `toSafeShape(sessionDoc)`:
   - Includes metadata: `id`, `originalFilename`, `columnMapping`, `status`, `committedAt`, `committedCount`, `skippedCount`, `createdAt`.
   - Maps `rows`: `rowIndex`, `raw`, `mapped` (`expenseName`, `expenseAmount`, `expenseDate`, `expenseCategory`), `validationErrors`, `duplicateCandidateExpenseId`, `suggestedCategory`, `decision`, `committedExpenseId`.

#### Stage 4: Response & Review Grid Render
9. Controller returns `200 OK` with `{ success: true, data: session }`.
10. `ImportWizard.js` renders Step 3:
    - Interactive review table displaying each row's original and mapped values.
    - Warning chips for rows with `validationErrors` (`MISSING_DATE`, etc.).
    - Warning badge and link for rows matching `duplicateCandidateExpenseId`.
    - Suggested category pill for quick acceptance.
    - Decision toggle buttons (Accept / Skip).

### HTTP API Specification

#### Request
```http
GET /api/imports/sessions/672e85001b81324422bb9210 HTTP/1.1
Host: api.balenisa.com
Authorization: Bearer <jwt_token>
Accept: application/json
```

#### Response 200 OK
```json
{
  "success": true,
  "data": {
    "id": "672e85001b81324422bb9210",
    "originalFilename": "october_transactions.csv",
    "columnMapping": {
      "date": "Date",
      "amount": "Amount",
      "merchant": "Payee",
      "category": "Category"
    },
    "status": "previewing",
    "committedAt": null,
    "committedCount": 0,
    "skippedCount": 0,
    "createdAt": "2026-11-08T18:15:00.000Z",
    "rows": [
      {
        "rowIndex": 0,
        "raw": ["2026-10-01", "Supermarket", "1540.00", "Groceries"],
        "mapped": {
          "expenseName": "Supermarket",
          "expenseAmount": 1540.00,
          "expenseDate": "2026-10-01",
          "expenseCategory": "Groceries"
        },
        "validationErrors": [],
        "duplicateCandidateExpenseId": null,
        "suggestedCategory": "Groceries",
        "decision": "pending",
        "committedExpenseId": null
      },
      {
        "rowIndex": 1,
        "raw": ["2026-10-02", "Electric Utility", "2100.50", "Bills"],
        "mapped": {
          "expenseName": "Electric Utility",
          "expenseAmount": 2100.50,
          "expenseDate": "2026-10-02",
          "expenseCategory": "Bills"
        },
        "validationErrors": [],
        "duplicateCandidateExpenseId": "671e72001b81324422bb8901",
        "suggestedCategory": "Utilities",
        "decision": "pending",
        "committedExpenseId": null
      }
    ]
  }
}
```

#### Response 404 Not Found
```json
{
  "success": false,
  "message": "Import session not found.",
  "errorCode": "NOT_FOUND"
}
```

### Exceptions & Invariants

| Code | Invariant / Boundary | Source | Handling |
|---|---|---|---|
| **E1** | **429 Rate Limiter** | `apiLimiter` | Standard authenticated rate limiting. |
| **E2** | **401 Unauthorized** | `verifyToken` | Missing token rejects before session lookup. |
| **E3** | **Malformed ObjectId Check** | `ObjectId.isValid(id)` | Invalid ID syntax returns 404 without querying Mongo. |
| **E4** | **Foreign Session Defense** | `findOne({ _id, userId })` | Mismatched tenant returns identical 404. |
| **E5** | **Nonexistent Session** | `findOne({ _id, userId })` | Unknown ID returns identical 404. |
| **E6** | **Validation Highlighting** | `validationErrors[]` | Highlights rows requiring manual correction in UI. |

## Resolve a row

Reference IMPORT-05

`PATCH /api/imports/sessions/:id/rows/:rowIndex`

Traced directly to `backend/Controllers/ImportControllers/decideRow.js` and `backend/Services/ImportServices/importSessionService.js`.

Updates the user decision (`accept` or `skip`) on an individual staged row in an in-flight import session. Enforces session state locking (only allowed while in `status: "previewing"`) and array index boundary validation. Returns the complete updated session payload for instantaneous UI synchronization.

### Route & Method

| Attribute | Specification |
|---|---|
| **Method** | `PATCH` |
| **Path** | `/api/imports/sessions/:id/rows/:rowIndex` |
| **Mount** | `app.use("/api", apiLimiter, apiRouter)` in `backend/app.js` |
| **Route Declaration** | `router.patch('/imports/sessions/:id/rows/:rowIndex', verifyToken, decideImportRowController)` in `backend/Routes/api.routes.js` |
| **Middleware Chain** | `requestIdMiddleware` → `requestMetricsMiddleware` → `helmet` → `cors` → `apiLimiter` → `verifyToken` → `decideImportRowController` |
| **Authentication** | Required — Bearer JWT in `Authorization` header (`req.userId`) |
| **Path Parameters** | `:id` (Session ObjectId), `:rowIndex` (0-based integer position) |
| **Allowed Decisions** | `"accept"`, `"skip"` |

### Execution Sequence

#### Stage 1: UI Row Decision Toggle
1. In `ImportWizard.js` Step 3 (Review), the user clicks the "Accept" or "Skip" toggle button for row `N`.
2. `useDecideImportRowMutation` triggers optimistic client state updates to keep UI interactions lag-free.
3. Invokes `decideImportRow(id, rowIndex, decision)` from `frontend/src/api/importsApi.js`.
4. Axios issues `PATCH /api/imports/sessions/:id/rows/:rowIndex` with `{ decision }`.

#### Stage 2: Security & Validation
5. `apiLimiter` and `verifyToken` validate the request and bind `req.userId`.
6. Validates ObjectId syntax for `:id` (`404` if malformed).
7. `assertValidDecision(decision)`:
   - Valid targets: `["accept", "skip"]`.
   - Any other value (including `"pending"`) returns `400 IMPORT_INVALID_DECISION`.

#### Stage 3: Tenant Query & State Guard
8. Queries MongoDB:
   ```javascript
   const doc = await ImportSession.findOne({ _id: sessionId, userId });
   ```
   *Returns `404 IMPORT_SESSION_NOT_FOUND` if session does not exist or belongs to another user.*
9. **Status Lock:**
   ```javascript
   if (doc.status !== IMPORT_SESSION_STATUSES.PREVIEWING) {
     throw makeError("Import session is not in the previewing state.", ERROR_CODES.SESSION_NOT_PREVIEWING);
   }
   ```
   *If the session is already `committing`, `committed`, or `expired`, returns `409 Conflict`.*

#### Stage 4: Array Bounds Check & Persistence
10. Validates `rowIndex`:
    - Must be an integer and `0 <= index < doc.rows.length`.
    - If out of bounds, returns `404 IMPORT_ROW_NOT_FOUND`.
11. Updates targeted row decision:
    ```javascript
    doc.rows[index].decision = decision;
    await doc.save();
    ```

#### Stage 5: Response & Counter Synchronization
12. Controller returns `200 OK` with the complete updated session safe shape.
13. UI syncs React state, updates the total "Accepted" / "Skipped" transaction counters, and dynamically enables the Commit button if `acceptedCount > 0`.

### HTTP API Specification

#### Request
```http
PATCH /api/imports/sessions/672e85001b81324422bb9210/rows/1 HTTP/1.1
Host: api.balenisa.com
Authorization: Bearer <jwt_token>
Content-Type: application/json

{
  "decision": "accept"
}
```

#### Response 200 OK
```json
{
  "success": true,
  "data": {
    "id": "672e85001b81324422bb9210",
    "status": "previewing",
    "committedAt": null,
    "committedCount": 0,
    "skippedCount": 0,
    "rows": [
      {
        "rowIndex": 0,
        "raw": ["2026-10-01", "Supermarket", "1540.00", "Groceries"],
        "mapped": {
          "expenseName": "Supermarket",
          "expenseAmount": 1540.00,
          "expenseDate": "2026-10-01",
          "expenseCategory": "Groceries"
        },
        "validationErrors": [],
        "duplicateCandidateExpenseId": null,
        "suggestedCategory": "Groceries",
        "decision": "pending",
        "committedExpenseId": null
      },
      {
        "rowIndex": 1,
        "raw": ["2026-10-02", "Electric Utility", "2100.50", "Bills"],
        "mapped": {
          "expenseName": "Electric Utility",
          "expenseAmount": 2100.50,
          "expenseDate": "2026-10-02",
          "expenseCategory": "Bills"
        },
        "validationErrors": [],
        "duplicateCandidateExpenseId": "671e72001b81324422bb8901",
        "suggestedCategory": "Utilities",
        "decision": "accept",
        "committedExpenseId": null
      }
    ]
  }
}
```

#### Error Responses
- **400 IMPORT_INVALID_DECISION:** `{ "success": false, "message": "decision must be one of: accept, skip.", "errorCode": "IMPORT_INVALID_DECISION" }`
- **404 IMPORT_SESSION_NOT_FOUND:** `{ "success": false, "message": "Import session not found.", "errorCode": "IMPORT_SESSION_NOT_FOUND" }`
- **404 IMPORT_ROW_NOT_FOUND:** `{ "success": false, "message": "Row index is out of bounds for this session.", "errorCode": "IMPORT_ROW_NOT_FOUND" }`
- **409 IMPORT_SESSION_NOT_PREVIEWING:** `{ "success": false, "message": "Import session is not in the previewing state.", "errorCode": "IMPORT_SESSION_NOT_PREVIEWING" }`

### Exceptions & Invariants

| Code | Invariant / Boundary | Source | Handling |
|---|---|---|---|
| **E1** | **429 Rate Limiter** | `apiLimiter` | Standard authenticated rate limiting. |
| **E2** | **401 Unauthorized** | `verifyToken` | Missing token rejects immediately. |
| **E3** | **Decision Enum Check** | `assertValidDecision()` | Restricts targets strictly to `accept` and `skip`. |
| **E4** | **Status Guard** | `status === 'previewing'` | Disallows mutations on committing or committed sessions. |
| **E5** | **Bounds Check** | `0 <= index < len` | Out-of-bounds indices return 404 rather than array exceptions. |
| **E6** | **Tenant Scoping** | `findOne({ _id, userId })` | Prevents modifying rows belonging to other users. |
