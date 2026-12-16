# OPS-002-T04: Redis and receipt recovery expectations

Redis remains disposable. Stored receipts require recovery alongside expenses.

## Redis: no backup/recovery procedure needed at all

[ADR-0002](../decisions/ADR-0002-authoritative-vs-disposable-stores.md)
(OPS-002-T01) already did the real analysis and states this plainly in
its own Consequences section: *"OPS-002-T04 (Redis/receipt recovery
expectations) can state plainly that Redis requires no backup/recovery
procedure at all -- every key it holds today is disposable by this
ADR."* This task confirms that conclusion still holds and spells out why,
concretely, per actual Redis usage in this codebase:

| Redis usage | File | What losing it costs |
|---|---|---|
| Expense cache | `backend/utils/expenseCache.js` | One cache-miss recomputation from `expenses` (the real, backed-up source of truth). TTL-bound (300s default), so it self-heals within minutes even with no code change. |
| Report cache | `backend/cache/reportCache.js` | Same -- `reportService.getReport()` already regenerates on a stale/missing cache entry. |
| Job lease/lock | `backend/utils/jobLease.js` | A lease that disappears just means the next scheduled run isn't blocked by a phantom lock. No data loss -- this is concurrency control, not storage. |

If the Redis instance backing this app is lost entirely (crash, host
replacement, accidental flush), the correct and complete recovery
procedure is: **point the app at a fresh, empty Redis instance and do
nothing else.** Every cache repopulates itself from MongoDB on the next
read; every lease/lock starts clean. There is no data in Redis today that
does not already exist, more durably, in one of the seven authoritative
MongoDB collections T03 backs up. This is why T03 scopes backups to
MongoDB only and does not attempt a Redis backup mechanism -- building
one would add real operational cost (a snapshot/restore path, a new
failure mode, a new thing to test in a drill) to protect data that was
never irreplaceable in the first place.

**If a future feature adds a Redis usage that is NOT a cache/lease** --
for example, if Redis ever became the primary store for something with
no MongoDB backing (a queue with no replay source, a counter with no
recomputation path) -- that usage must be classified in a follow-up to
[ADR-0002](../decisions/ADR-0002-authoritative-vs-disposable-stores.md)
before this conclusion can be assumed to still hold. Nothing today meets
that bar.

## Receipt images and metadata

The upload service in `backend/Services/ReceiptServices/receiptIngestService.js`
stores original bytes through `receiptStorageAdapter.js`. A receipt's storage key
points to a file in the receipts GridFS bucket. Back up and restore `receipts`,
`receipts.files` and `receipts.chunks` together with expenses. Verify each linked
receipt resolves to the correct file and check its content hash in isolation.
Reconcile deletions and retention since the backup before exposing recovered data.
Older backups without these collections cannot reconstruct receipt images.
