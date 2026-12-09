# EPRJ3 Manifest Observation v1

EDA-R24 adds a read-only structural observation for an already archived full EPRJ3 project. The canonical payload contract is [eprj3-manifest-observation-v1.schema.json](../../knowledge/schemas/eprj3-manifest-observation-v1.schema.json).

## Run

From the repository root, after loading the D-drive environment:

```powershell
. .\scripts\project-env.ps1
python scripts/evidence_base.py --root "D:/eda agent/knowledge" observe-eprj3-manifest <snapshot-record-id>
python scripts/evidence_base.py --root "D:/eda agent/knowledge" index
python scripts/evidence_base.py --root "D:/eda agent/knowledge" doctor
```

The parent must be an `eda-project-bundle` record produced by `snapshot-project`. The command verifies the archived inventory and every project file hash, parses the single root `.eprj3` manifest, writes a new immutable JSON object and record, and sets `derived_from` to the complete project snapshot. Repeating the command for the same snapshot is content-addressed and idempotent. Run `index` and `doctor` after corpus changes before searching the new record.

## Observation semantics

The JSON retains the original parsed manifest and a preorder list of JSON Pointer nodes. Object members, arrays, strings, numbers, booleans and null values remain distinct; empty strings and null are explicit values, while a missing member has no node. JSON Pointer escapes `~` and `/` per RFC 6901. The source section binds the parent record, snapshot object, inventory, manifest path and exact manifest bytes by SHA-256.

The output is an observation of JSON structure, not an EPRJ3 semantic decoder. It does not infer board identity from competing views, resolve sibling-file references, interpret symbol/footprint identities, reconstruct schematic nets or approve electrical meaning. `semantic_relationships: not-inferred` is intentional. Unknown or empty native fields remain as observed; missing relations require a later versioned parser and independent validation.

## Validation limits

Synthetic tests cover hierarchy, duplicate board views, escaped keys, empty string, null, array values, idempotence, wrong parent type and inventory mismatch. They do not validate compatibility across EDA releases, real community projects, schematic connectivity, PCB geometry, DRC, license interpretation or electrical function. A user's selected four-layer supply project remains the required real-case input.
