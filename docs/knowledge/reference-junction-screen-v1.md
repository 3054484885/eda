# 参考图接触点局部像素证据筛查 v1

EDA-R140 adds a source-bound local pixel observation around the geometric contact candidates from `reference-lead-contacts-v1`. It samples a bounded 5×5 neighborhood at each resolved candidate center and records dark-pixel count, sample bounds, render hash and source identity.

`dark-pixel-observed` means only that rendered source pixels below the fixed threshold were present near the geometric candidate. A wire itself, text, antialiasing, a component stroke or an actual junction dot can all produce such pixels. This stage does not classify a junction marker, decide whether a crossing connects, infer an open circuit, produce pin-net topology or authorize design use. Unresolved points remain unresolved; withheld frames remain withheld.

The sample is re-rendered from the immutable original PDF during derive and replay. The report depends on the R139 contact record, checks its source identity and is stored as a non-searchable derived record. The JSON report is an observation cache in the evidence lineage, not a new authority for electrical truth.

This is an engineering probe, not a DocEDA method reproduction or an accuracy evaluation. Independent point labels, dot/no-dot crossing pairs, line-only controls, gap cases and unseen document families are required before any marker-recognition or topology claim. Coordinates remain PDF observations and are not EasyEDA Pro schematic coordinates.
