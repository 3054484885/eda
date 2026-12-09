# Native schematic inventory v2

`native-schematic-inventory-v2` consumes the observed native archive v2 and
produces a lossless schematic inventory for downstream module extraction.

The installed Professional host was statically inspected at
`4.1.76.b513290e`. Its source-pin API validates an instance pin identity as
`primitiveId-pinId`, and its `setNoConnect` path treats `NO_CONNECT` values
`yes` and `1` as asserted. The v2 consumer therefore preserves compound
`ATTR.parentId` values and associates them with a selected symbol PIN only
when the component, symbol and PART identities are independently resolved.

The report deliberately keeps `network_membership`, `host_verification` and
`engineering_verification` unresolved. A literal compound match is an
instance-pin attribute observation; it does not prove wire topology, physical
pin mapping, ERC, or DRC. Unknown compound parents remain retained as raw
attributes and do not become pins.

The v1 consumer remains unchanged. This is an explicit v2 profile so that
existing consumers do not silently change semantics.
