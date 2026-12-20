[Budgets](README.md) / [API guides](../README.md)

# Category allocations

- [Review category spending](#review-category-spending)
- [Set a category allocation](#set-a-category-allocation)
- [Remove a category allocation](#remove-a-category-allocation)

## Review category spending

Reference BUDGET-04

`GET /api/category-budgets`

Retrieves the monthly category-budget summary for the authenticated user, dynamically aggregating spend from live expenses and reconciling category allocations against the month's total budget.

### Endpoint and method

| | |
|---|---|
| **Method** | `GET` |
| **Path** | `/api/category-budgets` |
| **Mount** | `app.use("/api", apiLimiter, apiRouter)` — `backend/server.js` |
| **Middleware** | `apiLimiter` → `verifyToken` → `getCategoryBudgets` |
| **Auth** | Required — Bearer JWT |
| **Query Parameters** | `month` (optional, canonical `"YYYY-MM"`, defaults to current month) |
| **Server cache** | None — dynamically aggregated on every call |
| **Contract Version** | Versioned envelope: `{ success: true, contractVersion: 1, data: summary }` |

### Request structure

```http
GET /api/category-budgets?month=2026-07 HTTP/1.1
Authorization: Bearer <jwt>
```

Accepts any valid month between `2000-01` and `2099-12`. When omitted, defaults to the current month according to the server clock.

### Response structure

```jsonc
{
  "success": true,
  "contractVersion": 1,
  "data": {
    "month": "2026-07",
    "writable": true,
    "rolloverPolicy": "none",
    "totalBudgetMinor": 5000000,
    "totalAllocatedMinor": 3500000,
    "totalSpentMinor": 2100000,
    "unallocatedMinor": 1500000,
    "unbudgetedSpentMinor": 400000,
    "overAllocated": false,
    "overAllocatedByMinor": 0,
    "categories": [
      {
        "id": "66b100000000000000000001",
        "category": "Food",
        "amount": 20000,
        "amountMinor": 2000000,
        "spentMinor": 1250000,
        "remainingMinor": 750000,
        "utilization": 62.5,
        "status": "Safe",
        "alertLevel": 0,
        "projectedSpentMinor": 1900000,
        "atRisk": false
      }
    ]
  }
}
```

#### Invariant and status rules
- **Integer arithmetic:** All computations and financial aggregations use integer paise (`amountMinor`, `spentMinor`, `unallocatedMinor`).
- **Derived spent:** Spend is aggregated live from `ExpenseModel` across the month's date bounds using `normalizeCategoryForGrouping`.
- **Status tiers:** Classified from exact integer ratios: `Safe` (<= 70%), `Warning` (<= 90%), `Critical` (<= 100%), and `Overspent` (> 100%).
- **Reconciliation:** If category allocations exceed the total monthly budget (e.g. if the user lowered their total budget), `overAllocated: true` and `overAllocatedByMinor` flag the discrepancy.

### Frontend consumption

`CategoryBudgets.js` mounts inside `BudgetsPage.js`. It subscribes to `useCategoryBudgetsQuery(month)` with query key `queryKeys.budgets.category(month)`. It renders month summary statistics, progress bars with color-coded status badges, an over-allocation banner if applicable, and row triggers for adding, editing, or deleting category allocations.

### Files involved

| Layer | File | Function/Export | Purpose |
|---|---|---|---|
| UI Page | `frontend/src/components/expensesHandling/budget/BudgetsPage.js` | `BudgetsPage` | Hosts budget overview and category panels |
| Component | `frontend/src/components/expensesHandling/budget/CategoryBudgets.js` | `CategoryBudgets` | Category budget list, progress, and modals |
| Query Hook | `frontend/src/hooks/queries/useCategoryBudgetsQuery.js` | `useCategoryBudgetsQuery` | TanStack Query hook |
| API Client | `frontend/src/api/categoryBudgetApi.js` | `getCategoryBudgets` | Axios GET wrapper |
| Route | `backend/Routes/api.routes.js` | `router.get('/category-budgets', …)` | Route mount |
| Controller | `backend/Controllers/CategoryBudgetControllers/get.js` | `getCategoryBudgets` | Month validation, response formatting |
| Service | `backend/Services/BudgetServices/categoryBudget.service.js` | `getSummary` | Orchestrates parallel reads and analysis |
| Aggregation | `backend/Services/BudgetServices/categoryBudgetSpend.js` | `aggregateSpentByCategory` | Live expense aggregation by category |
| Analyzer | `backend/analytics/analyzers/categoryBudgetAnalyzer.js` | `analyzeCategoryBudgets` | Status classification, utilization, projection |
| Model | `backend/models/CategoryBudget.js` | `CategoryBudgetModel` | Schema with unique `{ userId, month, category }` index |

## Set a category allocation

Reference BUDGET-05

`PUT /api/category-budgets`

Creates or updates an allocation for a specific category within a target month. Enforces strict financial invariants including bounded category caps, valid write windows, and total budget reconciliation.

### Endpoint and method

| | |
|---|---|
| **Method** | `PUT` |
| **Path** | `/api/category-budgets` |
| **Mount** | `app.use("/api", apiLimiter, apiRouter)` — `backend/server.js` |
| **Middleware** | `apiLimiter` → `verifyToken` → `upsertCategoryBudget` |
| **Auth** | Required — Bearer JWT |
| **Idempotency** | Single upsert keyed on `(userId, month, category)` |
| **Write Window** | Current month and up to 11 months ahead (past months are read-only) |
| **Contract Version** | Versioned envelope: `{ success: true, contractVersion: 1, data: { budget, summary } }` |

### Request structure

```http
PUT /api/category-budgets HTTP/1.1
Authorization: Bearer <jwt>
Content-Type: application/json

{
  "month": "2026-07",
  "category": "Food",
  "amount": 25000
}
```

- `month`: Canonical `"YYYY-MM"`. Writable only for current month and up to 11 months ahead.
- `category`: String normalized via `normalizeCategory()`. Max 50 characters; cannot be `null` or `"Uncategorized"`.
- `amount`: Number strictly `> 0` and `<= 1,000,000,000`, with at most 2 decimal places.

### Response structure

```jsonc
{
  "success": true,
  "contractVersion": 1,
  "data": {
    "budget": {
      "_id": "66b100000000000000000001",
      "userId": "66a000000000000000000001",
      "month": "2026-07",
      "category": "Food",
      "amount": 25000,
      "amountMinor": 2500000,
      "lastAlertLevel": 0,
      "createdAt": "2026-07-01T10:00:00.000Z",
      "updatedAt": "2026-07-01T10:00:00.000Z"
    },
    "summary": {
      "month": "2026-07",
      "writable": true,
      "rolloverPolicy": "none",
      "totalBudgetMinor": 5000000,
      "totalAllocatedMinor": 4000000,
      "totalSpentMinor": 1250000,
      "unallocatedMinor": 1000000,
      "unbudgetedSpentMinor": 400000,
      "overAllocated": false,
      "overAllocatedByMinor": 0,
      "categories": [ /* recalculated category allocations */ ]
    }
  }
}
```

### Frontend consumption & cache update

`useSaveCategoryBudgetMutation()` issues the call with `suppressConflictToast: true` so that the modal can display domain-specific error explanations inline without duplicate global popups.

On success, `applySummary` executes a **direct cache update**:
```javascript
queryClient.setQueryData(queryKeys.budgets.category(summary.month), {
  success: true,
  contractVersion: response.contractVersion,
  data: summary,
});
```
This updates the UI instantly without issuing an extra network round-trip.

### Invariants and conflict handling

1. **Max 25 allocations:** A user cannot have more than 25 category budgets in a single month (`TOO_MANY_CATEGORY_BUDGETS` -> 409).
2. **Reconciliation against total budget:** When a total budget exists, allocations cannot exceed it. Only *increases* are guarded; reducing an allocation is always allowed even if the month is currently over-allocated (`CATEGORY_BUDGET_EXCEEDS_TOTAL` -> 409).
3. **Concurrency compensation:** Re-reads the sum immediately after write. If a concurrent race condition caused the total budget cap to be exceeded, `compensate()` automatically rolls back the mutation.
4. **Alert reset:** Modifying an allocation amount resets `lastAlertLevel: 0` so notifications can re-arm.

### Files involved

| Layer | File | Function/Export | Purpose |
|---|---|---|---|
| UI Component | `frontend/src/components/expensesHandling/budget/CategoryBudgets.js` | `handleSaveCategoryBudget` | Add/edit modal form |
| Mutation Hook | `frontend/src/hooks/mutations/useSaveCategoryBudgetMutation.js` | `useSaveCategoryBudgetMutation` | Executes mutation and runs `applySummary` |
| API Client | `frontend/src/api/categoryBudgetApi.js` | `saveCategoryBudget` | Axios PUT with `suppressConflictToast: true` |
| Route | `backend/Routes/api.routes.js` | `router.put('/category-budgets', …)` | Express route mount |
| Controller | `backend/Controllers/CategoryBudgetControllers/upsert.js` | `upsertCategoryBudget` | Controller entry point |
| Service | `backend/Services/BudgetServices/categoryBudget.service.js` | `upsertCategoryBudget` | Invariant checks, atomic write, compensation |
| Invariants | `backend/Services/BudgetServices/categoryBudgetContract.js` | `isWritableMonth`, `normalizeBudgetCategory` | Core invariant definitions |
| Model | `backend/models/CategoryBudget.js` | `CategoryBudgetModel` | Document schema |

## Remove a category allocation

Reference BUDGET-06

`DELETE /api/category-budgets/:id`

Permanently removes one category budget allocation belonging to the authenticated user. Enforces that past months are read-only and returns the recalculated monthly summary for immediate UI cache synchronization.

### Endpoint and method

| | |
|---|---|
| **Method** | `DELETE` |
| **Path** | `/api/category-budgets/:id` |
| **Mount** | `app.use("/api", apiLimiter, apiRouter)` — `backend/server.js` |
| **Middleware** | `apiLimiter` → `verifyToken` → `deleteCategoryBudget` |
| **Auth** | Required — Bearer JWT |
| **Ownership** | Scoped by `{ _id: id, userId: user._id }` |
| **Write Window** | Current month and future months only (past months are read-only) |
| **Contract Version** | Versioned envelope: `{ success: true, contractVersion: 1, data: { deletedId, summary } }` |

### Request structure

```http
DELETE /api/category-budgets/66b100000000000000000001 HTTP/1.1
Authorization: Bearer <jwt>
```

- `id`: URL path parameter containing the 24-character hexadecimal MongoDB ObjectId.

### Response structure

```jsonc
{
  "success": true,
  "contractVersion": 1,
  "data": {
    "deletedId": "66b100000000000000000001",
    "summary": {
      "month": "2026-07",
      "writable": true,
      "rolloverPolicy": "none",
      "totalBudgetMinor": 5000000,
      "totalAllocatedMinor": 1500000,
      "totalSpentMinor": 1250000,
      "unallocatedMinor": 3500000,
      "unbudgetedSpentMinor": 400000,
      "overAllocated": false,
      "overAllocatedByMinor": 0,
      "categories": [ /* remaining categories */ ]
    }
  }
}
```

### Frontend consumption & cache update

Clicking the trash icon in `CategoryBudgetsList.js` invokes `useDeleteCategoryBudgetMutation()`.
On success, `applySummary` updates the query cache directly with the returned `summary` using `queryClient.setQueryData(queryKeys.budgets.category(month), ...)`.
The row disappears immediately and unallocated figures update without triggering a full page loader or network re-fetch.

### Invariants and error handling

- **Past-month immutability:** If the allocation belongs to a closed past month, deletion is rejected with `400 Bad Request` (`MONTH_NOT_WRITABLE`).
- **Deterministic 404:** A repeated delete request (or one targeting a document owned by another account) returns `404 Not Found` (`CATEGORY_BUDGET_NOT_FOUND`).
- **Resilient summary build:** If generating the follow-up summary fails after the record is deleted, the endpoint logs the error and still returns `200 OK` with `summary: null`, preventing a false retry that would return a misleading 404.

### Files involved

| Layer | File | Function/Export | Purpose |
|---|---|---|---|
| UI Component | `frontend/src/components/expensesHandling/budget/CategoryBudgetsList.js` | `handleDelete` | Row trash button trigger |
| Mutation Hook | `frontend/src/hooks/mutations/useDeleteCategoryBudgetMutation.js` | `useDeleteCategoryBudgetMutation` | Mutation with `applySummary` cache update |
| API Client | `frontend/src/api/categoryBudgetApi.js` | `deleteCategoryBudget` | Axios DELETE wrapper |
| Route | `backend/Routes/api.routes.js` | `router.delete('/category-budgets/:id', …)` | Express route mount |
| Controller | `backend/Controllers/CategoryBudgetControllers/delete.js` | `deleteCategoryBudget` | Id check, delete, and response dispatch |
| Service | `backend/Services/BudgetServices/categoryBudget.service.js` | `deleteCategoryBudget` | Ownership lookup, write window check, deleteOne |
| Model | `backend/models/CategoryBudget.js` | `CategoryBudgetModel` | Document schema |
