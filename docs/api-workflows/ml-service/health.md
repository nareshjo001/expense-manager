[Machine learning service](README.md) / [API guides](../README.md)

# Service health and model status

The Python service and the Express API have separate health routes. Use the Python service origin for these checks. See [FastAPI handlers](../../../ml-service/app.py) and [status response builders](../../../ml-service/status_api.py).

## Check the model service

| Method and path | Purpose | How to interpret the response |
| --- | --- | --- |
| `HEAD /` | Minimal HTTP check | 200 with an empty body. |
| `GET /` | Compatibility probe used by the backend | A running process can respond before the predictor is ready. |
| `GET /health/live` | Process liveness | 200 confirms the process can serve HTTP. |
| `GET /health/ready` | Ability to serve predictions | 200 when ready. On 503 inspect model loading and the readiness response before routing inference traffic. |
| `GET /ml-status` | Runtime and model metadata | Requires the `X-ML-Operations-Token` header. A missing server configuration returns 503. A missing or invalid client token returns 401 when configured. |

Use a protected operations client for model inspection. Keep token values out of example requests and logs. If liveness succeeds while readiness fails, start with [model loading and recovery](startup.md).
