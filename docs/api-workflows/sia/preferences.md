[SIA assistant](README.md) / [API guides](../README.md)

# Assistant and monthly summary preferences

- [Read assistant preferences](#read-assistant-preferences)
- [Change assistant preferences](#change-assistant-preferences)
- [Read monthly summary preferences](#read-monthly-summary-preferences)
- [Set monthly summary consent](#set-monthly-summary-consent)

## Read assistant preferences

Reference SIA-API-11

`GET /sia/preferences`

Traced directly to [`backend/Routes/sia.routes.js`](../../../backend/Routes/sia.routes.js), [`backend/Controllers/SiaControllers/preference.js`](../../../backend/Controllers/SiaControllers/preference.js), [`backend/sia/siaPreferenceService.js`](../../../backend/sia/siaPreferenceService.js), [`backend/models/SiaPreference.js`](../../../backend/models/SiaPreference.js), and [`frontend/src/api/siaPreferenceApi.js`](../../../frontend/src/api/siaPreferenceApi.js).

Retrieves the authenticated user's master preference toggle for SIA (Smart Insights Assistant).
- Master on/off switch: controls whether SIA features (chat assistant, voice transcription, and natural-language expense parsing) are accessible to the user.
- Default enabled state: returns `{ enabled: true }` by default for all users unless explicitly turned off.
- Lightweight read: executes no LLM inference; consumes only minimal database query resources.
- Fails safe: on database connection timeout or storage failure, returns a clean `503 Service Unavailable` without leaking MongoDB internals.

### Route & Method

| Attribute | Specification |
|---|---|
| **Method** | `GET` |
| **Path** | `/sia/preferences` |
| **Mount** | `app.use("/sia", apiLimiter, siaRouter)` in `backend/app.js` |
| **Route Declaration** | `router.get("/preferences", verifyToken, siaLimiter, getSiaPreference)` in `backend/Routes/sia.routes.js` |
| **Middleware Chain** | `requestIdMiddleware` → `requestMetricsMiddleware` → `cors` → `verifyToken` → `siaLimiter` → `getSiaPreference` |
| **Authentication** | Required — Bearer JWT in `Authorization` header (`req.userId`) |
| **Rate Limiting** | `siaLimiter` (30 requests per minute per user/IP) |
| **Frontend Call** | `getSiaPreference(signal)` in `frontend/src/api/siaPreferenceApi.js` / `useSiaPreferenceQuery()` |

### Execution Sequence

#### Stage 1: UI Trigger & Security Gate
1. User opens Settings or the SIA Preferences modal.
2. `useSiaPreferenceQuery()` dispatches `GET /sia/preferences`.
3. Express verifies JWT Bearer token and binds `req.userId`.
4. `siaLimiter` checks rate limits.

#### Stage 2: Database Lookup
5. Service calls `siaPreferenceService.getPreference(req.userId)`:
   - Queries `SiaPreference.findOne({ userId: req.userId }).lean()`.
   - If document does not exist, defaults to `{ enabled: true }`.

#### Stage 3: Response Delivery
6. Returns `200 OK` with preference payload:
   ```json
   {
     "success": true,
     "data": {
       "enabled": true
     }
   }
   ```
7. On unhandled error or database timeout, returns `503 Service Unavailable` with `{ success: false, message: "SIA is temporarily unavailable." }`.

### HTTP API Specification

#### 4.1 Request Example

```http
GET /sia/preferences HTTP/1.1
Host: api.expense-manager.local
Authorization: Bearer <jwt_access_token>
```

#### 4.2 Success Response Example (`200 OK`)

```http
HTTP/1.1 200 OK
Content-Type: application/json

{
  "success": true,
  "data": {
    "enabled": true
  }
}
```

#### 4.3 Error Responses

| Status | Code / Condition | Description |
|---|---|---|
| `401 Unauthorized` | `UNAUTHORIZED` | Missing or invalid Bearer JWT. |
| `429 Too Many Requests` | `RATE_LIMIT_EXCEEDED` | Request rate exceeds `siaLimiter` quota. |
| `503 Service Unavailable` | `UNAVAILABLE` | Database connection error or session store offline. |

## Change assistant preferences

Reference SIA-API-12

`PUT /sia/preferences`

Traced directly to [`backend/Routes/sia.routes.js`](../../../backend/Routes/sia.routes.js), [`backend/Controllers/SiaControllers/preference.js`](../../../backend/Controllers/SiaControllers/preference.js), [`backend/sia/siaPreferenceService.js`](../../../backend/sia/siaPreferenceService.js), [`backend/models/SiaPreference.js`](../../../backend/models/SiaPreference.js), and [`frontend/src/api/siaPreferenceApi.js`](../../../frontend/src/api/siaPreferenceApi.js).

Updates the user's master preference toggle to enable or disable all SIA financial assistant capabilities.
- Immediate operational effect: disabling SIA immediately gates `POST /sia/ask` and `POST /sia/parse-expense`, returning a clean `403 Forbidden` (`SIA_DISABLED_BY_USER`) on any subsequent interaction.
- Strict payload validation: ensures `enabled` is explicitly a boolean primitive; rejects invalid types with `400 Bad Request`.
- Idempotent upsert: safely creates or modifies the user's `SiaPreference` record without altering conversation history or financial data.
- Controlled rate limiting: protected by `siaLimiter`.

### Route & Method

| Attribute | Specification |
|---|---|
| **Method** | `PUT` |
| **Path** | `/sia/preferences` |
| **Mount** | `app.use("/sia", apiLimiter, siaRouter)` in `backend/app.js` |
| **Route Declaration** | `router.put("/preferences", verifyToken, siaLimiter, updateSiaPreference)` in `backend/Routes/sia.routes.js` |
| **Middleware Chain** | `requestIdMiddleware` → `requestMetricsMiddleware` → `cors` → `verifyToken` → `siaLimiter` → `updateSiaPreference` |
| **Authentication** | Required — Bearer JWT in `Authorization` header (`req.userId`) |
| **Rate Limiting** | `siaLimiter` (30 requests per minute per user/IP) |
| **Payload** | JSON `{ enabled: boolean }` |
| **Frontend Call** | `updateSiaPreference(enabled)` in `frontend/src/api/siaPreferenceApi.js` / `useSaveSiaPreferenceMutation` |

### Execution Sequence

#### Stage 1: UI Trigger & Security Gate
1. User toggles *"Enable SIA Assistant"* in Settings.
2. `useSaveSiaPreferenceMutation` triggers `PUT /sia/preferences`.
3. Express verifies JWT Bearer token and binds `req.userId`.
4. `siaLimiter` checks rate limits.

#### Stage 2: Payload Validation & Persistence
5. Validates `enabled`:
   - Must be strictly a boolean primitive (`true` or `false`).
   - If missing, string, or number: returns `400 Bad Request` with `{ success: false, message: "enabled must be true or false" }`.
6. Executes upsert in MongoDB:
   - `SiaPreference.findOneAndUpdate({ userId }, { $set: { enabled } }, { upsert: true, new: true })`.

#### Stage 3: Response Delivery
7. Returns `200 OK` with confirmation and updated preference:
   ```json
   {
     "success": true,
     "message": "SIA preference saved",
     "data": {
       "enabled": false
     }
   }
   ```
8. On unhandled error or database timeout, returns `503 Service Unavailable` with `{ success: false, message: "SIA is temporarily unavailable." }`.

### HTTP API Specification

#### 4.1 Request Example

```http
PUT /sia/preferences HTTP/1.1
Host: api.expense-manager.local
Authorization: Bearer <jwt_access_token>
Content-Type: application/json

{
  "enabled": false
}
```

#### 4.2 Success Response Example (`200 OK`)

```http
HTTP/1.1 200 OK
Content-Type: application/json

{
  "success": true,
  "message": "SIA preference saved",
  "data": {
    "enabled": false
  }
}
```

#### 4.3 Error Responses

| Status | Code / Condition | Description |
|---|---|---|
| `400 Bad Request` | `INVALID_ENABLED` | `enabled` field is missing or not a boolean primitive. |
| `401 Unauthorized` | `UNAUTHORIZED` | Missing or invalid Bearer JWT. |
| `429 Too Many Requests` | `RATE_LIMIT_EXCEEDED` | Request rate exceeds `siaLimiter` quota. |
| `503 Service Unavailable` | `UNAVAILABLE` | Database connection error or session store offline. |

## Read monthly summary preferences

Reference SIA-API-08

`GET /sia/monthly-summary/preferences`

Traced directly to [`backend/Routes/sia.routes.js`](../../../backend/Routes/sia.routes.js), [`backend/Controllers/AiSummaryPreferences/get.js`](../../../backend/Controllers/AiSummaryPreferences/get.js), [`backend/sia/aiSummaryPreferenceService.js`](../../../backend/sia/aiSummaryPreferenceService.js), [`backend/models/AiSummaryPreference.js`](../../../backend/models/AiSummaryPreference.js), and [`frontend/src/api/aiSummaryApi.js`](../../../frontend/src/api/aiSummaryApi.js).

Retrieves the authenticated user's AI-generated monthly summary configuration, including opt-in status and current monthly regeneration quota consumption.
- Lightweight read operation: executes zero LLM calls; uses the standard `siaLimiter` without consuming AI inference quota.
- Returns opt-in state (`optedIn: boolean`), regeneration quota counters (`regenerationsUsed`, `regenerationLimit`, `regenerationsRemaining`), and timestamps (`lastRegeneratedAt`).
- Auto-initializes defaults: returns safe un-opted defaults if the user has never interacted with AI monthly summaries before.
- Allows the UI to render the AI Summary card or prompt the user with an opt-in toggle before generation is triggered.

### Route & Method

| Attribute | Specification |
|---|---|
| **Method** | `GET` |
| **Path** | `/sia/monthly-summary/preferences` |
| **Mount** | `app.use("/sia", apiLimiter, siaRouter)` in `backend/app.js` |
| **Route Declaration** | `router.get("/monthly-summary/preferences", verifyToken, siaLimiter, getAiSummaryPreference)` in `backend/Routes/sia.routes.js` |
| **Middleware Chain** | `requestIdMiddleware` → `requestMetricsMiddleware` → `cors` → `verifyToken` → `siaLimiter` → `getAiSummaryPreference` |
| **Authentication** | Required — Bearer JWT in `Authorization` header (`req.userId`) |
| **Rate Limiting** | `siaLimiter` (30 requests per minute per user/IP) |
| **Frontend Call** | `getAiSummaryPreference(signal)` in `frontend/src/api/aiSummaryApi.js` |

### Execution Sequence

#### Stage 1: UI Request & Security Gate
1. User navigates to the Reports & Analytics page or opens SIA settings.
2. `getAiSummaryPreference(signal)` fires via frontend API client.
3. Express validates Bearer JWT and binds `req.userId`.
4. `siaLimiter` verifies request rate limits.

#### Stage 2: Database Lookup & Quota Resolution
5. Service calls `getPreference(req.userId)`.
6. Queries MongoDB `AiSummaryPreference.findOne({ userId: req.userId })`.
7. If no record exists, initializes default object:
   - `optedIn: false`
   - `regenerationsUsed: 0`
   - `regenerationLimit: 5`
   - `regenerationsRemaining: 5`
8. Resets quota automatically if the billing/calendar month has rolled over since `lastRegeneratedAt`.

#### Stage 3: Response Delivery
9. Responds with `200 OK` and formatted preference payload:
   ```json
   {
     "message": "Success",
     "success": true,
     "data": {
       "optedIn": true,
       "regenerationsUsed": 1,
       "regenerationLimit": 5,
       "regenerationsRemaining": 4,
       "lastRegeneratedAt": "2026-05-01T12:00:00.000Z"
     }
   }
   ```

### HTTP API Specification

#### 4.1 Request Example

```http
GET /sia/monthly-summary/preferences HTTP/1.1
Host: api.expense-manager.local
Authorization: Bearer <jwt_access_token>
```

#### 4.2 Success Response Example (`200 OK`)

```http
HTTP/1.1 200 OK
Content-Type: application/json

{
  "message": "Success",
  "success": true,
  "data": {
    "optedIn": true,
    "regenerationsUsed": 1,
    "regenerationLimit": 5,
    "regenerationsRemaining": 4,
    "lastRegeneratedAt": "2026-05-01T12:00:00.000Z"
  }
}
```

#### 4.3 Error Responses

| Status | Code / Condition | Description |
|---|---|---|
| `401 Unauthorized` | `UNAUTHORIZED` | Missing or invalid Bearer JWT. |
| `429 Too Many Requests` | `RATE_LIMIT_EXCEEDED` | Exceeded `siaLimiter` rate limit. |
| `500 Internal Server Error` | `INTERNAL_SERVER_ERROR` | Database query or unhandled service failure. |

## Set monthly summary consent

Reference SIA-API-09

`PUT /sia/monthly-summary/preferences`

Traced directly to [`backend/Routes/sia.routes.js`](../../../backend/Routes/sia.routes.js), [`backend/Controllers/AiSummaryPreferences/update.js`](../../../backend/Controllers/AiSummaryPreferences/update.js), [`backend/sia/aiSummaryPreferenceService.js`](../../../backend/sia/aiSummaryPreferenceService.js), [`backend/models/AiSummaryPreference.js`](../../../backend/models/AiSummaryPreference.js), and [`frontend/src/api/aiSummaryApi.js`](../../../frontend/src/api/aiSummaryApi.js).

Updates the user's opt-in choice for automated AI-generated monthly financial summaries.
- Explicit user consent gate: generation of automated monthly AI summaries requires explicit opt-in (`optedIn: true`). Users who do not opt in receive deterministic, template-based summaries without calling third-party LLM providers.
- Strict payload validation: asserts that `optedIn` is strictly a boolean primitive; rejects strings, numbers, or nulls with `400 Bad Request`.
- Upsert semantics: creates or updates the user's `AiSummaryPreference` document without touching historical summaries or transaction records.
- Standard rate limiting: protected by `siaLimiter` (cheap preference write).

### Route & Method

| Attribute | Specification |
|---|---|
| **Method** | `PUT` |
| **Path** | `/sia/monthly-summary/preferences` |
| **Mount** | `app.use("/sia", apiLimiter, siaRouter)` in `backend/app.js` |
| **Route Declaration** | `router.put("/monthly-summary/preferences", verifyToken, siaLimiter, updateAiSummaryPreference)` in `backend/Routes/sia.routes.js` |
| **Middleware Chain** | `requestIdMiddleware` → `requestMetricsMiddleware` → `cors` → `verifyToken` → `siaLimiter` → `updateAiSummaryPreference` |
| **Authentication** | Required — Bearer JWT in `Authorization` header (`req.userId`) |
| **Rate Limiting** | `siaLimiter` (30 requests per minute per user/IP) |
| **Payload** | JSON `{ optedIn: boolean }` |
| **Frontend Call** | `updateAiSummaryPreference(optedIn)` in `frontend/src/api/aiSummaryApi.js` |

### Execution Sequence

#### Stage 1: UI Action & Security Gate
1. User toggles the *"Enable AI Monthly Insights"* switch in user preferences or the Reports view.
2. Frontend calls `updateAiSummaryPreference(optedIn)`.
3. Express validates Bearer JWT and binds `req.userId`.
4. `siaLimiter` enforces rate limiting.

#### Stage 2: Payload Validation & Persistence
5. Service validates `optedIn`:
   - Must be strictly `typeof optedIn === "boolean"`.
   - If missing, string, or number: returns `400 Bad Request` with `errorCode: "INVALID_OPTED_IN"`.
6. Executes upsert in MongoDB:
   - `AiSummaryPreference.findOneAndUpdate({ userId }, { $set: { optedIn } }, { upsert: true, new: true })`.

#### Stage 3: Response Delivery
7. Returns `200 OK` with updated preference object:
   ```json
   {
     "message": "AI summary preference saved",
     "success": true,
     "data": {
       "optedIn": true,
       "regenerationsUsed": 0,
       "regenerationLimit": 5,
       "regenerationsRemaining": 5
     }
   }
   ```
8. Frontend query cache updates preference state immediately.

### HTTP API Specification

#### 4.1 Request Example

```http
PUT /sia/monthly-summary/preferences HTTP/1.1
Host: api.expense-manager.local
Authorization: Bearer <jwt_access_token>
Content-Type: application/json

{
  "optedIn": true
}
```

#### 4.2 Success Response Example (`200 OK`)

```http
HTTP/1.1 200 OK
Content-Type: application/json

{
  "message": "AI summary preference saved",
  "success": true,
  "data": {
    "optedIn": true,
    "regenerationsUsed": 0,
    "regenerationLimit": 5,
    "regenerationsRemaining": 5
  }
}
```

#### 4.3 Error Responses

| Status | Code / Condition | Description |
|---|---|---|
| `400 Bad Request` | `INVALID_OPTED_IN` | `optedIn` field is missing or not a boolean primitive. |
| `401 Unauthorized` | `UNAUTHORIZED` | Missing or invalid Bearer JWT. |
| `429 Too Many Requests` | `RATE_LIMIT_EXCEEDED` | Exceeded `siaLimiter` rate limit. |
| `500 Internal Server Error` | `INTERNAL_SERVER_ERROR` | Database write error. |
