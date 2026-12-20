[Machine learning service](README.md) / [API guides](../README.md)

# Dataset and evaluation

- [Build the dataset](#build-the-dataset)
- [Train and evaluate](#train-and-evaluate)
- [Evaluate promotion criteria](#evaluate-promotion-criteria)

## Build the dataset

Reference ML-FLOW-03

From MongoDB feedback documents and a static base CSV to one immutable, hashed, per-run dataset snapshot.

Assembles the exact dataset a training run will learn from: the static base dataset, plus every previously-trained feedback document, plus this run's own freshly-reserved feedback — validated, deduplicated, and written once.

### Trigger

The first stage of `run_retraining()` (ML-FLOW-07), called from `background_retrain()` once a run owns the MongoDB lock.

### Initial state

A `queued`-then-`running` training-run record; zero feedback documents reserved for this run yet.

### Main components

| Layer | File | Function/class | Purpose |
|---|---|---|---|
| Orchestration | `training/dataset_builder.py` | `reserve_feedback_for_run()`, `build_snapshot_for_run()` | The two stages |
| Repository | `db/feedback_repository.py` | `reserve_pending_feedback()`, `get_trained_feedback()`, `reconcile_reserved_feedback()` | MongoDB access |
| Validation | `training/category_config.py` | `normalize_category()`, `normalize_expense_name()` | Shared taxonomy |

### Data/artifact movement

`mlfeedbacks` (MongoDB, status `pending`/`trained`) + `training/dataset/merged_expenses.csv` (static base) → validated, deduplicated rows → `training/dataset/runs/<runId>/training_dataset.csv` (new, immutable file).

### State transitions

Feedback documents: `pending → reserved` (this run's reservation); this run's own invalid reserved rows → `needs_review` (terminal, never retried). "Trained" documents are read but never mutated.

### Success path

Reconciliation first recovers any orphaned reservations → pending feedback atomically reserved → base rows read → trained + reserved feedback validated and merged → duplicates capped → snapshot written via temp-file-then-`os.replace` → SHA-256 computed → metadata dict returned.

### Rejection/failure path

An exception at the reservation stage or the snapshot-build stage fails the run at that named stage (`"reservation"` or `"snapshot"`); reserved feedback is rolled back to `pending` by the caller (`background_retrain`), not by this flow itself.

### Concurrency controls

`reserve_pending_feedback()` reserves one document at a time via `find_one_and_update` — each call is a single atomic server-side operation, so no document can ever be reserved by two runs even if two reservation attempts somehow overlapped (in normal operation only one run holds the lock at a time anyway).

### Persistence effects

Writes exactly one new file per run (`training_dataset.csv`), never overwritten — `build_snapshot_for_run` raises if the target path already exists. Mutates `mlfeedbacks` document statuses (`pending → reserved`, and invalid rows → `needs_review`).

### Runtime/in-memory effects

None beyond the current subprocess/thread's own local variables.

### Recovery behaviour

A feedback document left `reserved` by a run that crashed before reaching this stage's own rollback is recovered by `reconcile_reserved_feedback()` — called both at the start of this very flow (for the *next* run) and at service startup (ML-FLOW-08).

### Backend/frontend impact

None directly during construction — but the base dataset and the pool of `trained` feedback are what every future prediction (ML-FLOW-01) is ultimately shaped by.

### Files involved

| Layer | File | Function/class | Purpose |
|---|---|---|---|
| Orchestration | `ml-service/training/dataset_builder.py` | `reserve_feedback_for_run()`, `build_snapshot_for_run()` | Full flow |
| Repository | `ml-service/db/feedback_repository.py` | `reserve_pending_feedback()`, `get_trained_feedback()` | MongoDB access |
| Taxonomy | `ml-service/training/category_config.py` | `CATEGORY_ALIASES`, `normalize_category()` | Shared validation rules |

### Confirmed limitations

- **All users' data is pooled into one shared dataset.** Every user's expenses (base dataset) and every user's feedback corrections train one single global model — one user's correction can measurably shift predictions for every other user.
- **Conflicts are recorded, never auto-resolved.** The same normalized expense name mapped to two different valid categories by different corrections is counted in `conflictCount`, but both rows are written into the snapshot — no automatic winner is chosen.
- **Personal/sensitive text can enter the training set** — expense descriptions are free text; nothing in this flow screens for sensitive content before it becomes a training example (and, eventually, part of a joblib-serialized vectorizer vocabulary).
- **Deleted/renamed categories can persist in old artifacts** — this flow only ever validates against the *current* `category_config.CATEGORY_ALIASES`; a bundle trained under an older taxonomy is unaffected retroactively.

## Train and evaluate

Reference ML-FLOW-04

A separate `trainer.py` subprocess that fits a fresh TF-IDF + RandomForest pipeline and writes an immutable candidate bundle.

Trains a new model against the exact dataset snapshot ML-FLOW-03 produced, evaluates it, and persists a versioned candidate bundle regardless of whether evaluation itself succeeds.

### Trigger

`retrain_pipeline._run_trainer()`, called after ML-FLOW-03 succeeds, as a `subprocess.run([...trainer.py...])` invocation.

### Initial state

A written, hashed dataset snapshot on disk; no candidate bundle for this `model_version` exists yet.

### Main components

| Layer | File | Function/class | Purpose |
|---|---|---|---|
| Subprocess entry | `training/trainer.py` | module-level script | Full train+evaluate+save script |
| Taxonomy | `training/category_config.py` | `CATEGORY_ALIASES` | Shared with dataset_builder |
| Persistence | `training/model_bundle.py` | `write_bundle()`, `build_metadata()` | Atomic bundle write |

### Data/artifact movement

`training/dataset/runs/<runId>/training_dataset.csv` → cleaned pandas DataFrame → TF-IDF sparse matrix + encoded labels → fitted `RandomForestClassifier` → `training/models/model-<runId>/` (three joblib files + `metadata.json`).

### State transitions

None in MongoDB directly — `trainer.py` has no MongoDB access at all; its only output is the result JSON file `retrain_pipeline.py` reads back, plus the bundle directory on disk.

### Success path

Dataset loads → text/category cleaned via the shared taxonomy → TF-IDF fit → labels encoded → stratified 80/20 split (or non-stratified fallback) → `RandomForestClassifier(n_estimators=30, random_state=42)` fits → accuracy evaluated → bundle written → result file: `{"success": true, "artifactPath": ..., "metrics": {...}, "encoderClasses": [...]}`.

### Rejection/failure path

A dataset-load failure, a missing required column, or a training exception writes `{"success": false, "error": ...}` and exits non-zero — `retrain_pipeline.py` raises, failing the run at stage `"training"`. An *evaluation* failure alone (metrics computation raises) does **not** stop the bundle from being written — `RESULT["success"]` becomes `metrics is not None`, so the bundle can exist on disk while `success` is `false`.

### Concurrency controls

None needed within this flow — it runs as its own OS subprocess, isolated from the main FastAPI process and from any other concurrent run (which cannot exist simultaneously, since only one run can hold the MongoDB lock at a time).

### Persistence effects

Writes exactly one new bundle directory (`model.pkl`, `vectorizer.pkl`, `labelEncoder.pkl`, `metadata.json`) via a temp-directory-then-`os.rename` — refuses to overwrite an existing `model_version` directory.

### Runtime/in-memory effects

None outside the subprocess's own memory — nothing here touches the main process's `predictor_manager`.

### Recovery behaviour

A subprocess crash or non-zero exit is caught by `retrain_pipeline._run_subprocess()` and turned into an ordinary training-stage failure for the run — no partial bundle is left in a way that could be mistaken for complete (the atomic rename in `write_bundle()` guarantees this).

### Backend/frontend impact

None directly — the candidate produced here is not live until ML-FLOW-06 (activation) succeeds.

### Files involved

| Layer | File | Function/class | Purpose |
|---|---|---|---|
| Subprocess | `ml-service/training/trainer.py` | module-level | Train, evaluate, save |
| Orchestrator | `ml-service/training/retrain_pipeline.py` | `_run_trainer()` | Subprocess launch + result-file read |
| Persistence | `ml-service/training/model_bundle.py` | `write_bundle()` | Atomic bundle write |

### Confirmed limitations

- **Non-stratified split fallback has no de-duplication step.** Triggered by any class with fewer than 2 members, this fallback can place a near-identical row in both the train and test split, inflating the reported accuracy — confirmed possible, not merely theoretical, given the confirmed absence of any de-dup logic in this fallback path.
- **Accuracy can be misleading under class imbalance.** No per-class metric, F1 score, or confusion matrix is computed anywhere in `trainer.py` — `accuracy_score` alone is the only evaluation metric, which is well-known to overstate performance on an imbalanced category distribution.
- **A trainer/preprocessing mismatch is possible in principle**: `trainer.py` re-cleans text using the same regex logic as `inference/predictor.py`'s `preprocess_text()`, but the two are separately maintained functions in separate files — not a shared import — so a future edit to one without the other would silently diverge prediction-time and training-time preprocessing.

## Evaluate promotion criteria

Reference ML-FLOW-05

Nine ordered gates, run in a separate `validate_model.py` subprocess, deciding whether a candidate bundle is publishable.

Checks structural integrity, statistical soundness, and behavioral correctness of a freshly-trained candidate before it is allowed anywhere near activation.

### Trigger

`retrain_pipeline._run_validator()`, called after ML-FLOW-04 produces a candidate bundle (regardless of whether that stage's own `success` flag was true).

### Initial state

A candidate bundle exists on disk at `training/models/model-<runId>/`; the run's own status is `evaluating` (set by `app.py`'s `_on_stage_complete` the instant the training stage finished).

### Main components

| Layer | File | Function/class | Purpose |
|---|---|---|---|
| Subprocess entry | `training/validate_model.py` | `main()` | CLI wrapper |
| Gates | `training/model_validation.py` | `run_all_gates()` and the 9 `gate_*` functions | The actual checks |
| Bundle access | `training/model_bundle.py` | `is_bundle_complete()`, `load_bundle()`, `read_metadata()` | Shared with the writer |

### Data/artifact movement

Reads the candidate bundle's three joblib files + `metadata.json`; writes nothing except its own result JSON file (read back by `retrain_pipeline.py`).

### State transitions

None in MongoDB directly from this subprocess — `app.py`'s `background_retrain` translates the result into `mark_completed`/`failed_validation` afterward (as of Phase E, success flows straight into `activating` instead of stopping at `completed`).

### Success path

Gates 1–9 run strictly in order; gates 7 (regression) and 9 (category-set) are **skipped**, not passed, when no previous completed/active run exists (first run) — all 9 entries always present in the result, named, with `skipped` explicit.

### Rejection/failure path

The first hard failure stops evaluation; every gate at or after that point is recorded with `skipped: true` and a reason explaining why it wasn't reached — the persisted result always accounts for all 9 gates by name, never a partial list.

### Concurrency controls

None needed — runs in its own subprocess, and only one run can be at this stage at a time (the MongoDB lock).

### Persistence effects

None to the bundle itself — validation is read-only against the candidate's files.

### Runtime/in-memory effects

None — entirely confined to the subprocess.

### Recovery behaviour

A subprocess crash before it can even write a result file is a distinct failure mode from an ordinary gate failure — `retrain_pipeline.py` raises if the result file is missing, versus reading a structured `{"success": false, ...}` if the subprocess ran to completion but validation itself failed.

### Backend/frontend impact

None directly — this only decides whether ML-FLOW-06 (activation) is attempted at all.

### Files involved

| Layer | File | Function/class | Purpose |
|---|---|---|---|
| Subprocess | `ml-service/training/validate_model.py` | `main()` | CLI wrapper, result-file writer |
| Gates | `ml-service/training/model_validation.py` | `run_all_gates()`, 9 `gate_*` functions | The 9 checks |
| Baseline source | `ml-service/app.py` | `_fetch_baseline()` | Supplies gate 7/9's comparison data |

### Confirmed limitations

- Check the effective `ML_MAX_ACCURACY_REGRESSION` in the target environment before comparing model runs.
- **Validation checks structure and statistics, not financial correctness.** These 9 gates never assess whether a predicted category is the *right* category for a real transaction — only that the pipeline is internally consistent, loadable, and no worse than the previous active model by a configured margin.
- **Baseline is the currently-active run, never merely "the latest experiment."** Deliberately sourced from `active.json`'s own `runId` (`app.py`'s `_fetch_baseline`) — a candidate that never activated cannot become an accidental baseline for the next run.
