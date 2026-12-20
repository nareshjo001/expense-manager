[Expenses](README.md) / [API guides](../README.md)

# Schedules and upcoming expenses

A source expense, its recurring definition and each automatic occurrence have separate IDs. Toggling uses the expense ID. Lifecycle requests use the definition ID. Projection reads never create an expense.

## Enable or disable recurrence

Send `PATCH /api/recurring` with a signed-in session. Use a Boolean for `isRecurring` and the source expense's MongoDB ID.

```json
{"expenseId":"660000000000000000000001","isRecurring":true}
```

The [controller](../../../backend/Controllers/RecurringExpenses/recurring.js) checks ownership, validates the amount and creates the definition only if it is absent. Repeating the same request preserves the existing schedule. Sending `false` removes the definition when it is safe to do so. Use pause if you want to keep it. A successful change returns HTTP 200 and the resulting `isRecurring` flag. Refresh the source and schedule after a conflict. A generated occurrence cannot be used to start a second schedule.

## Manage a schedule

| Request | Behavior |
| --- | --- |
| `GET /api/recurring` | List the user's definitions. |
| `GET /api/recurring/:id` | Fetch one definition and its current `scheduleVersion`. |
| `PATCH /api/recurring/:id/pause` | Suspend an active schedule without deleting history. |
| `PATCH /api/recurring/:id/resume` | Return a paused definition to active status. |
| `PATCH /api/recurring/:id/skip` | Include `date` in YYYY-MM-DD format. Skipping the next due date advances the cursor past skipped dates. |
| `PATCH /api/recurring/:id` | Edit name, category, amount, next due date or end date. Set `endDate` to null to clear the limit. |
| `PATCH /api/recurring/:id/end` | End an active or paused definition permanently. |

Include the version just read with **each** lifecycle mutation. For example, to skip a single date send a body like this to the skip route.

```json
{"scheduleVersion":3,"date":"2027-03-01"}
```

An invalid version returns 400. The [lifecycle service](../../../backend/Services/RecurringServices/recurringLifecycleService.js) checks ownership, state, posting and version in its conditional writes. A stale update returns 409 with `SCHEDULE_VERSION_CONFLICT` and the current definition in `data`. Refresh the UI and let the user review the new state before retrying. A pause, resume or edit cannot reopen an ended schedule.

## Preview upcoming expenses

`GET /api/recurring/upcoming?from=2027-01-01&to=2027-04-01` projects active schedules. Omit the bounds for the rolling window from one day ago to 92 days ahead. Invalid dates or reversed or identical bounds return 400. A span over 366 days returns 400 with `WINDOW_TOO_LARGE`.

Example with no active definitions and explicit bounds

```json
{
  "success": true,
  "message": "Success",
  "data": [],
  "summary": {"count":0,"overdueCount":0,"definitionCount":0,"totalMinor":0,"timeZone":"Asia/Kolkata"},
  "window": {"from":"2027-01-01T00:00:00.000Z","to":"2027-04-01T00:00:00.000Z"},
  "nextEntryAt": null,
  "generatedAt": "2027-01-01T00:00:00.000Z"
}
```

Read the array directly from `data`. Use `summary.totalMinor` for the paise total. The [controller](../../../backend/Controllers/RecurringExpenses/upcoming.js) sets `nextEntryAt` only for a moving upper bound with a future entry.

## Projection rules

The [projection service](../../../backend/Services/RecurringServices/upcomingProjection.js) sorts by due date and recurring ID, excludes skipped dates and respects the end date. Each monthly advance moves to the first day of the next month at 00:00 UTC. Use `dueCalendarDate` for the app's calendar day. The projected `expectedExpenseDate` is an estimate. Atlas [posts using the due date](../../../backend/Services/RecurringServices/atlasRecurring.js), even for overdue entries. The scheduled processor handles at most one occurrence per definition per UTC day.

Keep a stale result distinguishable from an empty result or a failed request. Use [schedule management](../../../frontend/src/components/recurring/RecurringManagement.js) to change a definition. For missing automatic posts, follow the [scheduler checks](../../runbooks/OPS-004-deploy-and-rollback.md#production-scheduling).
