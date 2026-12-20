[Health and notifications](README.md) / [API guides](../README.md)

# Register and revoke devices

- [Register a device](#register-a-device)
- [Revoke a device](#revoke-a-device)

## Register a device

Reference SYSTEM-03

`POST /api/device-token`

Traced directly to [`backend/Controllers/PushNotifications/deviceRegistration.js`](../../../backend/Controllers/PushNotifications/deviceRegistration.js), [`backend/models/DeviceToken.js`](../../../backend/models/DeviceToken.js), [`frontend/src/components/hooks/useWebPush.js`](../../../frontend/src/components/hooks/useWebPush.js), and [`frontend/src/components/hooks/useMobilePush.js`](../../../frontend/src/components/hooks/useMobilePush.js).

Registers an FCM (Firebase Cloud Messaging) device push token for an authenticated user on Web or Mobile platforms. Links the hardware token to the caller's `userId`, records the platform (`web` or `mobile`), optionally saves user privacy preview preferences (`generic` or `detailed`), and guarantees cross-account isolation so a token belonging to another user cannot be hijacked.

### Route & Method

| Attribute | Specification |
|---|---|
| **Method** | `POST` |
| **Path** | `/api/device-token` |
| **Mount** | `app.use("/api", apiLimiter, apiRouter)` in `backend/app.js` |
| **Route Declaration** | `router.post('/device-token', verifyToken, deviceRegistration)` in `backend/Routes/api.routes.js` |
| **Middleware Chain** | `requestIdMiddleware` → `requestMetricsMiddleware` → `helmet` → `cors` → `apiLimiter` → `verifyToken` → `deviceRegistration` |
| **Authentication** | Required — Bearer JWT in `Authorization` header (`req.userId`) |
| **Rate Limiting** | `apiLimiter` (100 requests per 15 minutes per IP/User) |
| **Allowed Platforms** | `"web"`, `"mobile"` |
| **Allowed Previews** | `"generic"`, `"detailed"` (optional) |

### Execution Sequence

#### Stage 1: Push Permission & Token Extraction
1. Browser (`useWebPush`) or native device (`useNativePush`) requests system push permission.
2. FCM client library or Capacitor PushNotifications plugin returns an active device registration token.
3. Hook calls `api.post("/api/device-token", { token, platform, notificationPreview })` using the shared Axios client.

#### Stage 2: Security & Input Validation
4. Express evaluates `apiLimiter` and `verifyToken`, extracting and binding `req.userId`.
5. Controller validates input payload:
   - `token` must be a non-empty string.
   - `platform` must be strictly `"web"` or `"mobile"`.
   - If `notificationPreview` is defined, it must be `"generic"` or `"detailed"`.
   - Returns `400 Bad Request` if any validation check fails.

#### Stage 3: Claim-or-Create Logic
6. Trims whitespace from token: `normalizedToken = token.trim()`.
7. **Claim Existing Token**:
   ```javascript
   const claimed = await DeviceToken.findOneAndUpdate(
     { token: normalizedToken, userId },
     { $set: registration },
     { new: true }
   );
   ```
   *If the token is already registered to THIS user, it refreshes timestamps and settings.*
8. **Create New Token**:
   - If not claimed, attempts creation:
     ```javascript
     await DeviceToken.create({ token: normalizedToken, ...registration });
     ```
   - **Cross-Account Collision Guard (`E11000`)**:
     - The MongoDB collection enforces a unique index on `{ token: 1 }`.
     - If the token is already registered to a *different* user account, MongoDB throws `E11000`.
     - Controller catches `err.code === 11000` and responds with `409 Conflict`:
       ```json
       {
         "message": "Device token already registered to another account",
         "success": false
       }
       ```

#### Stage 4: Response & Downstream Consumers
9. On success, controller responds with `200 OK`:
   ```json
   {
     "message": "Device registered successfully"
   }
   ```
10. Downstream workers:
    - `backend/Services/push.service.js` queries `DeviceToken` to deliver FCM pushes for recurring expenses and budget alerts.
    - `backend/cron/staleDeviceCleanup.js` prunes tokens untouched for over 90 days.

### HTTP API Specification

#### 4.1 Request Example

```http
POST /api/device-token HTTP/1.1
Host: api.expense-manager.local
Authorization: Bearer <valid_jwt_token>
Content-Type: application/json

{
  "token": "fcm_token_xyz987654321_abc",
  "platform": "web",
  "notificationPreview": "detailed"
}
```

#### 4.2 Responses

##### 200 OK — Success
```json
{
  "message": "Device registered successfully"
}
```

##### 400 Bad Request — Validation Failure
```json
{
  "message": "Platform must be 'web' or 'mobile'",
  "success": false
}
```

##### 409 Conflict — Token Owned by Another Account
```json
{
  "message": "Device token already registered to another account",
  "success": false
}
```

### Security & Resilience Rules

> [!IMPORTANT]
> **Unique Device Ownership**: The `{ token: 1 }` unique MongoDB index prevents multiple user accounts from registering the same physical device token. Shared devices must explicitly re-register upon new account login.

> [!NOTE]
> **Automated Lifecycle**: Stale device tokens do not linger forever. They are pruned daily by `cron/staleDeviceCleanup.js` after 90 days of inactivity. If FCM returns an invalid token code during send, `push.service.js` removes it immediately.

## Revoke a device

Reference SYSTEM-04

`DELETE /api/device-token`

Traced directly to [`backend/Controllers/PushNotifications/deviceRevocation.js`](../../../backend/Controllers/PushNotifications/deviceRevocation.js), [`backend/models/DeviceToken.js`](../../../backend/models/DeviceToken.js), and [`backend/tests/deviceRevocation.test.js`](../../../backend/tests/deviceRevocation.test.js).

Provides explicit user-initiated revocation of an FCM device push token (for example, on logout from a specific device or when disabling notifications on that hardware). Enforces strict multi-tenant isolation so callers cannot delete another account's token. Features an idempotent execution contract where deleting a missing or already-removed token succeeds gracefully with `200 OK`.

### Route & Method

| Attribute | Specification |
|---|---|
| **Method** | `DELETE` |
| **Path** | `/api/device-token` |
| **Mount** | `app.use("/api", apiLimiter, apiRouter)` in `backend/app.js` |
| **Route Declaration** | `router.delete('/device-token', verifyToken, revokeDeviceToken)` in `backend/Routes/api.routes.js` |
| **Middleware Chain** | `requestIdMiddleware` → `requestMetricsMiddleware` → `helmet` → `cors` → `apiLimiter` → `verifyToken` → `revokeDeviceToken` |
| **Authentication** | Required — Bearer JWT in `Authorization` header (`req.userId`) |
| **Rate Limiting** | `apiLimiter` (100 requests per 15 minutes per IP/User) |
| **Body Parameter** | `{ token: string }` |

### Execution Sequence

#### Stage 1: Client Revocation Trigger
1. User logs out on this specific device or manually disables push alerts in settings.
2. Frontend dispatches `DELETE /api/device-token` with `{ token }` in the request body.

#### Stage 2: Security & Validation
3. Express verifies JWT token, extracts `req.userId`, and checks rate limits.
4. Validates request body:
   - `token` must be present, a string, and non-whitespace.
   - If invalid, returns `400 Bad Request` with `{ message: "Device token is required", success: false }`.

#### Stage 3: Scoped Tenant Deletion
5. Queries MongoDB:
   ```javascript
   await DeviceToken.deleteOne({ token: token.trim(), userId: req.userId });
   ```
   - **Cross-Tenant Guard**: Query matches *both* `token` and `userId`. A user cannot delete another user's device token even if guessed.

#### Stage 4: Idempotent Success Response
6. Whether `deletedCount` is 1 or 0 (already deleted or belonged to another user), returns `200 OK`:
   ```json
   {
     "message": "Device token revoked",
     "success": true
   }
   ```
   - Eliminates client race conditions and duplicate-invoke errors on network retry.

### HTTP API Specification

#### 4.1 Request Example

```http
DELETE /api/device-token HTTP/1.1
Host: api.expense-manager.local
Authorization: Bearer <valid_jwt_token>
Content-Type: application/json

{
  "token": "fcm_token_xyz987654321_abc"
}
```

#### 4.2 Responses

##### 200 OK — Successfully Revoked (or Idempotent Replay)
```json
{
  "message": "Device token revoked",
  "success": true
}
```

##### 400 Bad Request — Missing Token
```json
{
  "message": "Device token is required",
  "success": false
}
```

##### 401 Unauthorized — Missing / Invalid JWT
```json
{
  "message": "Access Denied. No Token Provided.",
  "success": false
}
```

### Security Invariants

> [!IMPORTANT]
> **Tenant Scoping**: The MongoDB delete criteria `{ token: token.trim(), userId: req.userId }` strictly scopes token deletion to the authenticated caller. Calling this route cannot disrupt push delivery to another user's device.
