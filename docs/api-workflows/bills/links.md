[Receipts and scanning](README.md) / [API guides](../README.md)

# Link expenses and resolve duplicates

- [Link or unlink an expense](#link-or-unlink-an-expense)
- [Resolve duplicate candidates](#resolve-duplicate-candidates)

## Link or unlink an expense

Reference RECEIPTS-03

`POST /api/receipts/:id/link` & `POST /api/receipts/:id/unlink`

Manages evidence binding between a persisted `Receipt` document and an `Expense` document. Enforces strict mutual ownership, guards against conflict linking, and guarantees idempotent unlinking.

### Contract

| Item | Link Endpoint | Unlink Endpoint |
|---|---|---|
| Method & Path | `POST /api/receipts/:id/link` | `POST /api/receipts/:id/unlink` |
| Authentication | Bearer JWT required | Bearer JWT required |
| Body | JSON: `{ "expenseId": "<ObjectId>" }` | Empty request body |
| Mutual Ownership | Both `Receipt` and `Expense` must belong to `req.userId` | `Receipt` must belong to `req.userId` |
| Conflict Guard | Rejects if already linked to a different expense (`400`) | N/A |
| Idempotency | Linking to the same expense is safe | Unlinking an unlinked receipt is safe (`200 OK`) |
| Cache Sync | Invalidates `receipts.detail(id)`, `receipts.lists()`, `expenses.all` | Invalidates `receipts.detail(id)`, `receipts.lists()`, `expenses.all` |

```http
POST /api/receipts/6640c1d2e1b4f1001e3b8a12/link
Authorization: Bearer <token>
Content-Type: application/json

{
  "expenseId": "6640c1d2e1b4f1001e3b9999"
}
```

### Invariant & Conflict Defenses

1. **Missing Fields**:
   - If `expenseId` is omitted in the link request, controller returns `400 Bad Request` with `errorCode: "MISSING_FIELDS"`.
2. **Expense Ownership**:
   - `ExpenseModel.findOne({ _id: expenseId, userId: req.userId })`. If not found, throws `ERROR_CODES.EXPENSE_NOT_FOUND` (`400 Bad Request`).
3. **Conflict Guard**:
   - If `receipt.linkedExpenseId` is already set and does not match `expenseId`, throws `ERROR_CODES.ALREADY_LINKED_TO_ANOTHER_EXPENSE` (`400 Bad Request`).
   - The user must explicitly unlink the receipt before binding it to another expense.
4. **Idempotent Unlinking**:
   - `unlinkReceiptFromExpense` unconditionally clears `linkedExpenseId = null` and `linkedAt = null`.
   - Calling unlink on an already-unlinked receipt returns `200 OK` with `{ message: "Receipt unlinked", success: true }`.

### Responses

#### Link Success (200 OK)
```json
{
  "message": "Receipt linked",
  "success": true,
  "data": {
    "id": "6640c1d2e1b4f1001e3b8a12",
    "uploadedAt": "2026-05-12T10:15:30.000Z",
    "reviewStatus": "needs_review",
    "linkedExpenseId": "6640c1d2e1b4f1001e3b9999",
    "linkedAt": "2026-05-12T10:20:00.000Z",
    "imageUrl": "/api/receipts/6640c1d2e1b4f1001e3b8a12/image"
  }
}
```

#### Unlink Success (200 OK)
```json
{
  "message": "Receipt unlinked",
  "success": true,
  "data": {
    "id": "6640c1d2e1b4f1001e3b8a12",
    "uploadedAt": "2026-05-12T10:15:30.000Z",
    "reviewStatus": "needs_review",
    "linkedExpenseId": null,
    "linkedAt": null,
    "imageUrl": "/api/receipts/6640c1d2e1b4f1001e3b8a12/image"
  }
}
```

#### Error Responses

| Status | Code / Message | Reason |
|---|---:|---|
| `400 Bad Request` | `MISSING_FIELDS` | Link request body missing `expenseId` |
| `400 Bad Request` | `EXPENSE_NOT_FOUND` | Expense ID does not exist or belongs to another user |
| `400 Bad Request` | `ALREADY_LINKED_TO_ANOTHER_EXPENSE` | Receipt is already bound to another expense |
| `401 Unauthorized` | Missing / Invalid Token | Request missing valid JWT |
| `404 Not Found` | `Receipt not found` | Receipt ID does not exist or belongs to another user |

### Files Involved

- **Route:** [`backend/Routes/api.routes.js`](../../../backend/Routes/api.routes.js)
- **Link Controller:** [`backend/Controllers/Receipts/link.js`](../../../backend/Controllers/Receipts/link.js)
- **Unlink Controller:** [`backend/Controllers/Receipts/unlink.js`](../../../backend/Controllers/Receipts/unlink.js)
- **Service:** [`backend/Services/ReceiptServices/receiptQueryService.js`](../../../backend/Services/ReceiptServices/receiptQueryService.js)
- **Frontend Hooks:**
  - [`frontend/src/hooks/mutations/useLinkReceiptMutation.js`](../../../frontend/src/hooks/mutations/useLinkReceiptMutation.js)
  - [`frontend/src/hooks/mutations/useUnlinkReceiptMutation.js`](../../../frontend/src/hooks/mutations/useUnlinkReceiptMutation.js)
- **API Client:** [`frontend/src/api/receiptsApi.js`](../../../frontend/src/api/receiptsApi.js)

## Resolve duplicate candidates

Reference RECEIPTS-05

`GET /api/receipts/:id/duplicates` & `POST /api/receipts/:id/duplicate-decision`

Detects duplicate receipt candidates across a user's uploaded history using exact file hashing and fuzzy normalized signatures, and records explicit user override decisions with audit telemetry.

### Contract

| Item | Detection Query | Decision Mutation |
|---|---|---|
| Method & Path | `GET /api/receipts/:id/duplicates` | `POST /api/receipts/:id/duplicate-decision` |
| Authentication | Bearer JWT required | Bearer JWT required |
| Body | None | JSON: `{ "decision": "confirmed_new" \| "linked_existing", "duplicateOfReceiptId"?: "<ObjectId>" }` |
| Detection Heuristic | 1. Exact `contentHash` 2. Fuzzy `duplicateSignature` | N/A |
| Observability | N/A | Emits `emitDuplicateDecisionEvent` audit event |
| Cache Key | `queryKeys.receipts.duplicates(id)` | Invalidates `duplicates(id)`, `detail(id)`, `lists()` |

```http
POST /api/receipts/6640c1d2e1b4f1001e3b8a12/duplicate-decision
Authorization: Bearer <token>
Content-Type: application/json

{
  "decision": "confirmed_new"
}
```

### Two-Tier Duplicate Candidate Engine

Duplicate candidates are scanned using `findDuplicateCandidates({ userId, receiptId })`:

1. **Tier 1 (Exact File Match):**
   - Matches other receipts where `contentHash === target.contentHash` and `_id !== receiptId`.
   - Reason Code: `EXACT_FILE_MATCH`.
2. **Tier 2 (Probable Metadata Match):**
   - Scans receipts matching `duplicateSignature.normalizedMerchant` and `duplicateSignature.normalizedDate`.
   - Compares amount in minor units (`amountCents`).
   - Reason Code: `PROBABLE_MERCHANT_DATE_AMOUNT`.
3. **Candidate Deduplication & Sorting:**
   - Merges matches into a Map keyed by `receiptId`.
   - Sorts candidates newest first by `uploadedAt: -1`.
   - If no candidates match, returns an empty array `[]` (normal clean state).

### Decision Recording & Observability

- **`confirmed_new`**: User reviews candidates and confirms this receipt is genuine and distinct. Sets `duplicateStatus: "confirmed_new"`.
- **`linked_existing`**: User confirms this upload duplicates an earlier receipt. Sets `duplicateStatus: "linked_existing"` and `duplicateOfReceiptId: duplicateOfReceiptId`.
- **Audit Telemetry**:
  - `emitDuplicateDecisionEvent({ req, receiptId, decision, matchedReasonCode })` logs decision events to track false-positive rates and algorithm precision.

### Responses

#### Duplicate Candidates (200 OK)
```json
{
  "message": "Duplicate candidates",
  "success": true,
  "data": [
    {
      "receiptId": "6640c1d2e1b4f1001e3b8a10",
      "reasonCode": "EXACT_FILE_MATCH",
      "uploadedAt": "2026-05-10T14:22:00.000Z",
      "imageUrl": "/api/receipts/6640c1d2e1b4f1001e3b8a10/image",
      "extractedFields": {
        "expenseName": "FRESH MART",
        "expenseAmount": 118,
        "expenseDate": "2026-05-10"
      }
    }
  ]
}
```

#### Decision Recorded (200 OK)
```json
{
  "message": "Duplicate decision recorded",
  "success": true,
  "data": {
    "id": "6640c1d2e1b4f1001e3b8a12",
    "duplicateStatus": "confirmed_new",
    "duplicateOfReceiptId": null
  }
}
```

#### Error Responses

| Status | Code / Message | Reason |
|---|---:|---|
| `400 Bad Request` | `MISSING_FIELDS` | Request body missing `decision` field |
| `400 Bad Request` | `INVALID_DECISION` | `decision` not one of `"confirmed_new"` or `"linked_existing"` |
| `400 Bad Request` | `duplicateOfReceiptId required` | Decision `"linked_existing"` missing target receipt ID |
| `401 Unauthorized` | Missing / Invalid Token | Request missing Bearer JWT |
| `404 Not Found` | `Receipt not found` | Source or target duplicate receipt does not exist for user |

### Files Involved

- **Route:** [`backend/Routes/api.routes.js`](../../../backend/Routes/api.routes.js)
- **Duplicates Controller:** [`backend/Controllers/Receipts/duplicates.js`](../../../backend/Controllers/Receipts/duplicates.js)
- **Decision Controller:** [`backend/Controllers/Receipts/duplicateDecision.js`](../../../backend/Controllers/Receipts/duplicateDecision.js)
- **Candidate Service:** [`backend/Services/ReceiptServices/duplicateCandidateService.js`](../../../backend/Services/ReceiptServices/duplicateCandidateService.js)
- **Rules Utility:** [`backend/utils/duplicateDetectionRules.js`](../../../backend/utils/duplicateDetectionRules.js)
- **Audit Telemetry:** [`backend/Services/ReceiptServices/duplicateDecisionAudit.js`](../../../backend/Services/ReceiptServices/duplicateDecisionAudit.js)
- **Frontend Component:** [`frontend/src/components/receiptInbox/ReceiptDetail.js`](../../../frontend/src/components/receiptInbox/ReceiptDetail.js)
- **Frontend Hooks:**
  - [`frontend/src/hooks/queries/useReceiptDuplicatesQuery.js`](../../../frontend/src/hooks/queries/useReceiptDuplicatesQuery.js)
  - [`frontend/src/hooks/mutations/useRecordDuplicateDecisionMutation.js`](../../../frontend/src/hooks/mutations/useRecordDuplicateDecisionMutation.js)
