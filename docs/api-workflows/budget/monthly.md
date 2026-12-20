[Budgets](README.md) / [API guides](../README.md)

# Monthly totals

- [Read budget history](#read-budget-history)
- [Set a monthly budget](#set-a-monthly-budget)
- [Change a monthly budget](#change-a-monthly-budget)

## Read budget history

Reference BUDGET-01

`GET /api/getbudgets`

> **Absences worth stating.** This route has **no Redis layer** — no `getCache`, no
> `setCache`, no key, no TTL. It also has **no request validation middleware** and takes
> **no parameters**.

Returns every budget document the authenticated user owns, ordered oldest to newest. One
request feeds two independent parts of the UI: the budget progress bar on the expenses
page, and the budget figure in the monthly-insights header.

### Route and method

| | |
|---|---|
| **Method** | `GET` |
| **Path** | `/api/getbudgets` |
| **Mount** | `app.use("/api", apiLimiter, apiRouter)` — `backend/server.js` |
| **Middleware** | `apiLimiter` → `verifyToken` → `getbudgets` |
| **Auth** | Required — Bearer JWT |
| **Request** | No path params, no query params, no body |
| **Server cache** | None |

### Execution sequence

1. `SetBudget` mounts inside `ExpensesPage`; `Header` mounts inside `MonthlyInsightPage`.
   Both call `useBudgetSummary`, which wraps a single `useBudgetsQuery`.
2. TanStack Query resolves key `["budgets"]`. The hook sets no options, so it inherits
   the global defaults (staleTime 5 min, gcTime 30 min, retry 1, no refetch on focus).
3. `getBudgets(signal)` issues `GET /api/getbudgets`; the axios request interceptor
   attaches `Authorization: Bearer <token>` from `localStorage`.
4. `apiLimiter` runs, then the router matches, then `verifyToken` sets `req.userId`.
   There is no validation middleware on this route.
5. `getbudgets` calls `UserModel.findById(req.userId)` — `401` if the account is gone.
6. Calls `await syncRecoveryService.repairIfPending(user._id)` to reconcile any pending
   reconciliation evidence before serving stored values (repair-on-read).
7. `BudgetModel.find({ userId: user._id }).lean()` returns **every** budget document for
   the user. No month filter, no projection, no pagination.
8. `sortByMonthKey` splits each `"Mon YYYY"` string, compares the year numerically and
   the month by its index in `MONTH_ORDER`.
9. `syncRecoveryService.getPendingSync` computes `staleMonths` and `recoveryPending`.
10. `200` with the full history and recovery status.
11. The response lands in the TanStack cache; `useBudgetSummary` derives `monthlyBudgets`,
   `budgetStatus` and `totalBudget` from it.
12. Two consumers read that derivation independently — `BudgetBar` and `Header`.

### Cache behaviour

**Server:** none. Nothing budget-shaped is written to or read from Redis on this route,
and `clearUserExpenseCache` (which drains `cachekeys:<userId>`) never touches budgets.

**Client:** one TanStack entry under `["budgets"]`, shared by both consumers, so the two
mount points cause a single network request. It is invalidated by
`useCreateBudgetMutation`, `useUpdateBudgetMutation`, and by every expense mutation
(`useAddExpenseMutation`, `useUpdateExpenseMutation`, `useDeleteExpenseMutation`), each of
which calls `invalidateQueries({ queryKey: queryKeys.budgets.all })`.

### Database operations

One read: `BudgetModel.find({ userId })`, served by the `{ userId: 1, month: 1 }` unique
index as a prefix scan. Sorting happens in Node, not in MongoDB.

### Success response

```jsonc
{
  "message": "Success",
  "data": [
    { "_id": "...", "userId": "...", "month": "Jun 2026", "budget": 40000, "spent": 31250, "__v": 0 },
    { "_id": "...", "userId": "...", "month": "Jul 2026", "budget": 45000, "spent": 12400, "__v": 0 }
  ],
  "success": true,
  "recoveryPending": false,
  "staleMonths": []
}
```

`.lean()` is called without a projection, so `_id`, `userId` and `__v` are returned
alongside the three fields the UI actually uses. The sibling helper `fetchBudgets`
(used by the analytics module) *does* project down to `{ month, budget, spent }`.

### Error behaviour

| Tag | Condition | Where | Result |
|---|---|---|---|
| E1 | > 150 req / 15 min | `apiLimiter` | `429` |
| E2 | Missing/malformed/expired JWT | `verifyToken` | `401` — interceptor calls `forceReauth()` |
| E3 | User record missing | `UserModel.findById → null` | `401 "User does not exist"` |
| E4 | MongoDB read failure | controller `catch` | `500 "Internal Server Error"` |
| E5 | Any of the above, client side | `useBudgetSummary` → `SetBudget` | **Handled** — panel renders "Network Error" |
| E6 | Any of the above, client side | `Header` | **Unhandled** — renders `₹ 0` |
| — | No budgets yet | — | `200` with `data: []`; `SetBudget` shows the "Set Your Monthly Budget!" prompt |

`useBudgetSummary` sets `budgetStatus` to `"error"` on either `isError` **or**
`data.success === false`, so a `200`-with-`success:false` body is treated as a failure
too. This is a genuine improvement over the Expense module, which has no error branch at
all — but only `SetBudget` consumes it.

### Cross-module effects

- **Expenses → Budget.** `spent` is not computed on read. It is a stored field, refreshed
  by `recalculateBudget` whenever an expense is added, edited, deleted, or created by the
  recurring cron. `recalculateBudget` runs **without** `upsert`, so an expense in a month
  that has no budget document changes nothing.
- **Analytics.** `analytics/dataProvider.js → getAllBudgets` calls the sibling helper
  `fetchBudgets`, not this endpoint. The report pipeline therefore reads budgets directly
  from MongoDB and never goes through `/api/getbudgets`.
- **Charts.** `chart.service.js → getBudgetComparison` also queries `BudgetModel`
  directly, for both the yearly and single-month pie modes.
- **This endpoint is not consumed by anything else.** Only `useBudgetsQuery` calls it.

### File map

| Layer | File | Function / export | Purpose |
|---|---|---|---|
| Route mount | `frontend/src/components/landingPage/LandingPage.js` | `<Route path="/">` | Renders `ExpensesPage`, which renders `SetBudget` |
| Consumer A | `frontend/src/components/expensesHandling/budget/SetBudget.js` | `SetBudget` | Prompt, form, and the loading/error states |
| Consumer A | `frontend/src/components/expensesHandling/budget/BudgetBar.js` | `BudgetBar` | Progress bar, tooltip, over-budget alert |
| Consumer B | `frontend/src/components/monthlyInsights/Header.js` | `Header` | Budget figure on the insights page |
| Derivation | `frontend/src/hooks/queries/useBudgetSummary.js` | `useBudgetSummary` | `monthlyBudgets`, `budgetStatus`, `totalBudget` |
| Query hook | `frontend/src/hooks/queries/useBudgetsQuery.js` | `useBudgetsQuery` | Single shared query |
| Cache key | `frontend/src/query/queryKeys.js` | `queryKeys.budgets.all` | `["budgets"]` |
| API client | `frontend/src/api/budgetApi.js` | `getBudgets` | `GET /api/getbudgets` |
| Interceptors | `frontend/src/api/axios.js` | `api` | Bearer token; 401/429/409 handling |
| Server mount | `backend/server.js` | `app.use("/api", apiLimiter, apiRouter)` | Rate limiter ahead of the router |
| Route | `backend/Routes/api.routes.js` | `router.get('/getbudgets', …)` | `verifyToken` → `getbudgets` |
| Auth | `backend/Middlewares/Auth.js` | `verifyToken` | Verifies JWT, sets `req.userId` |
| Controller | `backend/Controllers/BudgetControllers/getbudgets.js` | `getbudgets`, `sortByMonthKey` | User check, read, chronological sort |
| Constants | `backend/Services/ChartServices/chartConstants.js` | `MONTH_ORDER` | English 3-letter month names |
| Model | `backend/config/Schemas.js` | `BudgetModel` | `{userId, month, budget, spent}` + unique `{userId, month}` |
| Sibling helper | `backend/Controllers/BudgetControllers/fetchBudgets.js` | `fetchBudgets` | Same read, but projected — used by analytics only |

### Findings

**Summary:** Correctness 3 · Security / operational 2 · Reliability 1 · Maintainability 3

#### Correctness

1. **Three different sources build the same month key.** The backend uses
   `Date.prototype.toLocaleString('default', …)` (Node's locale), `useBudgetSummary` uses
   `toLocaleString("default", …)` (the *browser's* locale), and `SetBudget`/`BudgetBar`
   use date-fns `format(new Date(), 'MMM yyyy')` (always English). On an English browser
   and an English server all three agree. On a French browser, `useBudgetSummary` produces
   `"juil. 2026"` and finds no match, so `Header` shows `₹ 0`, while `SetBudget` — using
   date-fns — still finds the budget and renders the bar correctly. **Consequence:** the
   same page can simultaneously show a budget bar and a zero budget.

2. **`sortByMonthKey` silently mis-sorts unknown month names.** It resolves the month via
   `MONTH_ORDER.indexOf(aMonth)`, which returns `-1` for anything not in the English
   list. If a document was ever written by a non-English-locale server, it sorts before
   January of the same year rather than raising. **Consequence:** a wrong ordering rather
   than a visible failure.

3. **`Math.min` is called with a single argument.** In `BudgetBar`,
   `Math.round(Math.min((monthlyTotal / budgetAmount) * 100))` — `Math.min(x)` returns
   `x`, so the intended clamp at 100 never happens. **Consequence:** limited. The
   `.progress-container` rule sets `overflow: hidden`, so a >100 % width is clipped, and
   the `percentage <= 100` checks that drive the alert icon still work. The clamp is dead
   code rather than a visible defect.

#### Security / operational

4. **`apiLimiter` runs before `verifyToken`.** Mounted as
   `app.use("/api", apiLimiter, apiRouter)`, so `req.userId` is `undefined` when
   `keyGenerator` runs and it always falls through to `ipKeyGenerator(req.ip)`.
   **Consequence:** the limit is per IP, not per user — shared-NAT users compete for one
   150-request budget.

5. **`trust proxy` is not set in `backend/server.js`.** **Consequence:** behind a reverse
   proxy every request appears to come from the proxy, so all users share a single bucket.

#### Reliability

6. **No pagination and no projection.** The endpoint returns every budget document the
   user has ever had, including `_id`, `userId` and `__v`. **Consequence:** small today —
   growth is 12 documents a year — but the payload grows without bound and the response
   carries fields no consumer reads. The sibling `fetchBudgets` already projects; this
   controller does not.

#### Maintainability

7. **`sortByMonthKey` is duplicated verbatim.** The identical function exists in both
   `getbudgets.js` and `fetchBudgets.js`. **Consequence:** a fix to one will not reach the
   other.

8. **Two near-identical read paths.** `getbudgets` (HTTP) and `fetchBudgets` (analytics)
   perform the same query with different projections and different callers.
   **Consequence:** a schema change must be applied in two places.

9. **`Header` initialises its input from an async value.**
   `useState(totalBudget || "")` captures `totalBudget` on first render, when the query
   has not resolved and the value is `0`. **Consequence:** the edit modal's "New Budget"
   field always opens empty rather than pre-filled with the current budget, even after the
   query settles. See [BUDGET-03](#change-a-monthly-budget) for the write path.

## Set a monthly budget

Reference BUDGET-02

`POST /api/setbudget`

> **Not a create-only route.** Despite the `POST` verb, this endpoint upserts. It writes
> the current month's document whether or not one already exists, which makes it
> behaviourally near-identical to [BUDGET-03](#change-a-monthly-budget).

Sets the budget amount for **the current month**, then brings the derived data back into
line: `spent` is recalculated from live expenses and the cached financial report is
regenerated.

### Route and method

| | |
|---|---|
| **Method** | `POST` |
| **Path** | `/api/setbudget` |
| **Mount** | `app.use("/api", apiLimiter, apiRouter)` — `backend/server.js` |
| **Middleware** | `apiLimiter` → `verifyToken` → `setbudget` |
| **Auth** | Required — Bearer JWT |
| **Body** | `{ "budget": <number \| numeric string> }` |
| **Target month** | Always the current month, from the **server** clock |
| **Server cache** | No budget cache; the report cache is invalidated and repopulated |

There is **no month or year parameter**. A past or future month cannot be written through
this API.

### Frontend initiator and consumer

**Initiator.** `SetBudget.js`. The form is rendered only when `isCurrentMonthSet()`
returns false — i.e. no document matches `format(new Date(), 'MMM yyyy')`. The Confirm
button is disabled until the entered amount is greater than 0, and
`handleBudgetSubmit` sends `Number(budget.budgetAmount)`.

**Consumer.** Nothing consumes a returned budget — the response carries no `data`. The UI
updates purely through invalidation: `useCreateBudgetMutation.onSuccess` invalidates
budgets, reports and charts, and the refetched `GET /api/getbudgets` drives `BudgetBar`.

### Execution sequence

1. `apiLimiter` → `verifyToken` → `setbudget`. No validation middleware on the route.
2. `UserModel.findById(req.userId)` — `401` if the account is gone.
3. Amount guards, in order: reject `undefined`, `null`, `""`, and any type that is
   neither `number` nor `string`; then `Number(budget)` and reject anything that is not
   finite or is negative. `0` is explicitly allowed.
4. Pre-write reservation: `syncRecoveryService.reserve({ userId: user._id, budgetDates: [now] })`.
5. `BudgetModel.findOneAndUpdate({ userId, month }, { $set: { budget: budgetAmount } }, { upsert: true, runValidators: true })`.
6. `clearUserExpenseCache(user._id)` clears Redis expense cache keys.
7. `syncRecoveryService.synchronizeAfterMutation({ userId, budgetDates: [now], budgetTokens })` recomputes spent within a concurrency fence and triggers report sync.
8. `200 { message: 'Budget set successfully', success: true, derivedData }`.

<a name="set-a-monthly-budget-5-cache-behaviour"></a>

### Cache behaviour

| Cache | Behaviour on this route |
|---|---|
| Redis — budgets | **Does not exist.** No budget key is ever written or read. |
| Redis — report (`report:<userId>`, TTL 3600 s) | Refreshed by `synchronizeAfterMutation`. |
| Redis — expense keys (`cachekeys:<userId>`) | Cleared by `clearUserExpenseCache(user._id)` to ensure all category aggregations stay fresh. |
| TanStack Query | `budgets.all`, `reports.all` and `charts.all` are invalidated in `onSuccess`. |

### Database operations

Three, in sequence and **not** in a transaction:

1. `BudgetModel.findOneAndUpdate(… upsert: true)` — the budget amount.
2. `ExpenseModel.aggregate([$match, $group])` — this month's spend.
3. `BudgetModel.findOneAndUpdate({ $set: { spent } })` — no upsert.

Plus whatever `generateReport` reads and the `FinancialReport` upsert inside
`refreshReport`.

The `{ userId: 1, month: 1 }` unique index guarantees at most one document per user per
month, so the upsert cannot create a duplicate.

### Success response

```jsonc
{ "message": "Budget set successfully", "success": true }
```

No `data`. The client has nothing to seed its cache with and depends entirely on the
invalidate-and-refetch cycle.

### Error behaviour

| Tag | Condition | Where | Result |
|---|---|---|---|
| E1 | > 150 req / 15 min | `apiLimiter` | `429` |
| E2 | Missing/malformed/expired JWT | `verifyToken` | `401` |
| E3 | User record missing | `UserModel.findById → null` | `401 "User does not exist"` |
| E4 | Blank or wrong type | first guard | `400 "Budget amount is required"` |
| E4 | `NaN`, `Infinity`, negative | second guard | `400 "…must be a valid, non-negative number"` |
| E5 | Any write or report failure | controller `catch` | `500 "Internal Server Error"` |
| E6 | Failure **after** step 4 | no transaction | `500`, but the budget amount is already changed |

Client side, `SetBudget.handleBudgetSubmit` checks `data.success` inside `onSuccess` and
toasts an error if the server returned a `200`-shaped failure. In `onError` it
deliberately skips `401`, `429` and `409` because the shared axios interceptor already
surfaces those.

### Cross-module effects

- **Reports.** `refreshReport` regenerates the whole financial report synchronously,
  inside the request. A slow `generateReport` directly slows this endpoint.
- **Charts.** `chart.service.getBudgetComparison` reads `BudgetModel` directly, so the
  budget-vs-spent pie reflects the new amount as soon as its own query refetches — which
  `charts.all` invalidation triggers.
- **Analytics.** `analytics/dataProvider.getAllBudgets` reads via `fetchBudgets`, picking
  up the change on the next report generation.
- **Expenses.** No effect in this direction. The reverse is true: adding, editing or
  deleting an expense calls `recalculateBudget`, which rewrites `spent`.

### File map

| Layer | File | Function / export | Purpose |
|---|---|---|---|
| Initiator | `frontend/src/components/expensesHandling/budget/SetBudget.js` | `SetBudget`, `handleBudgetSubmit` | Form, disabled state, success/error handling |
| Mutation | `frontend/src/hooks/mutations/useCreateBudgetMutation.js` | `useCreateBudgetMutation` | Invalidates budgets, reports, charts |
| API client | `frontend/src/api/budgetApi.js` | `setBudget` | `POST /api/setbudget` with `{ budget }` |
| Interceptors | `frontend/src/api/axios.js` | `api` | Bearer token; 401/429/409 handling |
| Route | `backend/Routes/api.routes.js` | `router.post('/setbudget', …)` | `verifyToken` → `setbudget` |
| Controller | `backend/Controllers/BudgetControllers/setbudget.js` | `setbudget` | User check, amount guards, orchestration |
| Service | `backend/Services/BudgetServices/budget.service.js` | `setBudgetForCurrentMonth`, `recalculateBudget` | Upsert then recalculate `spent` |
| Date helper | `backend/Services/HelperServices/datecal.service.js` | `getMonthRange` | `monthStart` / `monthEnd` for the aggregate |
| Report | `backend/Services/reportService.js` | `refreshReport` | Redis invalidate → regenerate → Redis set |
| Report cache | `backend/cache/reportCache.js` | `get`, `set`, `invalidate` | `report:<userId>`, TTL 3600 s |
| Models | `backend/config/Schemas.js` | `BudgetModel`, `ExpenseModel` | Unique `{userId, month}` |

<a name="set-a-monthly-budget-11-findings"></a>

### Findings

**Summary:** Correctness 2 · Security / operational 3 · Reliability 2 · Maintainability 3

#### Correctness

1. **The upsert inserts a document that does not satisfy its own schema.** `spent` is
   declared `required: true` with no default, but the upsert only `$set`s `budget`.
   Mongoose 9's update validators (`lib/helpers/updateValidators.js`) iterate solely over
   paths present in the update, so `required` is not enforced and MongoDB accepts the
   insert. **Consequence:** between the two awaits in `setBudgetForCurrentMonth` the
   document exists with no `spent` field. The very next line fixes it, so the window is
   sub-millisecond in the happy path — but see finding 4.

2. **The month key depends on the server's locale.** `toLocaleString('default', …)`
   resolves to the host's default locale. A server running under a non-English locale
   would write `"juil. 2026"`, which `sortByMonthKey` cannot order and the English-only
   frontend comparisons cannot match. **Consequence:** correct today on an English host;
   the behaviour is environment-dependent rather than pinned.

#### Security / operational

3. **`apiLimiter` runs before `verifyToken`,** so it always falls back to
   `ipKeyGenerator(req.ip)`. **Consequence:** write throttling is per IP, not per account.

4. **`trust proxy` is not set,** so behind a proxy all users share one bucket.

5. **No request-validation middleware on the route.** Every other write surface in this
   codebase that has one (`expenseValidation` on `/expense/add-expense`) validates before
   the controller runs. Here the guards live inline. **Consequence:** the guards are
   correct and cover blank, wrong-type, `NaN`, `Infinity` and negative values — but the
   inconsistency means a reviewer must read the controller to know what is enforced.

#### Reliability

6. **Three writes with no transaction.** If `recalculateBudget` or `refreshReport`
   throws, the request returns `500` **after** the budget amount has already been
   committed. **Consequence:** the user sees an error, the budget is silently changed, and
   `spent` — or the report — is stale until the next expense mutation triggers another
   `recalculateBudget`. Combined with finding 1, a failure in exactly the wrong place can
   leave a document with no `spent` field at all, which `getbudgets` will happily return
   (`.lean()` skips validation) and `BudgetBar` will render as `NaN%`.

7. **`refreshReport` runs synchronously in the request path.** `generateReport` reads
   current and previous month expenses, current and previous year expenses, and all
   budgets. **Consequence:** setting a budget costs a full report regeneration; latency
   grows with the user's history.

#### Maintainability

8. **`POST` and `PUT` do the same thing.** `/api/setbudget` and `/api/update-budget` both
   upsert the current month, both recalculate `spent`, both refresh the report. Neither
   verb is create-only or update-only. **Consequence:** a caller cannot rely on `POST`
   failing when a budget already exists, or on `PUT` failing when one does not.

9. **The same upsert is written twice.** `setbudget` delegates to
   `setBudgetForCurrentMonth`; `updatebudget` inlines an equivalent `findOneAndUpdate`.
   **Consequence:** two places to change, with a subtle difference already present —
   `$set: { budget }` versus `{ budget: … }`.

10. **The response carries no `data`.** The sibling `PUT` returns the updated document.
    **Consequence:** the two mutation hooks cannot share a cache-seeding strategy; this
    one must rely on invalidation alone.

## Change a monthly budget

Reference BUDGET-03

`PUT /api/update-budget`

> **Not an update-only route.** Like [BUDGET-02](#set-a-monthly-budget), this endpoint
> upserts — it will happily create the current month's document if none exists. The two
> routes are separate controllers with near-identical behaviour; the differences are
> listed below.

Changes the budget amount for **the current month** from the monthly-insights header,
recalculates `spent`, refreshes the cached financial report, and returns the updated
budget document.

### Route and method

| | |
|---|---|
| **Method** | `PUT` |
| **Path** | `/api/update-budget` |
| **Mount** | `app.use("/api", apiLimiter, apiRouter)` — `backend/server.js` |
| **Middleware** | `apiLimiter` → `verifyToken` → `updatebudget` |
| **Auth** | Required — Bearer JWT |
| **Body** | `{ "budget": <number \| numeric string> }` |
| **Target month** | Always the current month, from the **server** clock |
| **Server cache** | No budget cache; the report cache is invalidated and repopulated |

### What actually differs from BUDGET-02

These are separate controllers, so they are documented separately rather than merged. The
behavioural surface is almost identical; every real difference is listed here.

| | `POST /api/setbudget` | `PUT /api/update-budget` |
|---|---|---|
| Controller | `setbudget.js` | `updatebudget.js` |
| Initiator | `SetBudget.js` on the expenses page | `Header.js` edit modal on the insights page |
| Mutation hook | `useCreateBudgetMutation` | `useUpdateBudgetMutation` |
| Upsert | delegated to `setBudgetForCurrentMonth` | inlined `BudgetModel.findOneAndUpdate` |
| Update operator | `{ $set: { budget } }` | `{ budget: budgetAmount }` (implicit `$set`) |
| Extra options | — | `new: true` (the returned doc is discarded) |
| `spent` recalculation | inside the service | called directly by the controller |
| Report refresh arg | `refreshReport(user._id)` — ObjectId | `refreshReport(req.userId)` — raw string |
| Response | `{ message, success }` | `{ message, data, success }` — `data` is the recalculated document |
| Client feedback | success toast | modal closes; **no success toast** |

Everything else — middleware order, guards, guard messages, the aggregate, the unique
index, the invalidation set — is the same.

### Frontend initiator and consumer

**Initiator.** `Header.js` on `MonthlyInsightPage`. A pencil button opens an inline modal
containing a `type="number"` input with `min="0"` and `required`. `handleBudgetSubmit`
sends `newBudget` **straight from component state** — a string, because the input's
`onChange` stores `e.target.value` without coercion. The backend accepts numeric strings,
so this works.

**Consumer.** The returned `data` is not read anywhere. `onSuccess` clears the input and
closes the modal; the visible figure updates through the invalidate-and-refetch cycle on
`GET /api/getbudgets`.

### Execution sequence

1. `apiLimiter` → `verifyToken` → `updatebudget`. No validation middleware.
2. `UserModel.findById(req.userId)` — `401` if the account is gone.
3. The same two amount guards as BUDGET-02, with identical messages.
4. Pre-write reservation: `syncRecoveryService.reserve({ userId: user._id, budgetDates: [now] })`.
5. `currentMonthYear = getMonthKey(now)`.
6. `BudgetModel.findOneAndUpdate({ userId, month: currentMonthYear }, { budget: budgetAmount }, { new: true, upsert: true, runValidators: true })`.
7. `clearUserExpenseCache(user._id)`.
8. `syncRecoveryService.synchronizeAfterMutation({ userId, budgetDates: [now], budgetTokens })` recomputes spent within a concurrency fence and triggers report sync.
9. `BudgetModel.findOne({ userId, month: currentMonthYear }).lean()` retrieves the updated record.
10. `200 { message: 'Success', data: updatedBudget, success: true, derivedData }`.

### Cache behaviour

Identical to [BUDGET-02](#set-a-monthly-budget-5-cache-behaviour): no budget cache in
Redis; `report:<userId>` invalidated and repopulated with a 1 h TTL; TanStack invalidation
of `budgets.all`, `reports.all` and `charts.all`, with `expenses.all` deliberately left
alone.

### Database operations

Three, in sequence and not in a transaction — the same shape as BUDGET-02, with the
upsert inlined in the controller instead of the service.

### Success response

```jsonc
{
  "message": "Success",
  "data": { "_id": "...", "userId": "...", "month": "Jul 2026", "budget": 45000, "spent": 12400, "__v": 0 },
  "success": true
}
```

### Error behaviour

| Tag | Condition | Where | Result |
|---|---|---|---|
| E1 | > 150 req / 15 min | `apiLimiter` | `429` |
| E2 | Missing/malformed/expired JWT | `verifyToken` | `401` |
| E3 | User record missing | `UserModel.findById → null` | `401 "User does not exist"` |
| E4 | Blank or wrong type | first guard | `400 "Budget amount is required"` |
| E4 | `NaN`, `Infinity`, negative | second guard | `400 "…must be a valid, non-negative number"` |
| E5 | Any write or report failure | controller `catch` | `500 "Internal Server Error"` |
| E6 | Failure **after** step 5 | no transaction | `500`, budget already changed |

`Header.handleBudgetSubmit` toasts `"Failed to update budget."` on both a
`success: false` body and a network error, skipping `401`/`429`/`409` because the axios
interceptor handles those.

### Cross-module effects

Same as BUDGET-02: reports regenerate synchronously; chart and analytics consumers read
`BudgetModel` directly and pick the change up on their next fetch; expenses are unaffected
in this direction.

### File map

| Layer | File | Function / export | Purpose |
|---|---|---|---|
| Initiator | `frontend/src/components/monthlyInsights/Header.js` | `Header`, `handleBudgetSubmit` | Edit modal, submit, error toast |
| Page | `frontend/src/components/monthlyInsights/MonthlyInsightPage.js` | `<Header summary={…}/>` | Mounts the header |
| Derivation | `frontend/src/hooks/queries/useBudgetSummary.js` | `useBudgetSummary` | Supplies `totalBudget` to the header |
| Mutation | `frontend/src/hooks/mutations/useUpdateBudgetMutation.js` | `useUpdateBudgetMutation` | Invalidates budgets, reports, charts |
| API client | `frontend/src/api/budgetApi.js` | `updateBudget` | `PUT /api/update-budget` with `{ budget }` |
| Route | `backend/Routes/api.routes.js` | `router.put('/update-budget', …)` | `verifyToken` → `updatebudget` |
| Controller | `backend/Controllers/BudgetControllers/updatebudget.js` | `updatebudget` | User check, guards, inline upsert, recalc, report |
| Service | `backend/Services/BudgetServices/budget.service.js` | `recalculateBudget` | Aggregate then `$set spent` |
| Report | `backend/Services/reportService.js` | `refreshReport` | Redis invalidate → regenerate → Redis set |
| Models | `backend/config/Schemas.js` | `BudgetModel`, `ExpenseModel` | Unique `{userId, month}` |

### Findings

**Summary:** Correctness 2 · Security / operational 2 · Reliability 2 · Maintainability 3

Findings shared with BUDGET-02 — locale-dependent month key, the `spent`-less upsert
window, IP-keyed rate limiting, unset `trust proxy`, no route validator, three writes
without a transaction, and synchronous report regeneration — apply here unchanged and are
not restated in full. See
[BUDGET-02](#set-a-monthly-budget-11-findings).

#### Correctness

1. **The edit modal never pre-fills.** `Header` does
   `const [newBudget, setNewBudget] = useState(totalBudget || "")`. `useState` reads its
   initial value once, on first render — at which point `useBudgetsQuery` has not
   resolved, so `totalBudget` is `0` and the state initialises to `""`. There is no
   `useEffect` syncing it afterwards. **Consequence:** opening the modal always shows an
   empty field rather than the current budget, so a user editing "45000 → 46000" must
   retype the whole number. Because the input is `required`, submitting the untouched
   form is blocked rather than sending an empty value — so this is a usability defect, not
   a data-loss one.

2. **`new: true` on the upsert is redundant.** The returned document is discarded; the
   response body comes from the subsequent `recalculateBudget` call instead.
   **Consequence:** none functionally — but it reads as though the upsert result matters.

#### Security / operational

3. **`apiLimiter` runs before `verifyToken`** → IP-keyed, not user-keyed.
4. **`trust proxy` is not set** → shared bucket behind a proxy.

#### Reliability

5. **Three writes with no transaction**, identical to BUDGET-02: a failure after step 5
   returns `500` with the budget already committed.

6. **`refreshReport(req.userId)` is passed a string where the sibling passes an
   ObjectId.** Mongoose casts the string for the `FinancialReport.user` path, and
   `reportCache` interpolates it into `report:${userId}` — which stringifies an ObjectId
   to the same hex, so the key matches either way. **Consequence:** none observed today.
   It is an inconsistency between two routes that must agree, and it would matter if the
   id were ever used somewhere that does not cast — for example an aggregation `$match`,
   which is exactly how `recalculateBudget` uses it (correctly, via `user._id`).

#### Maintainability

7. **Two controllers implement one behaviour.** See
   [BUDGET-02 finding 8](#set-a-monthly-budget-11-findings). The `PUT`/`POST` split
   carries no behavioural meaning.

8. **The upsert is written twice with different operator styles** — `{ $set: { budget } }`
   in the service, `{ budget: budgetAmount }` here. Equivalent in Mongoose, but a reader
   must confirm that.

9. **No success feedback on this path.** BUDGET-02 toasts on success; this route only
   toasts on failure. **Consequence:** a successful update is signalled solely by the
   modal closing and the figure changing after the refetch.
