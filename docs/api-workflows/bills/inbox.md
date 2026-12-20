[Receipts and scanning](README.md) / [API guides](../README.md)

# List, inspect and review receipts

- [Filter the inbox](#filter-the-inbox)
- [Read receipt details and images](#read-receipt-details-and-images)
- [Review or delete a receipt](#review-or-delete-a-receipt)

## Filter the inbox

Reference RECEIPTS-01

`GET /api/receipts`

Lists the requesting user's uploaded receipts, sorted newest first (`uploadedAt: -1`), with optional filtering by review status and linked expense state. Internal storage keys are mapped to safe authenticated image URLs.

### Contract

| Item | Current Behavior |
|---|---|
| Method & Path | `GET /api/receipts` |
| Authentication | Required Bearer JWT (`verifyToken` extracts `req.userId`) |
| Rate Limiting | `apiLimiter` (150 requests per 15 minutes per IP) |
| Query Parameters | `reviewStatus` (`needs_review` \| `reviewed`), `linked` (`true` \| `false`) |
| Sorting | `{ uploadedAt: -1 }` (newest first) using compound index `{ userId: 1, uploadedAt: -1 }` |
| Safe Projection | `toSafeShape()` hides internal `storageKey`, generating `/api/receipts/:id/image` |
| TanStack Hook | `useReceiptsQuery({ reviewStatus, linked })` |
| Cache Key | `queryKeys.receipts.list(filters)` |

```http
GET /api/receipts?reviewStatus=needs_review&linked=false
Authorization: Bearer <token>
```

### Filter & Parameter Parsing

- **`reviewStatus`**:
  - Validated against `RECEIPT_REVIEW_STATUS_VALUES` (`["needs_review", "reviewed", "auto_accepted"]`).
  - If an invalid string is passed, throws `ERROR_CODES.INVALID_REVIEW_STATUS_FILTER` -> HTTP `400`.
- **`linked`**:
  - `parseLinkedFilter("true")` -> queries `{ linkedExpenseId: { $ne: null } }`.
  - `parseLinkedFilter("false")` -> queries `{ linkedExpenseId: null }`.
  - Any other value leaves the filter undefined (returns both linked and unlinked).
- **Client-Side Search**:
  - `ReceiptInbox.js` filters the loaded array in-memory across `expenseName`, `expenseAmount`, `expenseCategory`, and `expenseDate`, providing instant feedback without extra network roundtrips.

### Responses

#### Success (200 OK)
```json
{
  "message": "Success",
  "success": true,
  "data": [
    {
      "id": "6640c1d2e1b4f1001e3b8a12",
      "uploadedAt": "2026-05-12T10:15:30.000Z",
      "mimeType": "image/jpeg",
      "sizeBytes": 412030,
      "width": 1200,
      "height": 1800,
      "extractedFields": {
        "expenseName": "FRESH MART",
        "expenseAmount": 118,
        "expenseDate": "2026-05-12",
        "overallConfidence": 88.5,
        "fieldConfidence": {
          "expenseName": 92,
          "expenseAmount": 95,
          "expenseDate": 84
        },
        "needsReview": false,
        "reviewReasons": [],
        "amountCandidates": [118.00]
      },
      "reviewStatus": "needs_review",
      "reviewedAt": null,
      "linkedExpenseId": null,
      "linkedAt": null,
      "imageUrl": "/api/receipts/6640c1d2e1b4f1001e3b8a12/image",
      "duplicateStatus": "unreviewed",
      "duplicateOfReceiptId": null
    }
  ]
}
```

#### Error Responses

| Status | Code / Message | Reason |
|---|---:|---|
| `400 Bad Request` | `INVALID_REVIEW_STATUS_FILTER` | `reviewStatus must be one of: needs_review, reviewed` |
| `401 Unauthorized` | Missing / Invalid Token | `verifyToken` failed authentication |
| `429 Too Many Requests` | Rate limit exceeded | Exceeded 150 requests per 15 minutes |
| `500 Server Error` | `Internal Server Error` | Database connection or unexpected server failure |

### Files Involved

- **Route:** [`backend/Routes/api.routes.js`](../../../backend/Routes/api.routes.js)
- **Controller:** [`backend/Controllers/Receipts/list.js`](../../../backend/Controllers/Receipts/list.js)
- **Query Service:** [`backend/Services/ReceiptServices/receiptQueryService.js`](../../../backend/Services/ReceiptServices/receiptQueryService.js)
- **Receipt Model:** [`backend/models/Receipt.js`](../../../backend/models/Receipt.js)
- **Frontend Component:** [`frontend/src/components/receiptInbox/ReceiptInbox.js`](../../../frontend/src/components/receiptInbox/ReceiptInbox.js)
- **Frontend Hook:** [`frontend/src/hooks/queries/useReceiptsQuery.js`](../../../frontend/src/hooks/queries/useReceiptsQuery.js)
- **API Client:** [`frontend/src/api/receiptsApi.js`](../../../frontend/src/api/receiptsApi.js)

## Read receipt details and images

Reference RECEIPTS-02

`GET /api/receipts/:id` & `GET /api/receipts/:id/image`

Provides receipt metadata inspection and authenticated streaming of the receipt image binary from MongoDB GridFS. Cross-user access or invalid identifiers strictly collapse to a safe 404 response.

### Contract

| Item | Metadata Endpoint | Image Stream Endpoint |
|---|---|---|
| Method & Path | `GET /api/receipts/:id` | `GET /api/receipts/:id/image` |
| Authentication | Bearer JWT required | Bearer JWT required |
| Identifier | 24-character hexadecimal MongoDB ObjectId | 24-character hexadecimal MongoDB ObjectId |
| Scoping | Enforced to `{ _id: id, userId: req.userId }` | Enforced to `{ _id: id, userId: req.userId }` |
| Response Type | `application/json` | Binary (`image/jpeg` or `image/png`) |
| Storage Source | MongoDB `Receipt` document | MongoDB GridFS bucket (`storageKey`) |
| Streaming | In-memory JSON projection | Chunked stream via `stream.pipe(res)` |
| TanStack Consumer | `useReceiptDetailQuery(id)` | `getReceiptImageBlob(imageUrl, signal)` |

### Image Streaming & Browser Memory Lifecycle

1. `ReceiptDetail.js` calls `getReceiptImageBlob(imageUrl)` through the authenticated Axios instance with `responseType: "blob"`.
2. The browser generates a localized object URL via `URL.createObjectURL(blob)` for the `<img src={objectUrl} />`.
3. To prevent memory leaks during rapid navigation:
   - An `AbortController` signal is passed; if the user leaves before the image finishes downloading, the HTTP request is aborted.
   - An unmount cleanup effect calls `URL.revokeObjectURL(objectUrl)` to release the allocated blob memory.

```javascript
useEffect(() => {
  const controller = new AbortController();
  let localUrl = null;

  getReceiptImageBlob(imageUrl, controller.signal)
    .then((blob) => {
      localUrl = URL.createObjectURL(blob);
      setObjectUrl(localUrl);
    })
    .catch((error) => {
      if (error.code !== "ERR_CANCELED") setFailed(true);
    });

  return () => {
    controller.abort();
    if (localUrl) URL.revokeObjectURL(localUrl);
  };
}, [imageUrl]);
```

### Responses

#### Metadata Success (200 OK)
```json
{
  "message": "Success",
  "success": true,
  "data": {
    "id": "6640c1d2e1b4f1001e3b8a12",
    "uploadedAt": "2026-05-12T10:15:30.000Z",
    "mimeType": "image/jpeg",
    "sizeBytes": 412030,
    "width": 1200,
    "height": 1800,
    "extractedFields": {
      "expenseName": "FRESH MART",
      "expenseAmount": 118,
      "expenseDate": "2026-05-12",
      "overallConfidence": 88.5,
      "fieldConfidence": {
        "expenseName": 92,
        "expenseAmount": 95,
        "expenseDate": 84
      },
      "needsReview": false,
      "reviewReasons": [],
      "amountCandidates": [118.00]
    },
    "reviewStatus": "needs_review",
    "reviewedAt": null,
    "linkedExpenseId": null,
    "linkedAt": null,
    "imageUrl": "/api/receipts/6640c1d2e1b4f1001e3b8a12/image",
    "duplicateStatus": "unreviewed",
    "duplicateOfReceiptId": null
  }
}
```

#### Image Stream Success (200 OK)
```http
HTTP/1.1 200 OK
Content-Type: image/jpeg
Content-Length: 412030

<binary image chunk stream>
```

#### Error Responses

| Status | Code / Message | Reason |
|---|---:|---|
| `401 Unauthorized` | Missing / Invalid Token | Request missing Bearer JWT |
| `404 Not Found` | `Receipt not found` | Malformed ObjectId, nonexistent receipt, foreign user receipt, or missing GridFS blob |
| `500 Server Error` | `Internal Server Error` | Unexpected storage or database failure |

### Files Involved

- **Route:** [`backend/Routes/api.routes.js`](../../../backend/Routes/api.routes.js)
- **Detail Controller:** [`backend/Controllers/Receipts/detail.js`](../../../backend/Controllers/Receipts/detail.js)
- **Image Controller:** [`backend/Controllers/Receipts/image.js`](../../../backend/Controllers/Receipts/image.js)
- **Storage Adapter:** [`backend/Services/ReceiptServices/receiptStorageAdapter.js`](../../../backend/Services/ReceiptServices/receiptStorageAdapter.js)
- **Frontend Component:** [`frontend/src/components/receiptInbox/ReceiptDetail.js`](../../../frontend/src/components/receiptInbox/ReceiptDetail.js)
- **Frontend Hook:** [`frontend/src/hooks/queries/useReceiptDetailQuery.js`](../../../frontend/src/hooks/queries/useReceiptDetailQuery.js)

## Review or delete a receipt

Reference RECEIPTS-04

`POST /api/receipts/:id/reviewed` & `DELETE /api/receipts/:id`

Supports updating receipt review status with optional OCR field corrections, and permanent deletion of receipt records along with their underlying GridFS binary image objects.

### Contract

| Item | Review Endpoint | Delete Endpoint |
|---|---|---|
| Method & Path | `POST /api/receipts/:id/reviewed` | `DELETE /api/receipts/:id` |
| Authentication | Bearer JWT required | Bearer JWT required |
| Body | Optional `{ "corrections": { "expenseName", "expenseAmount", "expenseDate" } }` | Empty |
| Persistence Action | Updates `reviewStatus: "reviewed"`, `reviewedAt: Date.now()` | Purges GridFS binary blob, deletes MongoDB document |
| Mongoose Handling | Calls `receipt.markModified('extractedFields')` for Mixed type | `Receipt.deleteOne({ _id, userId })` |
| Cache Sync | `invalidateQueries(detail)`, `invalidateQueries(lists)` | `removeQueries(detail)`, `invalidateQueries(lists)` |
| UI Route | Stays on page; updates status badge & shows toast | Navigates back to `/receipts` inbox |

### Validation & Two-Phase Operations

#### Field Corrections Validation
`validateCorrections(corrections)` allows modifying only the three core OCR fields:
- `expenseName`: Trimmed string.
- `expenseAmount`: Must be a positive finite number (`typeof amount === "number" && Number.isFinite(amount) && amount > 0`).
- `expenseDate`: Must be a valid date string (`!Number.isNaN(new Date(date).getTime())`).
If validation fails, throws `ERROR_CODES.INVALID_CORRECTION` -> HTTP `400`.

#### Mongoose Mixed-Type Preservation
Because `extractedFields` is defined as `Schema.Types.Mixed`, Mongoose does not automatically detect in-place key mutations:
```javascript
receipt.extractedFields = { ...(receipt.extractedFields || {}), ...validated };
receipt.markModified("extractedFields");
await receipt.save();
```

#### Two-Phase Deletion Order
To avoid leaving orphaned binary chunks in GridFS:
1. First, `deleteReceiptObject(receipt.storageKey)` purges the binary chunks from the GridFS bucket.
2. Second, `Receipt.deleteOne({ _id: receipt._id })` deletes the document from MongoDB.
3. The storage adapter's deletion is idempotent, ensuring that a missing GridFS object does not prevent removing the database record.

### Cache Synchronization: Invalidate vs Remove

- **On Review**:
  - `queryClient.invalidateQueries({ queryKey: queryKeys.receipts.detail(id) })` refetches the detail query to display the updated fields and status badge.
- **On Delete**:
  - `queryClient.removeQueries({ queryKey: queryKeys.receipts.detail(id) })` **removes** the detail entry from the TanStack cache rather than invalidating it. Invalidation would trigger an immediate refetch that results in an unnecessary `404 Not Found` error.

### Responses

#### Review Success (200 OK)
```json
{
  "message": "Receipt marked reviewed",
  "success": true,
  "data": {
    "id": "6640c1d2e1b4f1001e3b8a12",
    "reviewStatus": "reviewed",
    "reviewedAt": "2026-05-12T10:30:00.000Z",
    "extractedFields": {
      "expenseName": "FRESH MART SUPERSTORE",
      "expenseAmount": 125.50,
      "expenseDate": "2026-05-12"
    }
  }
}
```

#### Delete Success (200 OK)
```json
{
  "message": "Receipt deleted",
  "success": true,
  "data": {
    "id": "6640c1d2e1b4f1001e3b8a12"
  }
}
```

#### Error Responses

| Status | Code / Message | Reason |
|---|---:|---|
| `400 Bad Request` | `INVALID_CORRECTION` | `expenseAmount` <= 0 or `expenseDate` is an invalid date string |
| `401 Unauthorized` | Missing / Invalid Token | Request missing Bearer JWT |
| `404 Not Found` | `Receipt not found` | Receipt ID does not exist or belongs to another user |

### Files Involved

- **Route:** [`backend/Routes/api.routes.js`](../../../backend/Routes/api.routes.js)
- **Review Controller:** [`backend/Controllers/Receipts/reviewed.js`](../../../backend/Controllers/Receipts/reviewed.js)
- **Delete Controller:** [`backend/Controllers/Receipts/delete.js`](../../../backend/Controllers/Receipts/delete.js)
- **Storage Adapter:** [`backend/Services/ReceiptServices/receiptStorageAdapter.js`](../../../backend/Services/ReceiptServices/receiptStorageAdapter.js)
- **Frontend Component:** [`frontend/src/components/receiptInbox/ReceiptDetail.js`](../../../frontend/src/components/receiptInbox/ReceiptDetail.js)
- **Delete Modal:** [`frontend/src/components/alertsEffects/DeleteAlert.js`](../../../frontend/src/components/alertsEffects/DeleteAlert.js)
- **Frontend Mutations:**
  - [`frontend/src/hooks/mutations/useMarkReceiptReviewedMutation.js`](../../../frontend/src/hooks/mutations/useMarkReceiptReviewedMutation.js)
  - [`frontend/src/hooks/mutations/useDeleteReceiptMutation.js`](../../../frontend/src/hooks/mutations/useDeleteReceiptMutation.js)
