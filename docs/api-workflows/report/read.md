[Financial reports](README.md) / [API guides](../README.md)

# Fetch and consume a report

- [Read the report](#read-the-report)
- [Trace report dependencies](#trace-report-dependencies)

## Read the report

Reference REPORT-01

`GET /report`

> **Deterministic and Self-Healing.** This route is backed by a deterministic analytics engine (no ML Service or SIA calls). It features active **repair-on-read** via `syncRecoveryService.repairIfPending()` and durable freshness fencing backed by `PendingSync` and Redis revision-aware CAS.

Returns the complete aggregated financial report for the authenticated user, powering the Monthly Insights dashboard. It serves metrics spanning spending totals, budget utilization, category breakdowns, directional spending trends, behavioral habits, and an overall financial health score.

### Route and Method

| Attribute | Specification |
|---|---|
| **Method** | `GET` |
| **Path** | `/report` |
| **Mount** | `app.use("/report", apiLimiter, reportRouter)` in `backend/app.js` |
| **Route Declaration** | `router.get("/", verifyToken, reportController.getReport)` in `backend/Routes/report.routes.js` |
| **Middleware Chain** | `requestIdMiddleware` → `requestMetricsMiddleware` → `helmet` → `cors` → `apiLimiter` → `verifyToken` → `getReport` |
| **Authentication** | Required — Bearer JWT in `Authorization` header |
| **Request Body / Params** | None — monolithic user-scoped read |
| **Server Cache** | Redis `report:<userId>`, 1 hour TTL, envelope `{ revision, payload }` with CAS Lua script |
| **Persistence** | MongoDB `FinancialReport` collection, unique compound index on `{ user: 1 }` |

### Execution Sequence

#### Stage 1: UI Mount & TanStack Query
1. `MonthlyInsightPage.js` mounts in the browser. It immediately calls `useReport()` from `frontend/src/api/reportApi.js`.
2. TanStack Query resolves cache key `["reports"]`. Default configuration applies:
   - `staleTime`: 5 minutes
   - `gcTime`: 30 minutes
   - `retry`: 1
   - `refetchOnWindowFocus`: `false`
3. If client cache is missing or stale, Axios sends `GET /report` with the header `Authorization: Bearer <token>` retrieved from `localStorage`.

#### Stage 2: Security & Middleware
4. Express routes the request through:
   - `apiLimiter`: Enforces 150 requests per 15 minutes per IP.
   - `verifyToken`: Decodes and verifies the Bearer JWT, populating `req.userId`.

#### Stage 3: Controller Entry & Repair-on-Read
5. `reportController.getReport` executes in `backend/Controllers/report.controller.js`.
6. **Active Repair Check:** Calls `syncRecoveryService.repairIfPending(req.userId)`.
   - Checks `PendingSync` for outstanding background work or incomplete mutation derived-data steps.
   - Computes `reportPossiblyStale = repairResult.repairLookupFailed || repairResult.reportRepairFailed || repairResult.stillPending`.
7. **Controlled Degradation on Pending Recovery:**
   - If `reportPossiblyStale` is `true`:
     - Calls `reportService.refreshReport(req.userId)`.
     - If `freshReport.skipped` is `true` (superseded by concurrent incoming writes):
       ```json
       HTTP 503 Service Unavailable
       {
         "success": false,
         "message": "Financial report is still synchronizing. Please retry shortly.",
         "recoveryPending": true
       }
       ```
     - If `refreshReport` throws: catches error and returns identical `503 Service Unavailable` with `recoveryPending: true`.
     - If forced refresh succeeds: returns `200 OK` with `freshReport`.

#### Stage 4: Redis Envelope & Contract Freshness
8. When no repair is pending (or repair succeeded), `reportService.getReport(req.userId)` executes:
   - Reads `PendingSync.findOne({ user: userId })` to establish `minAcceptableRevision` and check `reportPending`.
   - `isFreshEnough(revision)` requires `!reportPending` and `revision >= minAcceptableRevision`.
   - Calls `reportCache.getWithRevision(userId)`.
   - Reads Redis key `report:<userId>`. Parses envelope `{ revision, payload }`.
   - Evaluates:
     ```javascript
     if (isFreshEnough(cachedEnvelope.revision) && isCurrentReport(cachedEnvelope.payload)) {
       return cachedEnvelope.payload; // CACHE HIT
     }
     ```
   - If valid: returns cached payload immediately (`200 OK`).

#### Stage 5: MongoDB Fallback & Freshness Validation
9. On Redis miss, corruption, or stale envelope:
   - Queries MongoDB: `FinancialReport.findOne({ user: userId }).lean()`.
   - If document exists and passes `isFreshEnough(report.syncRevision) && isCurrentReport(report)`:
     - Repopulates Redis cache asynchronously via `reportCache.set(userId, report, report.syncRevision)`.
     - Returns `report` (`200 OK`).

#### Stage 6: Analytics Engine Generation & Atomic Persist
10. On true double-miss, contract mismatch, or stale revision:
    - Invokes `generateReport(userId)` in `backend/analytics/reportGenerator.js` (FLOW-01).
    - Runs 5 parallel Mongo queries (`createAnalyticsContext`) and executes the 6 deterministic analyzers and score calculators.
    - Persists through `persistAndCache(userId, generatedReport)`:
      - Updates MongoDB using `$set` and revision fencing (`$or: [{ syncRevision: { $exists: false } }, { syncRevision: { $lte: fenceRevision } }]`).
      - Writes to Redis using Lua CAS script `CAS_SET_SCRIPT` (TTL 3600s).

#### Stage 7: Client Render & Section Distribution
11. Returns `200 OK` with the monolithic report schema.
12. TanStack Query caches the result under `["reports"]`.
13. `MonthlyInsightPage.js` distributes slices with defensive `?? {}` defaults:
    - `<Header summary={report?.summary ?? {}} />`
    - `<BudgetIntelligence budgets={report?.budgets ?? {}} />`
    - `<SpendingInsights categories={report?.categories?.monthly ?? {}} habits={report?.habits?.monthly ?? {}} />`
    - `<OverallInsight categories={report?.categories?.monthly ?? {}} budgets={report?.budgets ?? {}} spending={report?.spending ?? {}} />`

### HTTP API Specification

#### Request
```http
GET /report HTTP/1.1
Host: api.balenisa.com
Authorization: Bearer <jwt_token>
Accept: application/json
```

#### Response 200 OK (Cache Hit, Mongo Hit, or Freshly Generated)
```json
{
  "metadata": {
    "generatedAt": "2026-11-08T18:00:00.000Z",
    "contractVersion": 2,
    "daysInMonth": 30
  },
  "summary": {
    "totalSpent": 2450.75,
    "dailyAverage": 81.69,
    "topCategory": {
      "name": "Dining",
      "amount": 620.00,
      "percentage": 25.3
    },
    "healthScore": 78,
    "riskLevel": "Moderate"
  },
  "spending": {
    "total": 2450.75,
    "dailyAverage": 81.69,
    "stability": {
      "coefficientOfVariation": 0.42
    }
  },
  "budgets": {
    "totalBudget": 3000.00,
    "totalSpent": 2450.75,
    "utilization": 81.69,
    "status": "On Track",
    "currentStreak": 3,
    "budgetInsights": {
      "type": "warning",
      "title": "Approaching Limit",
      "message": "You have spent 81.7% of your monthly budget with 8 days remaining."
    }
  },
  "categories": {
    "monthly": {
      "distribution": [
        { "category": "Dining", "amount": 620.00, "percentage": 25.3 },
        { "category": "Groceries", "amount": 540.20, "percentage": 22.0 }
      ],
      "topCategory": { "name": "Dining", "amount": 620.00 },
      "biggestJump": { "category": "Entertainment", "growth": 45.2 }
    },
    "yearly": {
      "distribution": []
    }
  },
  "trends": {
    "direction": "stable",
    "dailyComparison": { "change": -5.2 },
    "weeklyComparison": { "change": 1.8 },
    "monthlyComparison": { "change": -2.4 }
  },
  "habits": {
    "monthly": {
      "weekendVsWeekday": { "weekendRatio": 0.38, "weekdayRatio": 0.62 },
      "microSpending": { "totalAmount": 142.50, "count": 18 },
      "impulseSpending": { "estimatedTotal": 120.00 },
      "subscriptions": { "total": 45.00, "items": [] }
    },
    "yearly": {}
  },
  "financialHealth": {
    "score": 78,
    "risk": "Moderate",
    "breakdown": {
      "budget": 85,
      "spending": 75,
      "category": 70,
      "trend": 80,
      "habit": 80
    },
    "signals": []
  },
  "forecast": {
    "projectedMonthlySpend": 2890.00,
    "projectedSavings": 110.00
  }
}
```

#### Response 503 Service Unavailable (Recovery Pending / Superseded)
```json
{
  "success": false,
  "message": "Financial report is still synchronizing. Please retry shortly.",
  "recoveryPending": true
}
```

#### Response 401 Unauthorized
```json
{
  "message": "No token provided"
}
```

#### Response 429 Too Many Requests
```json
{
  "message": "Too many requests from this IP, please try again after 15 minutes."
}
```

#### Response 500 Internal Server Error
```json
{
  "success": false,
  "message": "Failed to fetch financial report."
}
```

### Exceptions & Current Limitations

| Code | Exception | Source | Handling & Impact |
|---|---|---|---|
| **E1** | **429 Too Many Requests** | `apiLimiter` | Triggers when >150 requests occur in a 15-minute window from the same IP. |
| **E2** | **401 Unauthorized** | `verifyToken` | Missing Bearer token, signature mismatch, or expired JWT. Triggers `forceReauth()` in frontend Axios interceptor. |
| **E3** | **503 Recovery Pending** | `reportController.getReport` | If `syncRecoveryService.repairIfPending()` detects unfinished report synchronization and forced refresh fails or is superseded, returns controlled 503 rather than corrupt or unproven data. |
| **E4** | **Corrupted Cache Treated as Miss** | `reportCache.getWithRevision` | JSON deserialization errors in Redis envelope are caught, logged, and return `null`, allowing safe fall-through to Mongo. |
| **E5** | **Stale Reports Are Regenerated** | `isFreshEnough()` & `isCurrentReport()` | Cached or stored reports older than `PendingSync.revision` or possessing outdated schema contracts are bypassed and recomputed. |
| **E6** | **Client Slice Fallbacks** | `MonthlyInsightPage.js` | UI components consume slices guarded by nullish coalescing operators (`report?.summary ?? {}`), rendering empty states rather than crashing the page if optional fields are missing. |

## Trace report dependencies

What the Reports module actually contains, what it calls, and what internal engine
produces it. Traced from `backend/Routes/report.routes.js` and
`frontend/src/components/monthlyInsights/` outwards.

**The Report is the externally consumed result.** One document, one endpoint, one
frontend hook. **The Analytics Engine is the internal computation pipeline that produces
it** — five Mongo queries, six analyzers, six score calculators, one aggregation, no
HTTP boundary of its own.

<a name="trace-report-dependencies-a-report-api-inventory"></a>

### A. Report API inventory

| API ID | Method | Endpoint | Route mount | Backend handler | Frontend caller | Consumer | Status |
|---|---|---|---|---|---|---|---|
| REPORT-01 | GET | `/report` | `app.use("/report", apiLimiter, reportRoutes)` | `reportController.getReport` | `getReport` in `reportApi.js` | `useReport()` → `MonthlyInsightPage.js` | Actively used |

**That is the entire backend surface.** `report.routes.js` declares one route. There is
no create, update, delete, list, or per-section endpoint — the report is always read as
one whole object, never partially fetched or partially written.

| Operation | Endpoint? |
|---|---|
| Read the report | Yes — REPORT-01 |
| Manual refresh | No — synchronization happens as a side effect of Expense, Income, or Budget mutations (FLOW-02) |
| Create/update/delete | No public endpoint — the document is written only by the engine itself |
| Per-section fetch (e.g. just `financialHealth`) | No — the object is monolithic |

### B. Frontend Report consumption inventory

| UI ID | Page/component | Reads | Network request | State owner | Renders |
|---|---|---|---|---|---|
| R-1 | `MonthlyInsightPage.js` | whole report | `GET /report` (via hook) | `useReport()` | Mounts 4 child sections, each passed a `?? {}`-defaulted slice |
| R-2 | `Header.js` | `summary.*` | none (prop) | — | Total spent, daily average, top category, month-over-month change; owns an unrelated inline budget-edit modal |
| R-3 | `BudgetIntelligence.js` | `budgets`, `budgets.budgetInsights` | none (prop) | — | Utilization bar, one priority-ordered insight message |
| R-4 | `SpendingInsights.js` | `categories.monthly`, `habits.monthly.microSpending`, `habits.monthly.weekendVsWeekday` | none (prop) | — | Top category, micro-spending panel, weekend/weekday panel |
| R-5 | `OverallInsight.js` | `categories.monthly.biggestJump`, `budgets.currentStreak`, `spending.stability.coefficientOfVariation` | none (prop) | — | Spending jump card, streak card, an independently-computed "Stability Score" — see D below |

**Five UI surfaces, one network request.** Every section is a pure prop consumer of the
one `useReport()` result; nothing re-fetches or fetches independently.

| Property | Value |
|---|---|
| Query key | `queryKeys.reports.all` — `["reports"]`, no parameters, one cache entry per user session |
| Client cache | TanStack Query defaults — `staleTime` 5 min, `gcTime` 30 min, `retry` 1, `refetchOnWindowFocus` false |
| Loading state | `<Spinner/>` only — no skeleton, no partial-section render |
| Error state | One message, `"Failed to load report."` — identical text for a network error and a 500 |
| Empty state | Not distinguished from error — `error \|\| !report` is a single branch |
| Manual refresh control | **None** — the page has no refresh button; the report only changes when a mutation elsewhere triggers FLOW-02 |

<a name="trace-report-dependencies-c-analytics-engine-component-inventory"></a>

### C. Analytics Engine component inventory

Every module below is invoked exclusively from `backend/analytics/reportGenerator.js`.
None has an HTTP route of its own.

| Component | File | Function | Inputs | Outputs | Side effects |
|---|---|---|---|---|---|
| Orchestrator | `analytics/reportGenerator.js` | `generateReport(userId)` | `userId` | assembled report object | none — pure orchestration, calls `createAnalyticsContext` then every analyzer |
| Dead duplicate | `analytics/generateReport.js` | `generateReport` (same name, unused) | — | — | **Not required anywhere** — grep-confirmed; contains stale commented-out debug code and a differently-shaped, also-buggy `healthAnalyzer` call |
| Context builder | `analytics/analyticsContext.js` | `createAnalyticsContext(userId)` | `userId` | normalized context (see Table D) | 5 parallel Mongo reads via `Promise.all` |
| Data provider | `analytics/dataProvider.js` | `getCurrentMonthExpenses`, `getPreviousMonthExpenses`, `getCurrentYearExpenses`, `getPreviousYearExpenses`, `getAllBudgets` | date ranges, `userId` | expense/budget arrays | delegates to `fetchExpense` / `fetchBudgets` |
| Analyzer | `analytics/analyzers/spendingAnalyzer.js` | `analyze(currentMonthExpenses, options)` | month's expenses | totals, daily average, weekly coefficient-of-variation stability | none |
| Analyzer | `analytics/analyzers/budgetAnalyzer.js` | `analyze({history, spending, daysInMonth})` | budget history, spending report | utilization, status, streak, linear-projection forecast | none |
| Analyzer | `analytics/analyzers/categoryAnalyzer.js` | `analyze(current, previous)` | expense arrays (run twice: monthly, yearly) | top/least category, distribution, concentration index, growth | none |
| Analyzer | `analytics/analyzers/trendAnalyzer.js` | `analyze({trendData, currentMonthExpenses, previousMonthExpenses})` | trend windows + month arrays | daily/weekly/monthly/quarterly comparisons, direction | none |
| Analyzer | `analytics/analyzers/habitAnalyzer.js` | `analyze(expenses, config)` | expense array (run twice: monthly, yearly) | weekend/weekday split, micro-spending, impulse spending, subscriptions, shopping frequency | none |
| Analyzer | `analytics/analyzers/healthAnalyzer.js` | `analyze({budget, category, spending, trend, habits})` | 5 analyzer outputs | `{scores, overall, dataCompleteness, risk, signals}` | none — **receives `habits` always empty, see Finding F1** |
| Score calculator | `analytics/analyzers/scoreCal/budgetScore.js` | `calculateBudgetScore` | budget report | `{score, normalizedScore, breakdown}` | none |
| Score calculator | `analytics/analyzers/scoreCal/categoryScore.js` | `calculateCategoryScore` | category report | `{score, normalizedScore, breakdown}` | none |
| Score calculator | `analytics/analyzers/scoreCal/spendingScore.js` | `calculateSpendingScore` | spending report | `{score, normalizedScore, breakdown}` | none |
| Score calculator | `analytics/analyzers/scoreCal/trendScore.js` | `calculateTrendScore` | trend report | `{score, normalizedScore, breakdown}` | none |
| Score calculator | `analytics/analyzers/scoreCal/habitScore.js` | `calculateHabitScore` | habit report | `{score, normalizedScore, breakdown}` | none — always computes from a stub given Finding F1 |
| Score calculator | `analytics/analyzers/scoreCal/healthScore.js` | `calculateStabilityScore`, `calculateHealthScore`, `calculateRiskLevel` | all 6 analyzer/score outputs | stability score, weighted overall, risk label | none |
| Insights | `Services/BudgetServices/budgetInsight.service.js` | `generateBudgetInsights(budgetReport)` | budget report | one priority-ordered `{type, title, message, tip}` | none |
| Assembler | `analytics/reportAssembler.js` | `assembleReport({...})` | every analyzer/score output | final report schema (Table below) | none — pure shaping, no I/O |
| Legacy config | `analytics/analyzers/config/scoringRules.js` | — | — | — | **Dead** — different, incomplete weight set than the live `scores/healthRules.js`; nothing requires it |

**Final assembled schema** (`reportAssembler.assembleReport`'s return value — this is the
exact object cached in Redis, persisted in Mongo, and returned to the frontend):

```
{ metadata, summary, spending, budgets, categories: { monthly, yearly },
  trends, habits: { monthly, yearly }, financialHealth, forecast }
```

<a name="trace-report-dependencies-d-data-dependency-inventory"></a>

### D. Data dependency inventory

| Query | File/function | Filter | Range | Notes |
|---|---|---|---|---|
| Current month expenses | `dataProvider.getCurrentMonthExpenses` → `fetchExpense` | `{userId, expenseDate: {$gte, $lte}}` | 1st of month, local midnight, to last day of month | inclusive both ends |
| Previous month expenses | `dataProvider.getPreviousMonthExpenses` | same shape | previous calendar month | |
| Current year expenses | `dataProvider.getCurrentYearExpenses` | same shape | Jan 1 – Dec 31, local | |
| Previous year expenses | `dataProvider.getPreviousYearExpenses` | same shape | prior Jan 1 – Dec 31 | |
| All budgets | `dataProvider.getAllBudgets` → `fetchBudgets` | `{userId}`, projected `{month, budget, spent, _id: 0}` | all months on record | sorted by `MONTH_ORDER` from `chartConstants` |

All five run inside one `Promise.all` in `createAnalyticsContext`. Every query is scoped
by `userId` — no cross-account read path exists anywhere in the engine.

**Analytics Context schema** (`createAnalyticsContext`'s return value):

| Field | Type | Source | Notes |
|---|---|---|---|
| `currentMonthExpenses` | array | query 1 | wrapped in `asArray()` |
| `previousMonthExpenses` | array | query 2 | |
| `currentYearExpenses` | array | query 3 | |
| `previousYearExpenses` | array | query 4 | |
| `budgetHistory` | array | query 5 + derived `currentMonthEntry` | current month's `spent` is independently summed from expenses (`sumExpenses`), **not** read from the Budget document's own `spent` field |
| `trendData` | object | derived, local server time | today/yesterday/week/quarter windows; pools current+previous year before filtering (documented in-code as a year-boundary fix) |
| `daysInMonth` | number | `new Date(y, m+1, 0).getDate()` | |

**Not returned:** `lastExpenseUpdate`, `lastBudgetUpdate` — `reportGenerator.js`
references both via `?? null`, and since the context never sets them, both metadata
fields are always `null` in every generated report.

### E. Cache inventory

| Cache | Key | TTL | Read path | Write path | Failure behaviour |
|---|---|---|---|---|---|
| Redis report cache | `report:<userId>` | 3600 s | `reportService.getReport` — checked first | `reportService.getReport` (after Mongo fallback or engine run) and `refreshReport` | `get`'s `JSON.parse` is inside the same try/catch as the Redis call — a corrupted value degrades to a cache miss, not a crash; any Redis error is caught and swallowed everywhere it's touched |
| Mongo `FinancialReport` | `{user: userId}`, unique | none (persistent) | `getReport` on a Redis miss — served **as-is**, not recomputed | `findOneAndUpdate(... upsert: true)` in both `getReport` (on a true miss) and `refreshReport` | no transaction; the upsert always runs |
| TanStack Query client cache | `["reports"]` | staleTime 5 min / gcTime 30 min | `useReport()` | invalidated by every Expense/Budget mutation's `onSuccess`, and — harmlessly — by Income mutations too | `retry: 1`, no background refetch on focus |

No cache-stampede protection exists at any layer: concurrent cache-miss computations or
concurrent `refreshReport` calls for the same user each run their own full recompute and
each overwrite Mongo/Redis independently.

### F. Cross-links to existing module documentation

| Report touches | Nature | Documented in |
|---|---|---|
| `ExpenseModel` | Read-only, 4 date-ranged queries per report | [Expense set](../expense/README.md) |
| `BudgetModel` | Read-only, all-months query | [Budget set](../budget/README.md) |
| `IncomeModel` | Not read by the current analytics context | [Income set](../income/README.md) — income mutations still synchronize the report |
| `chartConstants.MONTH_ORDER` | Shared sort order for budget history | [Charts set](../charts/README.md) |
| Expense mutations (add/edit/delete) | Use reserved, revision-fenced synchronization — see [FLOW-02](compute.md#refresh-after-a-mutation) | [Expense APIs](../expense/README.md) |
| Budget mutations (set/update) | Use reserved, revision-fenced synchronization — see [FLOW-02](compute.md#refresh-after-a-mutation) | [Budget APIs](../budget/README.md) |
| `cron/recurringJob.js` | Also calls `refreshReport` — a sixth, non-HTTP trigger | not yet part of this module's scope; noted here as a caller only |
| ML Service / SIA | **Not called anywhere in this module** — confirmed by tracing every analyzer and score calculator; no HTTP client, no queue, no model artifact referenced | out of scope |

### G. Layers that do not exist

Stated explicitly because their absence is part of the module's actual shape:

- No per-section report endpoint — the object is always read or written whole
- No manual "refresh my report" UI control
- No ML or SIA call anywhere in the generation pipeline
- No budget-cache layer (Budget has none either — consistent with the Budget module)
- No cache-stampede lock or request coalescing
- No transaction wrapping the Mongo upsert and the Redis write
- No per-analyzer error isolation — one analyzer throwing aborts the entire engine run
