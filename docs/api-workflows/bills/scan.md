[Receipts and scanning](README.md) / [API guides](../README.md)

# From upload to expense

- [Upload and extract a receipt](#upload-and-extract-a-receipt)
- [Save a scanned expense](#save-a-scanned-expense)

## Upload and extract a receipt

Reference BILLS-01

`POST /bills/bill-upload`

This endpoint validates one receipt image, preprocesses it with Sharp, extracts text and parsed fields via local Tesseract.js OCR, durably stores the image in MongoDB GridFS, creates an indexed `Receipt` document, and returns parsed fields with field-level confidence to prefill the Add Expense form.

### Contract

| Item | Current behavior |
|---|---|
| Authentication | Required Bearer JWT (`verifyToken` runs before multipart parsing) |
| Rate limits | `receiptLimiter` / `apiLimiter` protects OCR worker from saturation |
| Accepted files | One JPEG or PNG image only (`handleBillUpload`) |
| File size | Maximum 5 MB |
| Binary Storage | MongoDB GridFS bucket (`putReceiptObject` in `backend/Services/ReceiptServices/receiptStorageAdapter.js`) |
| Document Model | `Receipt` collection (`backend/models/Receipt.js`) |
| Graceful Fallback | If GridFS or DB write fails, unlinks orphaned blobs and returns parsed fields with `receiptId: null` |
| Idempotency & Hashing | Computes `contentHash` (SHA-256) and `duplicateSignature` (merchant + date + amount) |

```http
POST /bills/bill-upload
Authorization: Bearer <token>
Content-Type: multipart/form-data

bill=<JPEG or PNG image binary>
```

### Validation & Processing Pipeline

```text
Browser file input
  -> Client validation (JPEG/PNG and <= 5 MB precheck)
  -> Authenticated API request (Authorization: Bearer <token>)
  -> Token validation (verifyToken extracts req.userId)
  -> Rate limiter (receiptLimiter / apiLimiter)
  -> Multer memory-only multipart intake (handleBillUpload)
  -> Magic-bytes & image header verification (validateReceiptFile)
  -> Sharp image preprocessing (resize 1500 max dimension, grayscale, normalize, sharpen)
  -> In-process Tesseract.js worker with bounded timeout guard (extractTextFromImage)
  -> Regex field extraction & confidence scoring (parseReceipt)
  -> GridFS binary object storage (putReceiptObject)
  -> Receipt document creation (Receipt.create with contentHash & duplicateSignature)
  -> 200 OK response with { success, message, parsedReceipt, receiptId }
  -> AddExpense form prefill with field confidence badges & duplicate check
```

### Worker Timeout & Graceful Degradation

#### OCR Timeout Protection
`extractTextFromImage` spawns an in-process Tesseract worker for the request. If processing exceeds `OCR_PROCESSING_TIMEOUT` (default 30 seconds), the worker is terminated and the request fails with `504 OCR_PROCESSING_TIMEOUT`.

#### Resilience & Persistence Fallback
If the GridFS write or the MongoDB `Receipt` document insertion throws an error:
1. Any orphaned GridFS binary chunk written during the current request is deleted via `deleteReceiptObject(storageKey)`.
2. The error is tagged with `err.receiptPersistenceFailure = true; err.parsedReceipt = parsedReceipt;`.
3. The controller catches this error, emits audit event `outcome: "persistence_failed"`, and returns a safe `200 OK` response with `receiptId: null` and the extracted `parsedReceipt`.
4. The user never loses their OCR form data even if the storage layer experiences transient degradation.

### Response Payloads

#### Clean Success (200 OK)
```json
{
  "success": true,
  "message": "Receipt processed successfully.",
  "parsedReceipt": {
    "expenseName": "FRESH MART",
    "expenseAmount": 118,
    "expenseDate": "05/03/2026",
    "overallConfidence": 88.5,
    "fieldConfidence": {
      "expenseName": 92,
      "expenseAmount": 95,
      "expenseDate": 84
    },
    "needsReview": false,
    "reviewReasons": [],
    "amountCandidates": [118.00, 100.00]
  },
  "receiptId": "6640c1d2e1b4f1001e3b8a12"
}
```

#### Success with Review Flag (200 OK)
When amounts are ambiguous or OCR confidence is below 60%, `needsReview: true` triggers an informational message and amber field confidence badges in the UI:
```json
{
  "success": true,
  "message": "Receipt processed, but some fields may need a quick check before you save.",
  "parsedReceipt": {
    "expenseName": "CORNER STORE",
    "expenseAmount": null,
    "expenseDate": "05/03/2026",
    "overallConfidence": 54.2,
    "fieldConfidence": {
      "expenseName": 70,
      "expenseAmount": 30,
      "expenseDate": 62
    },
    "needsReview": true,
    "reviewReasons": ["NO_AMOUNT_FOUND", "LOW_OVERALL_CONFIDENCE"],
    "amountCandidates": []
  },
  "receiptId": "6640c1d2e1b4f1001e3b8a13"
}
```

#### Error Responses

| Failure | HTTP Status | Code | Description |
|---|---:|---|---|
| No file attached | `400` | `RECEIPT_FILE_REQUIRED` | Request missing `bill` form-data field |
| Invalid multipart format | `400` | `RECEIPT_UPLOAD_INVALID` | Multer error on parsing payload |
| File exceeds limit | `413` | `RECEIPT_FILE_TOO_LARGE` | Uploaded image > 5 MB |
| Unsupported MIME type | `415` | `RECEIPT_UNSUPPORTED_FILE_TYPE` | Non-JPEG/PNG file provided |
| Magic bytes mismatch | `415` | `RECEIPT_MIME_MISMATCH` | Declared MIME does not match magic bytes |
| Corrupt or invalid image | `422` | `RECEIPT_IMAGE_INVALID` | Sharp fails to decode image headers |
| OCR parsing failure | `422` | `OCR_PROCESSING_FAILED` | Tesseract failed to process pixels |
| Rate limited | `429` | `RECEIPT_RATE_LIMITED` | Too many upload attempts from client |
| Processing timeout | `504` | `OCR_PROCESSING_TIMEOUT` | OCR exceeded configured timeout |

### Security & Observability

- **Magic Byte Verification**: Sharp metadata and file signatures are inspected before allocating memory for OCR.
- **Tenant Scoping**: All receipts are stored with `userId: req.userId` obtained from the verified JWT.
- **Audit Logging**: Structured events (`emitReceiptAuditEvent`) log outcomes (`success`, `persistence_failed`, `rejected`, `timeout`, `failed`) and stable error codes without recording image binaries or confidential user data.
- **Client Sanitization**: `toSafeShape()` ensures internal `storageKey` is never sent over the wire; clients stream images via `/api/receipts/:id/image`.

### Frontend Integration

1. `BillUpload.js`:
   - Drag-and-drop dropzone with JPEG/PNG and <= 5 MB pre-validation.
   - Preview generated via `URL.createObjectURL(file)`; revoked on unmount or file replace.
   - Upload triggered through `useBillUploadMutation()` with an `AbortController`.
   - On success, attaches `result.receiptId` to `parsedReceipt`, shows `receiptNeedsReviewToast()` if flagged, and invokes `setBillData(result.parsedReceipt)`.
2. `AddExpense.js`:
   - Populates `expenseName`, `expenseAmount`, and formatted `expenseDate` (`YYYY-MM-DD`).
   - Displays `FieldConfidenceBadge` (<60% flagged with low-confidence styling).
   - Runs `useExpenseSearchQuery` to detect candidate duplicate expenses within a 7-day window.
   - On expense save, calls `linkReceipt(billData.receiptId, data.data._id)` to bind evidence permanently.

### Files Involved

- **Backend Route:** [`backend/Routes/bill.routes.js`](../../../backend/Routes/bill.routes.js)
- **Controller:** [`backend/Controllers/BillControllers/billController.js`](../../../backend/Controllers/BillControllers/billController.js)
- **Ingest Service:** [`backend/Services/ReceiptServices/receiptIngestService.js`](../../../backend/Services/ReceiptServices/receiptIngestService.js)
- **Storage Adapter:** [`backend/Services/ReceiptServices/receiptStorageAdapter.js`](../../../backend/Services/ReceiptServices/receiptStorageAdapter.js)
- **OCR Service:** [`backend/Services/BillServices/ocrService.js`](../../../backend/Services/BillServices/ocrService.js)
- **Receipt Model:** [`backend/models/Receipt.js`](../../../backend/models/Receipt.js)
- **Frontend Components:**
  - [`frontend/src/components/billScanner/BillUpload.js`](../../../frontend/src/components/billScanner/BillUpload.js)
  - [`frontend/src/components/expensesHandling/AddExpense.js`](../../../frontend/src/components/expensesHandling/AddExpense.js)
- **Frontend Mutation:** [`frontend/src/hooks/mutations/useBillUploadMutation.js`](../../../frontend/src/hooks/mutations/useBillUploadMutation.js)
- **API Client:** [`frontend/src/api/billApi.js`](../../../frontend/src/api/billApi.js)

## Save a scanned expense

Reference BILLS-FLOW-01

An end-to-end Bills → AddExpense → Receipts workflow: **receipt upload, durable GridFS persistence, confidence visualization, duplicate candidate detection, explicit expense creation, and post-save evidence linking.**

Traces the complete user journey from uploading a receipt image to persisting an expense in MongoDB and permanently linking the receipt evidence record.

### Classification & Architectural Invariants

| Invariant | Current Behavior |
|---|---|
| Is original bill stored? | **Yes** — stored in MongoDB GridFS (`storageKey`) via `putReceiptObject` |
| Is a receipt record created? | **Yes** — durable `Receipt` document created in MongoDB (`receiptId`) |
| Is evidence linked? | **Yes** — post-save linking binds `receipt.linkedExpenseId = expense._id` |
| Can users correct fields? | **Yes** — all form fields remain fully editable controlled inputs |
| Confidence visibility | **Yes** — `FieldConfidenceBadge` displays OCR confidence (<60% flagged with low-confidence styling) |
| Duplicate detection | **Yes** — `useExpenseSearchQuery` checks ±7 days for duplicate expenses; banner allows direct link |
| What happens on abandonment? | **No data loss** — receipt is safely preserved in the Receipt Inbox for later review or linking |
| Cache reconciliation | TanStack invalidates `expenses`, `budgets`, `reports`, `charts`, and `receipts` |

### Trigger & State Flow

1. **Trigger:** User clicks "Upload a Bill" in `AddExpense.js`, setting `isBillUpload(true)` to render `BillUpload.js`.
2. **File Selection:** User picks or drags a JPEG/PNG file (<= 5 MB). A local preview is generated via `URL.createObjectURL(file)`.
3. **Upload & Ingest:** Clicking "Upload" invokes `useBillUploadMutation()` -> `POST /bills/bill-upload`.
4. **Backend Processing:**
   - Validates magic bytes and Sharp metadata.
   - Preprocesses image (resize 1500, grayscale, normalize, sharpen).
   - Runs Tesseract OCR with timeout protection (`OCR_PROCESSING_TIMEOUT`).
   - Extracts merchant name, amount, date, overall confidence, field confidence, and review flags.
   - Saves image binary to MongoDB GridFS.
   - Creates `Receipt` document with `contentHash` and `duplicateSignature`.
   - Returns `{ success: true, parsedReceipt, receiptId }`.
5. **AddExpense Prefill:**
   - `BillUpload.js` attaches `result.receiptId` to `parsedReceipt`.
   - Formats date (`formatDateForInput` transforms `DD/MM/YYYY` -> `YYYY-MM-DD`).
   - Calls `setBillData(result.parsedReceipt)` and closes `BillUpload`.
6. **Confidence Badges & Warnings:**
   - Displays `FieldConfidenceBadge` for `expenseName`, `expenseAmount`, and `expenseDate`.
   - If confidence is <60%, highlights badge with amber warning styling.
   - If `needsReview: true`, triggers `receiptNeedsReviewToast()`.
7. **Duplicate Expense Detection:**
   - `useExpenseSearchQuery` searches existing expenses within a 7-day window.
   - If a matching expense is detected, displays "Possible duplicate detected" banner.
   - User can click "Link to Existing Expense" to call `linkReceipt(billData.receiptId, duplicateCandidate._id)` without creating a new expense.
8. **User Review & Submission:**
   - User edits any field, fills in the category and payment mode, and clicks submit.
   - `useAddExpenseMutation()` calls `POST /expense/add-expense`.
9. **Automatic Post-Save Linking:**
   - In `AddExpense.js` mutation `onSuccess`:
     ```javascript
     if (billData?.receiptId && data?.data?._id) {
       linkReceipt(billData.receiptId, data.data._id)
         .then(() => receiptLinkSuccessToast())
         .catch((err) => console.error("Receipt link failed:", err));
     }
     ```
   - Receipts service sets `linkedExpenseId = expense._id` and `linkedAt = new Date()`.
10. **Cache Invalidation:**
    - Refetches `queryKeys.expenses.all`, `queryKeys.budgets.all`, `queryKeys.reports.all`, `queryKeys.charts.all`.
    - Refetches `queryKeys.receipts.lists()` and `queryKeys.receipts.detail(id)`.

### Failure & Boundary Defenses

| Failure Point | System Defense | User Recovery |
|---|---|---|
| Ingest persistence fails | Graceful fallback in `billController.js`; unlinks orphaned blob and returns `receiptId: null` | User still gets parsed fields to prefill form |
| OCR low confidence (<60%) | `FieldConfidenceBadge` warns user with amber badge; `receiptNeedsReviewToast()` | User inspects and corrects values manually |
| Duplicate candidate detected | `useExpenseSearchQuery` flags matching amount and merchant/date | User links receipt to existing expense or dismisses banner |
| User abandons form | Receipt is already durably stored in MongoDB & GridFS | Receipt remains in Receipt Inbox for manual review or linking |
| Expense save fails | AddExpense form retains input values and receiptId | User fixes form error and retries submission |
| Post-save link fails | Expense is safely saved in MongoDB; error logged | Receipt remains in inbox; user can link it manually from ReceiptDetail |

### Files Involved

- **Upload Flow:** [`frontend/src/components/billScanner/BillUpload.js`](../../../frontend/src/components/billScanner/BillUpload.js)
- **Form & Duplicate Logic:** [`frontend/src/components/expensesHandling/AddExpense.js`](../../../frontend/src/components/expensesHandling/AddExpense.js)
- **Bill Ingest Controller:** [`backend/Controllers/BillControllers/billController.js`](../../../backend/Controllers/BillControllers/billController.js)
- **Receipt Model:** [`backend/models/Receipt.js`](../../../backend/models/Receipt.js)
- **Receipt API & Hook:**
  - [`frontend/src/api/receiptsApi.js`](../../../frontend/src/api/receiptsApi.js)
  - [`frontend/src/hooks/mutations/useLinkReceiptMutation.js`](../../../frontend/src/hooks/mutations/useLinkReceiptMutation.js)
- **Expense Creation:** [`backend/Controllers/ExpenseControllers/addexpense.js`](../../../backend/Controllers/ExpenseControllers/addexpense.js)
