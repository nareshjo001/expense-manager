[SIA assistant](README.md) / [API guides](../README.md)

# Sessions and history

- [List sessions](#list-sessions)
- [Read messages](#read-messages)
- [Delete a session](#delete-a-session)
- [Delete all history](#delete-all-history)

## List sessions

Reference SIA-API-03

`GET /sia/sessions`

Traced directly to [`backend/Routes/sia.routes.js`](../../../backend/Routes/sia.routes.js), [`backend/Controllers/SiaControllers/sessions.js`](../../../backend/Controllers/SiaControllers/sessions.js), [`backend/sia/sessionService.js`](../../../backend/sia/sessionService.js), [`backend/models/SiaSession.js`](../../../backend/models/SiaSession.js), and [`frontend/src/api/siaSessionsApi.js`](../../../frontend/src/api/siaSessionsApi.js).

Retrieves the authenticated user's active SIA conversation sessions, sorted by recency of interaction.
- Strict ownership isolation: queries MongoDB `SiaSession` exclusively by `userId: req.userId`; never accepts or evaluates a client-provided user identifier.
- Delivers session metadata: `sessionId`, `title` (automatically summarized or generated from initial question), `messageCount`, `lastMessageAt`, `createdAt`, and `updatedAt`.
- Supports pagination/bounding through an optional `limit` query parameter.
- Never reads or returns message contents or financial values in the session listing.

### Route & Method

| Attribute | Specification |
|---|---|
| **Method** | `GET` |
| **Path** | `/sia/sessions` |
| **Mount** | `app.use("/sia", apiLimiter, siaRouter)` in `backend/app.js` |
| **Route Declaration** | `router.get("/sessions", verifyToken, siaLimiter, listSessions)` in `backend/Routes/sia.routes.js` |
| **Middleware Chain** | `requestIdMiddleware` → `requestMetricsMiddleware` → `cors` → `verifyToken` → `siaLimiter` → `listSessions` |
| **Authentication** | Required — Bearer JWT in `Authorization` header (`req.userId`) |
| **Rate Limiting** | `siaLimiter` (30 requests per minute per user/IP) |
| **Query Parameters** | `limit` (optional integer, maximum bounded) |
| **Frontend Call** | `getSiaSessions(signal)` in `frontend/src/api/siaSessionsApi.js` / `useSiaSessionsQuery()` |

### Execution Sequence

#### Stage 1: Request & Security Gate
1. SIA Panel or Session History Drawer requests conversation threads.
2. `useSiaSessionsQuery()` executes `GET /sia/sessions`.
3. Express verifies Bearer JWT and binds `req.userId`.
4. `siaLimiter` validates rate budget.

#### Stage 2: Database Query & Bounding
5. Extracts optional `limit` from `req.query`.
6. Calls `sessionService.listSessions(req.userId, { limit })`:
   - Executes `SiaSession.find({ userId: req.userId }).sort({ lastMessageAt: -1, updatedAt: -1 })`.
   - Bounds query results to prevent unbounded document loads.
7. Maps document fields to clean public schema: `sessionId`, `title`, `messageCount`, `lastMessageAt`, `createdAt`, `updatedAt`.

#### Stage 3: Response Delivery
8. Responds with `200 OK` and session list.
9. On database error or connection timeout, returns `503 Service Unavailable` with generic failure message.

### HTTP API Specification

#### 4.1 Request Example

```http
GET /sia/sessions?limit=20 HTTP/1.1
Host: api.expense-manager.local
Authorization: Bearer <jwt_access_token>
```

#### 4.2 Success Response Example (`200 OK`)

```http
HTTP/1.1 200 OK
Content-Type: application/json

{
  "success": true,
  "sessions": [
    {
      "sessionId": "664fa18c0c1b9b2184ad2011",
      "title": "Grocery spending inquiry",
      "messageCount": 4,
      "lastMessageAt": "2026-05-18T10:30:00.000Z",
      "createdAt": "2026-05-18T10:15:00.000Z",
      "updatedAt": "2026-05-18T10:30:00.000Z"
    },
    {
      "sessionId": "664e321b0c1b9b2184ad1942",
      "title": "Monthly budget health check",
      "messageCount": 2,
      "lastMessageAt": "2026-05-17T18:45:00.000Z",
      "createdAt": "2026-05-17T18:40:00.000Z",
      "updatedAt": "2026-05-17T18:45:00.000Z"
    }
  ]
}
```

#### 4.3 Error Responses

| Status | Code / Condition | Description |
|---|---|---|
| `401 Unauthorized` | `UNAUTHORIZED` | Missing or invalid Bearer JWT. |
| `429 Too Many Requests` | `RATE_LIMIT_EXCEEDED` | Request rate exceeds `siaLimiter` quota. |
| `503 Service Unavailable` | `UNAVAILABLE` | Database connection error or session store unavailable. |

## Read messages

Reference SIA-API-04

`GET /sia/sessions/:sessionId/messages`

Traced directly to [`backend/Routes/sia.routes.js`](../../../backend/Routes/sia.routes.js), [`backend/Controllers/SiaControllers/sessions.js`](../../../backend/Controllers/SiaControllers/sessions.js), [`backend/sia/sessionService.js`](../../../backend/sia/sessionService.js), [`backend/models/SiaMessage.js`](../../../backend/models/SiaMessage.js), and [`frontend/src/api/siaSessionsApi.js`](../../../frontend/src/api/siaSessionsApi.js).

Fetches the chronological message history of a specific conversation session along with the grounding verification snapshot recorded at generation time.
- Strict ownership verification: checks that `sessionId` belongs to `req.userId`. An unknown session ID and an ID owned by another user return the exact same `404 Not Found` response, preventing session enumeration.
- Chronological ordering & pagination: supports pagination via `limit` and `before` cursor parameters.
- Exposes message turn details: `role` (`user` | `assistant`), `content`, `intent`, `createdAt`, and historical `grounding` metadata.
- Preserves auditability: grounding metadata allows users to review the exact verified metrics the assistant referenced when providing the answer.

### Route & Method

| Attribute | Specification |
|---|---|
| **Method** | `GET` |
| **Path** | `/sia/sessions/:sessionId/messages` |
| **Mount** | `app.use("/sia", apiLimiter, siaRouter)` in `backend/app.js` |
| **Route Declaration** | `router.get("/sessions/:sessionId/messages", verifyToken, siaLimiter, listMessages)` in `backend/Routes/sia.routes.js` |
| **Middleware Chain** | `requestIdMiddleware` → `requestMetricsMiddleware` → `cors` → `verifyToken` → `siaLimiter` → `listMessages` |
| **Authentication** | Required — Bearer JWT in `Authorization` header (`req.userId`) |
| **Rate Limiting** | `siaLimiter` (30 requests per minute per user/IP) |
| **Path Parameter** | `sessionId` (MongoDB ObjectId string) |
| **Query Parameters** | `limit` (optional integer), `before` (optional ISO timestamp cursor) |
| **Frontend Call** | `getSiaSessionMessages(sessionId, signal)` in `frontend/src/api/siaSessionsApi.js` |

### Execution Sequence

#### Stage 1: Request Validation & Security Gate
1. User clicks on a session in the conversation drawer or switches tabs in the SIA panel.
2. `useSiaSessionMessagesQuery(sessionId)` executes `GET /sia/sessions/:sessionId/messages`.
3. `verifyToken` authenticates the request and binds `req.userId`.
4. `siaLimiter` enforces rate limits.

#### Stage 2: Ownership Resolution & Message Retrieval
5. Extracts `sessionId` from `req.params`, plus optional `limit` and `before` from `req.query`.
6. Calls `sessionService.listMessages(sessionId, req.userId, { limit, before })`:
   - Validates that `sessionId` is owned by `req.userId` in `SiaSession`.
   - If not found or owned by another user: returns `null`, prompting a `404 Not Found` response.
   - Fetches associated `SiaMessage` records matching `{ sessionId, userId: req.userId }`.
   - Orders messages chronologically.

#### Stage 3: Response Construction
7. Maps records to the response payload:
   - Preserves `grounding` metadata for assistant messages (omitted for user questions).
8. Returns `200 OK` with session ID and message array.
9. On unhandled database error, responds with `503 Service Unavailable`.

### HTTP API Specification

#### 4.1 Request Example

```http
GET /sia/sessions/664fa18c0c1b9b2184ad2011/messages?limit=50 HTTP/1.1
Host: api.expense-manager.local
Authorization: Bearer <jwt_access_token>
```

#### 4.2 Success Response Example (`200 OK`)

```http
HTTP/1.1 200 OK
Content-Type: application/json

{
  "success": true,
  "sessionId": "664fa18c0c1b9b2184ad2011",
  "messages": [
    {
      "role": "user",
      "content": "How much have I spent on groceries this month?",
      "intent": "CATEGORY_SPENDING_EXPLANATION",
      "createdAt": "2026-05-18T10:15:00.000Z"
    },
    {
      "role": "assistant",
      "content": "You have spent ₹4,200 on groceries across 6 transactions this month, which is 14% of your total monthly budget.",
      "intent": "CATEGORY_SPENDING_EXPLANATION",
      "createdAt": "2026-05-18T10:15:02.000Z",
      "grounding": {
        "verified": true,
        "metricsChecked": ["groceries_total", "transactions_count"]
      }
    }
  ]
}
```

#### 4.3 Error Responses

| Status | Code / Condition | Description |
|---|---|---|
| `401 Unauthorized` | `UNAUTHORIZED` | Missing or invalid Bearer JWT. |
| `404 Not Found` | `NOT_FOUND` | Session does not exist or belongs to another user. |
| `429 Too Many Requests` | `RATE_LIMIT_EXCEEDED` | Request rate exceeds `siaLimiter` quota. |
| `503 Service Unavailable` | `UNAVAILABLE` | Database connection error or session store offline. |

## Delete a session

Reference SIA-API-05

`DELETE /sia/sessions/:sessionId`

Traced directly to [`backend/Routes/sia.routes.js`](../../../backend/Routes/sia.routes.js), [`backend/Controllers/SiaControllers/sessions.js`](../../../backend/Controllers/SiaControllers/sessions.js), [`backend/sia/sessionService.js`](../../../backend/sia/sessionService.js), [`backend/models/SiaSession.js`](../../../backend/models/SiaSession.js), [`backend/models/SiaMessage.js`](../../../backend/models/SiaMessage.js), and [`frontend/src/api/siaSessionsApi.js`](../../../frontend/src/api/siaSessionsApi.js).

Permanently deletes a specific conversation thread and all of its associated message turns owned by the authenticated user.
- Strictly isolated blast radius: wipes only the target `SiaSession` document and its child `SiaMessage` entries. Never modifies financial transactions, budgets, recurring items, or user preferences.
- Ownership verification: requires matching `userId: req.userId`. An unowned session returns the exact same `404 Not Found` response as an invalid or nonexistent session ID.
- Reclaims MongoDB storage and keeps user conversational context tidy.

### Route & Method

| Attribute | Specification |
|---|---|
| **Method** | `DELETE` |
| **Path** | `/sia/sessions/:sessionId` |
| **Mount** | `app.use("/sia", apiLimiter, siaRouter)` in `backend/app.js` |
| **Route Declaration** | `router.delete("/sessions/:sessionId", verifyToken, siaLimiter, deleteSession)` in `backend/Routes/sia.routes.js` |
| **Middleware Chain** | `requestIdMiddleware` → `requestMetricsMiddleware` → `cors` → `verifyToken` → `siaLimiter` → `deleteSession` |
| **Authentication** | Required — Bearer JWT in `Authorization` header (`req.userId`) |
| **Rate Limiting** | `siaLimiter` (30 requests per minute per user/IP) |
| **Path Parameter** | `sessionId` (MongoDB ObjectId string) |
| **Frontend Call** | `deleteSiaSession(sessionId)` in `frontend/src/api/siaSessionsApi.js` / `useSiaDeleteSessionMutation` |

### Execution Sequence

#### Stage 1: UI Trigger & Security Gate
1. User clicks the delete (trash) icon next to a conversation session in the session list drawer.
2. `useSiaDeleteSessionMutation` executes `DELETE /sia/sessions/:sessionId`.
3. `verifyToken` authenticates the request and binds `req.userId`.
4. `siaLimiter` validates user rate quota.

#### Stage 2: Ownership Check & Cascade Deletion
5. Extracts `sessionId` from `req.params`.
6. Invokes `sessionService.deleteSession(sessionId, req.userId)`:
   - Queries `SiaSession.findOneAndDelete({ _id: sessionId, userId: req.userId })`.
   - If no matching document was found or deleted: returns `false`, prompting `404 Not Found`.
   - On successful session deletion: cascades deletion to child messages via `SiaMessage.deleteMany({ sessionId, userId: req.userId })`.

#### Stage 3: Confirmation Response
7. Returns `200 OK` with confirmation message:
   ```json
   {
     "success": true,
     "message": "Session deleted."
   }
   ```
8. Frontend query cache invalidates the sessions list key (`['sia', 'sessions']`), removing the session from the UI immediately.

### HTTP API Specification

#### 4.1 Request Example

```http
DELETE /sia/sessions/664fa18c0c1b9b2184ad2011 HTTP/1.1
Host: api.expense-manager.local
Authorization: Bearer <jwt_access_token>
```

#### 4.2 Success Response Example (`200 OK`)

```http
HTTP/1.1 200 OK
Content-Type: application/json

{
  "success": true,
  "message": "Session deleted."
}
```

#### 4.3 Error Responses

| Status | Code / Condition | Description |
|---|---|---|
| `401 Unauthorized` | `UNAUTHORIZED` | Missing or invalid Bearer JWT. |
| `404 Not Found` | `NOT_FOUND` | Session does not exist or is owned by another user. |
| `429 Too Many Requests` | `RATE_LIMIT_EXCEEDED` | Request rate exceeds `siaLimiter` quota. |
| `503 Service Unavailable` | `UNAVAILABLE` | Database error or session storage offline. |

## Delete all history

Reference SIA-API-13

`DELETE /sia/history`

Traced directly to [`backend/Routes/sia.routes.js`](../../../backend/Routes/sia.routes.js), [`backend/Controllers/SiaControllers/preference.js`](../../../backend/Controllers/SiaControllers/preference.js), [`backend/sia/sessionStoreAvailability.js`](../../../backend/sia/sessionStoreAvailability.js), [`backend/sia/sessionService.js`](../../../backend/sia/sessionService.js), [`backend/models/SiaSession.js`](../../../backend/models/SiaSession.js), [`backend/models/SiaMessage.js`](../../../backend/models/SiaMessage.js), and [`frontend/src/api/siaPreferenceApi.js`](../../../frontend/src/api/siaPreferenceApi.js).

Permanently purges all SIA conversation sessions and historical message turns belonging to the authenticated user without requiring full account deletion.
- Strictly isolated data deletion boundary: deletes only `SiaSession` and `SiaMessage` collections where `userId: req.userId`.
- Zero financial impact: does not alter, touch, or delete user expenses, incomes, budgets, recurring transactions, bills, or reports.
- Preserves configuration preferences: retains the user's master SIA enable/disable preference (`SiaPreference`) and AI monthly summary preference (`AiSummaryPreference`).
- Session store availability check: verifies session store is live (`isSessionStoreAvailable()`) before attempting delete queries to fail cleanly with `503 Service Unavailable` if MongoDB is unreachable.

### Route & Method

| Attribute | Specification |
|---|---|
| **Method** | `DELETE` |
| **Path** | `/sia/history` |
| **Mount** | `app.use("/sia", apiLimiter, siaRouter)` in `backend/app.js` |
| **Route Declaration** | `router.delete("/history", verifyToken, siaLimiter, deleteSiaHistory)` in `backend/Routes/sia.routes.js` |
| **Middleware Chain** | `requestIdMiddleware` → `requestMetricsMiddleware` → `cors` → `verifyToken` → `siaLimiter` → `deleteSiaHistory` |
| **Authentication** | Required — Bearer JWT in `Authorization` header (`req.userId`) |
| **Rate Limiting** | `siaLimiter` (30 requests per minute per user/IP) |
| **Frontend Call** | `deleteSiaHistory()` in `frontend/src/api/siaPreferenceApi.js` / `useDeleteSiaHistoryMutation` |

### Execution Sequence

#### Stage 1: UI Trigger & Security Gate
1. User clicks *"Clear SIA History"* in the SIA settings modal or confirmation dialog.
2. `useDeleteSiaHistoryMutation` dispatches `DELETE /sia/history`.
3. Express verifies JWT Bearer token and binds `req.userId`.
4. `siaLimiter` validates rate limits.

#### Stage 2: Store Availability & Cascade Purge
5. Controller verifies session store availability via `isSessionStoreAvailable()`.
   - If false: returns `503 Service Unavailable` (`SIA is temporarily unavailable.`).
6. Invokes `sessionService.deleteAllSessions(req.userId)`:
   - Deletes all user messages: `SiaMessage.deleteMany({ userId: req.userId })`.
   - Deletes all user sessions: `SiaSession.deleteMany({ userId: req.userId })`.
   - Compiles deletion metrics (`sessionsDeleted`, `messagesDeleted`).

#### Stage 3: Response Delivery & Cache Invalidation
7. Returns `200 OK` with summary payload:
   ```json
   {
     "success": true,
     "message": "SIA history deleted.",
     "data": {
       "sessionsDeleted": 5,
       "messagesDeleted": 24
     }
   }
   ```
8. Frontend cache invalidates all SIA query keys (`['sia', 'sessions']`, `['sia', 'messages']`), instantly clearing all conversation windows.

### HTTP API Specification

#### 4.1 Request Example

```http
DELETE /sia/history HTTP/1.1
Host: api.expense-manager.local
Authorization: Bearer <jwt_access_token>
```

#### 4.2 Success Response Example (`200 OK`)

```http
HTTP/1.1 200 OK
Content-Type: application/json

{
  "success": true,
  "message": "SIA history deleted.",
  "data": {
    "sessionsDeleted": 5,
    "messagesDeleted": 24
  }
}
```

#### 4.3 Error Responses

| Status | Code / Condition | Description |
|---|---|---|
| `401 Unauthorized` | `UNAUTHORIZED` | Missing or invalid Bearer JWT. |
| `429 Too Many Requests` | `RATE_LIMIT_EXCEEDED` | Request rate exceeds `siaLimiter` quota. |
| `503 Service Unavailable` | `UNAVAILABLE` | Database connection error or session store offline. |
