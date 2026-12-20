[Documentation](../../README.md) / [API guides](../README.md)

# Charts

Use the [chart router](../../../backend/Routes/chart.routes.js) for endpoint names and the [chart service](../../../backend/Services/ChartServices/chart.service.js) for aggregation rules.

## Select a chart

Send an authenticated `GET` under `/chart`. The shared API limiter runs before the route's token check. A successful response contains `success: true` and a `data` array. The table shows the fields on each item.

| Request example | Data | Choose this for |
| --- | --- | --- |
| `/chart/getloggedyears` | Year numbers | The year selector. |
| `/chart/linechartbyweek?selectedYear=2026&selectedMonth=07` | `week`, `total` | A weekly trend for one month. Both parameters are required. |
| `/chart/linechartbymonth?selectedYear=2026` | `month`, `total` | A monthly trend. Months with zero spending can be absent. |
| `/chart/linechartbyyear` | `year`, `total` | All years with expense data. |
| `/chart/linechartbetweenyears?years=2025,2026` | `month` and one key per year | Side-by-side trends. Match by month label and year key. |
| `/chart/barchartbycategory?month=2026-07` | `category`, `total` | Category totals. Omitting `month` selects the current year. |
| `/chart/barchartbymonth?year=2026` | `month`, `budget`, `total` | A chronological budget comparison. Here `total` means spent. |
| `/chart/getPieCategoryData?type=total&year=2026` | `category`, `total` | Category shares. With `type=count` the total counts transactions. |
| `/chart/getcomparisonforpie?month=2026-07` | `category`, `total` | Spending versus remaining budget. Omitting `month` uses the current month. |

## Interpreting a result

For [category shares](../../../backend/Controllers/PieChartControllers/getPieCategoryData.js), supply either `month=YYYY-MM` or `year=YYYY`. Supplying both returns 400. Omitting both selects the current month.

A category count and a rupee amount can have the same field name. Keep the metric and the selected dates with each cached result. A month with no budget may return `Budget` and `Spent` at zero. A configured budget returns `Remaining` and `Spent`. Remaining is floored at zero.

For example, a year comparison might contain the following row. Use the year strings to select each series.

```json
{"success":true,"data":[{"month":"Jan","2025":30000,"2026":41000}]}
```

## Troubleshooting

- For 400, check the exact parameter names. A trend uses `selectedYear`, while the budget comparison uses `year`. For 401 check the session. For 429 allow the limiter to recover.
- Render an empty state for an empty array. Avoid filling gaps by array position. A missing month could shift the entire series.
- Budget reads may repair pending synchronization. Pie results can be cached. Compare the selected period, metric and last mutation before diagnosing an accounting discrepancy.
- The client derives [chart insights](insights.md) from loaded chart data. It does not make a separate insights request.

| Guide | Tasks |
| --- | --- |
| [Client-side insights](insights.md) | [Calculate insights in the browser](insights.md#calculate-insights-in-the-browser) |
