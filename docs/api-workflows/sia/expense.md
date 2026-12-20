[SIA assistant](README.md) / [API guides](../README.md)

# Parse expense drafts

## Draft an expense

Reference SIA-API-07

`POST /sia/parse-expense`

Traced directly to [`backend/Routes/sia.routes.js`](../../../backend/Routes/sia.routes.js), [`backend/Controllers/SiaControllers/parseExpense.js`](../../../backend/Controllers/SiaControllers/parseExpense.js), [`backend/sia/naturalLanguageExpenseService.js`](../../../backend/sia/naturalLanguageExpenseService.js), [`backend/sia/readiness.js`](../../../backend/sia/readiness.js), [`backend/sia/siaPreferenceService.js`](../../../backend/sia/siaPreferenceService.js), and [`frontend/src/api/siaApi.js`](../../../frontend/src/api/siaApi.js).

Extracts structured expense fields from arbitrary, unformatted natural language text input (e.g., *"spent 450 on lunch yesterday with team"*).
- Strictly read-only suggestion pipeline: never writes or creates an expense record in the database. Instead, produces a structured draft (`expenseName`, `expenseCategory`, `expenseAmount`, `expenseDate`, `expenseDescription`, `needsReview`, `fieldConfidence`) that the frontend uses to pre-fill the existing Add Expense form.
- Safe human-in-the-loop: the user retains full review, edit, and confirmation control prior to standard expense creation.
- Dedicated rate limiting (`expenseParseLimiter`): protects LLM quota from automated abuse.
- User preference & readiness enforcement: enforces the master SIA enable/disable toggle and provider readiness before calling inference.
- Bounded input: strictly caps input text at 200 characters to prevent prompt injection and token runaway.
- Graceful degradation: unparseable text returns `COULD_NOT_PARSE` with helpful hints rather than throwing an exception.

### Route & Method

| Attribute | Specification |
|---|---|
| **Method** | `POST` |
| **Path** | `/sia/parse-expense` |
| **Mount** | `app.use("/sia", apiLimiter, siaRouter)` in `backend/app.js` |
| **Route Declaration** | `router.post("/parse-expense", verifyToken, expenseParseLimiter, parseExpense)` in `backend/Routes/sia.routes.js` |
| **Middleware Chain** | `requestIdMiddleware` → `requestMetricsMiddleware` → `cors` → `verifyToken` → `expenseParseLimiter` → `parseExpense` |
| **Authentication** | Required — Bearer JWT in `Authorization` header (`req.userId`) |
| **Rate Limiting** | `expenseParseLimiter` (dedicated paid LLM rate limit) |
| **Frontend Call** | `parseExpenseText(text)` in `frontend/src/api/siaApi.js` / `useParseExpenseMutation` |

### Execution Sequence

#### Stage 1: UI Trigger & Security Gate
1. User types or pastes an expense sentence into the natural language quick-add bar on the Expenses page or SIA drawer.
2. `useParseExpenseMutation` executes `POST /sia/parse-expense` with `{ text }`.
3. `verifyToken` validates JWT signature and binds `req.userId`.
4. `expenseParseLimiter` enforces rate limiting.

#### Stage 2: Readiness & Input Validation
5. `isSiaReady()` checks model provider readiness. If unready, halts with `503 Service Unavailable`.
6. Checks user preference via `safeIsSiaEnabledForUser(req.userId)`. If disabled, returns `403 Forbidden` (`SIA_DISABLED_BY_USER`).
7. Validates `text`:
   - Must be a non-empty string (`400 Bad Request` if missing).
   - Trimmed length must be $\le 200$ characters (`400 Bad Request` if exceeded).

#### Stage 3: LLM Extraction & Field Normalization
8. Calls `parseExpenseFromText({ userId, text, now, timeZone })`:
   - Extracts date relative to user time zone (resolving terms like *"yesterday"*, *"last Friday"*, or specific dates).
   - Maps category to canonical application categories (`Food & Dining`, `Groceries`, `Transport`, `Entertainment`, `Utilities`, etc.).
   - Computes confidence scores for each extracted field (`fieldConfidence`).
9. If model is unable to detect an expense amount or core intent:
   - Returns `200 OK` with `{ success: false, code: "COULD_NOT_PARSE", message: "Couldn't confidently pull an expense out of that..." }`.

#### Stage 4: Suggestion Payload Delivery
10. On successful extraction: returns `200 OK` with structured suggestion:
    ```json
    {
      "success": true,
      "parsed": {
        "expenseName": "Team Lunch",
        "expenseCategory": "Food & Dining",
        "expenseAmount": 450,
        "expenseDate": "2026-05-17",
        "expenseDescription": "spent 450 on lunch yesterday with team",
        "needsReview": false,
        "fieldConfidence": { "amount": 0.99, "category": 0.95, "date": 0.98 }
      },
      "model": "gemini-2.0-flash",
      "latencyMs": 480
    }
    ```
11. Frontend intercepts the response and opens the Add Expense modal pre-populated with these values for user confirmation.

### HTTP API Specification

#### 4.1 Request Example

```http
POST /sia/parse-expense HTTP/1.1
Host: api.expense-manager.local
Authorization: Bearer <jwt_access_token>
Content-Type: application/json

{
  "text": "spent 450 on lunch yesterday with team"
}
```

#### 4.2 Success Response Example (`200 OK`)

```http
HTTP/1.1 200 OK
Content-Type: application/json

{
  "success": true,
  "parsed": {
    "expenseName": "Team Lunch",
    "expenseCategory": "Food & Dining",
    "expenseAmount": 450,
    "expenseDate": "2026-05-17",
    "expenseDescription": "spent 450 on lunch yesterday with team",
    "needsReview": false,
    "fieldConfidence": {
      "amount": 0.99,
      "category": 0.95,
      "date": 0.98
    }
  },
  "model": "gemini-2.0-flash",
  "latencyMs": 480
}
```

#### 4.3 Unparseable Response Example (`200 OK`)

```http
HTTP/1.1 200 OK
Content-Type: application/json

{
  "success": false,
  "code": "COULD_NOT_PARSE",
  "message": "Couldn't confidently pull an expense out of that -- try including how much you spent, e.g. \"spent 250 on lunch yesterday\"."
}
```

#### 4.4 Error Responses

| Status | Code / Condition | Description |
|---|---|---|
| `400 Bad Request` | `INVALID_INPUT` | `text` field missing, non-string, or exceeds 200 characters. |
| `401 Unauthorized` | `UNAUTHORIZED` | Missing or invalid Bearer JWT. |
| `403 Forbidden` | `SIA_DISABLED_BY_USER` | SIA assistant is disabled in user preferences. |
| `429 Too Many Requests` | `RATE_LIMIT_EXCEEDED` | Request rate exceeds `expenseParseLimiter` quota. |
| `503 Service Unavailable` | `UNAVAILABLE` | LLM provider error or SIA runtime unready. |
