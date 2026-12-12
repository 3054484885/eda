# PCB pad-center transform kernel

The same executable accepts a separate v2 clearance request with `schema_version:2`, `unit:pcb-mil-1e-4`, `bounds:[xmin,ymin,xmax,ymax]`, `gap` and `shapes`. Each shape has a unique `id`, `center:[x,y]`, `size:[width,height]`, cardinal `angle` and `type` (RECT, OVAL or circular ELLIPSE). Size and gap are bounded to 1e8 ticks, size positive, gap nonnegative. Up to 4096 shapes and 65536 conflict pairs. Output indices are zero-based in input order. `extents_x2` uses doubled ticks. Distance uses axis-aligned rectangle cores plus disk radii, with squared comparisons after axis pruning. Contact includes tangency, positive gaps exactly at the threshold are allowed. This is selected copper geometry only, without net exemptions or host DRC.

The same build also produces `eda_pcb_boundary_cli`, an exact rational rectangular centerline clipper. Its source/request bounds are ±1e8 ticks, width 1..1e8 ticks, at most8192 segments and4MiB input. Rational output uses decimal strings; line width is metadata, not a swept copper envelope. See [boundary scope](../../docs/eda/source-pcb-boundary-v1.md) and `tests/test_pcb_boundary_kernel.py`. Clipping never establishes module ownership or authorizes host writing.

C++20 integer arithmetic for explicitly supplied coordinate transforms and center-to-LINE-endpoint comparisons. No file, network or EDA access; stdin JSON and stdout JSON only.

Build on Windows from a no-profile PowerShell, with all outputs on D:

```powershell
. ./scripts/project-env.ps1
./core/pcb-transform/build.ps1
python -m unittest discover -s tests -p test_pcb_transform_kernel.py -v
```

Request v1 has exactly `schema_version`, `unit`, `frame`, `tolerance`, `pads`, `endpoints`. Unit is integer `pcb-mil-1e-4`, frame `explicit-cartesian`. Tolerance is an integer in 0..10000. At most 4096 pads, 8192 endpoints, 4 MiB input and 65536 output hits. Duplicate JSON object keys/IDs, unknown keys, noninteger coordinates, invalid angles and extra input fail with exit 2 and `status:invalid`.

Each pad: `id`, `net`, `origin:[x,y]`, `local:[x,y]`, `rotation:0|90|180|270`, `mirror_x:boolean`, `layer`. Mirror local X first, rotate counterclockwise, then add origin. Each endpoint: `id`, `net`, `point:[x,y]`, `layer`. Input coordinate components bounded to ±1e9; derived world points bounded to ±2e9. Distance squaring occurs only after each delta is within tolerance, preventing extreme-position overflow.

Output rows preserve pad order and identity, derived point, same-net exact matches, same-net near matches and other/unknown-net matches. Comparison uses the same layer and Euclidean distance. Empty net names never establish same-net membership. No merging or snapping occurs. Output marks `electrical_connectivity:not-verified`, `pad_shape:not-transformed`.

The kernel implements an explicit mathematical convention; it cannot establish that this convention matches a vendor instance. Current source adapter conservatively supports only top instances/top template pads, cardinal angles and explicit zero footprint origins. Bottom mirrors and other transforms in the generic kernel are synthetic mathematical coverage, not vendor-format validation.

Independent seeded Python baseline covers 480 transforms, strict failures, tolerance, layer/net isolation, large coordinates and match expansion rejection. TypeScript transport checker verifies identities/distances/net categories and complete hit inventory against returned points; it does not independently recompute transform semantics. Neither check is DRC or manufacturing acceptance.
