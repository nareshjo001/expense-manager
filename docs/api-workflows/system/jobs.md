[Health and notifications](README.md) / [API guides](../README.md)

# Retry delivery and clean up tokens

- [Retry failed deliveries](#retry-failed-deliveries)
- [Remove stale tokens](#remove-stale-tokens)

## Retry failed deliveries

Reference SYSTEM-FLOW-02

`node-cron: */15 * * * *` (Every 15 minutes)

Traced directly to [`backend/cron/retryPush.js`](../../../backend/cron/retryPush.js), [`backend/utils/jobLease.js`](../../../backend/utils/jobLease.js), [`backend/models/Notification.js`](../../../backend/models/Notification.js), and [`backend/Services/push.service.js`](../../../backend/Services/push.service.js).

Retries failed push notifications for recurring expenses and budget alerts under strict distributed concurrency controls:
- **Two-Tier Concurrency Protection**: Job-level Redis lease (`retryPush`) prevents overlapping cron runs; item-level atomic Compare-and-Swap (CAS) claims prevent duplicate notification sends.
- **Lease Heartbeat Enforcement**: Evaluates `lease.isHeld()` between records, halting immediately if the lease expires mid-run.
- **Exponential Backoff & Ceiling**: Adds 5-minute backoff (`RETRY_BACKOFF_MS = 300000`) and halts permanently after 3 failed attempts (`retryCount < 3`).
- **Quiet-Hours & Suppression Compliance**: Respects user preferences. If a notification type was disabled or the user is within quiet hours during retry, marks the notification `"suppressed"` and halts further retries.

### Schedule & Lease Configuration

| Attribute | Specification |
|---|---|
| **Trigger Mechanism** | `node-cron` scheduled task |
| **Cron Expression** | `*/15 * * * *` (Every 15 minutes) |
| **Job Name** | `retryPush` |
| **Distributed Lease** | `lease:retryPush` in Redis |
| **Lease TTL** | 300,000 ms (5 minutes) |
| **Candidate Filter** | `pushStatus: "failed"`, `retryCount < 3`, `nextRetryAt <= now` |
| **Backoff Increment** | 300,000 ms (5 minutes added to `nextRetryAt` on claim) |

### Execution Sequence

#### Stage 1: Schedule & Distributed Job Lock
1. Every 15 minutes, `node-cron` fires the callback.
2. Calls `runWithLease("retryPush", 300000, runRetryPushJob)`.
3. Acquires Redis lock key `lease:retryPush`.

#### Stage 2: Candidate Discovery
4. Queries MongoDB for retry-eligible notifications:
   ```javascript
   const failedNotifications = await Notification.find({
     pushStatus: "failed",
     retryCount: { $lt: 3 },
     nextRetryAt: { $lte: now }
   });
   ```

#### Stage 3: Heartbeat & Item-Level Atomic Claim
5. Iterates through candidates:
   - Evaluates `if (lease && !lease.isHeld()) break;` to prevent split-brain processing.
6. **Atomic Compare-and-Swap Claim**:
   ```javascript
   const claimed = await Notification.findOneAndUpdate(
     {
       _id: notif._id,
       pushStatus: "failed",
       retryCount: notif.retryCount,
       nextRetryAt: { $lte: now },
     },
     {
       $inc: { retryCount: 1 },
       $set: { nextRetryAt: new Date(Date.now() + 300000) },
     },
     { new: true }
   );
   ```
   *If another worker claimed this notification first, `claimed` is null and this worker skips it.*

#### Stage 4: Outbound Dispatch & Outcome Persistence
7. Dispatches push via FCM:
   ```javascript
   const result = await sendPush(
     notif.userId.toString(),
     notif.title,
     notif.message,
     { type: notif.type }
   );
   ```
8. **Outcome Handling**:
   - **Success (`result.success === true`)**:
     `Notification.updateOne({ _id }, { pushStatus: "sent", nextRetryAt: null })`.
   - **Suppressed (`result.suppressed === true`)**:
     `Notification.updateOne({ _id }, { pushStatus: "suppressed", nextRetryAt: null })`.
   - **Network Failure**: No write needed; the claim already incremented `retryCount` and scheduled the next attempt. Ceases when `retryCount >= 3`.
9. `runWithLease` releases the Redis lock key upon completion.

### Resilience Invariants

> [!IMPORTANT]
> **Duplicate Prevention**: Even if network lag causes a Redis lock to expire while a worker is running, the item-level atomic CAS query `{ _id, pushStatus: "failed", retryCount: notif.retryCount }` ensures that two workers cannot dispatch the same push notification simultaneously.

## Remove stale tokens

Reference SYSTEM-FLOW-01

`node-cron: 0 4 * * *` (Daily at 04:00 UTC)

Traced directly to [`backend/cron/staleDeviceCleanup.js`](../../../backend/cron/staleDeviceCleanup.js), [`backend/utils/jobLease.js`](../../../backend/utils/jobLease.js), and [`backend/models/DeviceToken.js`](../../../backend/models/DeviceToken.js).

Performs an automated daily cleanup of inactive and abandoned push device tokens. Deletes records that have not been refreshed for over 90 days (`STALE_AFTER_DAYS = 90`).
- **Distributed Lease**: Protected by a 5-minute Redis lease (`staleDeviceCleanup`) to prevent duplicate database deletion operations across cluster pods.
- **Fail-Open Policy**: Configured with `failOpen: true` so the maintenance sweep continues to run even if the Redis cluster is temporarily unreachable.
- **Self-Healing Architecture**: Zero data loss risk. If an inactive user launches the app after 90 days, the frontend hooks (`useWebPush`/`useNativePush`) detect granted push permissions and immediately re-register a fresh device token.

### Schedule & Lease Configuration

| Attribute | Specification |
|---|---|
| **Trigger Mechanism** | `node-cron` scheduled task |
| **Cron Expression** | `0 4 * * *` (Daily at 04:00:00 UTC) |
| **Job Name** | `staleDeviceCleanup` |
| **Distributed Lease** | `lease:staleDeviceCleanup` in Redis |
| **Lease TTL** | 300,000 ms (5 minutes) |
| **Fail-Open Policy** | `failOpen: true` |
| **Inactivity Threshold** | `updatedAt < now - 90 days` (`STALE_AFTER_DAYS = 90`) |

### Execution Sequence

#### Stage 1: Schedule & Distributed Lock
1. At 04:00 UTC, `node-cron` fires the registered job.
2. Invokes `runWithLease("staleDeviceCleanup", 300000, runStaleDeviceCleanup, { failOpen: true })`.
3. Acquires Redis lock key `lease:staleDeviceCleanup`.

#### Stage 2: Cutoff Calculation & Database Sweep
4. Computes threshold:
   ```javascript
   const cutoff = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000);
   ```
5. Executes batch deletion in MongoDB:
   ```javascript
   const result = await DeviceToken.deleteMany({ updatedAt: { $lt: cutoff } });
   ```

#### Stage 3: Telemetry & Lock Release
6. Emits structured log event via `logEvent`:
   ```json
   {
     "level": "info",
     "scope": "stale-device-cleanup",
     "event": "swept",
     "deletedCount": 4
   }
   ```
7. `runWithLease` releases the Redis lock key.

### Safety & Resilience

> [!NOTE]
> **Active vs Inactive**: Every time a user launches the app or updates preview privacy settings, `DeviceToken.findOneAndUpdate` refreshes `updatedAt`, resetting the 90-day retention timer.
