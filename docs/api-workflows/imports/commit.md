[CSV imports](README.md) / [API guides](../README.md)

# Commit rows and expire staged data

- [Commit a session](#commit-a-session)
- [Expire abandoned sessions](#expire-abandoned-sessions)

## Commit a session

Reference IMPORT-06

`POST /api/imports/sessions/:id/commit`

Traced directly to [`backend/Controllers/ImportControllers/commitSession.js`](../../../backend/Controllers/ImportControllers/commitSession.js), [`backend/Services/ImportServices/importCommitService.js`](../../../backend/Services/ImportServices/importCommitService.js), [`backend/models/ImportSession.js`](../../../backend/models/ImportSession.js), and [`backend/Services/syncRecoveryService.js`](../../../backend/Services/syncRecoveryService.js).

Commits user-accepted rows from a staged CSV import session into permanent `ExpenseModel` records in MongoDB. Executes under strict distributed idempotency guarantees:
- **Atomic Compare-and-Swap (CAS)**: Transitions status `previewing` → `committing` atomically, preventing race conditions and double-commits.
- **Idempotent Replay**: Retrying an already-committed session immediately returns the committed state (`200 OK`) without re-inserting expenses.
- **Batch Pre-Write Reservation**: Acquires sync tokens for all affected budget months and user analytics reports **once for the whole batch** before writing any expense.
- **Deterministic Row Idempotency**: Each row is keyed with `id: "import:<sessionId>:<rowIndex>"` on the `{ userId, id }` unique index; duplicate key collisions (`E11000`) on retries seamlessly recover and bind to the existing expense document.
- **Atomic Post-Write Finalization**: Clears expense cache and synchronizes monthly budgets and reports.

### Route & Method

| Attribute | Specification |
|---|---|
| **Method** | `POST` |
| **Path** | `/api/imports/sessions/:id/commit` |
| **Mount** | `app.use("/api", apiLimiter, apiRouter)` in `backend/app.js` |
| **Route Declaration** | `router.post('/imports/sessions/:id/commit', verifyToken, commitImportSessionController)` in `backend/Routes/api.routes.js` |
| **Middleware Chain** | `requestIdMiddleware` → `requestMetricsMiddleware` → `helmet` → `cors` → `apiLimiter` → `verifyToken` → `commitImportSessionController` |
| **Authentication** | Required — Bearer JWT in `Authorization` header (`req.userId`) |
| **Path Parameters** | `:id` (ImportSession ObjectId) |
| **Body** | None (empty JSON `{}` or omitted) |

### Execution Sequence

#### Stage 1: Client Commit Dispatch
1. In `ImportWizard.js` Step 3 (Review), user reviews summary counters (e.g. 42 accepted, 3 skipped) and clicks **"Commit Import"**.
2. React triggers `commitImportSession(sessionId)` via `frontend/src/api/importsApi.js`.
3. Axios issues `POST /api/imports/sessions/:id/commit`.

#### Stage 2: Security & Session CAS Gate
4. Express verifies JWT and assigns `req.userId`.
5. Validates ObjectId format of `:id` (`404` if invalid).
6. **Atomic State Transition (CAS)**:
   ```javascript
   let session = await ImportSession.findOneAndUpdate(
     { _id: sessionId, userId, status: IMPORT_SESSION_STATUSES.PREVIEWING },
     { $set: { status: IMPORT_SESSION_STATUSES.COMMITTING } },
     { new: true }
   );
   ```
7. **CAS Miss Handling**:
   - If `!session`, re-queries `ImportSession.findOne({ _id: sessionId, userId })`:
     - If not found: throws `404 NOT_FOUND`.
     - If `status === 'committed'`: returns `sessionSafeShape(existing)` with `200 OK` (idempotent replay, zero writes).
     - If `status === 'committing'`: throws `409 ALREADY_COMMITTING`.
     - If `status === 'expired'`: throws `410 SESSION_EXPIRED`.

#### Stage 3: Eligibility Screening & Batch Reservation
8. Screens all session rows through `evaluateRowEligibility(row)`:
   - Must have `decision === 'accept'`.
   - Must have `validationErrors.length === 0`.
   - `normalizeCategory(mapped.expenseCategory)` must not be `null`.
   - Must have valid non-empty `expenseName`, finite numeric `expenseAmount`, and parseable `expenseDate`.
   - Rows failing any criteria are deemed ineligible and counted in `skippedCount`.
9. **Batch Pre-Write Capacity Reservation**:
   ```javascript
   const budgetDates = eligibleEntries.map(e => e.expenseDate);
   const reserved = await reserve({ userId, budgetDates, reserveReport: true });
   const budgetTokens = reserved.budgetReservations.map(r => r.token);
   const reportToken = reserved.reportReservation?.token;
   ```
   *If `eligibleEntries.length === 0`, abandons reservation immediately and marks session `committed` with `committedCount: 0`.*

#### Stage 4: Expense Insertion & Row Idempotency
10. Iterates over `eligibleEntries`:
    - Constructs idempotency key: `id = "import:<sessionId>:<rowIndex>"`.
    - Instantiates `new ExpenseModel({ userId, id: idempotencyKey, expenseName, expenseCategory, expenseAmount, expenseDate, expenseDescription: "" })`.
    - Calls `await newExpense.save()`.
    - Sets `row.committedExpenseId = newExpense._id` and increments `committedCount`.
11. **E11000 Duplicate Key Handling**:
    - If Mongo throws duplicate key collision code `11000` (e.g., on network timeout retry), queries `ExpenseModel.findOne({ userId, id: idempotencyKey })`.
    - If found, assigns `row.committedExpenseId = existingExpense._id` and continues successfully.

#### Stage 5: Session Persistence & Derived Cache Sync
12. Finalizes session record:
    ```javascript
    session.status = IMPORT_SESSION_STATUSES.COMMITTED;
    session.committedAt = new Date();
    session.committedCount = committedCount;
    session.skippedCount = rows.length - committedCount;
    await session.save();
    ```
13. Purges Redis cache: `await clearUserExpenseCache(userId)`.
14. Completes synchronization:
    ```javascript
    await synchronizeAfterMutation({ userId, budgetDates, budgetTokens, reportToken });
    ```
15. Controller responds with `200 OK` and `sessionSafeShape(session)`.
16. UI redirects user to the Expense Dashboard and triggers budget refresh.

#### Stage 6: Mid-Batch Failure Recovery
17. If an unexpected exception occurs during insertion:
    - Reverts session status to `previewing` in MongoDB (`session.status = PREVIEWING; await session.save()`) so the user can immediately retry without waiting 24 hours.
    - Synchronizes any already-inserted rows: `await synchronizeAfterMutation({ ... }).catch(() => {})`.
    - Clears expense cache: `await clearUserExpenseCache(userId).catch(() => {})`.
    - Re-throws original error, resulting in `500 Internal Server Error`.

### HTTP API Specification

#### 4.1 Request

```http
POST /api/imports/sessions/664a1f8b8e19c23b4d5e6789/commit HTTP/1.1
Host: api.expense-manager.local
Authorization: Bearer <valid_jwt_token>
Content-Length: 0
```

#### 4.2 Responses

##### 200 OK — Successfully Committed (or Idempotent Replay)
```json
{
  "success": true,
  "data": {
    "id": "664a1f8b8e19c23b4d5e6789",
    "status": "committed",
    "committedAt": "2026-05-19T14:35:10.120Z",
    "committedCount": 42,
    "skippedCount": 3,
    "rows": [
      {
        "rowIndex": 0,
        "mapped": {
          "expenseName": "Starbucks Coffee",
          "expenseAmount": 4.75,
          "expenseDate": "2026-05-18",
          "expenseCategory": "Food & Dining"
        },
        "decision": "accept",
        "committedExpenseId": "664a1f8c8e19c23b4d5e6790",
        "validationErrors": []
      },
      {
        "rowIndex": 1,
        "mapped": {
          "expenseName": "Internal Account Transfer",
          "expenseAmount": 1000.0,
          "expenseDate": "2026-05-18",
          "expenseCategory": "Other"
        },
        "decision": "skip",
        "committedExpenseId": null,
        "validationErrors": []
      }
    ]
  }
}
```

##### 404 Not Found — Session Missing
```json
{
  "success": false,
  "message": "Import session not found.",
  "errorCode": "NOT_FOUND"
}
```

##### 409 Conflict — Already In Progress
```json
{
  "success": false,
  "message": "This import session is already being committed.",
  "errorCode": "ALREADY_COMMITTING"
}
```

##### 410 Gone — Session Expired
```json
{
  "success": false,
  "message": "This import session has expired.",
  "errorCode": "SESSION_EXPIRED"
}
```

### Security & Resilience Summary

> [!IMPORTANT]
> **Distributed Concurrency Defense**: The `findOneAndUpdate` atomic CAS guarantees that only one execution context can transition a session from `previewing` to `committing`. Concurrent requests receive `409 ALREADY_COMMITTING`. Subsequent attempts after completion receive an idempotent `200 OK` replay.

> [!NOTE]
> **Partial Failure Self-Healing**: If a mid-batch write fails, the session is reverted to `previewing`. Because rows are uniquely keyed as `import:<sessionId>:<rowIndex>`, a subsequent retry will safely pick up existing documents on `E11000` duplicate key detection without creating duplicate financial entries.

## Expire abandoned sessions

Reference IMPORT-FLOW-01

`node-cron: 0 7 * * *` (Daily at 07:00 UTC)

Traced directly to [`backend/cron/importSessionRetention.js`](../../../backend/cron/importSessionRetention.js), [`backend/utils/jobLease.js`](../../../backend/utils/jobLease.js), [`backend/utils/importTypes.js`](../../../backend/utils/importTypes.js), and [`backend/models/ImportSession.js`](../../../backend/models/ImportSession.js).

Performs an automated daily sweep of uncommitted CSV import sessions. Transient preview sessions older than 24 hours are expired to prevent unbounded database growth and stale preview accumulation.
- **Distributed Lease Guard**: Runs with a 5-minute Redis distributed lock (`importSessionRetention`) to prevent duplicate executions across cluster instances.
- **Lease Heartbeat Validation**: Verifies `lease.isHeld()` between records; halts processing immediately if ownership is lost.
- **Pure Age Evaluation**: Evaluates eligibility via `isSessionEligibleForRetentionSweep(session, now)` against the canonical 24-hour threshold (`IMPORT_SESSION_RETENTION_HOURS = 24`).
- **Atomic Concurrency Protection**: Performs status transitions via atomic `findOneAndUpdate` matching `status` and `createdAt` timestamps, ensuring in-flight user commits are never corrupted.

### Schedule & Lease Configuration

| Attribute | Specification |
|---|---|
| **Trigger Mechanism** | `node-cron` scheduled job |
| **Cron Expression** | `0 7 * * *` (Daily at 07:00:00 UTC) |
| **Job Name** | `importSessionRetention` |
| **Distributed Lease** | Redis lease key `lease:importSessionRetention` |
| **Lease TTL** | 300,000 ms (5 minutes) |
| **Fail-Open Policy** | `failOpen: true` (executes if Redis is unavailable) |
| **Eligibility Window** | `createdAt < now - 24 hours` (`status: "previewing" | "committing"`) |
| **Terminal Status** | `status: "expired"` (committed sessions are immutable and never expired) |

### Execution Sequence

#### Stage 1: Cron Fire & Distributed Lock
1. At 07:00 UTC, `node-cron` invokes the registered job callback in `backend/cron/importSessionRetention.js`.
2. Calls `runWithLease("importSessionRetention", 300000, runImportSessionRetentionJob, { failOpen: true })`.
3. Checks Redis for `lease:importSessionRetention`:
   - If held by another node: logs skipping event and terminates gracefully.
   - If acquired or Redis is down (`failOpen: true`): begins sweep execution.

#### Stage 2: Candidate Discovery
4. Queries MongoDB for uncommitted sessions across all tenants:
   ```javascript
   const candidates = await ImportSession.find({
     status: {
       $in: [IMPORT_SESSION_STATUSES.PREVIEWING, IMPORT_SESSION_STATUSES.COMMITTING],
     },
   });
   ```
   *Note: `committed` and already `expired` sessions are excluded at the database index layer.*

#### Stage 3: Iteration & Heartbeat Check
5. Captures sweep baseline timestamp `now = new Date()`.
6. Iterates over candidates:
   - Evaluates `if (lease && typeof lease.isHeld === "function" && !lease.isHeld())`:
     - If lease expired or revoked mid-run: warns and terminates loop immediately to avoid split-brain execution.

#### Stage 4: Retention Age Validation
7. Evaluates pure predicate:
   ```javascript
   if (!isSessionEligibleForRetentionSweep(session, now)) {
     continue;
   }
   ```
   *Verifies `ageMs = now - session.createdAt > 24 * 3600 * 1000`. Sessions younger than 24 hours are preserved.*

#### Stage 5: Atomic State Transition
8. Performs atomic compare-and-swap transition:
   ```javascript
   const removed = await ImportSession.findOneAndUpdate(
     {
       _id: session._id,
       status: { $in: [IMPORT_SESSION_STATUSES.PREVIEWING, IMPORT_SESSION_STATUSES.COMMITTING] },
       createdAt: session.createdAt,
     },
     { $set: { status: IMPORT_SESSION_STATUSES.EXPIRED } }
   );
   ```
9. If `removed` is `null` (e.g. user committed the session right before CAS):
   - Increments `recheckSkippedCount` and continues without error.
10. If updated: increments `expiredCount`.

#### Stage 6: Telemetry & Lease Release
11. Emits structured log event via `logEvent`:
    ```json
    {
      "level": "info",
      "scope": "import-session-retention",
      "event": "swept",
      "candidateCount": 14,
      "expiredCount": 9,
      "recheckSkippedCount": 0
    }
    ```
12. `runWithLease` releases the Redis lock key upon completion.

### Resilience & Safety Rules

> [!IMPORTANT]
> **Committed Data Immutability**: Sessions with `status: "committed"` are financial audit artifacts representing finalized batches. They are completely ignored by the retention cron and will **never** be expired or deleted.

> [!NOTE]
> **Committing State Recovery**: Sessions in `status: "committing"` older than 24 hours indicate an abandoned process or catastrophic crash during an unrecovered commit. Sweeping them into `status: "expired"` ensures ghost sessions do not remain locked indefinitely.
