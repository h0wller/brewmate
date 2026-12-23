# Timer v1.2 — recessed optical well (Draft)

Baseline: v1.1 SHA 8955852ec5f440b1d6dae8c11d643cd1524378c5. Claude 6.9/10, Qwen 7.7/10 as recorded by coordinator. No new scores until independent visual review. Not a production screen.

Changes: neutral recessed graphite housing, visible bevel and interior shadow, warm light restricted to actual elapsed arc and a soft head. Ready status with muted track, stage boundaries at 45 and 90 seconds directly on the 327-degree arc, completed marks brighter. Pause retains the elapsed value and geometry, dims rather than changing progress. Plan elapsed remains distinct from explicit finish; the native progress saturates at 180 seconds while actual demo clock continues. Plan duration appears only once above the optical well. Larger goal and time window; helper/preferences/demo badge below the instrument; breathing can be stopped. Unknown measurement remains unknown.

Evidence: Chromium/WebKit at 320×568 and 390×844, normal/reduced motion (8 scenarios); 24 tagged axe scans with 0 violations. Actual browser assertions for stage boundary, pause freeze of numeric and arc progress, resume/overtime, manual save and repeat, single companion, touch target size, no horizontal overflow or network/page errors. 320px Start bottom approximately 367–368px. Automated QA does not establish a visual acceptance score, real arm's-length readability, production data integrity, physical hardware or full WCAG compliance.

Modern Web Guidance: motion — “Prefer to animate opacity and transform”; finite 380ms opacity transitions and a stoppable 5.6s idle brightness loop only when motion is allowed. No new spatial idle motion.

Review next: use rubric, independently rate each of 10 criteria. Technical production gates not run; this is a standalone demo. No deployment.
