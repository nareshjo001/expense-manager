# Notification capabilities

A saved notification and a delivered push are separate outcomes. The backend checks the user's preferences and registered devices before sending.

## Events

| Type | When it can fire |
| --- | --- |
| `recurring-expense` | Automatic posting creates a recurring expense. |
| `recurring-expense-ended` | A schedule reaches the end condition during processing. |
| `category-budget-alert` | Category spending reaches the 90% warning level or moves into overspending. The service claims a higher alert level before sending to avoid repeated warnings for the same level. |

The thresholds come from the application. Users can choose which registered types they receive. The [type registry](../../backend/utils/notificationTypes.js) and [category alert service](../../backend/Services/BudgetServices/categoryBudgetAlert.service.js) define these events.

## Delivery controls

- `GET /api/notification-preferences` merges stored preferences with defaults. `PUT` updates the supplied types or quiet hours. New types default to enabled with a `device` preview.
- `device` uses the token's preview setting. `generic` hides details and `detailed` allows them. Quiet hours default to disabled with a 22:00–07:00 window. An enabled window suppresses pushes during that interval.
- A disabled type or quiet hours suppresses a send. The retry job handles failed sends separately. A user can revoke a token with `DELETE /api/device-token`.
- Consent text should describe registered events and controls. Avoid promising custom spending thresholds or a reminder before a payment is due.

See [API examples](../api-workflows/system/preferences.md), [device registration](../api-workflows/system/devices.md), [delivery jobs](../api-workflows/system/jobs.md) and the [send policy](../../backend/Services/NotificationServices/notificationPreferenceService.js).
