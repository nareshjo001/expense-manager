[Expenses and recurring payments](README.md) / [API guides](../README.md)

# Find and group expenses

- [Last week](#last-week)
- [Current month by category](#current-month-by-category)
- [Current year by category](#current-year-by-category)
- [Search a date range](#search-a-date-range)

## Last week

Reference API-01

`GET /expense/last-week`

### Request overview

| | |
|---|---|
| **Endpoint** | `GET /expense/last-week` |
| **Auth** | Bearer JWT, validated on every request |
| **Server cache** | Redis · one key per user · 5 min TTL |
| **Database** | MongoDB · one 42-day range query |
| **Client cache** | TanStack Query · 5 min stale time |
| **Returns** | `data`, `previousData`, `weeklyData` — all from that one query |

A valid **cache hit** returns the saved data without another MongoDB read.
**Cache miss** runs the full path and writes the result back for five minutes.

After the client cache, two consumers run **in parallel** — the insights engine and the
expense list. The list is built from `data` alone and never waits on insights.

### Implementation

#### Happy path

The page mounts with `filter === ''`, which `resolveExpenseMode` maps to mode
`"lastWeek"`. `useExpensesQuery` issues the request under the key
`["expenses","list",{mode:"lastWeek"}]`; the shared axios instance attaches the bearer
token from `localStorage`.

Server side, `apiLimiter` runs first, then the router matches, then `verifyToken` sets
`req.userId`. The controller reads Redis; on a miss it validates the user, computes four
date bounds, and performs **one** 42-day `find().lean()` against the
`{ userId, expenseDate }` index. That single result set is sliced in memory into three
datasets, written back to Redis, and returned as one JSON body.

#### Cache-hit and cache-miss behaviour

The Redis lookup is a real branch point, and it sits **before** user validation.

**Hit** — returns immediately with `message: "Success (cached)"` and the three datasets
spread from the cached payload. User validation, the MongoDB read, the transformation
and the cache write are all skipped. The response is otherwise identical, so the client
cannot tell a hit from a miss except via `message`.

**Miss** — user validation → `getLastWeekQueryDates()` → single MongoDB read → in-memory
split → `setCache(key, payload, 300)` → `message: "Success"`.

Cache writes also register the key in a per-user set (`cachekeys:<userId>`), which
`clearUserExpenseCache` uses to invalidate everything for that user after an add, edit,
delete, or recurring-expense cron run.

#### Request and response

```http
GET /expense/last-week HTTP/1.1
Authorization: Bearer <jwt>
```

```jsonc
{
  "message": "Success",              // "Success (cached)" on a Redis hit
  "data":          [ /* Expense[] — last 7 days, newest first */ ],
  "previousData":  [ /* Expense[] — days 8–14, newest first  */ ],
  "weeklyData":    [ { "week": "2026-07-20", "total": 4820 } ],
  "success": true
}
```

`Expense` documents are lean Mongo objects: `_id`, `userId`, `id`, `expenseName`,
`expenseCategory`, `expenseAmount`, `expenseDate`, `expenseDescription`, `isRecurring`.
`data` and `previousData` are `filter` + `sort` slices; `weeklyData` is `bucketByWeek`
over the whole 42-day window (Monday week starts, ISO date labels).

#### Frontend consumption

**Insights path.** A `useEffect` in `ExpensesPage` calls `notifyInitialLoad(data,
previousData, weeklyData)` on each successful fetch while `filter === ''`.
`overallSpend` totals both windows, `buildWeeklyBaseline` derives mean/σ/volatility from
`weeklyData` (needs ≥ 5 buckets, else `null`), and the change threshold is
`clamp(volatility, 0.25, 0.60)` — or a flat `0.30` with no baseline. Only when
`|Δ| ÷ previousTotal ≥ threshold` does `detectExpenseAnomaly` run, classifying the week
as `single`, `double`, or `cluster` dominance. The result renders through
`expenseInsightTemplates.LAST_7_DAYS_SUMMARY` into `<InlineExpenseInsight/>`.

**List path.** `data` alone is grouped as `{ 'Last Week Expenses': data }`, totalled with
a `reduce`, and rendered as one `<ExpenseItem/>` per expense.

#### Exceptions, empty and loading states

| Tag | Condition | Where | Result |
|---|---|---|---|
| E1 | > 150 req / 15 min | `apiLimiter` | `429` `{ success:false, message:"Too many requests…" }` |
| E2 | Missing/malformed/expired JWT | `verifyToken` | `401` — client interceptor calls `forceReauth()` |
| E3 | User record missing | `UserModel.findById → null` | `401 "User does not exist"` — **skipped on a cache hit** |
| E4 | MongoDB read failure | controller `catch` | `500 "Internal Server Error"` |
| E5 | Redis failure — read **or** write | `getCache()` and `setCache()` | Both swallow their own errors. A failed read degrades to a miss; a failed write leaves nothing cached. Neither surfaces. |
| E6 | Query error | `ExpensesPage` | Renders "No Expenses" — no error branch exists |
| — | No expenses in window | — | `200` with `data: []` |
| — | Fetch in flight | `expensesQuery.isLoading` | Animated loading dots |

Empty state: `data: []` → `groupedExpenses` stays `{}` → the page renders "No Expenses".
`overallSpend` returns `null` for an empty array, so no insight card is rendered.

<a name="last-week-files-involved"></a>

### Files involved

| Layer | File | Function / export | Purpose |
|---|---|---|---|
| Route mount | `frontend/src/components/landingPage/LandingPage.js` | `<Route path="/">` | Renders `ExpensesPage` as the default authenticated view |
| Page | `frontend/src/components/expensesHandling/ExpensesPage.js` | `ExpensesPage` | Owns filter state, triggers insights, renders list and states |
| Query hook | `frontend/src/hooks/queries/useExpensesQuery.js` | `useExpensesQuery`, `resolveExpenseMode` | Maps filter mode → key + query fn |
| Cache key | `frontend/src/query/queryKeys.js` | `queryKeys.expenses.list` | `["expenses","list",{mode:"lastWeek"}]` |
| Client cache | `frontend/src/query/queryClient.js` | `queryClient` | staleTime 5 min, gcTime 30 min, retry 1 |
| API client | `frontend/src/api/expenseApi.js` | `getLastWeekExpenses` | `GET /expense/last-week` with abort signal |
| Interceptors | `frontend/src/api/axios.js` | `api` | Attaches bearer token; routes errors to `handleApiError` |
| Error handling | `frontend/src/api/handleApiError.js` | `handleApiError`, `forceReauth` | Global 401 / 429 / 409 handling |
| Server mount | `backend/server.js` | `app.use("/expense", …)` | Applies `apiLimiter` ahead of the router |
| Rate limit | `backend/utils/rateLimiter.js` | `apiLimiter` | 150 req / 15 min |
| Route | `backend/Routes/expense.routes.js` | `router.get('/last-week', …)` | `verifyToken` → `lastWeekExpense` |
| Auth | `backend/Middlewares/Auth.js` | `verifyToken` | Verifies JWT, sets `req.userId` |
| Controller | `backend/Controllers/GetExpenseControllers/lastweekexpense.js` | `lastWeekExpense` | Orchestrates cache, query, transform, response |
| Data access | `backend/Controllers/GetExpenseControllers/fetchExpenses.js` | `fetchExpense` | Shared inclusive date-range read |
| Date helper | `backend/Services/HelperServices/datecal.service.js` | `getLastWeekQueryDates` | `now`, −7 d, −14 d, −42 d |
| Transform | `backend/Services/HelperServices/getexpense.service.js` | `sortDescending`, `sortAscending`, `bucketByWeek` | Ordering and weekly bucketing |
| Cache | `backend/utils/expenseCache.js` | `getCache`, `setCache`, `clearUserExpenseCache` | Redis read/write + per-user invalidation set |
| Redis | `backend/config/redis.js` | `redisClient` | Best-effort client; errors logged, not thrown |
| Models | `backend/config/Schemas.js` | `ExpenseModel`, `UserModel` | `expenseSchema.index({ userId: 1, expenseDate: 1 })` |
| Insights ctx | `frontend/src/components/contexts/ai-contexts/ExpenseInsightsContext.js` | `notifyInitialLoad` | Entry point into the insights engine |
| Insights rule | `frontend/src/insights-engine/rules/overallSpend.js` | `overallSpend` | Week-over-week comparison + threshold |
| Baseline | `frontend/src/insights-engine/learning/thresholdAdapter/buildWeeklyBaseline.js` | `buildWeeklyBaseline` | Mean / σ / volatility from `weeklyData` |
| Statistics | `frontend/src/insights-engine/statistics/statsCalculation.js` | `findMean`, `findVariance` | Shared statistical helpers |
| Anomaly | `frontend/src/insights-engine/knowledge/anomalyDetection.js` | `detectExpenseAnomaly` | single / double / cluster dominance |
| Template | `frontend/src/insights-engine/templates/expenseTemplates.js` | `expenseInsightTemplates.LAST_7_DAYS_SUMMARY` | Payload → text + severity |
| Insight UI | `frontend/src/components/insights/InlineExpenseInsight.js` | `InlineExpenseInsight` | Spending Overview card |
| List UI | `frontend/src/components/expensesHandling/ExpenseItem.js` | `ExpenseItem` | One row per expense |

<a name="last-week-current-implementation-observations"></a>

### Current implementation observations

Recorded as found. Nothing here is changed by this document.

**Summary:** Correctness 5 · Security / operational 2 · Reliability 1 · Maintainability 2
— plus the two lower-impact maintainability notes listed after the table.

| # | Observation | Classification |
|---|---|---|
| 1 | **The rate limiter executes before `verifyToken`.** `app.use("/expense", apiLimiter, expenseRouter)` puts `apiLimiter` ahead of the router, so it runs before any auth middleware. | Correctness |
| 2 | **The limiter therefore always falls back to IP keys.** `keyGenerator: (req) => req.userId \|\| ipKeyGenerator(req.ip)` — `req.userId` is still `undefined` at that point, so the user branch is never taken. The comment in `server.js` states the opposite. Applies to every group mounted this way: `/api`, `/expense`, `/bills`, `/ml`, `/report`, `/chart`, `/income`. | Security / operational |
| 3 | **`trust proxy` is not set.** Behind a reverse proxy or load balancer, `req.ip` resolves to the proxy, so every user shares a single 150-request bucket. | Security / operational |
| 4 | **Redis failures are swallowed on both read and write.** `getCache` catches and returns `null`; `setCache` catches and logs. A failed read degrades the endpoint to cache-miss behaviour; a failed write silently leaves nothing cached, so the next request pays full cost again. Good for availability, but the degradation is invisible — no metric, no alert. | Reliability |
| 5 | **The cache lookup precedes user-existence validation.** `getByCategory` and `getByCustom` both validate first. Here a warm cache returns `200` for a user whose record no longer exists, until the 300 s TTL expires. | Correctness |
| 6 | **The frontend has no distinct API error state.** `ExpensesPage` reads `isLoading` but never `isError`. On failure `data` is `undefined`, `backendExpenses` falls back to `[]`, and the page renders "No Expenses" — indistinguishable from a genuinely empty week. 401 is the one exception, intercepted globally by `handleApiError` → `forceReauth()`. | Correctness |
| 7 | **`scope: "LAST_7_DAYS"` is passed but unused.** `ExpenseInsightsContext` sends it into `overallSpend`, which never reads it; the returned `type` is hardcoded to `"LAST_7_DAYS_SUMMARY"`. | Maintainability |
| 8 | **`weeklyData` default types disagree.** `notifyInitialLoad` defaults it to `{}` (object) while `overallSpend` and `buildWeeklyBaseline` default to `[]`. The `Array.isArray` guard makes this safe today, but the contract is ambiguous. | Maintainability |
| 9 | **The current partial week feeds the volatility baseline.** A 42-day window yields 6–7 `bucketByWeek` buckets, of which the newest and oldest are almost always partial. Those partial totals set the mean and σ behind the adaptive threshold, biasing it low. | Correctness |
| 10 | **Date windows are rolling, not calendar-aligned.** `getLastWeekQueryDates` derives bounds from `new Date()` without normalising time-of-day, so "last 7 days" is a rolling 168-hour window. `bucketByWeek` normalises to Monday 00:00 — the two groupings do not share boundaries. | Correctness |

Also noted, lower impact:

- `sortAscending(allExpenses)` before `bucketByWeek` is redundant — `bucketByWeek` builds a
  keyed object and sorts its own output. The call mutates `allExpenses` in place; harmless
  today only because nothing reads it afterwards. *(Maintainability)*
- Cached and fresh responses differ only in `message` (`"Success (cached)"` vs `"Success"`).
  No client code branches on this. *(Maintainability)*

**Related expense queries**
`GET /expense/by-category?period=thismonth`, `GET /expense/by-category` (default year),
`GET /expense/search?startDate&endDate`.

## Current month by category

Reference API-02

`GET /expense/by-category?period=thismonth`

> **This is the route's one API document.** `/expense/by-category` has exactly one
> controller, `getByCategory`, and — under this corpus's coverage rules — exactly one API
> workflow document: this one. This document covers the `period === 'thismonth'` branch;
> the else branch is documented separately as a **non-API branch document**,
> [BRANCH-01](#current-year-by-category) — not a second API workflow for this route.
> Everything up to the branch point is identical between the two.

<a name="current-month-by-category-request-overview"></a>

### Request overview

| | |
|---|---|
| **Endpoint** | `GET /expense/by-category?period=thismonth` |
| **Auth** | Bearer JWT, validated on every request |
| **Server cache** | Redis · `category:<userId>:thismonth` · 5 min TTL |
| **Database** | MongoDB · one ~4-month range query |
| **Client cache** | TanStack Query · 5 min stale time |
| **Returns** | `data` (this month by category), `pastThreeMonths` (3 prior months) |

**The one structural difference from API-01:** this controller calls
`UserModel.findById` **before** it reads the cache. On `/last-week` the order is
reversed. The category view validates the user before checking the cache.

### Implementation

#### Happy path

Choosing **Filter By → Category** sets `filter === 'bycategory'` and reveals a second
select; choosing **This Month** sets `period === 'thismonth'`. Only then does
`resolveExpenseMode` return `enabled: true`, so nothing is fetched while the period is
still blank. The query key is `["expenses","list",{mode:"category",period}]` — the
period is part of the key, so switching to This Year is a separate cache entry.

Server side the middleware chain is identical to API-01. Inside `getByCategory` the
user is validated first, then `getCache` is called with
`` `category:${req.userId}:${req.query.period || 'year'}` ``. On a miss the controller
computes the current month's bounds plus a `threeMonthsAgo` anchor, and issues **one**
`find().lean()` covering the whole span. `groupByMonth` builds the three-month history
from that same result set, the current month is filtered out of it, sorted newest first,
and grouped by category.

#### Cache-hit and cache-miss behaviour

**Hit** — returns immediately with `message: "Success (cached)"`, spreading `data` and
`pastThreeMonths` from the cached payload. The query, the transform and the cache write
are skipped. The user has already been validated at this point, so a stale cache can
never answer for a deleted account — unlike API-01.

**Miss** — month bounds → one ~4-month `find()` → `groupByMonth` → filter → sort → group
by category → `setCache(key, payload, 300)` → `message: "Success"`.

Cache keys are registered in the per-user set `cachekeys:<userId>`, so
`clearUserExpenseCache` invalidates this entry alongside every other expense cache after
an add, edit, delete or recurring-expense cron run.

#### Request and response

```http
GET /expense/by-category?period=thismonth HTTP/1.1
Authorization: Bearer <jwt>
```

```jsonc
{
  "message": "Success",              // "Success (cached)" on a Redis hit
  "data": {                          // object, NOT an array
    "Food":      [ /* Expense[] */ ],
    "Transport": [ /* Expense[] */ ]
  },
  "pastThreeMonths": [
    { "month": "2026-6", "categories": { "Food": [ /* Expense[] */ ] } },
    { "month": "2026-5", "categories": { } },
    { "month": "2026-4", "categories": { } }
  ],
  "success": true
}
```

`data` is a plain object keyed by `expenseCategory`, defaulting to `"Others"` when a
document has no category. `pastThreeMonths` always holds exactly three entries, newest
first, even when a month has no expenses.

#### Frontend consumption

**Insights path.** `notifyFilterApplied(data, pastThreeMonths, period)` runs on each
successful fetch while `filter === 'bycategory'`. `categorySpend` totals every category
and `findTopAndDominantCategory` picks the highest; for this branch a category is
*dominant* only at **≥ 35 %** of the month's total. When one is dominant,
`habitOrSpike` compares it against the mean ± σ of the same category across
`pastThreeMonths` (with a ₹1000 floor below which everything is reported as neutral),
and `detectMicroTransactions` flags the busiest category when it has ≥ 6 items and ≥ 50 %
of them sit at or under 60 % of that category's mean. Output renders through
`THIS_MONTH_CATEGORY_SUMMARY`.

**List path.** The response object is used directly as `groupedExpenses`; one `reduce`
per category produces `categoryTotals`, and each category renders as its own block with
its own total. This path never touches `pastThreeMonths`.

#### Exceptions, empty and loading states

| Tag | Condition | Where | Result |
|---|---|---|---|
| E1 | > 150 req / 15 min | `apiLimiter` | `429` |
| E2 | Missing/malformed/expired JWT | `verifyToken` | `401` — interceptor calls `forceReauth()` |
| E3 | User record missing | `UserModel.findById → null` | `401` — checked **before** the cache read |
| E4 | MongoDB read failure | controller `catch` | `500` |
| E5 | Redis failure — read **or** write | `getCache()` / `setCache()` | Swallowed; degrades to a permanent miss |
| E6 | Query error | `ExpensesPage` | Renders "No Expenses" — no error branch |
| — | No expenses this month | — | `200` with `data: {}` |
| — | Period not yet chosen | `resolveExpenseMode` | Query stays disabled; nothing is fetched |
| — | Fetch in flight | `expensesQuery.isLoading` | Animated loading dots |

Empty state: `data: {}` → `Object.keys(...).length === 0` → the page renders "No
Expenses". `categorySpend` returns `null` for an empty object, so no insight card
appears.

<a name="current-month-by-category-files-involved"></a>

### Files involved

Identical to API-01 except for the rows below; see
[api-01-last-week.md](#last-week-files-involved) for the shared middleware,
axios, query-client and model layers.

| Layer | File | Function / export | Purpose |
|---|---|---|---|
| Page | `frontend/src/components/expensesHandling/ExpensesPage.js` | `ExpensesPage` | Owns both selects; renders one block per category |
| Query hook | `frontend/src/hooks/queries/useExpensesQuery.js` | `resolveExpenseMode` | Mode `'category'`, enabled only once `period` is set |
| API client | `frontend/src/api/expenseApi.js` | `getExpensesByCategory` | `GET /expense/by-category?period=…` |
| Route | `backend/Routes/expense.routes.js` | `router.get('/by-category', …)` | `verifyToken` → `getByCategory` |
| Controller | `backend/Controllers/GetExpenseControllers/getbycategory.js` | `getByCategory` | User check → cache → month + history query → group |
| Transform | `backend/Services/HelperServices/getexpense.service.js` | `groupByMonth`, `groupByCategoryHelper`, `sortDescending` | History by month, current month by category |
| Insights ctx | `frontend/src/components/contexts/ai-contexts/ExpenseInsightsContext.js` | `notifyFilterApplied` | Entry point for the category insight |
| Insights rule | `frontend/src/insights-engine/rules/categoryPatterns.js` | `categorySpend`, `findTopAndDominantCategory`, `habitOrSpike`, `detectMicroTransactions` | Dominance, spike-vs-habit, micro-spend |
| Template | `frontend/src/insights-engine/templates/expenseTemplates.js` | `expenseInsightTemplates.THIS_MONTH_CATEGORY_SUMMARY` | Payload → text + severity |

### Current implementation observations

**Summary:** Correctness 3 · Security / operational 2 · Reliability 1 · Maintainability 2

Observations 1–3 (rate limiter ordering, IP-key fallback, `trust proxy`) and the Redis and
frontend-error-state findings are shared with API-01 and are not repeated in full here —
see [api-01-last-week.md](#last-week-current-implementation-observations).

| # | Observation | Classification |
|---|---|---|
| 1 | **`habitOrSpike` can return `null` but its result is destructured unconditionally.** `const { isConsistent, … } = habitOrSpike(dominant, pastThreeMonths)` throws a `TypeError` if `pastThreeMonths` has fewer than 3 entries. Safe today only because the backend always emits exactly three, including on a cache hit — but nothing enforces that contract. | Correctness |
| 2 | **The ₹1000 floor is absolute, not relative.** Any dominant category under ₹1000 is reported as neither consistent nor a spike, regardless of how far it deviates from its own history. Low-spend users therefore never see the second insight line. | Correctness |
| 3 | **`groupByMonth` recomputes its own window.** It derives months −1…−3 from `new Date()` rather than from the range it was handed, so it silently depends on the caller having fetched at least that far back. The two are consistent today only by coincidence of both reading `now`. | Correctness |
| 4 | **Rate limiter runs before `verifyToken`**, so it always falls back to IP keys. | Security / operational |
| 5 | **`trust proxy` is unset**, so behind a proxy every user shares one bucket. | Security / operational |
| 6 | **Redis failures are swallowed on both read and write**, degrading silently to a permanent cache miss. | Reliability |
| 7 | **The frontend has no distinct API error state** — a failed query renders as "No Expenses". | Maintainability |
| 8 | **The period value is trusted as a cache-key component.** `req.query.period` goes straight into `` `category:${userId}:${period || 'year'}` `` with no allow-list. Only `thismonth` changes behaviour, so any other string produces a distinct cache entry holding identical yearly data — unbounded key growth per user, bounded only by the 5-minute TTL. | Maintainability |

## Current year by category

Reference BRANCH-01

`GET /expense/by-category` — the else branch of `getByCategory`

> **Reclassified during the repository-wide API coverage gate.** This document was
> previously numbered API-03. Under the binding coverage rule that every source
> endpoint maps to **exactly one** API document, `GET /expense/by-category` cannot have
> two — [API-02](#current-month-by-category-request-overview) is that route's
> one API workflow document. This file is **not** an API workflow: it documents a second
> response branch of the same endpoint, cross-linked from API-02, and is excluded from
> the corpus's API-workflow and source-endpoint counts. It is retained as a standalone
> document (rather than merged into API-02) because the two branches differ enough —
> date window, transform pass, insight rules — to be worth reading independently.

> **Shared endpoint, not a separate one.** Same route, same controller and same
> middleware as [API-02](#current-month-by-category). The backend special-cases only
> `period === 'thismonth'`; **every other value falls through here**, including the UI's
> `'thisyear'` and a request with no `period` at all. This document covers that else
> branch.

### Request overview

| | |
|---|---|
| **Endpoint** | `GET /expense/by-category` (any period ≠ `thismonth`) |
| **Auth** | Bearer JWT, validated on every request |
| **Server cache** | Redis · `category:<userId>:thisyear` · 5 min TTL |
| **Database** | MongoDB · one calendar-year query (Jan 1 → Dec 31) |
| **Client cache** | TanStack Query · 5 min stale time |
| **Returns** | `data` (the year by category), `pastThreeMonths: []` |

### What actually changes versus API-02

The monthly and yearly branches use the same route. The period affects these steps.

| Stage | This-month branch (API-02) | Yearly branch (API-03) |
|---|---|---|
| **Cache key** | `category:<userId>:thismonth` | `category:<userId>:thisyear` (or `…:year` when `period` is absent) |
| **07 Date window** | 1st of 3 months ago → end of this month (~4 months) | `new Date(y, 0, 1)` → `new Date(y+1, 0, 0, 23:59:59.999)`, i.e. Jan 1 → Dec 31 |
| **08 Transform** | `groupByMonth` builds the history, then the current month is filtered out, sorted and grouped | No monthly pass at all — the whole range is sorted newest-first and grouped by category |
| **09 Response** | `pastThreeMonths` holds 3 entries | `pastThreeMonths` is `[]` — `history` is initialised empty and never written on this branch |
| **11 Insights** | Dominance ≥ 35 % → `habitOrSpike` + `detectMicroTransactions` | Dominance *level* (Strong / Moderate / Balanced) → `yearlyCategoryStablity` + `yearlyCategoryConcentration` |

Everything else — middleware order, user-validation-before-cache, the hit/miss branch,
the client cache, and the list rendering — is unchanged.

#### Insight rules on this branch

`findTopAndDominantCategory` returns a `dominanceLevel` rather than a nullable dominant
category: **Strong** at ≥ 40 %, **Moderate** at 25–40 %, otherwise **Balanced**. Two
optional signals may be added:

- `yearlyCategoryStablity` flattens the response, regroups it by month **and** category,
  and counts the months in which the top category was ≥ 20 % of that month's spend. Four
  or more such months is `MEDIUM`; eight or more is `HIGH`.
- `yearlyCategoryConcentration` sums the top two categories' share. **High** at ≥ 67 %,
  **Moderate** at ≥ 52 %, otherwise dropped. The template suppresses this line entirely
  when dominance is already Strong.

#### Request and response

```http
GET /expense/by-category?period=thisyear HTTP/1.1
Authorization: Bearer <jwt>
```

```jsonc
{
  "message": "Success",              // "Success (cached)" on a Redis hit
  "data": {
    "Food":      [ /* Expense[] across the whole year */ ],
    "Transport": [ /* Expense[] */ ]
  },
  "pastThreeMonths": [],             // always empty on this branch
  "success": true
}
```

#### Exceptions, empty and loading states

Identical to API-02 — E1 `429`, E2 `401` token, E3 `401` user (checked before the cache),
E4 `500`, E5 Redis swallowed on read and write, E6 error rendered as an empty result.

### Files involved

Same as [API-02](#current-month-by-category-files-involved), with these insight rules
used instead of the monthly ones:

| Layer | File | Function / export | Purpose |
|---|---|---|---|
| Insights rule | `frontend/src/insights-engine/rules/categoryPatterns.js` | `yearlyCategoryStablity` | Months where the top category held ≥ 20 % share |
| Insights rule | `frontend/src/insights-engine/rules/categoryPatterns.js` | `yearlyCategoryConcentration` | Combined share of the top two categories |
| Statistics | `frontend/src/insights-engine/statistics/statsCalculation.js` | `calculateMedian` | Used by the sibling micro-transaction rule |
| Template | `frontend/src/insights-engine/templates/expenseTemplates.js` | `expenseInsightTemplates.THIS_YEAR_CATEGORY_SUMMARY` | Dominance, stability, concentration lines |

### Current implementation observations

**Summary:** Correctness 3 · Security / operational 2 · Reliability 1 · Maintainability 2

The rate-limiter, `trust proxy`, Redis and frontend-error-state findings are shared with
API-01 and API-02 and are not repeated in full — see
[api-01-last-week.md](#last-week-current-implementation-observations).

| # | Observation | Classification |
|---|---|---|
| 1 | **`stability` reports `isStable: true` even when it is not.** `yearlyCategoryStablity` returns `{ isStable: false }` when fewer than four qualifying months are found, but the caller tests `stablity ? … : null` — a truthy object — and then hardcodes `isStable: true`, leaving `level` and `stableMonths` `undefined`. The template's `stability.level` check matches neither `HIGH` nor `MEDIUM`, so no line is rendered and the bug is invisible in the UI. The payload is nonetheless wrong for anything that reads it. | Correctness |
| 2 | **The branch is a fall-through, not an explicit case.** The backend tests only `period === 'thismonth'`; the frontend's `categorySpend` tests `filterMeta === 'thisyear'` explicitly and returns `undefined` for anything else. A request with no `period` therefore gets yearly *data* from the backend but **no insight at all** from the frontend, because `categorySpend` falls off the end of its `if / else if`. | Correctness |
| 3 | **Cache key and behaviour can disagree.** `` `category:${userId}:${period \|\| 'year'}` `` produces a distinct key for every period string, but the controller treats every non-`thismonth` value identically. `?period=foo` and `?period=thisyear` return the same bytes under two different keys. | Correctness |
| 4 | **Rate limiter runs before `verifyToken`**, so it always falls back to IP keys. | Security / operational |
| 5 | **`trust proxy` is unset**, so behind a proxy every user shares one bucket. | Security / operational |
| 6 | **Redis failures are swallowed on both read and write**, degrading silently to a permanent cache miss. | Reliability |
| 7 | **The frontend has no distinct API error state** — a failed query renders as "No Expenses". | Maintainability |
| 8 | **`yearlyCategoryStablity` re-derives month keys from `expenseDate` strings** after the data has already been grouped by category, flattening and regrouping the entire year in the browser on every insight run. Correct, but it repeats work the backend could have supplied. | Maintainability |

## Search a date range

Reference API-04

`GET /expense/search?startDate&endDate`

> **Two layers are genuinely absent.** `getByCustom` never calls `getCache` or
> `setCache`, and `ExpensesPage` never notifies the insights engine for this filter.

### Request overview

| | |
|---|---|
| **Endpoint** | `GET /expense/search?startDate&endDate` |
| **Auth** | Bearer JWT, validated on every request |
| **Validation** | `expenseSearchValidation` (Joi: span <= 731d, date ordering, optional filters) |
| **Pagination** | Cursor pagination: `resolveLimit`, `decodeCursor`, `hasMore`, `nextCursor` |
| **Server cache** | **None** — direct MongoDB query, no Redis |
| **Minor units** | Derived integer units via `withMinorFieldsAll` (`expenseAmountMinorUnit`) |
| **Returns** | `data`, `hasMore`, `nextCursor`, `success: true` |

### Implementation

#### Happy path

Choosing **Filter By → Custom** sets `filter === 'custom'` and opens a modal holding two
`<input type="date">` fields. The modal stays open while either date is blank, and
`resolveExpenseMode` keeps the query `enabled: false` until both exist — so no request is
made against a half-filled range. The key is
`["expenses","list",{mode:"custom",startDate,endDate}]`, one entry per range.

Server side, the route runs `verifyToken` followed by `expenseSearchValidation` (Joi). The validator ensures:
- `startDate` and `endDate` are valid Dates and `endDate >= startDate`.
- Date span does not exceed `MAX_PERIOD_SPAN_DAYS` (731 days).
- Optional filters (`nameContains`, `category`, `minAmount`, `maxAmount`, `isRecurring`) are validated and bounded.

Inside `getByCustom`, `resolveLimit` and `decodeCursor` validate pagination parameters. The query runs via `searchExpenses` with a `limit + 1` cursor probe. Results are annotated with `annotateRecurringState`, decorated with minor units via `withMinorFieldsAll`, and sorted ascending.

#### Request and response

```http
GET /expense/search?startDate=2026-07-01&endDate=2026-07-31&limit=50 HTTP/1.1
Authorization: Bearer <jwt>
```

```jsonc
{
  "message": "Success",
  "data": [
    {
      "_id": "...",
      "expenseName": "Grocery",
      "expenseAmount": 1500,
      "expenseAmountMinorUnit": 150000,
      "expenseCategory": "Food",
      "expenseDate": "2026-07-02T00:00:00.000Z",
      "isRecurring": false
    }
  ],
  "hasMore": false,
  "nextCursor": null,
  "success": true
}
```

There is no `message: "Success (cached)"` variant on this route, because there is no
cache to hit.

#### Frontend consumption

`data` is wrapped in date groups with pagination controls when `hasMore` is true. Each expense renders as an `<ExpenseItem/>`, oldest first.

#### Exceptions, empty and loading states

| Tag | Condition | Where | Result |
|---|---|---|---|
| E1 | > 150 req / 15 min | `apiLimiter` | `429` |
| E2 | Missing/malformed/expired JWT | `verifyToken` | `401` — interceptor calls `forceReauth()` |
| E3 | User record missing | `UserModel.findById → null` | `401`, checked before the date params |
| E4 | Date order/span violation or invalid cursor | `expenseSearchValidation` / `pagination` | `400` with descriptive error |
| E5 | Database error | `getByCustom` catch | `500 Internal Server Error` |
| E5 | MongoDB read failure | controller `catch` | `500` |
| E6 | Query error | `ExpensesPage` | Renders "No Expenses" — no error branch |
| — | No expenses in range | — | `200` with `data: []` |
| — | Only one date chosen | `resolveExpenseMode` | Query stays disabled; the modal stays open |
| — | Fetch in flight | `expensesQuery.isLoading` | Animated loading dots |

Note that neither `400` can normally be reached through the UI: the query is disabled
until both dates exist, and a native date input cannot emit an unparsable value. They
guard direct API callers.

### Files involved

| Layer | File | Function / export | Purpose |
|---|---|---|---|
| Page | `frontend/src/components/expensesHandling/ExpensesPage.js` | `ExpensesPage` | Owns `startDate`/`endDate`, renders the modal and the single group |
| Range label | `frontend/src/components/imports/expensesImport.js` | `formatDateRange` | Collapses a shared month or year into one short label |
| Query hook | `frontend/src/hooks/queries/useExpensesQuery.js` | `resolveExpenseMode` | Mode `'custom'`, enabled only once both dates exist |
| Cache key | `frontend/src/query/queryKeys.js` | `queryKeys.expenses.list` | One entry per `{startDate,endDate}` pair |
| API client | `frontend/src/api/expenseApi.js` | `searchExpenses` | `GET /expense/search?startDate&endDate` |
| Interceptors | `frontend/src/api/axios.js` | `api` | Attaches bearer token; routes errors to `handleApiError` |
| Server mount | `backend/server.js` | `app.use("/expense", …)` | Applies `apiLimiter` ahead of the router |
| Route | `backend/Routes/expense.routes.js` | `router.get('/search', …)` | `verifyToken` → `getByCustom` |
| Auth | `backend/Middlewares/Auth.js` | `verifyToken` | Verifies JWT, sets `req.userId` |
| Controller | `backend/Controllers/GetExpenseControllers/getbycustom.js` | `getByCustom` | User check, date guards, range read, ascending sort |
| Data access | `backend/Controllers/GetExpenseControllers/fetchExpenses.js` | `fetchExpense` | Shared inclusive date-range read |
| Transform | `backend/Services/HelperServices/getexpense.service.js` | `sortAscending` | Oldest to newest |
| Models | `backend/config/Schemas.js` | `ExpenseModel`, `UserModel` | `expenseSchema.index({ userId: 1, expenseDate: 1 })` |
| List UI | `frontend/src/components/expensesHandling/ExpenseItem.js` | `ExpenseItem` | One row per expense |

### Current implementation observations

**Summary:** Correctness 3 · Security / operational 3 · Reliability 1 · Maintainability 2

| # | Observation | Classification |
|---|---|---|
| 1 | **The end date is parsed as UTC midnight, so the last day is effectively excluded.** `new Date("2026-07-31")` yields `2026-07-31T00:00:00Z`. Any expense stored later that day falls outside `$lte` and is silently missing from the range. A user selecting 1–31 July does not see 31 July's spending. | Correctness |
| 2 | **A reversed range is not rejected.** `startDate > endDate` passes both guards, produces an empty `$gte`/`$lte` window, and returns `200` with `data: []` — indistinguishable from a range that genuinely has no expenses. | Correctness |
| 3 | **Sort order is inverted relative to every other expense view.** This route returns oldest-first (`sortAscending`); `/last-week` and `/by-category` both return newest-first. The same `<ExpenseItem/>` list therefore reads in the opposite direction depending on the active filter, with nothing in the UI signalling the change. | Correctness |
| 4 | **No upper bound on the requested range.** A caller can ask for ten years in one request. The `{ userId, expenseDate }` index keeps the query efficient, but the response size and the JSON serialisation cost are unbounded — and, uniquely on this route, unmitigated by any cache. | Security / operational |
| 5 | **Rate limiter runs before `verifyToken`**, so it always falls back to IP keys. This matters more here than elsewhere: this is the only expense-viewing route with no cache in front of MongoDB. | Security / operational |
| 6 | **`trust proxy` is unset**, so behind a proxy every user shares one bucket. | Security / operational |
| 7 | **Every request reaches MongoDB.** No Redis layer exists on this route, so repeated identical range queries are served entirely from the database. The 5-minute TanStack cache absorbs repeats within one browser session only. | Reliability |
| 8 | **The two `400` guards are unreachable through the UI**, since the query is disabled until both dates exist and a native date input cannot emit an unparsable value. They are correct, but untested by any real user path. | Maintainability |
| 9 | **The frontend has no distinct API error state** — a failed query renders as "No Expenses", identical to an empty range. | Maintainability |
