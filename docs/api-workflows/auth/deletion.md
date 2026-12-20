[Authentication and sessions](README.md) / [API guides](../README.md)

# Request or cancel deletion

- [Request account deletion](#request-account-deletion)
- [Check or cancel deletion](#check-or-cancel-deletion)

## Request account deletion

Reference AUTH-API-09

`POST /auth/request-deletion`

> **GDPR Article 17 "Right to Erasure" Two-Tier Architecture (ADR-0007 / PRV-001).** Requires password re-authentication to prevent session hijacking attacks. Schedules deletion with a 14-day statutory grace period and executes Tier A immediate security isolation (session revocation, push token deletion, Redis cache invalidation).

Initiates account deletion for an authenticated user. Verifies current password in constant time, marks the account as pending deletion with a 14-day scheduled purge date, executes Tier A immediate security isolation steps, and emits an audit event.

### Endpoint and method

| | |
|---|---|
| **Method** | `POST` |
| **Path** | `/auth/request-deletion` |
| **Mount** | `app.use("/auth", authRouter)` — `backend/server.js` |
| **Middleware** | `verifyToken` → `authLimiter` → `requestDeletionValidation` → `passwordResetLimiter` → `requestDeletion` |
| **Auth required** | Yes — valid Bearer JWT and active DB session (`isSessionActive`) |
| **Body** | `{ password: string }` (mandatory re-authentication) |
| **Rate limit** | `authLimiter` (60 req / 15 min) + `passwordResetLimiter` (5 req / 15 min) |
| **Grace period** | 14 days (`DELETION_GRACE_PERIOD_MS = 14 * 24 * 60 * 60 * 1000`) |

### Security & privacy architecture

#### Re-Authentication Gate
- `comparePasswordOrDummy(password, user?.password)`: runs constant-time bcrypt verification. If password mismatch, emits audit event with `reason: "invalid_secret"` and returns `401 { success: false, message: "Current password is incorrect.", code: "INVALID_CURRENT_PASSWORD" }`.

#### Atomic Scheduling & Grace Period
- If `user.deletionRequestedAt` is already set, returns `409 { success: false, message: "Account deletion is already scheduled for this account.", code: "DELETION_ALREADY_PENDING" }`.
- Sets `deletionRequestedAt = new Date()` and `deletionScheduledPurgeAt = new Date(Date.now() + 14 days)` via atomic `UserModel.findOneAndUpdate({ _id: user._id, deletionRequestedAt: null }, { $set: ... })`.

#### Tier A Immediate Execution (`runTierAImmediate`)
Executed immediately upon request acceptance:
1. **Revoke Sessions**: `revokeAllSessions(userId)` marks all `RefreshSession` records revoked.
2. **Delete Device Tokens**: `DeviceToken.deleteMany({ userId })` purges web and mobile push tokens.
3. **Invalidate Caches**: `clearUserExpenseCache(userId)` and `reportCache.invalidate(userId)` clear Redis caches.

### Response schema

```jsonc
// 200 OK
{
  "success": true,
  "message": "Account deletion has been scheduled.",
  "deletionRequestedAt": "2026-11-08T16:00:00.000Z",
  "scheduledPurgeAt": "2026-11-22T16:00:00.000Z"
}
```

### Failure paths

| Tag | Condition | Where | Result |
|---|---|---|---|
| E1 | Missing or invalid Bearer token | `verifyToken` | `401 Unauthorized` |
| E2 | > 60 req / 15m or > 5 req / 15m | `authLimiter` / `passwordResetLimiter` | `429 Too Many Requests` |
| E3 | Empty password | `requestDeletionValidation` | `400 Validation Error` |
| E4 | Wrong current password | `comparePasswordOrDummy` | `401 INVALID_CURRENT_PASSWORD` |
| E5 | Deletion already pending | Controller guard | `409 DELETION_ALREADY_PENDING` |
| E6 | Database or internal error | `catch` | `500 Internal Server Error` |

### Files involved

| Layer | File | Purpose |
|---|---|---|
| Route | `backend/Routes/auth.routes.js` | Route definition with `verifyToken` and `passwordResetLimiter` |
| Validation | `backend/Middlewares/AuthValidation.js` | `requestDeletionValidation` (Joi: password required) |
| Controller | `backend/Controllers/AuthControllers/accountDeletion.js` | `requestDeletion()` logic and audit emission |
| Privacy Service | `backend/Services/PrivacyServices/accountDeletionTierASteps.js` | `runTierAImmediate()` orchestrator |
| Auth Service | `backend/Services/AuthServices/session.service.js` | `revokeAllSessions()` |
| Cache Service | `backend/utils/expenseCache.js` & `backend/cache/reportCache.js` | Redis cache invalidation |
| Model | `backend/config/Schemas.js` | `UserModel` (`deletionRequestedAt`, `deletionScheduledPurgeAt`) |
| Model | `backend/models/DeviceToken.js` | Push notification token purge |

## Check or cancel deletion

Reference AUTH-API-10

`GET /auth/deletion-status` & `POST /auth/cancel-deletion`

> **Self-Service Grace Period Management (ADR-0007 / PRV-001).** Allows authenticated users to query the remaining time before permanent data erasure or cancel the scheduled deletion at any point during the 14-day statutory grace period.

- `GET /auth/deletion-status`: Returns whether deletion is currently pending and the scheduled purge timestamp.
- `POST /auth/cancel-deletion`: Aborts scheduled account deletion by clearing `deletionRequestedAt` and `deletionScheduledPurgeAt`, restoring the account to standard standing.

### Endpoints and methods

| | GET /auth/deletion-status | POST /auth/cancel-deletion |
|---|---|---|
| **Mount** | `app.use("/auth", authRouter)` | `app.use("/auth", authRouter)` |
| **Middleware** | `verifyToken` → `authLimiter` → `getDeletionStatus` | `verifyToken` → `authLimiter` → `cancelDeletion` |
| **Auth required** | Valid Bearer JWT + active DB session | Valid Bearer JWT + active DB session |
| **Rate limit** | `authLimiter` — 60 req / 15 min | `authLimiter` — 60 req / 15 min |
| **Body** | None | None |

### Implementation details

#### Deletion Status (`getDeletionStatus`)
Queries `UserModel.findById(req.userId).select("deletionRequestedAt deletionScheduledPurgeAt").lean()`.
Returns `pending: Boolean(user.deletionRequestedAt)` along with ISO timestamps.

#### Cancellation (`cancelDeletion`)
Executes atomic `findOneAndUpdate`:
```javascript
const updated = await UserModel.findOneAndUpdate(
  { _id: req.userId, deletionRequestedAt: { $ne: null } },
  { $set: { deletionRequestedAt: null, deletionScheduledPurgeAt: null } },
  { new: true }
);
```
- If `!updated`: responds with `409 { success: false, message: "No account deletion is currently scheduled.", code: "NO_DELETION_PENDING" }`.
- If updated: emits `account_deletion_cancelled` audit event and returns `200 { success: true, message: "Account deletion has been cancelled." }`.

### Response schemas

#### `GET /auth/deletion-status` (200 OK)
```jsonc
{
  "success": true,
  "pending": true,
  "deletionRequestedAt": "2026-11-08T16:00:00.000Z",
  "scheduledPurgeAt": "2026-11-22T16:00:00.000Z"
}
```

#### `POST /auth/cancel-deletion` (200 OK)
```jsonc
{
  "success": true,
  "message": "Account deletion has been cancelled."
}
```

### Failure paths

| Tag | Condition | Where | Result |
|---|---|---|---|
| E1 | Missing or invalid Bearer token | `verifyToken` | `401 Unauthorized` |
| E2 | > 60 req / 15 min | `authLimiter` | `429 Too Many Requests` |
| E3 | User document not found | Controller | `401 User does not exist` |
| E4 | Cancel attempted when no deletion pending | `cancelDeletion` | `409 NO_DELETION_PENDING` |
| E5 | Database error | `catch` | `500 Internal Server Error` |

### Files involved

| Layer | File | Purpose |
|---|---|---|
| Route | `backend/Routes/auth.routes.js` | Status and cancellation routes under `/auth` |
| Middleware | `backend/Middlewares/Auth.js` | `verifyToken` Bearer JWT & session validation |
| Controller | `backend/Controllers/AuthControllers/accountDeletion.js` | `getDeletionStatus()`, `cancelDeletion()` |
| Model | `backend/config/Schemas.js` | `UserModel` |
| Security | `backend/Services/AuthServices/security.service.js` | `emitAuthAuditEvent()` |
