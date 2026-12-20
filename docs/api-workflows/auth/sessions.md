[Authentication and sessions](README.md) / [API guides](../README.md)

# Sign in and maintain a session

- [Sign in](#sign-in)
- [Rotate a session](#rotate-a-session)
- [Sign out](#sign-out)
- [Restore a session at startup](#restore-a-session-at-startup)
- [Validate a protected request](#validate-a-protected-request)
- [Recover from an expired token](#recover-from-an-expired-token)
- [Clear client session state](#clear-client-session-state)

## Sign in

Reference AUTH-API-02

`POST /auth/login`

> **Dual-Token Session with User Enumeration Defense.** Issues a 15-minute access token held strictly in JS memory, paired with a 30-day rotated HttpOnly refresh cookie (`balenisa_refresh`) and MongoDB `RefreshSession`. Constant-time dummy password comparison and uniform 401 responses reduce the risk of user enumeration.

Verifies credentials and, on success, creates a server-side `RefreshSession` in MongoDB, writes rotated HttpOnly and CSRF cookies, and returns a 15-minute JWT access token to be kept in frontend JS memory.

### Endpoint and method

| | |
|---|---|
| **Method** | `POST` |
| **Path** | `/auth/login` |
| **Mount** | `app.use("/auth", authRouter)` — `backend/server.js` |
| **Middleware** | `authLimiter` → `loginValidation` → `loginLimiter` → `login` |
| **Auth required** | No — public entry point |
| **Body** | `{ email: string, password: string }` |
| **Rate limit** | `authLimiter` (60 req / 15 min IP) + `loginLimiter` (10 req / 15 min identity-keyed) |

### Security & anti-enumeration design

1. **Email Normalization**: `normalizeEmail(rawEmail)` ensures lookups match regardless of case.
2. **Constant-Time Comparison**: `comparePasswordOrDummy(password, user?.password)` executes a real bcrypt compare against a dummy hash when the user does not exist, equalizing response times.
3. **Uniform 401**: Missing account, incorrect password, and unverified account all emit security audit events but return the exact same response:
   ```json
   { "success": false, "message": "Invalid email or password" }
   ```
4. **Dual Rate Limiting**: `authLimiter` (60/15m) blocks network-level flood; `loginLimiter` (10/15m keyed by email hash) blocks credential-stuffing against specific users.

### Session & token issuance

`createLoginSession(user, req, res)` in `session.js`:
1. Generates 32-byte opaque `refreshToken` and `csrfToken`.
2. Hashes both tokens with HMAC-SHA256 and saves a new `RefreshSession` document in MongoDB with a 30-day expiry (`expiresAt`).
3. Writes two cookies:
   - `balenisa_refresh`: `httpOnly: true`, `sameSite: "lax"`, `path: "/"`, `maxAge: 30 days`, `secure: production`.
   - `balenisa_csrf`: `httpOnly: false` (readable by JS to populate `X-CSRF-Token`), `sameSite: "lax"`, `path: "/"`, `maxAge: 30 days`.
4. Signs a JWT access token:
   - Payload: `{ email: user.email, _id: user._id, sid: sessionData.session._id.toString() }`.
   - Expiration: `JWT_EXPIRES_IN` (15 minutes default).

### Response schema

```jsonc
// 200 OK
{
  "message": "Login Successful",
  "success": true,
  "token": "<jwt_access_token>",
  "email": "user@example.com",
  "firstname": "Jane"
}
```

### Frontend handling

`Login.js:handleSubmit`:
- Dispatches raw `fetch()` with `credentials: 'include'`.
- On success:
  - Calls `setAccessToken(data.token)` in `sessionClient.js` — stores token in JS memory variable, **never in `localStorage`**.
  - Calls `setIsLoggedIn(true)` in `App.js`.
  - Shows success toast.
- On 429: shows specific rate-limit warning.
- On other errors: shows toast with backend message.

### Failure paths

| Tag | Condition | Where | Result |
|---|---|---|---|
| E1 | > 60 req / 15m (IP) or > 10 req / 15m (Identity) | `authLimiter` / `loginLimiter` | `429 AUTH_RATE_LIMITED` |
| E2 | Email/password shape invalid | `loginValidation` | `400 AUTH_VALIDATION_ERROR` |
| E3 | User not found, bad password, or unverified | `comparePasswordOrDummy` | `401 Invalid email or password` |
| E4 | Database or token generation error | `catch` | `500 Internal Server Error` |

### Files involved

| Layer | File | Purpose |
|---|---|---|
| Initiator | `frontend/src/components/loginSignUp/Login.js` | Login form, controlled inputs, `fetch` call |
| Client Store | `frontend/src/api/sessionClient.js` | In-memory `accessToken`, `setAccessToken()` |
| Route | `backend/Routes/auth.routes.js` | `/login` route, dual limiters, validation |
| Controller | `backend/Controllers/AuthControllers/login.js` | Normalized lookup, timing-safe compare, uniform 401 |
| Session Controller | `backend/Controllers/AuthControllers/session.js` | `createLoginSession()`, writes session cookies |
| Session Service | `backend/Services/AuthServices/session.service.js` | `createSession()`, Mongo `RefreshSession` writes |
| Token Service | `backend/Services/AuthServices/token.service.js` | `issueAccessToken({ email, _id, sid })` |
| Password Service | `backend/Services/AuthServices/password.service.js` | `comparePasswordOrDummy` |
| Security Service | `backend/Services/AuthServices/security.service.js` | `normalizeEmail()`, `emitAuthAuditEvent()` |

## Rotate a session

Reference AUTH-API-07

`POST /auth/refresh`

> **RFC 6749 Token Rotation with Reuse Detection.** Each refresh call revokes the active refresh token and issues a new one. Replaying an already-revoked refresh token triggers immediate invalidation of **all** sessions for that user account to contain token theft.

Exchanges a valid, unrevoked HttpOnly refresh cookie (`balenisa_refresh`) for a new 15-minute in-memory access token (JWT) and a fresh rotated refresh cookie. Protects against Cross-Site Request Forgery (CSRF) via double-submit cookie verification.

### Endpoint and method

| | |
|---|---|
| **Method** | `POST` |
| **Path** | `/auth/refresh` |
| **Mount** | `app.use("/auth", authRouter)` — `backend/server.js` |
| **Middleware** | `authLimiter` → `sessionCsrf` → `refresh` |
| **Auth required** | Valid `balenisa_refresh` HttpOnly cookie & matching `balenisa_csrf` cookie |
| **Header** | `X-CSRF-Token: <token>` (double-submit verification) |
| **Credentials** | `include` (browser sends HttpOnly cookies) |
| **Rate limit** | `authLimiter` — 60 req / 15 min, IP-keyed |

### Security controls & verification

#### Double-Submit Cookie CSRF Defense
`sessionCsrf` middleware:
1. Extracts `balenisa_csrf` from `req.headers.cookie`.
2. Reads `X-CSRF-Token` header.
3. Performs constant-time comparison via `crypto.timingSafeEqual(Buffer.from(cookieToken), Buffer.from(headerToken))`.
4. If missing, mismatched length, or unequal, immediately rejects with `403 { success: false, message: "Session verification failed", code: "CSRF_REJECTED" }`.

#### Session Rotation & Reuse Detection
`rotateSession` in `session.service.js`:
1. Computes HMAC-SHA256 hash of incoming refresh token.
2. Queries `RefreshSession.findOne({ tokenHash })`.
3. If session is missing, already revoked (`revokedAt != null`), expired (`expiresAt <= now`), or CSRF hash mismatches:
   - **Reuse Detection Trigger**: If `current.userId` exists, executes `RefreshSession.updateMany({ userId: current.userId, revokedAt: null }, { $set: { revokedAt: now } })`.
   - Returns `null` → controller responds `401 { success: false, message: "Session expired" }`.
4. Creates a new `RefreshSession` document for `current.userId` with fresh opaque tokens and 30-day lifetime.
5. Atomically marks old session revoked (`findOneAndUpdate({ _id: current._id, revokedAt: null }, { $set: { revokedAt: now, lastUsedAt: now } })`).

### Response schema

```jsonc
// 200 OK
{
  "success": true,
  "token": "<new_jwt_access_token>",
  "email": "user@example.com",
  "firstname": "Jane"
}
```

**Set-Cookie Headers:**
- `balenisa_refresh=<opaque_token>; Path=/; Max-Age=2592000; HttpOnly; SameSite=Lax; Secure (prod)`
- `balenisa_csrf=<opaque_token>; Path=/; Max-Age=2592000; SameSite=Lax; Secure (prod)`

### Frontend caller

`sessionClient.js:refreshAccessToken()`:
- Deduplicates concurrent calls via in-flight `refreshPromise`.
- On success: updates in-memory `accessToken` via `setAccessToken(data.token)`.
- Invoked automatically by `App.js` startup effect (`AUTH-FLOW-02`) and `api/axios.js` 401 interceptor (`AUTH-FLOW-04`).

### Failure paths

| Tag | Condition | Where | Result |
|---|---|---|---|
| E1 | > 60 req / 15 min | `authLimiter` | `429 Too Many Requests` |
| E2 | CSRF header missing or mismatch | `sessionCsrf` | `403 CSRF_REJECTED` |
| E3 | Refresh token expired, invalid, or replayed | `rotateSession` | `401 Session expired` (triggers all-session revocation on replay) |
| E4 | User unverified or missing | `UserModel.findById` | `401 Session expired` |
| E5 | Database error | `catch` | `500 Internal Server Error` |

### Files involved

| Layer | File | Purpose |
|---|---|---|
| Client | `frontend/src/api/sessionClient.js` | `refreshAccessToken()`, `getCsrfToken()`, `setAccessToken()` |
| Route | `backend/Routes/auth.routes.js` | `router.post('/refresh', authLimiter, sessionCsrf, refresh)` |
| Middleware | `backend/Middlewares/sessionCsrf.js` | Timing-safe double-submit CSRF validation |
| Controller | `backend/Controllers/AuthControllers/session.js` | `refresh()`, writes rotated cookies |
| Service | `backend/Services/AuthServices/session.service.js` | `rotateSession()`, `createSession()`, reuse detection |
| Service | `backend/Services/AuthServices/token.service.js` | `issueAccessToken({ email, _id, sid })` |
| Model | `backend/models/RefreshSession.js` | Mongoose schema for refresh sessions with HMAC hashes |

## Sign out

Reference AUTH-API-08

`POST /auth/logout` & `POST /auth/logout-all`

> **Server-Side Revocation with Clean Cookie Wipe.** Unlike purely client-side logout, Balensia invalidates the backing session in MongoDB (`RefreshSession`) and instructs the browser to purge all session cookies, preventing stale token rotation.

- `POST /auth/logout`: Revokes the active session associated with the incoming `balenisa_refresh` cookie and clears browser cookies.
- `POST /auth/logout-all`: Re-authenticates via `verifyToken` and revokes **all** active sessions across every device and browser belonging to the authenticated user.

### Endpoints and methods

| | POST /auth/logout | POST /auth/logout-all |
|---|---|---|
| **Mount** | `app.use("/auth", authRouter)` | `app.use("/auth", authRouter)` |
| **Middleware** | `authLimiter` → `sessionCsrf` → `logout` | `verifyToken` → `authLimiter` → `logoutAll` |
| **Auth required** | `balenisa_csrf` + `balenisa_refresh` cookies | `Authorization: Bearer <token>` |
| **Rate limit** | `authLimiter` — 60 req / 15 min | `authLimiter` — 60 req / 15 min |
| **Scope** | Current device session | All sessions for the user |

### Teardown mechanism

1. **CSRF Validation (`/logout`)**: `sessionCsrf` ensures an untrusted origin cannot trigger arbitrary logouts.
2. **Database Revocation**:
   - `/logout`: calls `revokeSession(refreshToken)`, executing `RefreshSession.findOneAndUpdate({ tokenHash, revokedAt: null }, { $set: { revokedAt: new Date() } })`.
   - `/logout-all`: calls `revokeAllSessions(req.userId)`, setting `revokedAt: new Date()` on all matching documents.
3. **Cookie Clearing**: `clearSessionCookies(res)` issues `res.clearCookie("balenisa_refresh")` and `res.clearCookie("balenisa_csrf")`.
4. **Frontend Cleanup**:
   - `clearAccessToken()` sets in-memory `accessToken` to `null`.
   - `queryClient.clear()` evicts all cached queries from memory.
   - `setIsLogout(true)` and `setIsLoggedIn(false)` flip React state to re-render the unauthenticated app shell.

### Response schema

```jsonc
// 200 OK (POST /auth/logout)
{ "success": true, "message": "Logged out successfully" }

// 200 OK (POST /auth/logout-all)
{ "success": true, "message": "Logged out from all sessions" }
```

### Frontend caller

- `LandingPage.js:handleLogout`: called from desktop header, sidebar, and mobile menu.
- Calls `await logoutSession()` (`sessionClient.js`), then `queryClient.clear()`.

### Failure paths

| Tag | Condition | Where | Result |
|---|---|---|---|
| E1 | > 60 req / 15 min | `authLimiter` | `429 Too Many Requests` |
| E2 | CSRF token missing or mismatch | `sessionCsrf` (`/logout`) | `403 CSRF_REJECTED` |
| E3 | Access token missing or invalid | `verifyToken` (`/logout-all`) | `401 Unauthorized` |
| E4 | Database failure | `catch` | `500 Internal Server Error` |

### Files involved

| Layer | File | Purpose |
|---|---|---|
| Initiator | `frontend/src/components/landingPage/LandingPage.js` | UI buttons, `handleLogout()` handler |
| Client | `frontend/src/api/sessionClient.js` | `logoutSession()`, `clearAccessToken()` |
| Route | `backend/Routes/auth.routes.js` | `router.post('/logout', ...)` and `router.post('/logout-all', ...)` |
| Middleware | `backend/Middlewares/sessionCsrf.js` | Double-submit CSRF verification |
| Middleware | `backend/Middlewares/Auth.js` | Bearer token validation for `/logout-all` |
| Controller | `backend/Controllers/AuthControllers/session.js` | `logout()`, `logoutAll()`, cookie clearing |
| Service | `backend/Services/AuthServices/session.service.js` | `revokeSession()`, `revokeAllSessions()` |
| Model | `backend/models/RefreshSession.js` | Tracks session revocation timestamps |

## Restore a session at startup

Reference AUTH-FLOW-02

Internal frontend application startup workflow.

> **Zero-LocalStorage Persistent Authentication.** On application load, `App.js` concurrently displays the splash screen while silently renewing the in-memory access token via `POST /auth/refresh` using the HttpOnly `balenisa_refresh` cookie. No tokens are ever stored in `localStorage`.

Restores user authentication state upon opening or refreshing the web application without requiring manual login, while keeping access tokens out of vulnerable persistent browser storage.

### Initiation trigger

Mounted unconditionally in `App.js` root component:
```javascript
useEffect(() => {
  let active = true;
  if (isLogout) {
    setIsLoggedIn(false);
    setIsLoading(false);
    return undefined;
  }

  const minSplashDuration = process.env.NODE_ENV === 'test' ? 0 : 2000;
  const timer = new Promise((resolve) => setTimeout(resolve, minSplashDuration));

  Promise.all([refreshAccessToken(), timer]).then(([session]) => {
    if (!active) return;
    setIsLoggedIn(Boolean(session?.token));
    setIsLoading(false);
  });
  return () => { active = false; };
}, [isLogout]);
```

### Execution sequence

1. **Splash Display**: Renders `<SplashScreen />` for a minimum of 2000 ms to provide smooth visual stability.
2. **CSRF Extraction**: `getCsrfToken()` reads the `balenisa_csrf` cookie from `document.cookie`.
3. **Silent POST /auth/refresh**:
   Dispatches request with `credentials: 'include'` and header `X-CSRF-Token: csrfToken`.
4. **Backend Rotation**:
   Backend validates CSRF, rotates the session in MongoDB, and sets fresh rotated cookies (`balenisa_refresh` and `balenisa_csrf`).
5. **Credential Store**:
   `setAccessToken(data.token)` saves the new JWT into JavaScript closure memory in `sessionClient.js`.
6. **State Gate Transition**:
   `setIsLoggedIn(Boolean(session?.token))` flips `isLoggedIn` to `true`, and `setIsLoading(false)` unmounts the splash screen.
7. **App Mounting**:
   `App.js` mounts `BrowserRouter` and `LandingPage`. If refresh fails (e.g. no cookie), `isLoggedIn` remains `false` and the unauthenticated `Login` view is displayed.

### Files involved

| Layer | File | Purpose |
|---|---|---|
| Root Shell | `frontend/src/App.js` | Startup `useEffect`, splash timer, `isLoggedIn` state gate |
| Client | `frontend/src/api/sessionClient.js` | `refreshAccessToken()`, `getCsrfToken()`, `setAccessToken()` |
| Endpoint | `backend/Controllers/AuthControllers/session.js` | `refresh()` controller |
| Service | `backend/Services/AuthServices/session.service.js` | `rotateSession()` |

## Validate a protected request

Reference AUTH-FLOW-01

Internal middleware flow running on every protected API call.

> **Universal Authentication Guard with MongoDB Session Verification.** Validates the JWT signature and claims, then queries MongoDB via `isSessionActive(decoded.sid, decoded._id)` to ensure the session has not been revoked on the server. Scopes downstream database access strictly to `req.userId`.

Protects every authenticated endpoint across `/expense`, `/bills`, `/ml`, `/report`, `/chart`, `/income`, and `/api`. Guarantees that requests without a valid, unrevoked session receive `401 Unauthorized`, handing off to `AUTH-FLOW-04` for silent retry or forced re-authentication.

### Applicable routes

Universally mounted across all application feature routers:
- `/expense` (`backend/Routes/expense.routes.js`)
- `/bills` (`backend/Routes/bill.routes.js`)
- `/income` (`backend/Routes/income.routes.js`)
- `/chart` (`backend/Routes/chart.routes.js`)
- `/report` (`backend/Routes/report.routes.js`)
- `/ml` (`backend/Routes/ml.router.js`)
- `/api/sia` (`backend/Routes/sia.routes.js`)
- Selected `/auth` administrative routes (`/logout-all`, `/request-deletion`, `/cancel-deletion`, `/deletion-status`)

### Verification pipeline (`verifyToken`)

1. **Header Inspection**:
   Extracts `req.headers.authorization`. If absent or not starting with `Bearer `, returns `401 { success: false, message: "Authorization token missing" }`.
2. **Cryptographic Verification**:
   Calls `jwt.verify(token, process.env.JWT_SECRET)`. Validates expiration timestamp (`exp`) and HMAC signature. Rejects tampering and expired tokens.
3. **Payload Inspection**:
   Validates that `decoded._id` exists; returns `401 { success: false, message: "Invalid token payload" }` if absent.
4. **Active Session Database Verification**:
   ```javascript
   if (decoded.sid && !(await isSessionActive(decoded.sid, decoded._id))) {
     return res.status(401).json({ success: false, message: "Invalid or expired token" });
   }
   ```
   Queries `RefreshSession.findOne({ _id: sessionId, userId, revokedAt: null, expiresAt: { $gt: new Date() } })`. If revoked or expired, rejects immediately.
5. **Identity Attachment**:
   Sets `req.userId = decoded._id`. Downstream controllers strictly filter queries by `req.userId`, ensuring zero cross-tenant access.

### Failure paths

| Tag | Condition | Result |
|---|---|---|
| E1 | Header missing or malformed | `401 Authorization token missing` |
| E2 | JWT expired or invalid signature | `401 Invalid or expired token` |
| E3 | Payload missing `_id` | `401 Invalid token payload` |
| E4 | Backing session revoked or expired in DB | `401 Invalid or expired token` |

### Files involved

| Layer | File | Purpose |
|---|---|---|
| Client | `frontend/src/api/axios.js` | Request interceptor attaching Bearer token |
| Client Store | `frontend/src/api/sessionClient.js` | `getAccessToken()` |
| Middleware | `backend/Middlewares/Auth.js` | `verifyToken` execution |
| Service | `backend/Services/AuthServices/session.service.js` | `isSessionActive()` MongoDB query |
| Model | `backend/models/RefreshSession.js` | Backing session document |

## Recover from an expired token

Reference AUTH-FLOW-04

Automatic token renewal and fallback re-authentication flow.

> **Transparent 401 Recovery with Safe Hard Fallback.** When an in-memory access token expires, the Axios response interceptor intercepts the 401, calls `refreshAccessToken()`, and replays the original request transparently. If refresh fails, it falls back to `forceReauth()` to wipe local caches and navigate to `/`.

Prevents user workflow disruption when short-lived (15-minute) access tokens expire during active sessions. Seamlessly rotates session credentials and replays the original query or mutation without surfacing errors to the user.

### Initiation trigger

Catches any `401 Unauthorized` response on the shared Axios instance (`frontend/src/api/axios.js`):
```javascript
api.interceptors.response.use(
  (response) => response,
  async (error) => {
    const originalRequest = error.config;
    if (error.response?.status === 401 && !originalRequest?._sessionRetry && await refreshAccessToken()) {
      originalRequest._sessionRetry = true;
      return api(originalRequest);
    }
    if (error.response) {
      handleApiError(error.response);
    }
    return Promise.reject(error);
  }
);
```

### Execution sequence

1. **401 Caught**: A protected API request fails with `401` (access token expired after 15 minutes or invalidated).
2. **Retry Guard Check**: Interceptor checks `!originalRequest._sessionRetry`. If true, attempts silent renewal.
3. **Silent Refresh**:
   Awaits `refreshAccessToken()` (`sessionClient.js`), sending `POST /auth/refresh` with HttpOnly cookie and CSRF token.
4. **Transparent Replay**:
   - If refresh returns a valid session:
     - Sets `originalRequest._sessionRetry = true` to guard against infinite loops.
     - Calls `setAccessToken(data.token)`.
     - Replays the original request: `return api(originalRequest)`.
     - The calling React component or mutation hook receives the successful 200 response transparently.
5. **Fallback on Refresh Failure**:
   - If `refreshAccessToken()` returns `null` (e.g. 30-day session expired, or revoked by server):
     - Passes response to `handleApiError(error.response)`.
     - Invokes `forceReauth()`:
       ```javascript
       export const forceReauth = () => {
         clearAccessToken();
         queryClient.clear();
         window.location.replace("/");
       };
       ```
     - Purges in-memory token, flushes TanStack cache, and forces hard browser navigation to `/` to remount unauthenticated App shell.

### Files involved

| Layer | File | Purpose |
|---|---|---|
| Interceptor | `frontend/src/api/axios.js` | Response interceptor, retry logic, `_sessionRetry` flag |
| Client | `frontend/src/api/sessionClient.js` | `refreshAccessToken()`, `setAccessToken()`, `clearAccessToken()` |
| Error Handler | `frontend/src/api/handleApiError.js` | `handleApiError()`, `forceReauth()` |
| Cache | `frontend/src/query/queryClient.js` | `queryClient.clear()` |

## Clear client session state

Reference AUTH-FLOW-03

Complete application teardown workflow upon user logout.

> **Synchronous Client Purge with Asynchronous Server Revocation.** Logs out the user by revoking the MongoDB session via `POST /auth/logout`, clearing browser cookies, zeroing out in-memory access credentials, and wiping the TanStack Query cache to guarantee zero cross-session data leakage.

Terminates an authenticated session completely across both frontend and backend when the user clicks "Logout" from the desktop header, sidebar, or mobile settings panel.

### Initiation trigger

Initiated in `LandingPage.js:handleLogout`:
```javascript
const handleLogout = async () => {
    await logoutSession();
    // Clears cached server state so the next login on this tab never sees the previous user's data.
    queryClient.clear();
    const data = {
        "message": "Logged out successfully"
    };
    signUpSuccessToast(data);
    setIsLogout(true);
    setIsLoggedIn(false);
};
```

### Execution sequence

1. **User Action**: User clicks logout in header, desktop sidebar, or mobile menu.
2. **Server Dispatch**: `logoutSession()` (`sessionClient.js`) dispatches `POST /auth/logout` with `credentials: 'include'` and header `X-CSRF-Token: getCsrfToken()`.
3. **Server Revocation**:
   - `sessionCsrf` middleware validates CSRF token.
   - `revokeSession(refreshToken)` marks the backing `RefreshSession` document in MongoDB with `revokedAt: new Date()`.
   - `clearSessionCookies(res)` issues deletion headers for both `balenisa_refresh` and `balenisa_csrf`.
4. **Memory Credential Purge**:
   `sessionClient.js:logoutSession` in its `finally` block calls `clearAccessToken()`, setting the in-memory JWT variable to `null`.
5. **Cache Eviction**:
   `queryClient.clear()` purges all cached TanStack queries (expenses, budgets, reports, income) from browser memory.
6. **State Flip & Feedback**:
   Shows confirmation toast, flips `setIsLogout(true)` and `setIsLoggedIn(false)`. `App.js` transitions in-place to the unauthenticated `Login` view.

### Files involved

| Layer | File | Purpose |
|---|---|---|
| Initiator | `frontend/src/components/landingPage/LandingPage.js` | UI buttons and `handleLogout()` handler |
| Client | `frontend/src/api/sessionClient.js` | `logoutSession()`, `clearAccessToken()` |
| Cache | `frontend/src/query/queryClient.js` | `queryClient.clear()` |
| Endpoint | `backend/Controllers/AuthControllers/session.js` | `logout()` controller, cookie clearing |
| Service | `backend/Services/AuthServices/session.service.js` | `revokeSession()` MongoDB write |
| Model | `backend/models/RefreshSession.js` | `revokedAt` tracking |
