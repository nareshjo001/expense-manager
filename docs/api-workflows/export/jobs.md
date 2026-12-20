[Financial exports](README.md) / [API guides](../README.md)

# Generate and expire exports

- [Generate queued exports](#generate-queued-exports)
- [Expire old files](#expire-old-files)

## Generate queued exports

Reference EXPORT-FLOW-01

`cron/exportGeneration.js`

Traced directly to `backend/cron/exportGeneration.js`, `backend/Services/ExportServices/exportGenerationService.js`, and `backend/models/ExportRequest.js`.

An asynchronous background cron worker that processes queued financial export requests. Runs every 2 minutes in the scheduled jobs process, acquiring a distributed Redis lease to prevent concurrent worker collisions, claiming queued jobs atomically, generating CSV or JSON files on disk, and updating records to `status: "ready"` with a 24-hour expiration window.

### Invariants & Timing

| Attribute | Specification |
|---|---|
| **Schedule** | `*/2 * * * *` (Every 2 minutes via `node-cron`) |
| **Process Role** | Scheduled jobs runner (`runsScheduledJobs() === true` in `backend/server.js`) |
| **Distributed Lease** | Key: `exportGeneration` · TTL: 5 minutes (300,000 ms) via `runWithLease` |
| **Atomic Claim** | `findOneAndUpdate({ _id, status: 'queued' }, { $set: { status: 'processing' } })` |
| **Destination Directory** | `backend/generated-exports/<downloadToken>.<format>` |
| **Expiration Window** | `readyAt + 24 hours` (`EXPORT_EXPIRY_HOURS = 24`) |
| **Failure State** | `status: "failed"` with sanitized message `"Export generation failed"` |

### Execution Sequence

#### Stage 1: Scheduled Trigger & Distributed Lease
1. `node-cron` fires every 2 minutes.
2. Invokes `runWithLease("exportGeneration", 300000, runExportGenerationJob, { failOpen: false })`.
3. Checks Redis for existing lock. If another server holds the lease, this run exits cleanly without doing duplicate work.

#### Stage 2: Queue Discovery & Atomic Claim
4. Queries MongoDB for queued jobs:
   ```javascript
   const queued = await ExportRequest.find({ status: EXPORT_STATUSES.QUEUED });
   ```
5. Iterates through batch. Before each item, checks `lease.isHeld()`. If lease expired mid-batch, breaks early to prevent split-brain writes.
6. **Atomic Claim:**
   ```javascript
   const claimed = await ExportRequest.findOneAndUpdate(
     { _id: request._id, status: EXPORT_STATUSES.QUEUED },
     { $set: { status: EXPORT_STATUSES.PROCESSING } },
     { new: true }
   );
   ```
   *If another worker claimed the document concurrently, `claimed` is `null` and it is skipped safely.*

#### Stage 3: Data Fetching, Sanitization & Serialization
7. Calls `generateExportPayload({ userId, domain, format, dateFrom, dateTo })`:
   - Runs database queries scoped to `userId` and date range.
   - Converts monetary amounts using authoritative paise conversions.
   - **Formula Guard:** Sanitizes CSV cells starting with `=`, `+`, `-`, `@`, `\t`, `\r`, `\n` by prepending `'`.
   - Serializes payload to CSV string or JSON string.

#### Stage 4: Filesystem Persistence
8. Ensures storage directory exists: `await fs.mkdir(EXPORTS_DIR, { recursive: true })`.
9. Writes file to disk:
   ```javascript
   const filePath = path.join(EXPORTS_DIR, `${claimed.downloadToken}.${claimed.format}`);
   await fs.writeFile(filePath, content, "utf8");
   ```

#### Stage 5: Status Transition & Observability
10. Calculates expiration timestamp: `expiresAt = new Date(readyAt.getTime() + 24 * 60 * 60 * 1000)`.
11. Updates MongoDB document:
    ```javascript
    await ExportRequest.updateOne(
      { _id: claimed._id },
      {
        $set: {
          status: EXPORT_STATUSES.READY,
          filePath,
          fileName: buildExportFileName(claimed.domain, claimed.format, readyAt),
          rowCount,
          sizeBytes: Buffer.byteLength(content, "utf8"),
          readyAt,
          expiresAt,
          errorMessage: null,
        },
      }
    );
    ```
12. Emits structured log event `export_ready` with `requestId` and `rowCount`.
13. If an error occurs during processing:
    - Transitions document to `status: "failed"` with sanitized `errorMessage: "Export generation failed"`.
    - Emits structured log event `export_failed`.

### Exceptions & Concurrency Invariants

| Code | Invariant / Boundary | Source | Handling |
|---|---|---|---|
| **E1** | **Lease Collision** | `runWithLease` | Dual cron runs are prevented; loser skips sweep. |
| **E2** | **Mid-Run Lease Loss** | `lease.isHeld()` | Worker breaks loop immediately if lock expires. |
| **E3** | **Atomic Claim Guarantee** | `findOneAndUpdate` | Competing instances cannot both claim the same export. |
| **E4** | **Sanitized Failure Transition** | try / catch | Failures set `status: 'failed'`, preventing jobs stuck in `processing`. |
| **E5** | **Row Ceiling Re-Check** | `generateExportPayload` | Internal defensive check verifies `<= 200,000` rows. |
| **E6** | **Structured Logging** | `logEvent` | Telemetry logs failure without exposing database credentials or file paths. |

## Expire old files

Reference EXPORT-FLOW-02

`cron/exportCleanup.js`

Traced directly to `backend/cron/exportCleanup.js`, `backend/models/ExportRequest.js`, and `backend/utils/exportTypes.js`.

A daily scheduled maintenance worker that reclaims server disk space by deleting expired financial export files. Sweeps all export records past their 24-hour expiration window (`expiresAt <= now`), unlinks physical files from `backend/generated-exports/`, and updates database records to `status: "expired"` while preserving audit history.

### Invariants & Timing

| Attribute | Specification |
|---|---|
| **Schedule** | `0 5 * * *` (Daily at 05:00 UTC via `node-cron`) |
| **Process Role** | Scheduled jobs runner (`runsScheduledJobs() === true` in `backend/server.js`) |
| **Distributed Lease** | Key: `exportCleanup` · TTL: 5 minutes (300,000 ms) via `runWithLease` (failOpen: true) |
| **Target Index** | `{ status: 1, expiresAt: 1 }` on `ExportRequest` collection |
| **Idempotency** | Missing disk files (`ENOENT`) are handled gracefully without aborting the sweep |
| **Final State** | `status: "expired"`, `filePath: null` |

### Execution Sequence

#### Stage 1: Daily Trigger & Distributed Lock
1. `node-cron` triggers daily at 05:00 UTC.
2. Calls `runWithLease("exportCleanup", 300000, runExportCleanupJob, { failOpen: true })`.
3. Evaluates Redis lock; proceeds only if lease is acquired.

#### Stage 2: Expired Query & Batch Iteration
4. Queries MongoDB using indexed compound filter:
   ```javascript
   const expired = await ExportRequest.find({
     status: EXPORT_STATUSES.READY,
     expiresAt: { $lte: new Date() },
   });
   ```
5. Initializes sweep counters: `deletedCount`, `alreadyMissingCount`, `noFilePathCount`, `deleteFailedCount`.
6. Iterates through expired documents, verifying `lease.isHeld()` between items.

#### Stage 3: Filesystem Unlink & Error Isolation
7. For each expired export:
   - If `!request.filePath`: Increments `noFilePathCount` and skips disk unlink.
   - If `request.filePath` is present:
     ```javascript
     try {
       await fs.unlink(request.filePath);
       deletedCount += 1;
     } catch (unlinkErr) {
       if (unlinkErr && unlinkErr.code === "ENOENT") {
         alreadyMissingCount += 1; // Idempotent: file already removed
       } else {
         deleteFailedCount += 1;
         // Fail-open: logs error and continues with remaining batch
         continue;
       }
     }
     ```

#### Stage 4: Document Status Expiration
8. Updates MongoDB document status:
   ```javascript
   await ExportRequest.updateOne(
     { _id: request._id },
     { $set: { status: EXPORT_STATUSES.EXPIRED, filePath: null } }
   );
   ```
   *Note: The document is retained in MongoDB with `status: 'expired'` so user audit logs remain complete; only the physical file on disk is removed.*

#### Stage 5: Telemetry & Metrics Reporting
9. Emits structured log event `swept`:
   ```javascript
   logEvent({
     level: "info",
     scope: "export-cleanup",
     event: "swept",
     expiredCount: deletedCount + alreadyMissingCount + noFilePathCount,
     deletedCount,
     alreadyMissingCount,
     noFilePathCount,
     deleteFailedCount,
   });
   ```

### Exceptions & Concurrency Invariants

| Code | Invariant / Boundary | Source | Handling |
|---|---|---|---|
| **E1** | **Lease Conflict** | `runWithLease` | Skips execution if another instance holds the lease. |
| **E2** | **Lease Lost Mid-Sweep** | `lease.isHeld()` | Aborts iteration if lease expires to prevent uncoordinated disk operations. |
| **E3** | **Idempotent ENOENT** | `fs.unlink()` | Missing files increment `alreadyMissingCount` and mark document expired cleanly. |
| **E4** | **Fail-Open Item Error** | try / catch | Filesystem permission errors skip single item without failing the entire batch. |
| **E5** | **Null Path Guard** | `!request.filePath` | Documents without file paths transition straight to expired. |
| **E6** | **Audit Trail Preserved** | `status: 'expired'` | Database document is preserved indefinitely for audit history. |
