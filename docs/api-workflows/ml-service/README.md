[Documentation](../../README.md) / [API guides](../README.md)

# Machine learning service

The backend proxies expense categorization. The Python service owns inference, candidate evaluation and activation. See the [Python routes](../../../ml-service/app.py) and [promotion and rollback guide](../../ml/ML-001-T06-promotion-and-rollback.md).

The [Express ML router](../../../backend/Routes/ml.router.js) also provides authenticated merchant rules. Use `GET /ml/merchant-rules` to list rules, `POST /ml/merchant-rules` to save a rule and `DELETE /ml/merchant-rules/:ruleId` to remove one.

| Guide | Tasks |
| --- | --- |
| [Service health and model status](health.md) | [Check the model service](health.md#check-the-model-service) |
| [Prediction and description generation](inference.md) | [Proxy requests from the backend](inference.md#proxy-requests-from-the-backend) · [Connect the entry form](inference.md#connect-the-entry-form) · [Predict a category](inference.md#predict-a-category) · [Trace a prediction](inference.md#trace-a-prediction) · [Generate a description](inference.md#generate-a-description) |
| [Training requests and run history](training.md) | [Start a training run](training.md#start-a-training-run) · [List training runs](training.md#list-training-runs) · [Inspect one run](training.md#inspect-one-run) · [Trace a retraining job](training.md#trace-a-retraining-job) |
| [Dataset and evaluation](evaluation.md) | [Build the dataset](evaluation.md#build-the-dataset) · [Train and evaluate](evaluation.md#train-and-evaluate) · [Evaluate promotion criteria](evaluation.md#evaluate-promotion-criteria) |
| [Approve or reject a candidate](promotion.md) | [Approve a model](promotion.md#approve-a-model) · [Reject a candidate](promotion.md#reject-a-candidate) · [Activate artifacts](promotion.md#activate-artifacts) |
| [Startup and recovery](startup.md) | [Load the active model](startup.md#load-the-active-model) · [Reconcile interrupted runs](startup.md#reconcile-interrupted-runs) |
| [Model lifecycle](lifecycle.md) | [Follow a model from training to inference](lifecycle.md#follow-a-model-from-training-to-inference) |
