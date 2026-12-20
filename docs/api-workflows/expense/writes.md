[Expenses and recurring payments](README.md) / [API guides](../README.md)

# Create, update and delete expenses

- [Create an expense](#create-an-expense)
- [Update an expense](#update-an-expense)
- [Delete an expense](#delete-an-expense)

## Create an expense

Reference API-05

The create endpoint serves manual entry, [ML-assisted entry](forms.md#suggest-a-category) and [bill scanning](../bills/scan.md#save-a-scanned-expense). [Imports](../imports/commit.md) and [automatic recurring expenses](recurring.md) have their own write paths.

### Endpoint and HTTP method

| | |
|---|---|
| Method and path | `POST /expense/add-expense` |
| Mount | `app.use("/expense", apiLimiter, expenseRouter)` |
| Route | `router.post('/add-expense', verifyToken, expenseValidation, addExpense)` |
| Middleware order | `apiLimiter` → `verifyToken` → `expenseValidation` → `addExpense` |
| Success status | `201 Created` |

### Request structure

```jsonc
POST /expense/add-expense
Authorization: Bearer <jwt>
Content-Type: application/json

{
  "id":                  "1753900000000",   // client-minted, Date.now().toString()
  "expenseName":         "Coffee",
  "expenseCategory":     "Food",
  "expenseAmount":       120,
  "expenseDate":         "2026-07-30",
  "expenseDescription":  "",                 // optional
  "mlPredictedCategory": "Food",             // optional ML telemetry
  "mlConfidence":        87,
  "wasMlCorrected":      false
}
```

| Field | Required | Where it comes from | Notes |
|---|---|---|---|
| `id` | yes | Client — `Date.now().toString()` | Unique per user via `{ userId, id }` |
| `expenseName` | yes | Typed, bill-prefilled or edit-loaded | No length cap server-side |
| `expenseCategory` | yes | Typed or ML-predicted | Validated & normalized by `normalizeCategory` (400 `INVALID_CATEGORY`) |
| `expenseAmount` | yes | `+expenseAmount` from a number input | Must be a positive, safe number |
| `expenseDate` | yes | Native date input, `YYYY-MM-DD` | Coerced by Joi to a `Date` |
| `expenseDescription` | no | Typed | Empty triggers the ML description call |
| `mlPredictedCategory`, `mlConfidence`, `wasMlCorrected` | no | Prediction state | Normalized & validated (`INVALID_WAS_ML_CORRECTED`) |
| `mlAbstained` | no | Prediction UI state | Normalized boolean (`INVALID_ML_ABSTAINED`) |

**Server-generated:** `userId` (from `req.userId`), `_id`, `isRecurring` (default `false`),
and `expenseDescription` when the ML fallback supplies it. A client-supplied `userId` in
the body is accepted by Joi's `unknown(true)` but **ignored** — the controller always
writes `userId: user._id`.

### Validation and Idempotency behaviour

Validation runs in two stages:
1. `expenseValidation` (Joi) validates required fields and basic shapes.
2. Controller-level normalization:
   - `normalizeCategory`: rejects invalid or empty categories (400 `INVALID_CATEGORY`).
   - `normalizeOptionalBoolean`: validates `wasMlCorrected` (400 `INVALID_WAS_ML_CORRECTED`) and `mlAbstained` (400 `INVALID_ML_ABSTAINED`).
3. **Phase C Idempotency Check:**
   - Before attempting an insert, looks up `ExpenseModel.findOne({ userId, id })`.
   - If found and `isSameExpensePayload` matches: returns `201 Created` with `{ replayed: true, data: annotatedExpense, derivedData }`.
   - If found with different payload: returns `409 Conflict` (`IDEMPOTENCY_KEY_CONFLICT`).

```js
const schema = Joi.object({
    id: Joi.string().required(),
    expenseName: Joi.string().required(),
    expenseCategory: Joi.string().required(),
    expenseAmount: Joi.number().positive().required(),
    expenseDate: Joi.date().required(),
    expenseDescription: Joi.string().allow('').optional(),
}).unknown(true);
```

Verified by running the schema against the cases below:

| Input | Result |
|---|---|
| `expenseAmount: 0` | **400** — must be a positive number |
| `expenseAmount: -5` | **400** |
| `expenseAmount: "abc"` / `NaN` | **400** — must be a number |
| `expenseAmount: Infinity` | **400** — cannot be infinity |
| `expenseAmount: 1e21` | **400** — must be a safe number |
| `expenseAmount: "12.5"` | **accepted**, coerced to `12.5` |
| `expenseName: ""` | **400** — not allowed to be empty |
| `expenseName: "   "` | **accepted** — whitespace-only names pass |
| `expenseName` / `expenseDescription` of 5 000 chars | **accepted** — no server cap |
| `expenseDate: "garbage"` | **400** |
| `expenseDate: "2026-02-31"` | **accepted**, silently rolled to `2026-03-03` |
| `expenseDate: "2099-01-01"` | **accepted** — future dates are allowed |
| `expenseCategory: { "$ne": null }` | **400** — must be a string |
| unknown fields (`userId`, `isRecurring`, …) | **accepted and ignored** |

`abortEarly: true`, so only the first failure is reported.

### Authentication and ownership

`verifyToken` requires `Authorization: Bearer <jwt>`, verifies it, checks the payload
carries `_id`, and sets `req.userId`. The controller then re-reads the user with
`UserModel.findById(req.userId)` and answers **401** if the record has gone.

Ownership is never negotiable: `userId: user._id` is written from the token. There is no
code path by which a caller can create an expense for another account.

`apiLimiter` is mounted **before** the router, so `req.userId` is still `undefined` when
its `keyGenerator` runs and it falls back to `ipKeyGenerator(req.ip)` — the limit is
**per IP**, not per user, despite the comment in `server.js`.

### Database mutation & sync recovery

1. **Pre-write Reservation:** Calls `reserve({ userId: user._id, budgetDates: [expenseDate], reserveReport: true })`.
2. **Document Insert:** `new ExpenseModel({...}).save()`.
   - If MongoDB returns `E11000` (concurrent race), calls `abandon()` and re-reads: if matching payload, replays 201; if conflicting, returns 409.
3. **ML Feedback:** `new MlFeedbackModel({...}).save()` with server-derived outcome (`deriveMlOutcome`: `accepted`, `corrected`, `abstained`, `viewed`).
4. **Cache Cleared:** `await clearUserExpenseCache(user._id)` purges 4 key families.
5. **Fenced Synchronization:** `await synchronizeAfterMutation(...)` reconciles budget month and refreshes report.

### Response structure

```jsonc
// 201 Created
{
  "message": "Expense Created Successfully",
  "success": true,
  "data": { ... },             // created or replayed document
  "derivedData": { ... },      // budget & report sync outcome
  "replayed": false            // true if satisfied via idempotency replay
}
```

| Status | Body | Raised by |
|---|---|---|
| `201` | message + success + data + derivedData + replayed | creation success or replay |
| `400` | Joi message / INVALID_CATEGORY / INVALID_WAS_ML_CORRECTED | `expenseValidation` or controllers |
| `401` | `Authorization token missing` / `Invalid or expired token` / `User does not exist` | `verifyToken`, controller |
| `409` | IDEMPOTENCY_KEY_CONFLICT | `addExpense` idempotency check |
| `429` | `Too many requests…` | `apiLimiter` |
| `500` | `Internal Server Error` | unhandled exceptions |

### Frontend consumption

| Layer | File | Function/Export | Purpose |
|---|---|---|---|
| UI | `components/expensesHandling/AddExpense.js` | `AddExpense` | The form; create and edit modes share it |
| UI | `components/expensesHandling/Add.js` | `Add` | Toggles between Add Expense and Add Income |
| Helper | `AddExpense.js` | `sanitizeText`, `normalizeCategory` | Trim, collapse whitespace, title-case |
| Hook | `hooks/mutations/useAddExpenseMutation.js` | `useAddExpenseMutation` | Mutation + invalidation |
| API | `api/expenseApi.js` | `addExpense(payload)` | `api.post("/expense/add-expense", payload)` |
| Client | `api/axios.js` | `api` | Bearer token in, 401/429/409 handled out |
| Keys | `query/queryKeys.js` | `queryKeys` | Prefixes used for invalidation |

### TanStack Query mutation lifecycle

```js
export const useAddExpenseMutation = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: addExpense,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.expenses.all });
      queryClient.invalidateQueries({ queryKey: queryKeys.budgets.all });
      queryClient.invalidateQueries({ queryKey: queryKeys.reports.all });
      queryClient.invalidateQueries({ queryKey: queryKeys.charts.all });
    },
  });
};
```

| Callback | Where | What it does |
|---|---|---|
| `onMutate` | — | **Not implemented.** No optimistic insert |
| `onSuccess` (hook) | `useAddExpenseMutation` | The four invalidations above |
| `onSuccess` (per call) | `AddExpense.handleSubmit` | Clears the form and ML telemetry, exits edit mode, `navigate('/')`, success toast |
| `onError` (per call) | `AddExpense.handleSubmit` | Skips 401/429/409 (already handled by the interceptor), otherwise an error toast |
| `onSettled` (per call) | `AddExpense.handleSubmit` | Clears the spinner |

No `mutationKey` is set. `retry` comes from the client default for mutations, **`0`**.

<a name="create-an-expense-10-redis-and-frontend-cache-invalidation"></a>

### Redis and frontend cache invalidation

**Server (Redis).** `clearUserExpenseCache(user._id)` reads the per-user key set
`cachekeys:<userId>` and deletes every key in it. Four key families register themselves
there, and all four carry the userId in segment `[1]`, so all four are cleared:

| Key | Written by | Cleared |
|---|---|---|
| `lastWeek:<userId>` | [API-01](search.md#last-week) | yes |
| `category:<userId>:<period>` | [API-02](search.md#current-month-by-category) (its else branch is [BRANCH-01](search.md#current-year-by-category)) | yes |
| `pie:<userId>:<year>:<type>` | [CHARTS-08](../charts/README.md#select-a-chart) | yes |
| `pieComparison:<userId>:<month>` | [CHARTS-09](../charts/README.md#select-a-chart) | yes |

`report:<userId>` is not in that set; `refreshReport` invalidates and repopulates it
directly.

**Client (TanStack Query).** Four prefix invalidations. Because the keys are hierarchical,
`["expenses"]` also covers `expenses.lists()`, every `expenses.list(filters)` variant and
`expenses.detail(id)`.

Not invalidated: `queryKeys.income.*`. Correct — no income query reads expense data.

### Loading, success and error states

| State | Signal |
|---|---|
| Submitting | `setIsSpinnerLoading(true)` renders a `position: fixed`, `z-index: 9999` overlay |
| Duplicate click | Blocked by that overlay, not by a `disabled` attribute on the button |
| Success | Toast, fields cleared, ML telemetry cleared, `navigate('/')` |
| Failure | Toast (except 401/429/409); **the form keeps every value** so the user can retry |
| 401 anywhere | Interceptor calls `forceReauth()` — clears storage and the query cache |

### Retry and duplicate-submission behaviour

- **Automatic retry:** none. `mutations: { retry: 0 }`.
- **Duplicate submission:** the full-screen spinner covers the submit button for the
  request's lifetime.
- **If a duplicate did land:** the payload carries the same `id`, and
  `{ userId: 1, id: 1 }` is a unique index, so the second insert raises `E11000` and the
  generic catch reports it as **500** rather than a conflict.
- **Idempotency:** the endpoint is not idempotent by design, only by that index.

### Downstream effects

| Consumer | Effect |
|---|---|
| Expense list (API-01/02/03/04) | Redis cleared, queries invalidated — next read is fresh |
| Budget | `spent` recalculated for the expense's month, `["budgets"]` invalidated |
| Reports | `report:<userId>` invalidated **and** regenerated inside the request |
| Charts | Pie caches cleared; the other seven chart routes have no cache to clear |
| Analytics / insights | Refetched with the invalidated report and chart queries |
| Income | Untouched |

### Files involved

| Layer | File | Function/Export | Purpose |
|---|---|---|---|
| Route | `backend/Routes/expense.routes.js` | — | Declares the route and its middleware |
| Middleware | `backend/utils/rateLimiter.js` | `apiLimiter` | 150 req / 15 min, IP-keyed in practice |
| Middleware | `backend/Middlewares/Auth.js` | `verifyToken` | JWT check, sets `req.userId` |
| Middleware | `backend/Middlewares/AuthValidation.js` | `expenseValidation` | Joi body schema |
| Controller | `backend/Controllers/ExpenseControllers/addexpense.js` | `addExpense` | The whole write |
| Helper | same file | `normalizeForComparison`, `deriveMlCorrection` | Server-side correction verdict |
| Model | `backend/config/Schemas.js` | `ExpenseModel`, `MlFeedbackModel`, `UserModel` | Schemas and indexes |
| Service | `backend/Services/BudgetServices/budget.service.js` | `recalculateBudget` | Month total → budget doc |
| Service | `backend/Services/HelperServices/datecal.service.js` | `getMonthRange` | Local-time month bounds |
| Service | `backend/Services/reportService.js` | `refreshReport` | Invalidate + regenerate + cache |
| Cache | `backend/utils/expenseCache.js` | `clearUserExpenseCache` | Per-user key-set flush |
| Cache | `backend/cache/reportCache.js` | `invalidate`, `set` | `report:<userId>`, TTL 3 600 s |
| External | ML service | `POST /generate-description` | Optional description fallback |

<a name="create-an-expense-15-current-implementation-observations"></a>

### Current implementation observations

**Correctness**

1. **Zero is allowed by the form and rejected by the server.** The amount input carries
   `min={0}`, but Joi requires a *positive* number, so a `0` submission fails as a 400
   the user did not anticipate.
2. **Whitespace-only names reach the database from a direct caller.** The form sanitises
   first, so the UI cannot produce one — but `expenseName: "   "` passes Joi unchanged.
3. **Impossible dates roll silently.** `2026-02-31` is accepted and stored as
   `2026-03-03`. Verified by running the schema.
4. **`normalizeCategory` capitalises after an apostrophe.** `don't care` is saved as
   `Don'T Care`, because the `\b\w` word-boundary regex treats `'` as a boundary.
   Verified by running the helper.
5. **Month attribution shifts west of UTC.** `<input type="date">` yields `YYYY-MM-DD`,
   which becomes UTC midnight, while `getMonthRange` reads `getFullYear()`/`getMonth()` in
   **server local time**. Verified by execution: with `TZ=America/New_York`, an expense
   dated `2026-07-01` recalculates the **`Jun 2026`** budget, and one dated `2026-08-01`
   recalculates `Jul 2026`. Every first-of-month expense lands in the previous month.
6. **The budget month key follows the server locale.** `toLocaleString('default', …)`
   produces `Jul 2026` on an English host but `Juli 2026` on a German one — the same
   locale coupling already recorded for
   [CHARTS-09](../charts/README.md#select-a-chart).
7. **No length limits server-side.** The UI caps category at 20 and description at 25
   characters; the API accepts thousands.
8. **Future dates are accepted** with no warning.

**Security / operational**

9. **Client ML telemetry is stored verbatim.** `mlPredictedCategory`, `mlConfidence` and
   `wasMlCorrected` are written to the expense straight from the body — a caller can post
   `mlConfidence: 99999`. Verified against the schema. Note the mitigation: the *feedback
   row's* `corrected`/`status` are re-derived server-side by `deriveMlCorrection`, so the
   training signal itself is not client-controlled.
10. **The rate limiter is IP-keyed, not user-keyed.** `apiLimiter` runs before
    `verifyToken`, so its `req.userId ||` branch can never be taken.
11. **Mass assignment is bounded.** The controller destructures nine named fields, so no
    other body key can reach the document, and `userId` is overwritten from the token.
12. **No stack traces leak.** Every failure answers a fixed `Internal Server Error`.

**Reliability**

13. **One 500 covers everything.** A duplicate `id`, a Mongoose cast failure, a Redis
    outage and a report-generation error are indistinguishable to the client.
14. **A silent description fallback.** When `generate-description` times out the comment
    says it falls back to `"Others"`, but the code assigns `""`. The user is never told
    the description was dropped.
15. **The feedback row is written before the expense.** A failed insert therefore leaves an
    orphan `mlFeedback` document that no cleanup removes.
16. **`navigate('/')` fires before the refetch resolves**, so the list can render its
    previous contents for one frame.

**Maintainability**

17. **The comment in `server.js` contradicts the code** — it states `apiLimiter` is keyed
    on `req.userId`.
18. **The client's `wasMlCorrected` is now vestigial** for the feedback verdict but is
    still persisted on the expense, so two sources of the same fact exist.

**Related:** [FLOW-01 — ML-assisted expense entry](forms.md#suggest-a-category) ·
[BILLS-FLOW-01 — scan to saved expense](../bills/scan.md#save-a-scanned-expense) ·
[API-06 — update](#update-an-expense)

## Update an expense

Reference API-06

Edits an existing expense in place. It is a **partial** update over a five-field
allow-list, reached only from the edit mode of the same form that creates expenses. The
hydration read that fills that form is documented separately in
[FLOW-02](forms.md#edit-a-saved-entry).

### Endpoint and HTTP method

| | |
|---|---|
| Method and path | `PUT /expense/update-expense?editID=<ObjectId>` |
| Mount | `app.use("/expense", apiLimiter, expenseRouter)` |
| Route | `router.put('/update-expense', verifyToken, editexpense)` |
| Middleware order | `apiLimiter` → `verifyToken` → `editexpense` |
| Success status | `200 OK` |

Note what is **absent** from that chain: there is no validation middleware.

<a name="update-an-expense-3-request-structure"></a>

### Request structure

```jsonc
PUT /expense/update-expense?editID=66f1a2b3c4d5e6f7a8b9c0d1
Authorization: Bearer <jwt>
Content-Type: application/json

{
  "expenseName":        "Coffee",
  "expenseCategory":    "Food",
  "expenseAmount":      140,
  "expenseDate":        "2026-07-30",
  "expenseDescription": "Morning flat white"
}
```

The target id travels in the **query string**, not the body or the path. The client sends
the whole form, never a diff — but the server treats the body as partial regardless.

| Field | Modifiable | Notes |
|---|---|---|
| `expenseName` | yes | |
| `expenseCategory` | yes | |
| `expenseAmount` | yes | Triggers a budget recalculation |
| `expenseDate` | yes | Triggers one or two budget recalculations |
| `expenseDescription` | yes | |
| `id`, `userId`, `isRecurring`, `mlPredictedCategory`, `mlConfidence`, `wasMlCorrected`, `_id` | **no** | Outside the allow-list; silently dropped |

```js
const EDITABLE_FIELDS = [
    'expenseName', 'expenseCategory', 'expenseAmount',
    'expenseDate', 'expenseDescription'
];
const updates = {};
for (const field of EDITABLE_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(req.body, field)) {
        updates[field] = req.body[field];
    }
}
```

**Absent fields are preserved, not cleared** — only keys actually present in the body enter
`$set`. The allow-list is also what makes the route immune to prototype pollution: it
iterates a fixed array of names, so `__proto__` and `constructor` can never be reached.

<a name="update-an-expense-4-validation-behaviour"></a>

### Validation behaviour

Updates enforce strict controller-level validation and normalization on supplied fields:

- **ObjectId Guard:** `mongoose.Types.ObjectId.isValid(expenseId)` returns 400 `Invalid expense ID` if malformed.
- **Amount Integrity:** `normalizeExpenseAmount(updates.expenseAmount)` rejects non-numeric, non-finite, zero or negative amounts with 400 `INVALID_AMOUNT`.
- **Category Normalization:** `normalizeCategory(updates.expenseCategory)` canonicalizes category and rejects empty/invalid categories with 400 `INVALID_CATEGORY`.
- **Whitelisted Fields:** Only `expenseName`, `expenseCategory`, `expenseAmount`, `expenseDate`, `expenseDescription` can be updated. Fields like `_id`, `userId`, `isRecurring`, or ML telemetry are ignored.

| Input | Result |
|---|---|
| `expenseAmount: 0` | **400** `INVALID_AMOUNT` |
| `expenseAmount: -500` | **400** `INVALID_AMOUNT` |
| `expenseAmount: "abc"` / `NaN` | **400** `INVALID_AMOUNT` |
| `expenseAmount: "750"` | normalized to `750` |
| `expenseCategory: ""` | **400** `INVALID_CATEGORY` |
| `editID: "malformed"` | **400** `Invalid expense ID` |

### Authentication and ownership

`verifyToken` sets `req.userId`; the controller re-reads the user and answers 401 if it has
gone. Ownership is enforced twice, both times inside the query filter:

```js
const originalExpense = await ExpenseModel.findOne({ _id: expenseId, userId: req.userId });
// ...
const updatedExpense  = await ExpenseModel.findOneAndUpdate(
    { _id: expenseId, userId: req.userId }, { $set: updates }, { new: true }
);
```

A well-formed id belonging to another account simply matches nothing and answers **404** —
there is no cross-account write path. A malformed id is rejected earlier:

```js
if (!mongoose.Types.ObjectId.isValid(expenseId)) {
    return res.status(400).json({ message: 'Invalid expense ID', success: false });
}
```

`apiLimiter` is IP-keyed here for the same reason as every other route — it runs before
`verifyToken`.

### Database mutation & sync recovery

1. `findOne({ _id: expenseId, userId: req.userId })` checks existence & ownership.
2. `reserve({ userId: user._id, reserveUserWide: true, reserveReport: true })` takes pre-write recovery reservations.
3. `findOneAndUpdate({ _id: expenseId, userId: req.userId }, { $set: updates }, { new: false })` applies partial updates.
4. `clearUserExpenseCache(user._id)` purges Redis cache keys across all 4 key families.
5. `synchronizeAfterMutation` syncs affected budget month(s) and refreshes the report.
6. `annotateRecurringState` ensures authoritative `isRecurring` flag on the response payload.

### Response structure

```jsonc
// 200 OK
{
  "message": "Expense updated successfully!",
  "data": { ... },             // updated expense with annotated recurring status
  "success": true,
  "derivedData": { ... },      // budget & report sync outcome
  "replayed": false
}
```

| Status | Body | Raised by |
|---|---|---|
| `200` | message + data + derivedData + success | update success |
| `400` | `Invalid expense ID` | ObjectId guard |
| `400` | `INVALID_AMOUNT` / `INVALID_CATEGORY` | amount & category validation |
| `401` | token errors, `User does not exist` | `verifyToken`, controller |
| `404` | `Expense not found` | scoped lookup returning null |
| `429` | `Too many requests…` | `apiLimiter` |
| `500` | `Internal Server Error` | unhandled exceptions |

### Frontend consumption

| Layer | File | Function/Export | Purpose |
|---|---|---|---|
| UI | `components/expensesHandling/AddExpense.js` | `AddExpense` | Same form, edit mode |
| UI | `components/expensesHandling/ExpenseItem.js` | `handleEdit` | Sets the id, then navigates to `/add` |
| Shell | `components/landingPage/LandingPage.js` | `isEdit` state | Holds the target id; cleared on route change |
| Hook | `hooks/mutations/useUpdateExpenseMutation.js` | `useUpdateExpenseMutation` | Mutation + invalidation |
| API | `api/expenseApi.js` | `updateExpense(editID, payload)` | `api.put(..., payload, { params: { editID } })` |
| Client | `api/axios.js` | `api` | Token in, 401/429/409 out |

### TanStack Query mutation lifecycle

```js
mutationFn: ({ editID, payload }) => updateExpense(editID, payload),
onSuccess: () => {           // four prefix invalidations, identical to create and delete
  queryClient.invalidateQueries({ queryKey: queryKeys.expenses.all });
  queryClient.invalidateQueries({ queryKey: queryKeys.budgets.all });
  queryClient.invalidateQueries({ queryKey: queryKeys.reports.all });
  queryClient.invalidateQueries({ queryKey: queryKeys.charts.all });
}
```

| Callback | Where | What it does |
|---|---|---|
| `onMutate` | — | **Not implemented.** Pessimistic update |
| `onSuccess` (hook) | `useUpdateExpenseMutation` | The four invalidations |
| `onSuccess` (per call) | `AddExpense.handleSubmit` | Clears the form, exits edit mode, navigates, toasts |
| `onError` / `onSettled` | `AddExpense.handleSubmit` | Shared with the create path |

No `mutationKey`. `retry` is the client default for mutations, **`0`**.

The updated document in the response is **discarded** — nothing calls `setQueryData`, so
the client pays for a refetch it already had the answer to.

<a name="update-an-expense-10-redis-and-frontend-cache-invalidation"></a>

### Redis and frontend cache invalidation

Identical to [API-05](#create-an-expense-10-redis-and-frontend-cache-invalidation):
`clearUserExpenseCache` flushes `lastWeek:`, `category:`, `pie:` and `pieComparison:` via
the `cachekeys:<userId>` set; `refreshReport` handles `report:<userId>`; the client
invalidates four query prefixes, which includes the `expenses.detail(id)` entry that
hydrated the form.

### Loading, success and error states

| State | Signal |
|---|---|
| Hydrating | Full-screen spinner while the edit data loads — see [FLOW-02](forms.md#edit-a-saved-entry) |
| Submitting | Same `z-index: 9999` overlay as create |
| Success | Toast, form cleared, edit mode exited, `navigate('/')` |
| Failure | Toast; **edits are preserved** so the user can correct and resubmit |
| 404 | Reaches the generic error toast — no dedicated "this expense is gone" message |

<a name="update-an-expense-12-retry-and-duplicate-submission-behaviour"></a>

### Retry and duplicate-submission behaviour

- **Automatic retry:** none (`retry: 0`).
- **Duplicate submission:** blocked by the spinner overlay.
- **Idempotent:** yes. Re-sending the same payload produces the same document, so a manual
  retry is safe. The only side effect of a duplicate is a second budget recalculation and
  report regeneration.

### Downstream effects

| Consumer | Effect |
|---|---|
| Expense list / search / category views | Redis cleared, `["expenses"]` invalidated |
| Edit-detail cache | `expenses.detail(id)` is nested under `["expenses"]`, so it is invalidated too |
| Budget | Recalculated for the old month, and the new one if the date moved |
| Reports | Invalidated and regenerated in-request |
| Charts | Pie caches cleared; `["charts"]` invalidated |
| Recurring schedule | **Not updated.** A `RecurringExpense` row keeps the name, category and amount captured when it was created |
| Income | Untouched |

### Files involved

| Layer | File | Function/Export | Purpose |
|---|---|---|---|
| Route | `backend/Routes/expense.routes.js` | — | Declares the route; no validation middleware |
| Middleware | `backend/utils/rateLimiter.js` | `apiLimiter` | 150 req / 15 min, IP-keyed in practice |
| Middleware | `backend/Middlewares/Auth.js` | `verifyToken` | JWT check, sets `req.userId` |
| Controller | `backend/Controllers/ExpenseControllers/editExpense.js` | `editexpense` | Guard, whitelist, update, propagate |
| Model | `backend/config/Schemas.js` | `ExpenseModel`, `UserModel` | Schemas and indexes |
| Service | `backend/Services/BudgetServices/budget.service.js` | `recalculateBudget` | Month total → budget doc |
| Service | `backend/Services/reportService.js` | `refreshReport` | Invalidate + regenerate + cache |
| Cache | `backend/utils/expenseCache.js` | `clearUserExpenseCache` | Per-user key-set flush |

### Current implementation observations

**Correctness**

1. **No validation at all.** Verified against the real schema: an empty name, a
   whitespace-only name, a zero, a negative and a `null` amount are each accepted and
   written. `runValidators` is not set, so the schema's `required` rules do not run on an
   update.
2. **Create and update disagree.** Joi rejects a non-positive amount on create; nothing
   rejects it on update. The same expense can therefore be created legally and then edited
   into an illegal state.
3. **Cast failures surface as 500, not 400.** `expenseAmount: "abc"`, an unparseable date
   and an operator object all raise `CastError`, which the generic catch converts into
   `Internal Server Error`.
4. **Impossible dates roll silently**, exactly as on create — `2026-02-31` becomes
   `2026-03-03`.
5. **The same timezone shift applies.** Recalculation resolves the month with
   `getMonthRange`, in server local time, against a UTC-midnight date — see
   [API-05](#create-an-expense-15-current-implementation-observations).
6. **A conditional recalculation that is never conditional in practice.** The form always
   sends all five fields, so the amount/date check only helps a partial API caller.

**Security / operational**

7. **Ownership is enforced in the filter itself**, twice, so a foreign id cannot be
   written. This is correct behaviour worth recording.
8. **Mass assignment is closed off by the allow-list**, which also removes any
   prototype-pollution surface.
9. **Immutable fields are dropped silently.** Sending `userId` or `isRecurring` produces no
   error and no hint that the value was ignored.
10. **No stack traces or database messages leak.**

**Reliability**

11. **The returned document is thrown away.** The client refetches instead of writing the
    response into the cache — a redundant round trip on every edit.
12. **404 has no dedicated UI.** An expense deleted in another tab produces the generic
    error toast.
13. **The recurring schedule drifts.** Editing an expense's amount or name leaves any
    `RecurringExpense` row pointing at the old values, so future auto-logged copies use the
    stale figures.

**Maintainability**

14. **Create and update validate through different mechanisms** — Joi for one, nothing for
    the other — so the two field contracts have to be reconciled by reading both files.

**Related:** [FLOW-02 — retrieval-assisted edit](forms.md#edit-a-saved-entry) ·
[API-05 — create](#create-an-expense) ·
[API-07 — delete](#delete-an-expense)

## Delete an expense

Reference API-07

Removes one expense permanently. It is a **hard delete**: there is no soft-delete flag, no
archive collection and no restore route anywhere in the repository.

### Endpoint and HTTP method

| | |
|---|---|
| Method and path | `DELETE /expense/delete-expense` |
| Mount | `app.use("/expense", apiLimiter, expenseRouter)` |
| Route | `router.delete('/delete-expense', verifyToken, deleteExpense)` |
| Middleware order | `apiLimiter` → `verifyToken` → `deleteExpense` |
| Success status | `200 OK` |

The target id is read from `req.body.id`, so the client has to use axios's `data` config
key to attach a body to a DELETE.

### Request structure

```jsonc
DELETE /expense/delete-expense
Authorization: Bearer <jwt>
Content-Type: application/json

{ "id": "66f1a2b3c4d5e6f7a8b9c0d1" }
```

One field. `id` here is the Mongo `_id`, not the client-minted `id` string that
[API-05](#create-an-expense) writes — `ExpenseItem` passes `expense._id`.

### Validation behaviour

No validation middleware. The controller performs one shape check:

```js
if (!mongoose.Types.ObjectId.isValid(expenseId)) {
    return res.status(400).json({ message: 'Invalid expense ID', success: false });
}
```

That guard also closes the operator-injection surface — `{ "$ne": null }` is not a valid
ObjectId, so it never reaches the query.

### Authentication and ownership

`verifyToken` sets `req.userId`; the controller re-reads the user and answers 401 if it is
gone. Ownership is part of the delete filter itself:

```js
const deletedExpense = await ExpenseModel.findOneAndDelete({
    _id: expenseId,
    userId: req.userId
});
```

A foreign id matches nothing, so a cross-account delete is impossible. It also means a
foreign row and a missing row are **indistinguishable** — both answer 404, which is a
reasonable disclosure posture.

### Database mutation & sync recovery

1. `findOne({ _id: expenseId, userId: req.userId })` validates existence and captures `expenseDate`.
2. `reserve({ userId: user._id, reserveUserWide: true, reserveReport: true })` takes pre-write reservations.
3. `findOneAndDelete({ _id: expenseId, userId: req.userId })` executes the hard delete.
4. `clearUserExpenseCache(user._id)` flushes the 4 Redis user cache families.
5. `synchronizeAfterMutation` recalculates the deleted expense's budget month and refreshes the report.

### Response structure

```jsonc
// 200 OK
{
  "message": "Expense deleted successfully",
  "success": true,
  "derivedData": { ... },
  "replayed": false
}
// 404
{ "message": "Expense not found", "success": false }
```

| Status | Body | Raised by |
|---|---|---|
| `200` | message + success + derivedData | document deleted and sync completed |
| `400` | `Invalid expense ID` | ObjectId guard |
| `401` | token errors, `User does not exist` | `verifyToken`, controller |
| `404` | `Expense not found` | filter matched nothing |
| `429` | `Too many requests…` | `apiLimiter` |
| `500` | `Internal Server Error` | unhandled exceptions |

### Frontend consumption

| Layer | File | Function/Export | Purpose |
|---|---|---|---|
| UI | `components/expensesHandling/ExpenseItem.js` | delete button, mobile menu | Calls `onDelete(expense._id)` |
| UI | `components/expensesHandling/ExpensesPage.js` | `ExpensesPage` | Passes `onDelete` down to each row |
| UI | `components/alertsEffects/DeleteAlert.js` | `DeleteAlert` | The confirmation modal |
| Shell | `components/landingPage/LandingPage.js` | `onDelete`, `confirmDeleteHandler`, `cancelDeleteHandler` | Owns `confirmDeleteId` and runs the mutation |
| Hook | `hooks/mutations/useDeleteExpenseMutation.js` | `useDeleteExpenseMutation` | Mutation + invalidation |
| API | `api/expenseApi.js` | `deleteExpense(id)` | `api.delete(..., { data: { id } })` |

The delete button does not delete. It records an id:

```js
const onDelete = (id) => { setConfirmDeleteId(id); };
```

`DeleteAlert` renders while `confirmDeleteId` is set, and only `confirmDeleteHandler`
issues the request.

### TanStack Query mutation lifecycle

```js
mutationFn: deleteExpense,
onSuccess: () => { /* the same four prefix invalidations as create and update */ }
```

| Callback | Where | What it does |
|---|---|---|
| `onMutate` | — | **Not implemented.** No optimistic removal, so the row stays visible until the refetch lands |
| `onSuccess` (hook) | `useDeleteExpenseMutation` | Four invalidations |
| `onSuccess` (per call) | `confirmDeleteHandler` | `deleteSuccessToast()`, then `setConfirmDeleteId(null)` |
| `onError` (per call) | `confirmDeleteHandler` | Skips 401/429/409; otherwise an error toast. **The modal stays open** |
| `onSettled` (per call) | `confirmDeleteHandler` | Clears the app-level spinner |

No `mutationKey`. `retry: 0`.

### Redis and frontend cache invalidation

Identical to [API-05](#create-an-expense-10-redis-and-frontend-cache-invalidation).
The deleted row also disappears from `expenses.detail(id)`, because that key is nested
under the invalidated `["expenses"]` prefix — so re-opening the edit form for a deleted
expense refetches and receives a 404 rather than a cached copy.

### Loading, success and error states

| State | Signal |
|---|---|
| Confirming | `DeleteAlert` modal, `z-index: 999`, with the app shell blurred behind it |
| Deleting | App-level `Spinner`, `z-index: 9999` — **above** the modal |
| Success | Toast, modal closes, row animates out once the refetched list arrives |
| Failure | Toast, modal stays open so the user can retry |
| No token | `confirmDeleteHandler` returns **silently** — no request, no toast, no modal close |

### Retry and duplicate-submission behaviour

- **Automatic retry:** none (`retry: 0`).
- **Duplicate submission:** the spinner's `z-index: 9999` sits above the modal's `999`, so
  the "Yes, Delete" button cannot be clicked twice. Protection is incidental — the button
  itself carries no `disabled` attribute.
- **If a duplicate did land:** the second request answers 404 and shows an error toast for
  a delete that actually succeeded.
- **Idempotency:** not idempotent in its status code. The first call answers 200, every
  subsequent call answers 404.

### Downstream effects

| Consumer | Effect |
|---|---|
| Expense list / search / category views | Redis cleared, `["expenses"]` invalidated |
| Budget | `spent` recalculated for the deleted row's month |
| Reports | Invalidated and regenerated in-request |
| Charts | Pie caches cleared; `["charts"]` invalidated |
| Recurring schedule | **Orphaned.** The `RecurringExpense` row still references the deleted `expenseId` |
| Notifications | Any `relatedId` notification still points at the deleted document |
| ML feedback | The `mlFeedback` row survives — deliberate, since it is training signal |
| Income | Untouched |

### Files involved

| Layer | File | Function/Export | Purpose |
|---|---|---|---|
| Route | `backend/Routes/expense.routes.js` | — | Declares the route; no validation middleware |
| Middleware | `backend/utils/rateLimiter.js` | `apiLimiter` | 150 req / 15 min, IP-keyed in practice |
| Middleware | `backend/Middlewares/Auth.js` | `verifyToken` | JWT check, sets `req.userId` |
| Controller | `backend/Controllers/ExpenseControllers/deleteExpense.js` | `deleteExpense` | Guard, scoped delete, propagate |
| Model | `backend/config/Schemas.js` | `ExpenseModel`, `UserModel` | Schemas and indexes |
| Service | `backend/Services/BudgetServices/budget.service.js` | `recalculateBudget` | Month total → budget doc |
| Service | `backend/Services/reportService.js` | `refreshReport` | Invalidate + regenerate + cache |
| Cache | `backend/utils/expenseCache.js` | `clearUserExpenseCache` | Per-user key-set flush |
| Model | `backend/models/RecurringExpense.js` | `RecurringExpenseModel` | Not cleaned up here |

### Current implementation observations

**Correctness**

1. **Hard delete, no recovery.** Nothing archives the document, and there is no restore
   endpoint. A misclick is unrecoverable.
2. **Related records survive.** A `RecurringExpense` row keeps pointing at the deleted
   `expenseId`; the nightly cron continues to create new expenses from it. Any
   `Notification` with `relatedId` set to the deleted document is likewise orphaned.
3. **A duplicate delete reports failure for a success.** The second call answers 404 and
   toasts an error, even though the intent was satisfied.

**Security / operational**

4. **Ownership is inside the delete filter**, so a foreign id cannot be removed. Recorded
   as a positive.
5. **The ObjectId guard closes the injection surface.** `{ "$ne": null }` fails
   `isValid()`, so it never reaches Mongo — worth contrasting with
   [API-08](recurring.md#enable-or-disable-recurrence), which has no such guard.
6. **404 conflates two cases**, which is the right disclosure choice: a caller cannot probe
   for the existence of another user's expenses.
7. **No stack traces leak.**

**Reliability**

8. **A missing token fails silently.** `confirmDeleteHandler` returns before doing anything
   when `localStorage.getItem('token')` is null — no request, no message, and the modal
   stays open with no explanation.
9. **Duplicate-click protection is incidental.** It depends on one component's spinner
   having a higher `z-index` than another component's modal. Nothing in the code states
   that dependency, and the button has no `disabled` state.
10. **No optimistic removal.** The row remains on screen until the invalidated list
    refetches, so a slow network shows a deleted row for a noticeable moment.
11. **A failed propagation still reports success.** `recalculateBudget`,
    `clearUserExpenseCache` and `refreshReport` all run *after* the delete; if one throws,
    the row is already gone but the client receives a 500.

**Maintainability**

12. **Two different `id` meanings.** The body's `id` is the Mongo `_id`, while the expense
    document also carries a client-minted `id` string. Only the field name is shared.

**Related:** [API-05 — create](#create-an-expense) ·
[API-06 — update](#update-an-expense) ·
[API-08 — toggle recurring](recurring.md#enable-or-disable-recurrence)
