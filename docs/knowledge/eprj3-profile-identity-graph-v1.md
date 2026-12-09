# EPRJ3 Profile Identity Graph v1

EDA-R25 derives a candidate identity graph from an immutable R24 manifest observation. The canonical output contract is [eprj3-profile-identity-graph-v1.schema.json](../../knowledge/schemas/eprj3-profile-identity-graph-v1.schema.json).

## Run

```powershell
. .\scripts\project-env.ps1
python scripts/evidence_base.py --root "D:/eda agent/knowledge" derive-eprj3-profile-graph <manifest-observation-record-id>
python scripts/evidence_base.py --root "D:/eda agent/knowledge" index
python scripts/evidence_base.py --root "D:/eda agent/knowledge" doctor
```

The input must be an immutable `eda-manifest-observation` record. The derived record links to that observation, which in turn links to the full project snapshot. Rebuild the disposable index after adding the record.

## Projection rules

The projector keeps the top-level `boards` array separate from `profile.boards`, `profile.schematics`, `profile.sheets`, `profile.pcbs` and `profile.panels`. It records explicit `uuid`, `board` and `schematic_uuid` fields and compares only nonempty UUID strings. A unique key/UUID-consistent match is reported as `resolved-exact-id-candidate`; this is a structural match, not proof that the application assigns the expected design meaning.

Missing collections, missing fields, `null`, empty strings, wrong value types, dangling IDs, duplicate target IDs and map-key/UUID disagreement remain distinct. `source` and `parent_uuid` are retained as raw field observations; the projector does not treat them as paths or resolve files. The root/profile board comparison reports only set equality/difference and never selects one view as authoritative. Electrical semantics are always `not-inferred`.

## Evidence boundary

Four read-only D-drive historical isolated fixtures were processed in memory during EDA-R25. They yielded 18 reference candidates: 16 exact UUID candidates and 2 empty references; all four had different root/profile board ID sets. These are development fixtures, not the user's selected competition project, a representative dataset or an independently labeled accuracy benchmark. The result does not establish EPRJ3 compatibility across releases, file-to-manifest links, actual host identity, schematic connectivity, PCB semantics or electrical correctness.

This is an engineering projection step, not a reproduction of DocEDA, MuaLLM, BEIR, Lost in the Middle or Hardware Descriptions. Later work must compare these candidates with the current host's read-only project-tree observations and a user-selected real project before assigning engineering meaning.
