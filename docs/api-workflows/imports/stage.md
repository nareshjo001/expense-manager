[CSV imports](README.md) / [API guides](../README.md)

# Map columns and stage a session

- [Inspect headers](#inspect-headers)
- [Stage the file](#stage-the-file)

## Inspect headers

Reference IMPORT-01

`POST /api/imports/headers`

Traced directly to `backend/Controllers/ImportControllers/previewHeaders.js`, `backend/Middlewares/importUpload.js`, `backend/Services/ImportServices/importSessionService.js`, and `backend/Services/ImportServices/importMappingService.js`.

The first interactive step of the CSV bulk import wizard (`ImportWizard.js`). Accepts a user-uploaded CSV file, parses the header row, validates delimiter integrity, and performs fuzzy keyword matching to suggest target column mappings (`date`, `amount`, `merchant`, `category`). **Stateless:** Zero database records are created during this step.

### Route & Method

| Attribute | Specification |
|---|---|
| **Method** | `POST` |
| **Path** | `/api/imports/headers` |
| **Mount** | `app.use("/api", apiLimiter, apiRouter)` in `backend/app.js` |
| **Route Declaration** | `router.post('/imports/headers', verifyToken, handleImportUpload(importHeadersUpload.single('file')), previewImportHeadersController)` in `backend/Routes/api.routes.js` |
| **Middleware Chain** | `requestIdMiddleware` → `requestMetricsMiddleware` → `helmet` → `cors` → `apiLimiter` → `verifyToken` → `handleImportUpload` → `previewImportHeadersController` |
| **Authentication** | Required — Bearer JWT in `Authorization` header (`req.userId`) |
| **Request Payload** | Multipart form-data with binary file in `file` field |
| **Size Limit** | 2 MB (`MAX_IMPORT_FILE_BYTES = 2 * 1024 * 1024`) |
| **Accepted Formats** | CSV files (`text/csv`, `application/csv`, `text/x-csv`, `text/plain`, `.csv`) |

### Execution Sequence

#### Stage 1: File Selection & Form Submission
1. In `ImportWizard.js` Step 1 (Upload), the user selects or drops a CSV file.
2. `useImportHeadersMutation` calls `getImportHeaders(file)` in `frontend/src/api/importsApi.js`.
3. Creates `FormData` appending `file`. Axios sends `POST /api/imports/headers` with Bearer token. `Content-Type` is cleared so Axios generates the boundary string automatically.

#### Stage 2: Security & Upload Verification
4. Express routes through `apiLimiter` (150 req / 15 min) and `verifyToken`.
5. `handleImportUpload` runs `importHeadersUpload.single('file')`:
   - Checks file size: if `> 2 MB`, Multer triggers `LIMIT_FILE_SIZE` → returns `413 FILE_TOO_LARGE`.
   - Checks MIME / file extension: if non-CSV, triggers `INVALID_FILE_TYPE` → returns `415 IMPORT_UNSUPPORTED_FILE_TYPE`.
   - If `file` field missing, returns `400 FILE_REQUIRED`.
6. `previewImportHeadersController` receives validated in-memory buffer (`req.file.buffer`).

#### Stage 3: CSV Stream Parsing & Suggestion Engine
7. `parseCsvOrThrow(fileBuffer)` in `csvStreamParser.js`:
   - Validates UTF-8 encoding and parses raw stream.
   - Throws `EMPTY_FILE` if 0 rows exist.
   - Throws `MALFORMED_ROW` if quotes or delimiters are corrupted.
   - Extracts `headerRow` (array of trimmed string header names).
8. `suggestColumnMapping({ headerRow })`:
   - Evaluates each header string using normalized regex and fuzzy keyword rules:
     - **Date:** `date`, `transaction date`, `txn date`, `posted date`, `time`, `when`.
     - **Amount:** `amount`, `debit`, `credit`, `cost`, `total`, `value`, `price`, `inr`.
     - **Merchant:** `merchant`, `description`, `payee`, `party`, `details`, `narration`, `vendor`, `name`.
     - **Category:** `category`, `type`, `tag`, `classification`.
   - Matches candidate headers to `IMPORT_TARGET_FIELDS` (`date`, `amount`, `merchant`, `category`).

#### Stage 4: Response & Step 2 Transition
9. Controller returns `200 OK` with:
   ```json
   {
     "success": true,
     "headerRow": ["Transaction Date", "Description", "Amount (INR)", "Category"],
     "suggestedMapping": {
       "date": "Transaction Date",
       "amount": "Amount (INR)",
       "merchant": "Description",
       "category": "Category"
     }
   }
   ```
10. UI advances wizard to Step 2 (Mapping) and pre-populates dropdowns with suggested matches.

### HTTP API Specification

#### Request
```http
POST /api/imports/headers HTTP/1.1
Host: api.balenisa.com
Authorization: Bearer <jwt_token>
Content-Type: multipart/form-data; boundary=----WebKitFormBoundary7MA4YWxkTrZu0gW

------WebKitFormBoundary7MA4YWxkTrZu0gW
Content-Disposition: form-data; name="file"; filename="october_transactions.csv"
Content-Type: text/csv

Date,Payee,Amount,Category
2026-10-01,Supermarket,1540.00,Groceries
2026-10-02,Electric Utility,2100.50,Bills
------WebKitFormBoundary7MA4YWxkTrZu0gW--
```

#### Response 200 OK
```json
{
  "success": true,
  "headerRow": [
    "Date",
    "Payee",
    "Amount",
    "Category"
  ],
  "suggestedMapping": {
    "date": "Date",
    "amount": "Amount",
    "merchant": "Payee",
    "category": "Category"
  }
}
```

#### Error Responses
- **400 FILE_REQUIRED:** `{ "success": false, "message": "A CSV file is required.", "errorCode": "FILE_REQUIRED" }`
- **400 EMPTY_FILE:** `{ "success": false, "message": "CSV file contains no data rows.", "errorCode": "EMPTY_FILE" }`
- **400 MALFORMED_ROW:** `{ "success": false, "message": "CSV contains malformed quotes or row delimiters.", "errorCode": "MALFORMED_ROW" }`
- **413 FILE_TOO_LARGE:** `{ "success": false, "message": "Import files must be 2 MB or smaller.", "errorCode": "FILE_TOO_LARGE" }`
- **415 IMPORT_UNSUPPORTED_FILE_TYPE:** `{ "success": false, "message": "Upload a CSV file.", "errorCode": "IMPORT_UNSUPPORTED_FILE_TYPE" }`
- **401 Unauthorized:** Missing or expired Bearer token.
- **429 Too Many Requests:** IP rate limit exceeded (>150 req / 15 min).

### Exceptions & Invariants

| Code | Invariant / Boundary | Source | Handling |
|---|---|---|---|
| **E1** | **429 Rate Limiter** | `apiLimiter` | Restricts upload floods (150 req / 15 min). |
| **E2** | **401 Unauthorized** | `verifyToken` | Missing/expired JWT triggers immediate rejection. |
| **E3** | **2 MB File Limit** | `multer LIMIT_FILE_SIZE` | Rejected at stream entry with 413, protecting RAM. |
| **E4** | **CSV MIME Enforcement** | `importUpload.js` | Validates file extensions and CSV content types. |
| **E5** | **Empty File Check** | `parseCsvOrThrow()` | Catches 0-byte or whitespace-only files with 400. |
| **E6** | **Delimiter Integrity** | `csvStreamParser.js` | Catches malformed quoting or unescaped newlines. |

## Stage the file

Reference IMPORT-02

`POST /api/imports/sessions`

Traced directly to `backend/Controllers/ImportControllers/createSession.js`, `backend/Services/ImportServices/importSessionService.js`, `backend/Services/ImportServices/importMappingService.js`, and `backend/Services/ImportServices/importSuggestionService.js`.

The second stage of the import wizard. Accepts the user's uploaded CSV file alongside their confirmed `columnMapping`. Parses and normalizes every row up to a 5,000-row ceiling, enriches rows with ML category suggestions and pre-commit duplicate candidate detection, and persists a staged `ImportSession` document with `status: "previewing"`.

### Route & Method

| Attribute | Specification |
|---|---|
| **Method** | `POST` |
| **Path** | `/api/imports/sessions` |
| **Mount** | `app.use("/api", apiLimiter, apiRouter)` in `backend/app.js` |
| **Route Declaration** | `router.post('/imports/sessions', verifyToken, handleImportUpload(importSessionUpload.single('file')), createImportSessionController)` in `backend/Routes/api.routes.js` |
| **Middleware Chain** | `requestIdMiddleware` → `requestMetricsMiddleware` → `helmet` → `cors` → `apiLimiter` → `verifyToken` → `handleImportUpload` → `createImportSessionController` |
| **Authentication** | Required — Bearer JWT in `Authorization` header (`req.userId`) |
| **Request Payload** | Multipart form-data with `file` (binary CSV) and `columnMapping` (JSON string) |
| **Row Ceiling** | Up to 5,000 data rows (`MAX_IMPORT_ROWS = 5000`) |
| **Initial Status** | `status: "previewing"` |

### Execution Sequence

#### Stage 1: Form Confirmation & Submission
1. In `ImportWizard.js` Step 2 (Mapping), the user reviews column mapping dropdowns.
2. User clicks "Review Transactions".
3. `useCreateImportSessionMutation` triggers `createImportSession(file, columnMapping)` from `frontend/src/api/importsApi.js`.
4. Appends `file` and `columnMapping` (stringified via `JSON.stringify(columnMapping)`) into `FormData`.
5. Axios sends `POST /api/imports/sessions` with Bearer JWT.

#### Stage 2: Security & Mapping Validation
6. Express executes `apiLimiter` and `verifyToken`.
7. `handleImportUpload` checks file size (<= 2 MB) and CSV file type.
8. Controller parses `columnMapping` JSON string:
   - Throws `IMPORT_INVALID_MAPPING` if JSON is malformed.
9. `assertRequiredMapping(columnMapping)`:
   - Verifies that target fields `date`, `amount`, and `merchant` are all mapped to non-empty strings.
   - Throws `IMPORT_INVALID_MAPPING` if any required target is missing.

#### Stage 3: Row Parsing & Normalization
10. `parseCsvOrThrow(fileBuffer)` parses data rows:
    - If `dataRows.length > 5,000` (MAX_IMPORT_ROWS): Throws `TOO_MANY_ROWS` → returns `400 Bad Request`.
11. Maps each row via `mapAndValidateRow({ headerRow, rawRow, columnMapping })`:
    - Normalizes amounts to numeric values (`formatMoneyField` rules).
    - Parses dates via `parseCsvDate()`.
    - Collects row-level validation errors (`MISSING_DATE`, `INVALID_AMOUNT`, etc.) without dropping the row.

#### Stage 4: Suggestion & Duplicate Enrichment
12. `safeEnrichRows({ userId, mappedRows })`:
    - **Duplicate Candidate Detection:** Uses `duplicateCandidateService` to find candidate expenses in `ExpenseModel` matching merchant and amount within a ±7 day window.
    - **Smart Category Suggestions:** Invokes ML service or merchant category history to predict `suggestedCategory`.
    - **Graceful Degradation:** If ML service throws or times out, safely falls back to `null` suggestions without aborting session creation.

#### Stage 5: Session Document Persistence
13. Constructs row subdocuments:
    ```javascript
    {
      rowIndex: index,
      raw: rawRow,
      mapped: mappedResults[index].mapped,
      validationErrors: mappedResults[index].validationErrors,
      duplicateCandidateExpenseId: suggestions[index]?.duplicateCandidateExpenseId || null,
      suggestedCategory: suggestions[index]?.suggestedCategory || null,
      decision: "pending",
      committedExpenseId: null
    }
    ```
14. Creates `ImportSession` document in MongoDB with `status: "previewing"`.
15. Controller returns `201 Created` with full session payload.
16. Wizard advances to Step 3 (Review), rendering the interactive review table with validation flags, category chips, and decision toggles.

### HTTP API Specification

#### Request
```http
POST /api/imports/sessions HTTP/1.1
Host: api.balenisa.com
Authorization: Bearer <jwt_token>
Content-Type: multipart/form-data; boundary=----WebKitFormBoundary7MA4YWxkTrZu0gW

------WebKitFormBoundary7MA4YWxkTrZu0gW
Content-Disposition: form-data; name="columnMapping"

{"date":"Date","amount":"Amount","merchant":"Payee","category":"Category"}
------WebKitFormBoundary7MA4YWxkTrZu0gW
Content-Disposition: form-data; name="file"; filename="october_transactions.csv"
Content-Type: text/csv

Date,Payee,Amount,Category
2026-10-01,Supermarket,1540.00,Groceries
2026-10-02,Electric Utility,2100.50,Bills
------WebKitFormBoundary7MA4YWxkTrZu0gW--
```

#### Response 201 Created
```json
{
  "success": true,
  "data": {
    "id": "672e85001b81324422bb9210",
    "originalFilename": "october_transactions.csv",
    "columnMapping": {
      "date": "Date",
      "amount": "Amount",
      "merchant": "Payee",
      "category": "Category"
    },
    "status": "previewing",
    "committedAt": null,
    "committedCount": 0,
    "skippedCount": 0,
    "createdAt": "2026-11-08T18:15:00.000Z",
    "rows": [
      {
        "rowIndex": 0,
        "raw": ["2026-10-01", "Supermarket", "1540.00", "Groceries"],
        "mapped": {
          "expenseName": "Supermarket",
          "expenseAmount": 1540.00,
          "expenseDate": "2026-10-01",
          "expenseCategory": "Groceries"
        },
        "validationErrors": [],
        "duplicateCandidateExpenseId": null,
        "suggestedCategory": "Groceries",
        "decision": "pending",
        "committedExpenseId": null
      },
      {
        "rowIndex": 1,
        "raw": ["2026-10-02", "Electric Utility", "2100.50", "Bills"],
        "mapped": {
          "expenseName": "Electric Utility",
          "expenseAmount": 2100.50,
          "expenseDate": "2026-10-02",
          "expenseCategory": "Bills"
        },
        "validationErrors": [],
        "duplicateCandidateExpenseId": "671e72001b81324422bb8901",
        "suggestedCategory": "Utilities",
        "decision": "pending",
        "committedExpenseId": null
      }
    ]
  }
}
```

#### Error Responses
- **400 IMPORT_INVALID_MAPPING:** `{ "success": false, "message": "columnMapping is missing required field(s): date, amount, merchant.", "errorCode": "IMPORT_INVALID_MAPPING" }`
- **400 TOO_MANY_ROWS:** `{ "success": false, "message": "Import file exceeds the maximum of 5000 rows.", "errorCode": "TOO_MANY_ROWS" }`
- **413 FILE_TOO_LARGE:** File exceeds 2 MB ceiling.
- **415 IMPORT_UNSUPPORTED_FILE_TYPE:** Non-CSV upload.
- **401 Unauthorized:** Missing or expired JWT.

### Exceptions & Invariants

| Code | Invariant / Boundary | Source | Handling |
|---|---|---|---|
| **E1** | **429 Rate Limiter** | `apiLimiter` | Standard authenticated rate limiting. |
| **E2** | **401 Unauthorized** | `verifyToken` | Missing token rejects before session creation. |
| **E3** | **Required Mapping Guard** | `assertRequiredMapping()` | Rejects missing `date`, `amount`, or `merchant` assignments with 400. |
| **E4** | **5,000-Row Ceiling** | `MAX_IMPORT_ROWS` | Rejects files with > 5,000 rows to prevent DB exhaustion. |
| **E5** | **ML Suggestion Fallback** | `safeEnrichRows()` | Catches ML exceptions and falls back to null categories cleanly. |
| **E6** | **Pre-Commit Duplicate Flags** | `duplicateCandidateService` | Binds existing expense IDs to warn users of duplicates before committing. |
