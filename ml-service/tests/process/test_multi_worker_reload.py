import multiprocessing
import os
import time

import pytest

pytest.importorskip("sklearn")
pytest.importorskip("joblib")


def _observe_reload(channel):
    from inference.predictor_manager import PredictorManager

    with channel:
        manager = PredictorManager()
        manager.initialize()
        initial = manager.current_snapshot()
        channel.send((os.getpid(), initial.modelVersion, initial.manifestGeneration))
        if not channel.poll(60) or channel.recv() != "published":
            return

        deadline = time.monotonic() + 10
        while True:
            current = manager.get_snapshot()
            if current is not initial or time.monotonic() >= deadline:
                break
            time.sleep(0.05)
        channel.send((os.getpid(), current.modelVersion, current.manifestGeneration))


def test_worker_b_detects_and_reloads_after_worker_a_activates(tmp_path, monkeypatch):
    from sklearn.ensemble import RandomForestClassifier
    from sklearn.feature_extraction.text import TfidfVectorizer
    from sklearn.preprocessing import LabelEncoder
    from training import model_bundle

    model_root = str(tmp_path / "models")
    # Spawn may import the bundle module before the worker function runs.
    monkeypatch.setenv("ML_MODEL_ROOT", model_root)
    monkeypatch.setenv("ML_MANIFEST_CHECK_INTERVAL_SECONDS", "1")
    monkeypatch.setattr(model_bundle, "MODELS_DIR", model_root)
    texts = ["pizza", "uber", "walmart"] * 10
    labels = ["Food", "Transport", "Groceries"] * 10
    vec = TfidfVectorizer().fit(texts)
    enc = LabelEncoder().fit(labels)

    def publish(generation, previous):
        version = f"model-v{generation}"
        run_id = f"run-{version}"
        dataset_hash = f"hash-{version}"
        model = RandomForestClassifier(n_estimators=5, random_state=generation)
        model.fit(vec.transform(texts), enc.transform(labels))
        metadata = model_bundle.build_metadata(
            run_id=run_id, model_version=version, dataset_snapshot_path="synthetic",
            dataset_hash=dataset_hash, row_counts={"total": len(texts)},
            model_type=type(model).__name__, vectorizer_type=type(vec).__name__,
            encoder_classes=enc.classes_, metrics={"accuracy": 0.9},
        )
        path = model_bundle.write_bundle(version, model, vec, enc, metadata)
        model_bundle.write_manifest(model_bundle.build_manifest(
            model_version=version, run_id=run_id, artifact_path=path,
            dataset_hash=dataset_hash, previous_model_version=previous, generation=generation,
        ))

    publish(1, model_bundle.LEGACY_VERSION)
    ctx = multiprocessing.get_context("spawn")
    parent, child = ctx.Pipe()
    worker = ctx.Process(target=_observe_reload, args=(child,))
    worker.start()
    child.close()
    try:
        # Publish only after the running reader confirms it loaded version one.
        assert parent.poll(60), "Reader did not finish startup"
        assert parent.recv() == (worker.pid, "model-v1", 1)
        publish(2, "model-v1")
        started = time.monotonic()
        parent.send("published")
        assert parent.poll(30), "Reader did not report a reload"
        assert parent.recv() == (worker.pid, "model-v2", 2)
        print(f"Observed reload delay: {time.monotonic() - started:.2f}s")
    finally:
        parent.close()
        worker.join(timeout=10)
        if worker.is_alive():
            worker.terminate()
            worker.join(timeout=5)
    assert worker.exitcode == 0
