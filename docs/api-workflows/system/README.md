[Documentation](../../README.md) / [API guides](../README.md)

# Health and notifications

Use the health probes for deployment checks. Push delivery depends on device registration and the [notification policy](../../notifications/implemented-capabilities.md).

The [Express app](../../../backend/app.js) mounts these probes before the authenticated API routers. Choose the narrowest probe that answers your question.

## Check service health

| Request | What a healthy result means | What to check on failure |
| --- | --- | --- |
| `GET /` | A static welcome message came back. | The text mentions the database but performs no database check. |
| `GET /health/live` | HTTP 200, `status: "live"`, process `role` and `uptimeSeconds`. | Check the process, port and restart history. |
| `GET /health/ready` | HTTP 200 and `mongo: "up"`. This is the Render readiness check. | HTTP 503 means the Mongo connection is unavailable. |
| `GET /health/deps` | Inspect `dependencies.mongo`, `redis`, `ml` and `push` individually. | This route returns 200 even when a dependency is down. ML and push can report `not_configured`. |
| `GET /ping` | The backend can reach the ML root. The body also reports push availability. | An ML failure can produce 503 while the database is healthy. |

For example, if readiness passes and push delivery fails, check the push configuration, device registration and notification preferences before restarting anything. See [probe implementation](../../../backend/Routes/health.routes.js).

## Scheduled posting

`POST /internal/atlas/recurring` is a signed machine request. A disabled or incorrectly configured receiver returns 503. A health response cannot verify the signing key, schedule or completion of a posting run. Use the [scheduler checks](../../runbooks/OPS-004-deploy-and-rollback.md#production-scheduling) without sending a manual request.

## Device and preference requests

Signed-in clients register or revoke a token with `POST` or `DELETE /api/device-token`. The [notification policy](../../notifications/implemented-capabilities.md) explains when a stored notification may result in a push. Retry and stale-device cleanup run as scheduled jobs.

| Guide | Tasks |
| --- | --- |
| [Register and revoke devices](devices.md) | [Register a device](devices.md#register-a-device) · [Revoke a device](devices.md#revoke-a-device) |
| [Read and change preferences](preferences.md) | [Read preferences](preferences.md#read-preferences) · [Save preferences](preferences.md#save-preferences) |
| [Retry delivery and clean up tokens](jobs.md) | [Retry failed deliveries](jobs.md#retry-failed-deliveries) · [Remove stale tokens](jobs.md#remove-stale-tokens) |
