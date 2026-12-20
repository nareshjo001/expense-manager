[Financial exports](README.md) / [API guides](../README.md)

# Download and remove files

- [Download a file](#download-a-file)
- [Delete an export](#delete-an-export)

## Download a file

Reference EXPORT-04

`GET /api/export/download/:token`

Traced directly to `backend/Controllers/Export/download.js` and `backend/Services/ExportServices/exportRequestService.js`.

Streams the completed financial export file (CSV or JSON) to the authenticated user. Features strong token entropy (48-character hex), tenant ownership validation, readiness gating, and automatic expiration enforcement.

### Route & Method

| Attribute | Specification |
|---|---|
| **Method** | `GET` |
| **Path** | `/api/export/download/:token` |
| **Mount** | `app.use("/api", apiLimiter, apiRouter)` in `backend/app.js` |
| **Route Declaration** | `router.get('/export/download/:token', verifyToken, downloadExport)` in `backend/Routes/api.routes.js` |
| **Middleware Chain** | `requestIdMiddleware` → `requestMetricsMiddleware` → `helmet` → `cors` → `apiLimiter` → `verifyToken` → `downloadExport` |
| **Authentication** | Required — Bearer JWT in `Authorization` header (`req.userId`) |
| **Token Specification** | 48-character hex string generated via `crypto.randomBytes(24).toString("hex")` |
| **Storage Origin** | Physical disk file `backend/generated-exports/<token>.<format>` or in-memory payload fallback |

### Execution Sequence

#### Stage 1: User Trigger & Client Request
1. The user clicks "Download" in `DataExport.js` on an export with status `ready`.
2. `downloadExportFile(token)` in `frontend/src/api/exportApi.js` executes:
   ```javascript
   const response = await api.get(`/api/export/download/${token}`, { responseType: "blob" });
   ```
3. Axios attaches the bearer JWT token in the `Authorization` header.

#### Stage 2: Security & Service Resolution
4. Express evaluates `apiLimiter` and `verifyToken`, extracting `req.userId`.
5. `downloadExport` controller invokes `resolveDownload({ userId: req.userId, token })`.
6. **Multi-Condition Database Verification:**
   ```javascript
   const doc = await ExportRequest.findOne({
     downloadToken: token,
     userId,
     status: EXPORT_STATUSES.READY,
   }).lean();
   ```
   *Conditions enforced in one step:*
   - Token must match.
   - User ID must match (preventing token hijacking across accounts).
   - Status must be `ready` (queued, processing, or failed exports cannot be downloaded).

#### Stage 3: Expiration & Filesystem Read
7. **Expiration Check:** Evaluates `doc.expiresAt <= new Date()`.
   - If expired: Throws `NOT_FOUND` → returns `404 Export not found` even if the file is still present on disk.
8. **File Retrieval:**
   - Reads raw file buffer via `fs.readFile(doc.filePath)`.
   - If `filePath` is missing or file was deleted out-of-band: handles `ENOENT` gracefully and returns `404 Export not found`.
   - In-memory fallback: If generated synchronously without disk persistence, builds content on-the-fly via `generateExportPayload()`.

#### Stage 4: Header Attachment & Browser Stream
9. Sets response headers:
   - `Content-Type: text/csv` or `application/json`
   - `Content-Disposition: attachment; filename="balensia-export-<domain>-<timestamp>.<format>"`
10. Streams raw file buffer via `res.status(200).send(content)`.
11. Client creates object URL (`window.URL.createObjectURL(blob)`) and triggers native browser save dialog.

### HTTP API Specification

#### Request
```http
GET /api/export/download/a1b2c3d4e5f60718293a4b5c6d7e8f901234567890abcdef HTTP/1.1
Host: api.balenisa.com
Authorization: Bearer <jwt_token>
```

#### Response 200 OK
```http
HTTP/1.1 200 OK
Content-Type: text/csv; charset=utf-8
Content-Disposition: attachment; filename="balensia-export-expenses-20261108-180000Z.csv"
Content-Length: 84120

date,name,category,amount,description
2026-10-24,Grocery Store,Groceries,1250.00,Weekly essentials
...
```

#### Response 404 Not Found (Uniform Error)
```json
{
  "message": "Export not found",
  "success": false
}
```
*Note: Invalid token, foreign user token, unready status, expired window, or missing disk file all return identical 404 responses.*

### Exceptions & Invariants

| Code | Invariant / Boundary | Source | Handling |
|---|---|---|---|
| **E1** | **429 Rate Limiter** | `apiLimiter` | Enforces rate limits on download attempts. |
| **E2** | **401 Unauthorized** | `verifyToken` | Missing token rejects before token resolution. |
| **E3** | **Foreign Download Token** | `findOne({ downloadToken, userId })` | Even if a token is guessed, mismatched `userId` returns 404. |
| **E4** | **Unready Export Guard** | `status: EXPORT_STATUSES.READY` | Queued or processing exports cannot be downloaded. |
| **E5** | **24-Hour Expiration** | `doc.expiresAt <= now` | Rejects expired exports even before the cleanup cron sweeps disk. |
| **E6** | **Missing File Tolerance** | `fs.readFile` | Catches `ENOENT` without crashing; returns generic 404. |

## Delete an export

Reference EXPORT-05

`DELETE /api/export/:id`

Traced directly to `backend/Controllers/Export/delete.js` and `backend/Services/ExportServices/exportRequestService.js`.

Allows authenticated users to delete a financial export record and remove its generated file from the server disk. Features two-tier atomic deletion: the database document is deleted under tenant-scoping, followed by an idempotent filesystem unlink.

### Route & Method

| Attribute | Specification |
|---|---|
| **Method** | `DELETE` |
| **Path** | `/api/export/:id` |
| **Mount** | `app.use("/api", apiLimiter, apiRouter)` in `backend/app.js` |
| **Route Declaration** | `router.delete('/export/:id', verifyToken, deleteExport)` in `backend/Routes/api.routes.js` |
| **Middleware Chain** | `requestIdMiddleware` → `requestMetricsMiddleware` → `helmet` → `cors` → `apiLimiter` → `verifyToken` → `deleteExport` |
| **Authentication** | Required — Bearer JWT in `Authorization` header (`req.userId`) |
| **Path Parameter** | `:id` — MongoDB ObjectId string of the `ExportRequest` document |
| **Deletion Tiers** | Tier 1: MongoDB `findOneAndDelete` · Tier 2: `fs.unlink(filePath)` |

### Execution Sequence

#### Stage 1: UI Trigger & Mutation Hook
1. In `DataExport.js`, the user opens the three-dot action menu on an export card and clicks "Delete".
2. `useDeleteExportMutation` triggers `deleteExport(id)` from `frontend/src/api/exportApi.js`.
3. Menu closes immediately (`setOpenMenuId(null)`) to prevent accidental double-clicks.
4. Axios issues `DELETE /api/export/:id` with Bearer token.

#### Stage 2: Security & Controller Validation
5. `apiLimiter` and `verifyToken` validate the request and establish `req.userId`.
6. Controller extracts `:id` and validates string format.
7. Calls `deleteExportRequest({ userId: req.userId, id })`.

#### Stage 3: Two-Tier Deletion
8. **Tier 1 (Database Removal):**
   ```javascript
   const doc = await ExportRequest.findOneAndDelete({ _id: id, userId });
   ```
   *If document does not exist or belongs to another user, throws `NOT_FOUND` → returns `404 Export not found`.*
9. **Tier 2 (Filesystem Unlink):**
   - If `doc.filePath` exists:
     ```javascript
     try {
       await fs.unlink(doc.filePath);
     } catch {
       // file may already be removed or missing (idempotent ENOENT handling)
     }
     ```
   - An error deleting the file from disk (e.g. file already deleted by cleanup cron) does **not** fail the request; the database deletion is authoritative.

#### Stage 4: Response & Client Invalidation
10. Controller returns `200 OK` with `{ message: "Export deleted successfully", success: true }`.
11. TanStack Query invalidates `queryKeys.exportRequests.all`.
12. React Query refetches the export list, removing the deleted row from the table.
13. Displays `exportDeleteSuccessToast()`.

### HTTP API Specification

#### Request
```http
DELETE /api/export/672e819b1b81324422bb91f2 HTTP/1.1
Host: api.balenisa.com
Authorization: Bearer <jwt_token>
```

#### Response 200 OK
```json
{
  "message": "Export deleted successfully",
  "success": true
}
```

#### Response 404 Not Found
```json
{
  "message": "Export not found",
  "success": false
}
```

### Exceptions & Invariants

| Code | Invariant / Boundary | Source | Handling |
|---|---|---|---|
| **E1** | **429 Rate Limiter** | `apiLimiter` | Standard authenticated rate limiting. |
| **E2** | **401 Unauthorized** | `verifyToken` | Missing/invalid JWT rejects request. |
| **E3** | **Foreign Export Defense** | `findOneAndDelete({ _id, userId })` | Prevents deleting records owned by other tenants. |
| **E4** | **Idempotent File Unlink** | `fs.unlink()` | Catches `ENOENT` gracefully if file was already swept. |
| **E5** | **Optimistic Toast** | `exportDeleteSuccessToast()` | Confirms deletion immediately upon resolution. |
| **E6** | **Active Menu Closure** | `setOpenMenuId(null)` | Prevents UI state desynchronization. |
