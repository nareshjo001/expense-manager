[Authentication and sessions](README.md) / [API guides](../README.md)

# Registration and account recovery

- [Create an account](#create-an-account)
- [Verify an OTP](#verify-an-otp)
- [Resend an OTP](#resend-an-otp)
- [Request a password reset](#request-a-password-reset)
- [Reset the password](#reset-the-password)

## Create an account

Reference AUTH-API-01

`POST /auth/signup`

> **Not create-only.** An email that exists but is unverified is silently reused — its name, password and OTP are overwritten and a fresh code is sent. `409` is returned only when the existing account is already verified.

Creates (or reuses an unverified) user document, hashes the password with bcrypt, issues a 6-digit OTP, and emails it. Does **not** log the user in — no JWT or session cookies are issued here.

### Endpoint and method

| | |
|---|---|
| **Method** | `POST` |
| **Path** | `/auth/signup` |
| **Mount** | `app.use("/auth", authRouter)` — `backend/server.js` |
| **Middleware** | `authLimiter` → `signupValidation` → `otpIssueLimiter` → `signup` |
| **Auth required** | No — public entry point |
| **Body** | `{ fullName: string, email: string, password: string }` |
| **Rate limit** | `authLimiter` (60 req / 15 min IP-keyed) + `otpIssueLimiter` (5 req / 15 min identity-keyed) |

### Request fields and validation

| Field | Client check (`SignUp.js`) | Server check (`signupValidation`, Joi) |
|---|---|---|
| `fullName` | non-empty (trimmed check) | `min(4).max(50).required()` |
| `email` | regex `^[^\s@]+@[^\s@]+\.[^\s@]+$` | `Joi.string().trim().lowercase().email().max(254).required()` |
| `password` | `length >= 8` | `min(8).max(72) bytes UTF-8.required()` |

Schema calls `.unknown(false)` — extra unexpected body fields fail with `AUTH_VALIDATION_ERROR` (400).
`normalizeEmail(rawEmail)` runs on the server before querying MongoDB, preventing case-variant duplicates.

### Middleware order

`authLimiter` (IP, max 60) → `signupValidation` (Joi shape) → `otpIssueLimiter` (identity, max 5) → `signup`. No `verifyToken` — this route is public. Rate limiting runs before and after validation.

### Controller/service/model behaviour

1. `normalizeEmail(rawEmail)` trims and lowercases email.
2. `UserModel.findOne({ email })`.
3. If found and `isVerified` — emits audit event (`reason: 'existing_verified_account'`) and returns `409 "User Already Exists"`.
4. `generateOTP()` (crypto.randomInt, 6 digits), `hashOTP()` (sha256), 5-minute expiry, 10-minute `verificationExpiresAt`.
5. `hashPassword()` (bcrypt, 10 salt rounds) — computed before any document write.
6. If found and unverified: reuses document, updating `fullName`, `password`, `otp`, `otpExpiry`, `lastOtpSent`, `verificationExpiresAt`, then `save()`.
7. Otherwise: `new UserModel({...}).save()`.
8. `sendOTPEmail(email, otp, "verify")` — Brevo transactional API call, awaited.
9. Emits audit event `signup_requested`.

### Password/JWT behaviour

Password: bcrypt, cost factor 10, UTF-8 byte length bounded to 72 bytes. **No JWT or session is generated or returned by this endpoint.**

### Response schema

```jsonc
// 201 Created
{ "message": "Registered successfully. Verify OTP to continue", "success": true }
```

### Frontend caller

`SignUp.js`, via the browser's raw `fetch` with `disabled={isFetching}` duplicate submit protection. On success, transitions to `OTPForm.js` (`AUTH-API-03`).

### Failure paths

| Tag | Condition | Where | Result |
|---|---|---|---|
| E1 | > 60 req / 15 min (IP) or > 5 req / 15 min (Identity) | `authLimiter` / `otpIssueLimiter` | `429 Too Many Requests` |
| E2 | Email/password shape invalid or extra fields present | `signupValidation` | `400 AUTH_VALIDATION_ERROR` |
| E3 | Email already registered and verified | Controller guard | `409 User Already Exists` |
| E4 | Brevo email dispatch fails | `sendOTPEmail` | `500 Internal Server Error` |
| E5 | Database or bcrypt error | `catch` | `500 Internal Server Error` |

### Files involved

| Layer | File | Purpose |
|---|---|---|
| Component | `frontend/src/components/loginSignUp/SignUp.js` | Form fields, client checks, fetch call |
| Route | `backend/Routes/auth.routes.js` | Route definition, limiters, validation |
| Validation | `backend/Middlewares/AuthValidation.js` | `signupValidation` |
| Service | `backend/Services/AuthServices/validation.service.js` | Joi schemas (`unknown(false)`) |
| Controller | `backend/Controllers/AuthControllers/signup.js` | `signup` |
| Email Service | `backend/Services/AuthServices/email.service.js` | `sendOTPEmail()` (Brevo API) |
| Model | `backend/config/Schemas.js` | `UserModel` with `verificationExpiresAt` TTL index |

## Verify an OTP

Reference AUTH-API-03

`POST /auth/verify-otp`

> **Constant-Time Verification with Cryptographic Reset Token Issuance.** Validates 6-digit OTP using `safeHashEqual()` to eliminate timing attacks. An atomic database update prevents concurrent OTP replay. The reset branch returns a single-use 43-character URL-safe `resetToken` valid for 10 minutes.

Validates a 6-digit OTP code against the hashed value in MongoDB. Serves two distinct journeys:
1. **Signup Verification**: Completes account registration by setting `isVerified: true` and disarming the MongoDB TTL index.
2. **Password Reset Verification**: Grants access to the reset window by issuing a 43-character URL-safe `resetToken` required by `POST /auth/reset-password` (`AUTH-API-06`).

### Endpoint and method

| | |
|---|---|
| **Method** | `POST` |
| **Path** | `/auth/verify-otp` |
| **Mount** | `app.use("/auth", authRouter)` — `backend/server.js` |
| **Middleware** | `authLimiter` → `verifyOtpValidation` → `otpVerifyLimiter` → `verifyOTP` |
| **Auth required** | No — public entry point |
| **Body** | `{ email: string, otp: string }` |
| **Rate limit** | `authLimiter` (60 req / 15 min IP) + `otpVerifyLimiter` (8 req / 15 min identity-keyed) |

### Security & branch execution

#### Timing-Safe Comparison
`safeHashEqual(inputOtpHash, user.otp)` executes `crypto.timingSafeEqual()` on SHA-256 digests. If invalid, expired, or neither flow condition matches, returns `400 { success: false, message: "Invalid or expired OTP" }`.

#### Atomic Consumption
`UserModel.findOneAndUpdate` includes `{ _id: user._id, otp: inputOtpHash, otpExpiry: { $gt: new Date() }, isPasswordReset: isResetFlow }` in the query condition:
- **Signup Flow** (`!user.isVerified && !user.isPasswordReset`):
  - Sets `isVerified: true, isPasswordReset: false`.
  - Unsets `otp, otpExpiry, lastOtpSent, verificationExpiresAt, passwordResetExpiry`.
  - Disarms MongoDB 10-minute self-deletion TTL index.
  - Response: `{ message: "Email verified successfully", success: true }`.
- **Reset Flow** (`user.isVerified && user.isPasswordReset`):
  - Generates 43-character URL-safe `resetToken` via `generateResetToken()`.
  - Sets `isVerified: true, isPasswordReset: true, otp: hashResetToken(resetToken), passwordResetExpiry: getVerificationExpiry(10)`.
  - Unsets `otpExpiry, lastOtpSent, verificationExpiresAt`.
  - Response: `{ message: "Verification successful", success: true, resetToken }`.

### Response schema

#### Signup Branch (200 OK)
```jsonc
{ "message": "Email verified successfully", "success": true }
```

#### Password Reset Branch (200 OK)
```jsonc
{
  "message": "Verification successful",
  "success": true,
  "resetToken": "<reset-token>"
}
```

### Failure paths

| Tag | Condition | Where | Result |
|---|---|---|---|
| E1 | > 60 req / 15m (IP) or > 8 req / 15m (Identity) | `authLimiter` / `otpVerifyLimiter` | `429 AUTH_RATE_LIMITED` |
| E2 | OTP not 6 digits or email malformed | `verifyOtpValidation` | `400 AUTH_VALIDATION_ERROR` |
| E3 | OTP incorrect, expired, or flow mismatch | `safeHashEqual` check | `400 Invalid or expired OTP` |
| E4 | Concurrent replay attempt | `findOneAndUpdate` | `400 Invalid or expired OTP` |
| E5 | Database error | `catch` | `500 Internal Server Error` |

### Files involved

| Layer | File | Purpose |
|---|---|---|
| Route | `backend/Routes/auth.routes.js` | Route definition with dual limiters and validation |
| Validation | `backend/Middlewares/AuthValidation.js` | `verifyOtpValidation` (Joi: email, /^\d{6}$/) |
| Controller | `backend/Controllers/AuthControllers/verifyOTP.js` | Timing-safe check, atomic branch update |
| Service | `backend/Services/AuthServices/otp.service.js` | `hashOTP()`, `getVerificationExpiry()` |
| Security | `backend/Services/AuthServices/security.service.js` | `safeHashEqual()`, `generateResetToken()`, `hashResetToken()` |
| Model | `backend/config/Schemas.js` | `UserModel` |

## Resend an OTP

Reference AUTH-API-04

`POST /auth/resend-otp`

> **Signup Verification Resend with Constant-Time Anti-Enumeration.** Dedicated exclusively to unverified accounts in the registration flow. Enforces a 120-second server cooldown (`canResendOtp`) and always returns `202 Accepted` with uniform timing (`waitForRecoveryResponse`), preventing email probing.

Re-issues a fresh 6-digit verification code for an existing unverified user account. Extends the account's 10-minute MongoDB TTL purge timer and emails the new OTP via Brevo.

### Endpoint and method

| | |
|---|---|
| **Method** | `POST` |
| **Path** | `/auth/resend-otp` |
| **Mount** | `app.use("/auth", authRouter)` — `backend/server.js` |
| **Middleware** | `authLimiter` → `emailOnlyValidation` → `otpIssueLimiter` → `resendOTP` |
| **Auth required** | No — public entry point |
| **Body** | `{ email: string }` |
| **Rate limit** | `authLimiter` (60 req / 15 min IP) + `otpIssueLimiter` (5 req / 15 min identity-keyed) |
| **Cooldown** | 120 seconds (`COOLDOWN_MS = 120 * 1000`) |

### Security & anti-enumeration design

1. **Anti-Enumeration Response**:
   If the user does not exist, is already verified, or is currently within the 120-second cooldown window, the controller emits an audit event (`reason: 'ineligible_or_cooldown'`) and invokes `sendGenericResendResponse(res, startedAt)`:
   - Awaits `waitForRecoveryResponse(startedAt)` to equalize execution duration.
   - Responds with `202 Accepted`:
     ```json
     { "message": "If an account exists with this email, a verification code has been sent.", "success": true }
     ```
2. **Reissuance**:
   When eligible, generates fresh 6-digit OTP, updates `otpExpiry` (5 min), `lastOtpSent` (now), and `verificationExpiresAt` (10 min), saves to MongoDB, and emails via Brevo (`sendOTPEmail(email, otp, 'verify')`).

### Response schema

```jsonc
// 202 Accepted (Standard & Silent Branch)
{
  "message": "If an account exists with this email, a verification code has been sent.",
  "success": true
}
```

### Failure paths

| Tag | Condition | Where | Result |
|---|---|---|---|
| E1 | > 60 req / 15m (IP) or > 5 req / 15m (Identity) | `authLimiter` / `otpIssueLimiter` | `429 AUTH_RATE_LIMITED` |
| E2 | Email format malformed | `emailOnlyValidation` | `400 AUTH_VALIDATION_ERROR` |
| E3 | Email service failure | `sendOTPEmail` | `202 Accepted` (database reverted, logged internally) |
| E4 | Unhandled runtime error | `catch` | `500 Internal Server Error` |

### Files involved

| Layer | File | Purpose |
|---|---|---|
| Initiator | `frontend/src/components/loginSignUp/OTPForm.js` | Resend button with local 120s countdown |
| Route | `backend/Routes/auth.routes.js` | `/resend-otp` route, dual limiters, validation |
| Controller | `backend/Controllers/AuthControllers/resendOTP.js` | Cooldown check, generic 202 response |
| Service | `backend/Services/AuthServices/otp.service.js` | `canResendOtp()`, `generateOTP()`, `hashOTP()` |
| Security | `backend/Services/AuthServices/security.service.js` | `waitForRecoveryResponse()`, `RECOVERY_RESPONSE` |
| Model | `backend/config/Schemas.js` | `UserModel` |

## Request a password reset

Reference AUTH-API-05

`POST /auth/forgot-password`

> **Password Reset Initiation with User Enumeration Defense.** Restricted to existing, verified accounts. Always returns `202 Accepted` via constant-time delay (`waitForRecoveryResponse`), preventing attackers from confirming whether an email address is registered.

Initiates the password reset workflow. Verifies that the account is active and verified, enforces a 120-second cooldown, saves a new 6-digit OTP with `isPasswordReset: true`, and emails the reset code.

### Endpoint and method

| | |
|---|---|
| **Method** | `POST` |
| **Path** | `/auth/forgot-password` |
| **Mount** | `app.use("/auth", authRouter)` — `backend/server.js` |
| **Middleware** | `authLimiter` → `emailOnlyValidation` → `otpIssueLimiter` → `forgotPassword` |
| **Auth required** | No — public entry point |
| **Body** | `{ email: string }` |
| **Rate limit** | `authLimiter` (60 req / 15 min IP) + `otpIssueLimiter` (5 req / 15 min identity-keyed) |
| **Cooldown** | 120 seconds (`COOLDOWN_MS = 120 * 1000`) |

### Security & anti-enumeration design

1. **Anti-Enumeration Handling**:
   - If user is not found, or `!user.isVerified`, or `!canResendOtp().allowed`:
     - Emits audit event with appropriate reason (`ineligible_identity` or `cooldown_active`).
     - Awaits `waitForRecoveryResponse(startedAt)` to equalize execution timing.
     - Responds with `202 Accepted` and generic `RECOVERY_RESPONSE`.
2. **Reset OTP Issuance**:
   - Generates 6-digit OTP via `crypto.randomInt`.
   - Saves hashed OTP, 5-minute expiry, `lastOtpSent = now`, and `isPasswordReset: true`.
   - Emails reset OTP via Brevo (`sendOTPEmail(email, otp, 'reset')`).
   - If email sending fails, unsets OTP flags and logs error, while still returning `202 Accepted` to caller.

### Response schema

```jsonc
// 202 Accepted (Standard & Silent Branch)
{
  "message": "If an account exists with this email, a verification code has been sent.",
  "success": true
}
```

### Failure paths

| Tag | Condition | Where | Result |
|---|---|---|---|
| E1 | > 60 req / 15m (IP) or > 5 req / 15m (Identity) | `authLimiter` / `otpIssueLimiter` | `429 AUTH_RATE_LIMITED` |
| E2 | Malformed email shape | `emailOnlyValidation` | `400 AUTH_VALIDATION_ERROR` |
| E3 | Email service failure | `sendOTPEmail` | `202 Accepted` (database state reverted) |
| E4 | Runtime exception | `catch` | `500 Internal Server Error` |

### Files involved

| Layer | File | Purpose |
|---|---|---|
| Initiator | `frontend/src/components/loginSignUp/passwordReset/ForgotPassword.js` | Email input form |
| Route | `backend/Routes/auth.routes.js` | Route definition with limiters and validation |
| Controller | `backend/Controllers/AuthControllers/forgotPassword.js` | Anti-enumeration check, OTP dispatch |
| Service | `backend/Services/AuthServices/otp.service.js` | `canResendOtp()`, `generateOTP()`, `hashOTP()` |
| Security | `backend/Services/AuthServices/security.service.js` | `waitForRecoveryResponse()`, `RECOVERY_RESPONSE` |
| Model | `backend/config/Schemas.js` | `UserModel` |

## Reset the password

Reference AUTH-API-06

`POST /auth/reset-password`

> **Token-Bound Password Reset with Global Session Revocation.** Requires the 43-character URL-safe `resetToken` issued during OTP verification (`AUTH-API-03`). Changing the password immediately invalidates **all** active `RefreshSession` records in MongoDB, cutting off access on every device.

Sets a new password for an account that has verified mailbox ownership. Verifies the single-use `resetToken` against its stored hash, updates the password hash, purges all active refresh sessions across all devices, and disarms the reset window.

### Endpoint and method

| | |
|---|---|
| **Method** | `POST` |
| **Path** | `/auth/reset-password` |
| **Mount** | `app.use("/auth", authRouter)` — `backend/server.js` |
| **Middleware** | `authLimiter` → `resetPasswordValidation` → `passwordResetLimiter` → `resetPassword` |
| **Auth required** | No — authorized by 43-character `resetToken` |
| **Body** | `{ email: string, password: string, resetToken: string }` |
| **Rate limit** | `authLimiter` (60 req / 15 min IP) + `passwordResetLimiter` (5 req / 15 min identity-keyed) |
| **Window** | 10 minutes from OTP verification (`passwordResetExpiry`) |

### Security & session invalidation

1. **Cryptographic Token Verification**:
   The request body must include the exact 43-character URL-safe string generated by `AUTH-API-03`. The controller queries:
   ```javascript
   UserModel.findOneAndUpdate({
     email: normalizeEmail(rawEmail),
     isVerified: true,
     isPasswordReset: true,
     otp: hashResetToken(resetToken),
     passwordResetExpiry: { $gt: new Date() }
   }, ...);
   ```
   If any condition fails, returns `403 { success: false, message: "Password reset session expired or invalid" }`.
2. **Global Session Purge**:
   Calls `await revokeAllSessions(user._id)`. Every `RefreshSession` in MongoDB belonging to this user has its `revokedAt` timestamp set to the current date, terminating all active sessions across desktop and mobile browsers.
3. **Reset State Cleanup**:
   Sets `isPasswordReset: false` and unsets `otp, otpExpiry, lastOtpSent, passwordResetExpiry, verificationExpiresAt`.
4. **No Auto-Login**:
   Does not sign a JWT or set cookies. The user must proceed to `POST /auth/login` (`AUTH-API-02`) with the new password.

### Response schema

```jsonc
// 200 OK
{
  "message": "Password Changed Successfully",
  "success": true
}
```

### Failure paths

| Tag | Condition | Where | Result |
|---|---|---|---|
| E1 | > 60 req / 15m (IP) or > 5 req / 15m (Identity) | `authLimiter` / `passwordResetLimiter` | `429 AUTH_RATE_LIMITED` |
| E2 | Password not 8-72 bytes or token not 43 chars | `resetPasswordValidation` | `400 AUTH_VALIDATION_ERROR` |
| E3 | Token hash mismatch or 10m window lapsed | `UserModel.findOneAndUpdate` | `403 Password reset session expired or invalid` |
| E4 | Database or hashing failure | `catch` | `500 Internal Server Error` |

### Files involved

| Layer | File | Purpose |
|---|---|---|
| Initiator | `frontend/src/components/loginSignUp/passwordReset/ResetPassword.js` | Password entry form, token binding |
| Route | `backend/Routes/auth.routes.js` | Route definition with dual limiters and validation |
| Validation | `backend/Middlewares/AuthValidation.js` | `resetPasswordValidation` |
| Controller | `backend/Controllers/AuthControllers/resetPassword.js` | Token verification, password hashing, session purge |
| Service | `backend/Services/AuthServices/session.service.js` | `revokeAllSessions()` |
| Password Service | `backend/Services/AuthServices/password.service.js` | `hashPassword()` (bcrypt, 10 rounds) |
| Security | `backend/Services/AuthServices/security.service.js` | `hashResetToken()`, `emitAuthAuditEvent()` |
| Model | `backend/config/Schemas.js` | `UserModel` |
