# Try-on Realism Evaluation (Ground-truth-ready)

This document closes the previous gap:
- "No realism evaluation for AI try-on yet."

We now provide a standards-based realism evaluator script that runs against a dataset.

## Files
- Script: `ModernFashion/scripts/selftest-tryon-realism.sh`
- Dataset sample: `ModernFashion/docs/tryon-realism-dataset.sample.json`
- Report output (default): `ModernFashion/.artifacts/tryon-realism-report.json`

## What it validates
1. End-to-end job lifecycle for each dataset case.
2. Security/isolation basics still hold during evaluation flow.
3. Realism scoring dimensions:
   - `identityScore`
   - `garmentScore`
   - `fitScore`
   - `artifactScore`
   - `overallScore`
4. Threshold gate:
   - `MIN_OVERALL_SCORE` (default 70)
   - `MIN_IDENTITY_SCORE` (default 65)
   - `MIN_GARMENT_SCORE` (default 70)
   - `MIN_FIT_SCORE` (default 60)
   - `MIN_ARTIFACT_SCORE` (default 65)

## Input path used by the evaluator
- The evaluator now follows the same production path as the web client:
  1. fetch reference image from dataset `userImage`
  2. upload it to `POST /tryon/uploads`
  3. create the job with `userImageAssetId`
  4. poll `GET /tryon/jobs/:jobId`
- This avoids a false sense of correctness from testing raw remote URLs that the real guest flow no longer accepts.

## Judge model (vision)
The script supports OpenAI-compatible chat-completions with image inputs:
- `TRYON_JUDGE_BASE_URL` (default `https://api.openai.com/v1`)
- `TRYON_JUDGE_MODEL` (default `gpt-4.1-mini`)
- `TRYON_JUDGE_API_KEY`

## Run examples
Relaxed mode (useful while still on placeholder pipeline):
```bash
STRICT_MODE=0 ./ModernFashion/scripts/selftest-tryon-realism.sh \
  https://modernfashion.dungho.io.vn/api \
  ModernFashion/docs/tryon-realism-dataset.sample.json
```

Strict release gate (fails on blocked/placeholder or low score):
```bash
STRICT_MODE=1 \
TRYON_JUDGE_API_KEY=*** \
TRYON_JUDGE_MODEL=gpt-4.1-mini \
./ModernFashion/scripts/selftest-tryon-realism.sh \
  https://modernfashion.dungho.io.vn/api \
  ModernFashion/docs/tryon-realism-dataset.sample.json
```

## Placeholder awareness
- If output is still placeholder (`data:image/svg+xml`), case status is marked `blocked`.
- In `STRICT_MODE=1`, any blocked case fails the test run.

This ensures release cannot claim realism quality while still using mock output.

## Current limitation
- A green relaxed run only proves that the realism gate, upload path, and lifecycle work together.
- It does not prove photorealistic try-on quality until a real inference provider replaces the placeholder renderer.
