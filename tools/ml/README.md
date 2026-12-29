# Learned-baseline training

Use Python 3.12 and the repository's pinned pnpm version to reproduce the
checked-in model artifacts. CI uses Python 3.12. A Python 3.11 run generated a v2
artifact that failed the exact-match check.

From the repository root in a clean checkout, confirm that `python --version`
reports 3.12. Run the training workflow and compare its output with the tracked
artifacts.

```powershell
pnpm install --frozen-lockfile
pnpm ml:train
git diff --exit-code -- models
```

`pnpm ml:train` regenerates the model artifacts, evaluation reports, model cards,
and temporal parity fixtures under `models/`. It runs three training scripts.

- `train_model.py` fits the pointwise robust covariance baseline and calibrates
  its Mahalanobis threshold on synthetic telemetry.
- `train_temporal_model.py` trains the v1 temporal research model on a separate
  synthetic window generator.
- `train_temporal_integration_model.py` trains the v2 advisory model on the
  synthetic corpus exported by the TypeScript Investigation pipeline.

Before fitting, the v2 trainer checks every feature in the training, calibration
and held-out splits. Numeric values such as `0` and `1` are valid. JSON booleans
such as `false` and `true` cause a validation error.

The pointwise trainer computes F1 directly from counts as
`2 TP / (2 TP + FP + FN)`, with zero for an empty denominator. The model passes
when held-out F1 is at least 0.85 and the false-positive rate is at most 5%.
Computing F1 this way avoids rounding an exact boundary score below the limit
when combining precision and recall.

Pointwise training leaves `models/inference_parity_v1.json` intact. It contains
the reference score and tolerance shared by the Python and TypeScript tests.
Run both checks to verify the scorers against that reference.

```powershell
python -m unittest discover -s tests/ml -p "test_training_pipeline.py"
pnpm test tests/ml/learnedBaseline.test.ts
```

The covariance model is enabled by default only when held-out F1 is at least
`0.85` and the false-positive rate is at most `0.05`. The learned detectors are
experimental. Deterministic rules remain authoritative.

See the [temporal model evidence](../../docs/temporal-model-evidence.md) for the
evaluation populations and intended use of the v1 and v2 temporal models.
