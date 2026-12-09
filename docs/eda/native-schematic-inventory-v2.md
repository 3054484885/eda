# Native schematic inventory v2

`native-schematic-inventory-v2` consumes the observed native archive v2 and
produces a lossless schematic inventory for downstream module extraction.

The installed application is `4.1.117.3627a1cf`; its bundled Professional module
is `4.1.76.b513290e`. Its source-pin API validates an instance pin identity as
`primitiveId-pinId`, and its `setNoConnect` path treats `NO_CONNECT` values
`yes` and `1` as asserted. The v2 consumer therefore preserves compound
`ATTR.parentId` values and associates them with a selected symbol PIN only
when the component, symbol and PART identities are independently resolved.

The report deliberately keeps `network_membership`, `host_verification` and
`engineering_verification` unresolved. A literal compound match is an
instance-pin attribute observation; it does not prove wire topology, physical
pin mapping, ERC, or DRC. Unknown compound parents remain retained as raw
attributes and do not become pins.

R81 corrects the R80 association implementation: enumerate the complete
`componentId + "-" + pinId` candidates for resolved symbols and selected PARTs
on the same page. Associate only a single exact candidate. Zero/multiple
candidates remain in `unresolved_instance_attributes` with `unknown` association,
explicit unresolved/ambiguous resolution and all matching identities; they are
not attached to either component. Direct object ownership takes precedence over
compound syntax. No delimiter splitting or prefix matching is used.

Each uniquely matched pin is emitted once with grouped `instance_attributes`.
Its inherited fields and `attributes` remain symbol PIN defaults, explicitly
marked `field_scope: symbol-pin-default`; overlapping keys are listed without
inventing effective override precedence. `no_connect_scope` is
`instance-attribute-assertion-only`: `yes`/`1` means an observed assertion;
`absent` means no instance NC attribute, not an electrically connected pin.
Other values remain `unknown`, with original missing/null/value preserved.
The installed writer does explicitly produce `no` in one default-override path;
this conservative profile does not compute the effective default/override state.

Duplicate key detection uses per-parent sets. Component/pin candidate expansion
is limited to 200,000 per page and fails before returning a partial report.
Original archive byte/record budgets still apply. These are engineering limits,
not an industrial capacity measurement.

Exact static-source path, fingerprint and character offsets, plus the real
replay command and summary, are recorded in
[R81 evidence](../development/evidence/eda-r81-native-association.json).
Licensed bundle contents and original engineering source remain private.

The v1 consumer remains unchanged. This is an explicit v2 profile so that
existing consumers do not silently change semantics.
