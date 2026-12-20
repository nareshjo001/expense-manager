[SIA assistant](README.md) / [API guides](../README.md)

# Ask questions and transcribe audio

- [Check availability](#check-availability)
- [Ask a question](#ask-a-question)
- [Transcribe speech](#transcribe-speech)

## Check availability

Reference SIA-API-02

`GET /sia/status`

Traced directly to [`backend/Routes/sia.routes.js`](../../../backend/Routes/sia.routes.js), [`backend/Controllers/SiaControllers/status.js`](../../../backend/Controllers/SiaControllers/status.js), [`backend/sia/readiness.js`](../../../backend/sia/readiness.js), and [`frontend/src/api/siaSessionsApi.js`](../../../frontend/src/api/siaSessionsApi.js).

Provides a lightweight, zero-cost readiness and capability probe for SIA before the frontend displays input controls or attempts to execute voice/text requests.
- Synchronous and strictly side-effect free: executes zero LLM calls, zero database queries, and zero financial metric calculations.
- Excluded from `siaLimiter`: can be polled safely on modal/panel open or mount without exhausting user interaction quotas.
- Checks text-answer readiness (`isSiaReady()`) and speech-to-text readiness (`isVoiceReady()`).
- Exposes voice constraints: maximum audio duration, maximum byte size, and allowed container MIME types (`audio/webm`, `audio/mp4`, `audio/ogg`, `audio/wav`).
- Strictly masks operational details: provider names, model versions, API tokens, and internal failure reasons are never exposed to the client.

### Route & Method

| Attribute | Specification |
|---|---|
| **Method** | `GET` |
| **Path** | `/sia/status` |
| **Mount** | `app.use("/sia", apiLimiter, siaRouter)` in `backend/app.js` |
| **Route Declaration** | `router.get("/status", verifyToken, status)` in `backend/Routes/sia.routes.js` |
| **Middleware Chain** | `requestIdMiddleware` → `requestMetricsMiddleware` → `cors` → `verifyToken` → `status` |
| **Authentication** | Required — Bearer JWT in `Authorization` header (`req.userId`) |
| **Rate Limiting** | Excluded from `siaLimiter`; subject only to global `apiLimiter` |
| **Frontend Call** | `getSiaStatus(signal)` in `frontend/src/api/siaSessionsApi.js` / `useSiaStatusQuery()` |

### Execution Sequence

#### Stage 1: UI Trigger & Authentication
1. User opens the SIA Assistant sidebar panel or clicks the floating SIA launcher.
2. React component invokes `useSiaStatusQuery()` which calls `getSiaStatus()`.
3. `verifyToken` authenticates the request using the Bearer JWT.

#### Stage 2: Readiness Evaluation & Capability Inspection
4. Invokes `isSiaReady()`:
   - Validates that active provider credentials (`OPENAI_API_KEY`, `GEMINI_API_KEY`, or `GROQ_API_KEY`) are present and configured in environment.
5. Invokes `isVoiceReady()`:
   - Validates speech-to-text service availability and credentials.
6. Reads voice constraints from `config`:
   - `maxDurationSeconds`: Maximum permitted recording length.
   - `maxBytes`: Maximum upload payload size.
   - `acceptedMimeTypes`: Supported container types (`["audio/webm", "audio/mp4", "audio/ogg", "audio/wav"]`).

#### Stage 3: Clean Response Delivery
7. Immediately returns `200 OK` with sanitized capabilities payload:
   ```json
   {
     "success": true,
     "available": true,
     "capabilities": {
       "voiceInput": {
         "available": true,
         "maxDurationSeconds": 60,
         "maxBytes": 10485760,
         "acceptedMimeTypes": ["audio/webm", "audio/mp4", "audio/ogg", "audio/wav"]
       }
     }
   }
   ```

### HTTP API Specification

#### 4.1 Request Example

```http
GET /sia/status HTTP/1.1
Host: api.expense-manager.local
Authorization: Bearer <jwt_access_token>
```

#### 4.2 Success Response Example (`200 OK`)

```http
HTTP/1.1 200 OK
Content-Type: application/json

{
  "success": true,
  "available": true,
  "capabilities": {
    "voiceInput": {
      "available": true,
      "maxDurationSeconds": 60,
      "maxBytes": 10485760,
      "acceptedMimeTypes": [
        "audio/webm",
        "audio/mp4",
        "audio/ogg",
        "audio/wav"
      ]
    }
  }
}
```

#### 4.3 Error Responses

| Status | Code / Condition | Description |
|---|---|---|
| `401 Unauthorized` | `UNAUTHORIZED` | Missing or invalid Bearer JWT. |
| `429 Too Many Requests` | `RATE_LIMIT_EXCEEDED` | Exceeded global `apiLimiter` rate limit. |

## Ask a question

Reference SIA-API-01

`POST /sia/ask`

Traced directly to [`backend/Routes/sia.routes.js`](../../../backend/Routes/sia.routes.js), [`backend/Controllers/SiaControllers/ask.js`](../../../backend/Controllers/SiaControllers/ask.js), [`backend/sia/readiness.js`](../../../backend/sia/readiness.js), [`backend/sia/idempotencyService.js`](../../../backend/sia/idempotencyService.js), [`backend/sia/directAnswerService.js`](../../../backend/sia/directAnswerService.js), [`backend/sia/financialSnapshotService.js`](../../../backend/sia/financialSnapshotService.js), [`backend/sia/responseValidator.js`](../../../backend/sia/responseValidator.js), and [`backend/sia/sessionService.js`](../../../backend/sia/sessionService.js).

Answers user queries regarding their financial health, spending anomalies, budget progress, and category breakdowns via SIA (Smart Insights Assistant).
- Strictly read-only financial data boundary: uses only structured context snapshots (`buildFinancialSnapshot` / `buildContext`); never executes arbitrary SQL or raw transaction mutations.
- Enforces user-level SIA enable/disable preference gate before processing.
- Multi-tier idempotency check: keyed client requests prevent duplicate provider calls and double charging during network retransmissions.
- Grounding & safety verification: inspects model outputs against strict numeric grounding rules and prevents prohibited advice patterns before returning to client.
- Bounded conversational turn persistence: saves message turns only after a valid answer is generated.

### Route & Method

| Attribute | Specification |
|---|---|
| **Method** | `POST` |
| **Path** | `/sia/ask` |
| **Mount** | `app.use("/sia", apiLimiter, siaRouter)` in `backend/app.js` |
| **Route Declaration** | `router.post("/ask", verifyToken, siaLimiter, ask)` in `backend/Routes/sia.routes.js` |
| **Middleware Chain** | `requestIdMiddleware` → `requestMetricsMiddleware` → `cors` → `verifyToken` → `siaLimiter` → `ask` |
| **Authentication** | Required — Bearer JWT in `Authorization` header (`req.userId`) |
| **Rate Limiting** | `siaLimiter` (30 requests per minute per user/IP) |
| **Frontend Call** | `askSia({ question, sessionId, clientMessageId })` in `frontend/src/api/siaApi.js` |

### Execution Sequence

#### Stage 1: Security & Readiness Verification
1. Frontend sends `POST /sia/ask` with JSON payload `{ question, sessionId?, clientMessageId? }`.
2. `verifyToken` validates JWT signature and binds `req.userId`.
3. `siaLimiter` validates rate budget.
4. `isSiaReady()` checks runtime model provider credentials. If unconfigured, rejects immediately with `503 Service Unavailable`.
5. Checks user preference via `safeIsSiaEnabledForUser(req.userId)`. If disabled, returns safe error response (`403` / `SIA_DISABLED_BY_USER`).

#### Stage 2: Payload Validation & Idempotency Reservation
6. Validates `question`: must be a non-empty string, trimmed length $\le 500$ characters (`400 Bad Request` if invalid).
7. If `clientMessageId` provided, invokes `idempotencyService.reserveKey(userId, clientMessageId)`:
   - If already completed: replays stored response immediately (`200 OK`).
   - If currently in progress: waits or rejects with `409 Conflict`.
   - If conflicting parameters: rejects with `409 Conflict`.

#### Stage 3: Session Resolution & Snapshot Assembly
8. If `sessionId` provided, validates ownership via `safeFindOwnedSession(userId, sessionId)`. If foreign or nonexistent, returns `404 Not Found`.
9. Loads recent conversational turns (`safeLoadRecentTurns`) for conversational continuity.
10. Compiles authoritative structured financial snapshot (`buildFinancialSnapshot` / `buildContext`): aggregates current metrics, monthly budgets, top categories, and anomaly indicators.

#### Stage 4: Provider Inference & Grounding Verification
11. Dispatches prompt to configured LLM provider (`askLlm` via OpenAI, Gemini, or Groq).
12. Passes raw completion to `validateGroundedAnswer()`:
    - Verifies numeric claims match authoritative snapshot values within tolerance.
    - Asserts no prohibited investment advice or ungrounded decline claims.
13. On validation failure or provider timeout, records fallback and maps to safe categorized response (`503` / `422`).

#### Stage 5: Persistence & Response Delivery
14. If turn was successful:
    - Creates session if brand new (`safeCreateSession`).
    - Appends user question and assistant answer turns to `SiaMessage` collection (`safeAppendTurn`).
    - Finalizes idempotency record (`idempotencyService.completeKey`).
15. Emits telemetry via `recordOperation("sia_ask")` and responds with `200 OK`:
    ```json
    {
      "success": true,
      "answer": "You have spent ₹12,450 this month...",
      "sessionId": "664fa1...",
      "intent": "CURRENT_SPENDING_SUMMARY",
      "grounding": { "verified": true }
    }
    ```

### HTTP API Specification

#### 4.1 Request Example

```http
POST /sia/ask HTTP/1.1
Host: api.expense-manager.local
Authorization: Bearer <jwt_access_token>
Content-Type: application/json

{
  "question": "How much have I spent on groceries this month?",
  "sessionId": "664fa18c0c1b9b2184ad2011",
  "clientMessageId": "msg-client-9842"
}
```

#### 4.2 Success Response Example (`200 OK`)

```http
HTTP/1.1 200 OK
Content-Type: application/json

{
  "success": true,
  "answer": "You have spent ₹4,200 on groceries across 6 transactions this month, which is 14% of your total monthly budget.",
  "sessionId": "664fa18c0c1b9b2184ad2011",
  "intent": "CATEGORY_SPENDING_EXPLANATION",
  "grounding": {
    "verified": true,
    "metricsChecked": ["groceries_total", "transactions_count"]
  }
}
```

#### 4.3 Error Responses

| Status | Code / Condition | Description |
|---|---|---|
| `400 Bad Request` | `INVALID_INPUT` | `question` is missing, empty, or exceeds 500 characters. |
| `401 Unauthorized` | `UNAUTHORIZED` | Missing or invalid Bearer JWT. |
| `403 Forbidden` | `SIA_DISABLED_BY_USER` | SIA is turned off in user preferences. |
| `404 Not Found` | `SESSION_NOT_FOUND` | Supplied `sessionId` does not exist or belongs to another user. |
| `409 Conflict` | `IDEMPOTENCY_CONFLICT` | Active request in-flight or key reused with mismatched body. |
| `429 Too Many Requests` | `RATE_LIMIT_EXCEEDED` | Request rate exceeds `siaLimiter` quota. |
| `503 Service Unavailable` | `UNAVAILABLE` | LLM provider error, unconfigured API key, or storage offline. |

## Transcribe speech

Reference SIA-API-06

`POST /sia/transcriptions`

Traced directly to [`backend/Routes/sia.routes.js`](../../../backend/Routes/sia.routes.js), [`backend/Controllers/SiaControllers/transcribe.js`](../../../backend/Controllers/SiaControllers/transcribe.js), [`backend/sia/readiness.js`](../../../backend/sia/readiness.js), [`backend/Middlewares/audioUpload.js`](../../../backend/Middlewares/audioUpload.js), [`backend/sia/audioContainerSignature.js`](../../../backend/sia/audioContainerSignature.js), [`backend/sia/transcriptionService.js`](../../../backend/sia/transcriptionService.js), and [`frontend/src/api/siaVoiceApi.js`](../../../frontend/src/api/siaVoiceApi.js).

Transcribes user voice input into text for conversational SIA financial queries.
- Voice readiness pre-flight (`voiceReadinessGate`): rejects early with `503 Service Unavailable` if voice services are unconfigured before multer parses multipart byte streams.
- Dedicated rate limiting (`siaVoiceLimiter`): protects downstream paid speech-to-text APIs from abuse.
- Rigorous security checks:
  - Magic byte container validation (`detectContainerType`): inspects actual binary headers to verify real audio (`webm`, `mp4`, `ogg`, `wav`) rather than relying on spoofable client `Content-Type`.
  - Enforces byte limit (`config.sttMaxBytes`) and duration limit (`config.sttMaxDurationSeconds`).
  - Discards client-provided file names to prevent directory traversal; uses server-generated file identifiers only.
- Client disconnect abort wiring: hooks `req.on("aborted")` and `res.on("close")` to an `AbortController` to abort in-flight provider calls immediately when users cancel recording or close the panel.
- Semantic error handling: maps provider silence/empty output to `422 Unprocessable Entity` ("The audio could not be processed (no speech detected)").

### Route & Method

| Attribute | Specification |
|---|---|
| **Method** | `POST` |
| **Path** | `/sia/transcriptions` |
| **Mount** | `app.use("/sia", apiLimiter, siaRouter)` in `backend/app.js` |
| **Route Declaration** | `router.post("/transcriptions", verifyToken, siaVoiceLimiter, voiceReadinessGate, uploadAudioField, transcribe)` in `backend/Routes/sia.routes.js` |
| **Middleware Chain** | `verifyToken` → `siaVoiceLimiter` → `voiceReadinessGate` → `uploadAudioField` (multer) → `transcribe` |
| **Authentication** | Required — Bearer JWT in `Authorization` header (`req.userId`) |
| **Rate Limiting** | `siaVoiceLimiter` (10 voice requests per minute per user/IP) |
| **Payload** | `multipart/form-data` with field `audio` (Blob), optional `languageHint`, optional `durationHintSeconds` |
| **Frontend Call** | `transcribeSiaAudio({ audioBlob, languageHint, signal })` in `frontend/src/api/siaVoiceApi.js` |

### Execution Sequence

#### Stage 1: Security & Readiness Gate
1. User taps the microphone button in the SIA input box and speaks; recording completes.
2. `useSiaVoiceRecorder` packages audio into `FormData` and sends `POST /sia/transcriptions`.
3. `verifyToken` verifies Bearer JWT and sets `req.userId`.
4. `siaVoiceLimiter` verifies that the caller has not exceeded the voice quota.
5. `voiceReadinessGate` checks `isVoiceReady()`. If STT provider credentials or models are missing, halts with `503 Service Unavailable`.

#### Stage 2: Multipart Handling & Container Inspection
6. `uploadAudioField` runs `buildAudioUpload().single("audio")`:
   - If size exceeds limit: returns `413 Payload Too Large`.
   - If missing file field: returns `400 Bad Request`.
7. Controller inspects `languageHint` and `durationHintSeconds`:
   - Validates BCP-47 format (`/^[a-zA-Z-]+$/`, length $\le 10$).
   - Validates duration does not exceed configured ceiling (`422 Unprocessable Entity` if exceeded).
8. Inspects binary magic bytes via `detectContainerType(req.file.buffer)`:
   - Detects WebM, MP4, OGG, or WAV container signatures.
   - If signature is unrecognized or invalid: rejects with `415 Unsupported Media Type`.

#### Stage 3: Transcription Inference & Delivery
9. Sets up `AbortController` bound to client connection lifecycle (`req.on("aborted")`, `res.on("close")`).
10. Calls `transcribeAudio()` with audio buffer and detected MIME type.
11. If provider returns empty string or no speech detected: returns `422 Unprocessable Entity`.
12. On transcription success: logs telemetry and returns `200 OK`:
    ```json
    {
      "success": true,
      "transcript": "How much did I spend on dining out last week?",
      "detectedLanguage": "en",
      "durationMs": 1420
    }
    ```
13. Frontend automatically populates the text query input with the returned transcript.

### HTTP API Specification

#### 4.1 Request Example

```http
POST /sia/transcriptions HTTP/1.1
Host: api.expense-manager.local
Authorization: Bearer <jwt_access_token>
Content-Type: multipart/form-data; boundary=----WebKitFormBoundaryXABC123

------WebKitFormBoundaryXABC123
Content-Disposition: form-data; name="audio"; filename="audio"
Content-Type: audio/webm

<binary audio buffer>
------WebKitFormBoundaryXABC123
Content-Disposition: form-data; name="languageHint"

en
------WebKitFormBoundaryXABC123--
```

#### 4.2 Success Response Example (`200 OK`)

```http
HTTP/1.1 200 OK
Content-Type: application/json

{
  "success": true,
  "transcript": "How much did I spend on dining out last week?",
  "detectedLanguage": "en",
  "durationMs": 1420
}
```

#### 4.3 Error Responses

| Status | Code / Condition | Description |
|---|---|---|
| `400 Bad Request` | `INVALID_INPUT` | Audio field missing or invalid `languageHint`. |
| `401 Unauthorized` | `UNAUTHORIZED` | Missing or invalid Bearer JWT. |
| `413 Payload Too Large` | `LIMIT_FILE_SIZE` | Uploaded audio file exceeds maximum byte size. |
| `415 Unsupported Media Type` | `UNSUPPORTED_FORMAT` | Binary container signature does not match supported audio types. |
| `422 Unprocessable Entity` | `EMPTY_OUTPUT` / `EXCEEDS_DURATION` | No speech detected or audio duration exceeds maximum limit. |
| `429 Too Many Requests` | `RATE_LIMIT_EXCEEDED` | Request rate exceeds `siaVoiceLimiter` quota. |
| `503 Service Unavailable` | `UNAVAILABLE` | Voice service unconfigured or STT provider failed. |
