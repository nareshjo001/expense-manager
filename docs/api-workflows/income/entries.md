[Income](README.md) / [API guides](../README.md)

# Income entries

- [List income](#list-income)
- [Add income](#add-income)
- [Edit an entry](#edit-an-entry)
- [Delete an entry](#delete-an-entry)

## List income

Reference INCOME-01

`GET /income/get`

Returns cursor-paginated income records for the authenticated user, sorted newest first (`incomeDate: -1, _id: -1`). Backs the income modal (`IncomeModal`), which allows the user to inspect, edit, and delete individual income entries.

### Endpoint and method

| | |
|---|---|
| **Method** | `GET` |
| **Path** | `/income/get` |
| **Mount** | `app.use("/income", apiLimiter, incomeRouter)` — `backend/server.js` |
| **Middleware** | `apiLimiter` → `verifyToken` → `getIncome` |
| **Auth** | Required — Bearer JWT |
| **Query Parameters** | `period` (optional string: `current_month` \| `financial_year`), `limit` (optional integer, defaults to 50, bounded), `cursor` (optional base64 encoded cursor) |
| **Server cache** | None — no route in this module touches Redis directly |

### Request structure

```http
GET /income/get?period=current_month&limit=50&cursor=eyJ2YWx1ZSI6IjIwMjYtMDctMDE... HTTP/1.1
Authorization: Bearer <jwt>
```

All query parameters are optional. Omitting `limit` defaults to 50 items.

### Response structure

```jsonc
{
  "message": "Income records retrieved successfully",
  "success": true,
  "data": [
    {
      "_id": "66a0123456789abcdef01234",
      "userId": "66a000000000000000000001",
      "incomeSource": "Salary",
      "incomeAmount": 65000,
      "incomeAmountMinorUnit": 6500000,
      "incomeDate": "2026-07-01T00:00:00.000Z",
      "idempotencyKey": "<request-id>",
      "__v": 0
    }
  ],
  "hasMore": false,
  "nextCursor": null
}
```

Queries use `.lean()` on `IncomeModel.find()`. Amounts include derived integer minor unit fields (`incomeAmountMinorUnit`) via `withMinorFieldsAll()`. Cursor pagination checks `limit + 1` records to establish `hasMore` and construct `nextCursor`.

### Frontend consumption

`useInfiniteIncomeQuery(period, enabled)` is called from `IncomeModal` with `isOpen` as the enabled flag, ensuring data is only requested while the modal is open. The hook configures `PAGE_SIZE = 50`, `queryKey: queryKeys.income.list(period)`, and `getNextPageParam: (lastPage) => (lastPage?.success && lastPage.hasMore ? lastPage.nextCursor : undefined)`.

The component renders pages via `data?.pages.flatMap(p => p.data)` into individual income cards with edit and delete controls.

### Cache and state behaviour

| Layer | Behaviour |
|---|---|
| Redis | None |
| TanStack Query | Infinite query key `["income", "list", period]`, default options (staleTime 5 min, gcTime 30 min, retry 1) |
| Invalidation | Income mutations invalidate `queryKeys.income.all` (`["income"]`), dropping list and insight caches |
| Local state | `isEdit`, `editIncomeId`, and `updatedAmount` live in `IncomeModal` |

### Success, loading, empty and error paths

| State | Behaviour |
|---|---|
| Loading | `isLoading` renders modal loading indicator |
| Success | Renders paginated list of cards with edit/delete buttons |
| Empty | "No income records found." |
| Error | An error toast fires; the list falls back to `[]` |
| 400 Bad Request | Returned on invalid `period` or corrupt cursor (`PaginationValidationError`) |
| 401 Unauthorized | Intercepted globally by `handleApiError` → `forceReauth()` |

### Files involved

| Layer | File | Function/Export | Purpose |
|---|---|---|---|
| Page | `frontend/src/components/monthlyInsights/Income/IncomeInsights.js` | `IncomeInsights` | Hosts header and period selector |
| Trigger | `frontend/src/components/monthlyInsights/Income/Header.js` | `Header` | `setShowIncomeModal(true)` |
| Consumer | `frontend/src/components/IncomeHandling/IncomeModal.js` | `IncomeModal` | List, edit, and delete UI |
| Query hook | `frontend/src/hooks/queries/useInfiniteIncomeQuery.js` | `useInfiniteIncomeQuery` | Infinite query gated on modal `isOpen` |
| Cache key | `frontend/src/query/queryKeys.js` | `queryKeys.income.list` | `["income", "list", period]` |
| API client | `frontend/src/api/incomeApi.js` | `getIncome` | Axios wrapper with params and abort signal |
| Route | `backend/Routes/income.routes.js` | `router.get('/get', …)` | `verifyToken` → `getIncome` |
| Controller | `backend/Controllers/IncomeControllers/getIncome.js` | `getIncome` | Cursor pagination, date range filtering, minor units |
| Utilities | `backend/utils/pagination.js` | `resolveLimit`, `decodeCursor`, `paginateResults` | Cursor decoding and boundary pagination |
| Utilities | `backend/utils/moneyView.js` | `withMinorFieldsAll` | Derives `incomeAmountMinorUnit` |
| Model | `backend/config/Schemas.js` | `IncomeModel` | Indexed on `{userId, incomeDate}` and `{userId, idempotencyKey}` |

### Current implementation observations

1. **Cursor pagination guarantees bounded payload sizes.** Unlike unbounded list endpoints, `getIncome` resolves a bounded limit (default 50) and returns `hasMore` with `nextCursor`.
2. **Integer minor units.** Conforms with standard financial precision by appending `incomeAmountMinorUnit`.
3. **Empty vs error UX.** A network failure renders the same "No income records found." message after triggering an error toast.

## Add income

Reference INCOME-02

`POST /income/add`

Creates one income record for the authenticated user with idempotency protection and atomic report synchronization. This is the primary ingestion endpoint for user income.

### Endpoint and method

| | |
|---|---|
| **Method** | `POST` |
| **Path** | `/income/add` |
| **Mount** | `app.use("/income", apiLimiter, incomeRouter)` — `backend/server.js` |
| **Middleware** | `apiLimiter` → `verifyToken` → `addIncomeValidation` → `addIncome` |
| **Auth** | Required — Bearer JWT |
| **Idempotency** | Required client-generated `id` key (UUID); unique compound index `{ userId, idempotencyKey }` |
| **Synchronization** | Pre-write report reservation (`reserve`) + post-commit sync (`synchronizeAfterMutation`) |
| **Server cache** | Direct Redis cache absent on income records; reports synchronized |

### Request structure

```http
POST /income/add HTTP/1.1
Authorization: Bearer <jwt>
Content-Type: application/json

{
  "id": "<request-id>",
  "incomeSource": "Salary",
  "incomeAmount": 65000,
  "incomeDate": "2026-07-01T00:00:00.000Z"
}
```

- `id`: Client-supplied idempotency key (string <= 200 chars, required).
- `incomeSource`: Trimmed string (min 1 char, required).
- `incomeAmount`: Strictly positive number (required).
- `incomeDate`: Valid date string (required).

### Response structure

#### Standard 201 Created (First Submission)
```jsonc
{
  "message": "Income Created Successfully",
  "success": true,
  "data": {
    "_id": "66a0123456789abcdef01234",
    "userId": "66a000000000000000000001",
    "incomeSource": "Salary",
    "incomeAmount": 65000,
    "incomeDate": "2026-07-01T00:00:00.000Z",
    "idempotencyKey": "<request-id>",
    "__v": 0
  },
  "derivedData": {
    "status": "synchronized",
    "report": "synchronized",
    "budget": "skipped"
  },
  "replayed": false
}
```

#### Idempotent Replay 201 Created (Repeat Submission with identical payload)
```jsonc
{
  "message": "Income Created Successfully",
  "success": true,
  "data": { /* existing stored document */ },
  "derivedData": { /* synchronized */ },
  "replayed": true
}
```

#### Idempotent Conflict 409 Conflict (Re-used id with different payload)
```jsonc
{
  "success": false,
  "message": "A different income record was already submitted with this request identifier.",
  "errorCode": "IDEMPOTENCY_KEY_CONFLICT"
}
```

### Frontend consumption

`AddIncome.js` manages the form state. On submit, `handleSubmit` generates a unique `id`, packages the inputs, and invokes `useAddIncomeMutation()`. On resolution, form state is reset, the user is navigated back (`navigate('/')`), and a success toast displays the message.

### Cache and state behaviour

| Layer | Behaviour |
|---|---|
| TanStack Query | `onSuccess` invalidates `queryKeys.income.all` (`["income"]`) and `queryKeys.reports.all` (`["reports"]`) |
| Report Sync | Pre-write reservation ensures crash recovery if the write commits while the process restarts |
| Local state | Form inputs reset on mutation success |

### Success, loading, empty and error paths

| State | Behaviour |
|---|---|
| Loading | `addIncomeMutation.isPending` renders full-screen `<Spinner/>` |
| Success (201) | Fields cleared, navigate to `/`, success toast |
| Replay (201) | Transparent replay without duplicate write |
| Validation error (400) | Joi middleware or `normalizeIdempotencyKey` rejects bad payload; form preserves values |
| Conflict (409) | Key already exists with different payload; displays conflict notification |
| Server error (500) | Abandons reservation if write did not commit; generic error response |

### Files involved

| Layer | File | Function/Export | Purpose |
|---|---|---|---|
| Initiator | `frontend/src/components/expensesHandling/AddIncome.js` | `AddIncome`, `handleSubmit` | Form UI, client UUID generation |
| Mutation | `frontend/src/hooks/mutations/useAddIncomeMutation.js` | `useAddIncomeMutation` | Invalidates income and report queries |
| API client | `frontend/src/api/incomeApi.js` | `addIncome` | `POST /income/add` |
| Route | `backend/Routes/income.routes.js` | `router.post('/add', …)` | `verifyToken` → `addIncomeValidation` → `addIncome` |
| Validation | `backend/Middlewares/AuthValidation.js` | `addIncomeValidation` | Joi validation including required `id` |
| Controller | `backend/Controllers/IncomeControllers/addincome.js` | `addIncome` | Idempotency replay check, reservation, write, report sync |
| Sync Service | `backend/Services/syncRecoveryService.js` | `reserve`, `abandon`, `synchronizeAfterMutation` | Durable report reservations and sync |
| Model | `backend/config/Schemas.js` | `IncomeModel` | Unique compound index on `{ userId, idempotencyKey }` |

### Current implementation observations

1. **Durable Idempotency.** Duplicate network requests or retries with the same `id` replay safely with `replayed: true`. Conflicting requests with altered parameters are caught and rejected with `409 Conflict`.
2. **Crash-Gap Prevention.** Pre-write reservation with `reserve({ userId, reserveReport: true })` ensures report calculations do not fall out of sync even in the event of an unexpected process exit during or immediately after the write.

## Edit an entry

Reference INCOME-03

`PUT /income/edit`

Updates the **amount** of an existing income record owned by the authenticated user. Source and date remain unchanged.

### Endpoint and method

| | |
|---|---|
| **Method** | `PUT` |
| **Path** | `/income/edit` |
| **Mount** | `app.use("/income", apiLimiter, incomeRouter)` — `backend/server.js` |
| **Middleware** | `apiLimiter` → `verifyToken` → `editIncomeValidation` → `editIncome` |
| **Auth** | Required — Bearer JWT |
| **Editable field** | `newAmount` strictly positive number |
| **Ownership** | Scoped atomically by `{ _id: incomeId, userId: user._id }` |
| **Synchronization** | Pre-write report reservation (`reserve`) + post-commit sync (`synchronizeAfterMutation`) |
| **Server cache** | None — no route in this module touches Redis directly |

### Request structure

```http
PUT /income/edit HTTP/1.1
Authorization: Bearer <jwt>
Content-Type: application/json

{
  "incomeId": "66b100000000000000000001",
  "newAmount": 70000
}
```

- `incomeId`: String, validated by Joi and `mongoose.isValidObjectId`.
- `newAmount`: Positive number.

### Response structure

```jsonc
{
  "message": "Income updated successfully",
  "success": true,
  "data": {
    "_id": "66b100000000000000000001",
    "userId": "66a000000000000000000001",
    "incomeSource": "Salary",
    "incomeAmount": 70000,
    "incomeDate": "2026-07-01T00:00:00.000Z",
    "idempotencyKey": "<request-id>",
    "__v": 0
  },
  "derivedData": {
    "status": "synchronized",
    "report": "synchronized",
    "budget": "skipped"
  }
}
```

The updated document is returned in `data`, along with post-mutation report synchronization metadata in `derivedData`.

### Frontend consumption

`IncomeModal` renders the inline edit view. `handleEdit(income)` populates `updatedAmount` with the record's current amount. `handleSaveChanges()` triggers `useUpdateIncomeMutation` with `{ incomeId, newAmount }`. On success, the edit state is closed, a success toast displays, and the modal query is refetched.

### Cache and state behaviour

| Layer | Behaviour |
|---|---|
| TanStack Query | `onSuccess` invalidates `queryKeys.income.all` and `queryKeys.reports.all` |
| Update strategy | Invalidation and refetch |
| Local state | `isEdit`, `editIncomeId`, and `updatedAmount` reset on success |

### Success, loading, empty and error paths

| State | Behaviour |
|---|---|
| Loading | Shows button spinner and disables interaction |
| Success (200) | Closes edit view, toasts success, triggers query refetch |
| Validation error (400) | Missing fields or non-positive amount rejected by Joi; invalid ObjectId rejected by controller |
| Not found (404) | Document does not exist or belongs to another user; safely abandons report reservation |
| Server error (500) | Unhandled error; reservation safely abandoned if write did not commit |

### Files involved

| Layer | File | Function/Export | Purpose |
|---|---|---|---|
| Consumer | `frontend/src/components/IncomeHandling/IncomeModal.js` | `handleEdit`, `handleSaveChanges` | Inline modal edit interface |
| Mutation | `frontend/src/hooks/mutations/useUpdateIncomeMutation.js` | `useUpdateIncomeMutation` | Invalidates income and report queries |
| API client | `frontend/src/api/incomeApi.js` | `updateIncome` | `PUT /income/edit` |
| Route | `backend/Routes/income.routes.js` | `router.put('/edit', …)` | `verifyToken` → `editIncomeValidation` → `editIncome` |
| Validation | `backend/Middlewares/AuthValidation.js` | `editIncomeValidation` | Joi: `incomeId`, `newAmount > 0` |
| Controller | `backend/Controllers/IncomeControllers/editIncome.js` | `editIncome` | ObjectId guard, reservation, atomic findOneAndUpdate, report sync |
| Sync Service | `backend/Services/syncRecoveryService.js` | `reserve`, `abandon`, `synchronizeAfterMutation` | Report consistency lifecycle |
| Model | `backend/config/Schemas.js` | `IncomeModel` | Mongoose schema |

### Current implementation observations

1. **Scoped Atomic Write.** Update enforces ownership directly via `{ _id: incomeId, userId: user._id }`, eliminating any race between checking and editing.
2. **Synchronization Integrity.** Takes pre-write report reservation and triggers `synchronizeAfterMutation`, ensuring reports stay consistent across balance changes.

## Delete an entry

Reference INCOME-04

`DELETE /income/delete`

Permanently removes one income record belonging to the authenticated user with pre-write reservation protection and report recalculation synchronization.

### Endpoint and method

| | |
|---|---|
| **Method** | `DELETE` |
| **Path** | `/income/delete` |
| **Mount** | `app.use("/income", apiLimiter, incomeRouter)` — `backend/server.js` |
| **Middleware** | `apiLimiter` → `verifyToken` → `deleteIncome` (no Joi middleware) |
| **Auth** | Required — Bearer JWT |
| **Ownership** | Scoped atomically by `{ _id: deleteIncomeId, userId: user._id }` |
| **Synchronization** | Pre-write report reservation (`reserve`) + post-commit sync (`synchronizeAfterMutation`) |
| **Server cache** | None — no route in this module touches Redis directly |

### Request structure

```http
DELETE /income/delete HTTP/1.1
Authorization: Bearer <jwt>
Content-Type: application/json

{
  "deleteIncomeId": "66b100000000000000000001"
}
```

The payload is passed in axios's `data` configuration object.

### Response structure

```jsonc
{
  "message": "Income deleted successfully",
  "success": true,
  "derivedData": {
    "status": "synchronized",
    "report": "synchronized",
    "budget": "skipped"
  }
}
```

Returns post-mutation synchronization status in `derivedData`.

### Frontend consumption

`IncomeModal` renders a trash icon for each record. Clicking the button immediately invokes `handleDelete(income._id)`, triggering `useDeleteIncomeMutation`. There is no confirmation dialog.

### Cache and state behaviour

| Layer | Behaviour |
|---|---|
| TanStack Query | `onSuccess` invalidates `queryKeys.income.all` and `queryKeys.reports.all` |
| Update strategy | Invalidation and refetch |
| Local state | None touched |

### Success, loading, empty and error paths

| State | Behaviour |
|---|---|
| Loading | Disables button and indicates pending status |
| Success (200) | Displays toast notification; row is removed after refetch resolves |
| Invalid id (400) | Malformed ObjectId returns `400 Invalid income ID` |
| Not found (404) | Document missing or foreign; safely abandons report reservation |
| Server error (500) | Unhandled failure; reservation abandoned if write not committed |

### Files involved

| Layer | File | Function/Export | Purpose |
|---|---|---|---|
| Consumer | `frontend/src/components/IncomeHandling/IncomeModal.js` | `handleDelete` | Trash trigger |
| Mutation | `frontend/src/hooks/mutations/useDeleteIncomeMutation.js` | `useDeleteIncomeMutation` | Invalidates income and report queries |
| API client | `frontend/src/api/incomeApi.js` | `deleteIncome` | `DELETE /income/delete` with payload |
| Route | `backend/Routes/income.routes.js` | `router.delete('/delete', …)` | `verifyToken` → `deleteIncome` |
| Controller | `backend/Controllers/IncomeControllers/deleteIncome.js` | `deleteIncome` | User check, ObjectId check, reservation, delete, report sync |
| Sync Service | `backend/Services/syncRecoveryService.js` | `reserve`, `abandon`, `synchronizeAfterMutation` | Report consistency lifecycle |
| Model | `backend/config/Schemas.js` | `IncomeModel` | Mongoose schema |

### Current implementation observations

1. **Destructive Immediate Delete.** No confirmation modal or undo buffer is implemented; deletion dispatches immediately upon click.
2. **Crash-Safe Sync.** Pre-write reservation ensures background report recalculation runs cleanly or recovers if interrupted.
