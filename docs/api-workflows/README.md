# Balensia API and workflow guides

Use the module indexes for request and response formats, validation, error handling and implementation notes. For an interactive walkthrough, open the [frontend architecture](https://github.com/nareshjo001/balensia-frontend-architecture), [backend architecture](https://github.com/nareshjo001/balensia-backend-architecture) or [ML service architecture](https://github.com/nareshjo001/balensia-ml-service-architecture).

## Module guides

| Module | Topics |
| --- | --- |
| [Authentication and sessions](auth/README.md) | Registration, OTPs, login, refresh, logout and account deletion |
| [Expenses and recurring payments](expense/README.md) | Search, category views, expense changes and recurring schedules |
| [Income](income/README.md) | Income records, summaries and financial year insights |
| [Budgets](budget/README.md) | Monthly totals and category allocations |
| [Bills and receipts](bills/README.md) | Scanning, review, duplicates and expense links |
| [Charts](charts/README.md) | Trends, comparisons, breakdowns and chart insights |
| [Reports and analytics](report/README.md) | Financial reports, calculations, caches and refreshes |
| [Data exports](export/README.md) | CSV and JSON requests, background jobs, downloads and cleanup |
| [CSV imports](imports/README.md) | Column mapping, row review, duplicates, commit and retention |
| [System and notifications](system/README.md) | Health checks, device registration, preferences and delivery retries |
| [ML service](ml-service/README.md) | Prediction, training, validation, approval and model activation |
| [SIA assistant](sia/README.md) | Questions, voice input, expense drafts, monthly summaries and history |

## Operating the application

- [Recurring schedules](expense/recurring.md) and [posting checks](../runbooks/OPS-004-deploy-and-rollback.md#production-scheduling)
- [Health probes](system/README.md#check-service-health) and [alerts](../runbooks/OBS-001-alerts.md)
- [Financial report dependencies](report/read.md#trace-report-dependencies)
- [All documentation and decisions](../README.md)
