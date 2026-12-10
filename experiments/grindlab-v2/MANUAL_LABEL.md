# R1a.19 — offline manual reader editor

Development diagnosis only, based on R1a.18 `74ecb643c20d90d9c0b8d3146e7c6e0f09706db8`.
This adds a reader-side desktop utility, not an application feature. No model,
physical measurement, reference admission, R1 acquisition or protocol freeze.

## QA preparation and transfer

Use the existing `blind_exchange.prepare_development` after freezing the
pre-label scope. Retain the original scope, the private maps, their expected
commitments and the separate manifest SHA-256 values in QA custody. Do not send
those maps, original photographs, allocation, or the other reader's package.
For each reader, QA can call:

```python
from src.manual_label import write_public_package
# existing exchange result; expected_a retrieved from the QA-held record
write_public_package('reader-a', exchange['readers']['a'], expected_a)
```

The new directory contains only `manifest.json` and one `<opaque-alias>.png`
per required context. An existing directory is never overwritten. An I/O
failure may leave an incomplete directory: use a new directory and verify
again, do not release an incomplete one. Delivery is not an authenticated
transport or independent custody implementation. Provide the codebook and the
expected public manifest SHA-256 separately to the reader. Both readers must
receive all their required crops, not different sides of a single frame.

## Run (Windows or Linux desktop)

From `experiments/grindlab-v2`, use Python with working Tkinter and the existing
pinned Pillow dependency (`requirements.capture.txt`). No new Python packages
are required. The Windows Python installer includes Tcl/Tk when that component
is selected. Windows hardware execution has not been tested. Example:

```text
python -m src.manual_label reader-a --manifest-sha256 <QA-provided-64-hex-digest>
```

The placeholder must be replaced with the digest received independently from
QA, not a hash calculated from the received files. A previously saved draft:

```text
python -m src.manual_label reader-a --manifest-sha256 <QA-provided-digest> --draft draft-a-001.json
```

Save drafts and submissions outside the public package directory. The loader
checks the exact directory inventory and original byte commitments. It also
checks decoded single-frame RGB PNG dimensions. The package should originate
from the existing validated QA exporter, not arbitrary supplied manifests.

## Manual controls

- Select a codebook class: isolated, touching-clear, ambiguous, below-floor,
  clipped, noncoffee-chaff, or unclassified-ignore. Follow the actual assigned
  codebook and nominal calibration provided by QA; the editor does not infer a
  size class or validate the optical floor. Refused crops remain visible and
  explicitly labeled as optical refusals.
- Click polygon vertices at native pixels; Finish polygon fills using Pillow's
  integer-vertex, inclusive rasterization. The displayed filled overlay is
  the exact exported mask. No interpolation of mask coordinates. Enlarge using
  nearest-neighbor 1x/2x/4x/8x, with scrollbars. Display resource limit 16M
  pixels; excessive zoom returns to 1x. No forced segmentation, snapping or
  predictions. No inferred hidden contours or automatic completeness.
- Cancel discards unfinished vertices. Remove last object and Clear ignore
  require confirmation. Current editing is deliberately minimal: correction
  of an earlier object requires removing later objects and redrawing; no
  brush, holes, arbitrary object selection, global undo or multi-user UI.
- Each crop requires explicit Mark reviewed. This is a reader declaration,
  not proof of exhaustive labeling. Any change invalidates that declaration.
  Navigation, save and review refuse while a polygon is unfinished.
- Save new draft writes an exclusive new JSON file; restore verifies the same
  task digest and validates all annotations. No autosave: save frequently.
  Export submission refuses until every crop is explicitly reviewed. Neither
  draft nor submission overwrites existing files. Local hard-link support is
  required for the exclusive publication operation. No claim of crash-safe
  distributed transactions or write protection against other processes.

The exported `blind-submission-v1` contains only the existing manifest hash,
opaque aliases, crop hashes, review declarations, classes and canonical RLE.
There is no original capture identity or inferred measurement. The QA-side
`blind_exchange.bind_submission` validates and restores canonical original
annotation contexts without altering any mask pixel. QA independently commits
both original reader documents before adjudication; later freezes decisions and
consensus. Keep all previously agreed coverage and refusal rules unchanged.

## Evidence and limits

RED reproduced missing editor and missing public delivery entry point. 13 new
unittest tests: native coordinates and rasterization, overlap and border
refusal, explicit completion, exclusions, pinned task and PNG size, invalid
polygon, immutable returned copies, draft recovery, exclusive output, duplicate
JSON keys, public-only delivery, existing blind-exchange binding. Full
research regression 385/385 in 12 completed disjoint socket-blocked groups.
An explicit Tk smoke test exercised actual window creation, simulated clicks
at 4x, polygon completion, review, navigation and incomplete export refusal
under Linux Xvfb (`PYTHONPATH=.:tests xvfb-run -a python tests/manual_label_gui_smoke.py`).
It is not a discovery test and needs a display. No Windows UI validation,
real photo labeling, actual separate custody, participant independence,
physical uncertainty estimate or candidate inference. The new tool and
six-frame development plan still need independent acceptance. Physical R1
remains BLOCKED.
