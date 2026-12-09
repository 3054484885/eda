"""Project explicit EPRJ3 profile UUID fields without asserting design semantics."""

COLLECTIONS = ("boards", "schematics", "sheets", "pcbs", "panels")
OBSERVED_FIELDS = ("uuid", "board", "schematic_uuid", "source", "parent_uuid")
STRING_ID_FIELDS = {"uuid", "board", "schematic_uuid", "parent_uuid"}
RELATION_SPECS = (
    ("schematics", "board", "boards"),
    ("sheets", "schematic_uuid", "schematics"),
    ("pcbs", "board", "boards"),
)


def _escape_pointer(value):
    return str(value).replace("~", "~0").replace("/", "~1")


def _field(parent, key, pointer):
    field_pointer = pointer + "/" + _escape_pointer(key)
    if key not in parent:
        return {"pointer": field_pointer, "state": "missing"}
    value = parent[key]
    if value is None:
        state = "null"
    elif value == "":
        state = "empty-string"
    elif key in STRING_ID_FIELDS and not isinstance(value, str):
        state = "wrong-type"
    else:
        state = "present"
    return {"pointer": field_pointer, "state": state, "value": value}


def _collection(profile, name):
    pointer = "/profile/" + _escape_pointer(name)
    if profile is None:
        return {"state": "parent-unavailable", "pointer": pointer, "entries": []}
    if name not in profile:
        return {"state": "missing", "pointer": pointer, "entries": []}
    value = profile[name]
    if value is None:
        return {"state": "null", "pointer": pointer, "entries": []}
    if not isinstance(value, dict):
        return {"state": "wrong-type", "pointer": pointer, "entries": []}
    entries = []
    for key in sorted(value):
        item = value[key]
        entry_pointer = pointer + "/" + _escape_pointer(key)
        if not isinstance(item, dict):
            entries.append({"map_key": key, "pointer": entry_pointer, "json_type": _json_type(item),
                            "fields": []})
            continue
        fields = [_field(item, field, entry_pointer) for field in OBSERVED_FIELDS]
        uuid = next(field for field in fields if field["pointer"] == entry_pointer + "/uuid")
        entries.append({"map_key": key, "pointer": entry_pointer, "json_type": "object",
                        "uuid": uuid, "fields": fields})
    return {"state": "empty" if not value else "observed", "pointer": pointer, "entries": entries}


def _json_type(value):
    if value is None:
        return "null"
    if isinstance(value, bool):
        return "boolean"
    if isinstance(value, str):
        return "string"
    if isinstance(value, (int, float)):
        return "number"
    if isinstance(value, list):
        return "array"
    if isinstance(value, dict):
        return "object"
    raise ValueError("Unsupported JSON value")


def _root_boards(manifest):
    if "boards" not in manifest:
        return {"state": "missing", "pointer": "/boards", "json_type": "missing", "count": None, "ids": []}
    value = manifest["boards"]
    if not isinstance(value, list):
        return {"state": "null" if value is None else "wrong-type", "pointer": "/boards",
                "json_type": _json_type(value), "count": None, "ids": []}
    ids = []
    for index, item in enumerate(value):
        pointer = "/boards/" + str(index)
        ids.append(_field(item, "uuid", pointer) if isinstance(item, dict)
                   else {"pointer": pointer, "state": "wrong-type", "value": item})
    return {"state": "empty" if not value else "observed", "pointer": "/boards", "json_type": "array",
            "count": len(value), "ids": ids}


def _board_view_comparison(root, profile_boards):
    if root["json_type"] != "array" or profile_boards["state"] not in {"empty", "observed"}:
        return "not-comparable"
    root_ids = [item.get("value") for item in root["ids"]]
    profile_ids = [entry.get("uuid", {}).get("value") for entry in profile_boards["entries"]]
    if any(not isinstance(value, str) or not value for value in root_ids + profile_ids):
        return "ids-unavailable"
    if (len(root_ids) != len(set(root_ids)) or len(profile_ids) != len(set(profile_ids))):
        return "duplicate-ids"
    return "id-set-equal" if set(root_ids) == set(profile_ids) else "id-set-different"


def _references(collections):
    results = []
    for source_name, field_name, target_name in RELATION_SPECS:
        source = collections[source_name]
        target = collections[target_name]
        target_by_id = {}
        if target["state"] in {"empty", "observed"}:
            for entry in target["entries"]:
                uuid = entry.get("uuid", {})
                value = uuid.get("value")
                if uuid.get("state") in {"empty-string", "missing", "null"} or not isinstance(value, str):
                    continue
                target_by_id.setdefault(value, []).append(entry)
        for entry in source["entries"]:
            field = next((item for item in entry["fields"] if item["pointer"].endswith("/" + field_name)), None)
            if field is None:
                continue
            value = field.get("value")
            targets = target_by_id.get(value, []) if isinstance(value, str) and value else []
            if field["state"] == "missing":
                state = "reference-missing"
            elif field["state"] == "null":
                state = "reference-null"
            elif field["state"] == "empty-string":
                state = "reference-empty"
            elif not isinstance(value, str):
                state = "reference-wrong-type"
            elif target["state"] not in {"empty", "observed"}:
                state = "target-collection-unobserved"
            elif len(targets) > 1:
                state = "target-id-ambiguous"
            elif not targets:
                state = "target-id-unresolved"
            elif targets[0]["map_key"] != targets[0]["uuid"].get("value"):
                state = "target-key-uuid-mismatch"
            elif entry.get("map_key") != entry.get("uuid", {}).get("value"):
                state = "source-key-uuid-mismatch"
            else:
                state = "resolved-exact-id-candidate"
            results.append({"source_collection": source_name, "source_pointer": entry["pointer"],
                            "field_pointer": field["pointer"], "field_name": field_name,
                            "target_collection": target_name, "target_id": value,
                            "target_pointers": [target_entry["pointer"] for target_entry in targets],
                            "state": state,
                            "interpretation": "Native field-name and exact UUID comparison only; design meaning unverified"})
    return results


def derive(observation, observation_record_id):
    if not isinstance(observation, dict) or observation.get("kind") != "eprj3-manifest-observation":
        raise ValueError("Expected an EPRJ3 manifest observation")
    manifest = observation.get("manifest")
    if not isinstance(manifest, dict) or manifest.get("format") != "folder":
        raise ValueError("Unsupported EPRJ3 folder manifest")
    profile_present = "profile" in manifest
    profile = manifest.get("profile")
    if not profile_present:
        profile_state = "missing"
        profile = None
    elif profile is None:
        profile_state = "null"
    elif not isinstance(profile, dict):
        profile_state = "wrong-type"
        profile = None
    else:
        profile_state = "object"
    collections = {name: _collection(profile, name) for name in COLLECTIONS}
    root_boards = _root_boards(manifest)
    references = _references(collections)
    return {
        "schema_version": 1,
        "kind": "eprj3-profile-identity-graph",
        "assessment": "candidate-structural-relations-unreviewed",
        "source": {
            "manifest_observation_record_id": observation_record_id,
            "snapshot_record_id": observation["source"]["snapshot_record_id"],
            "manifest_sha256": observation["source"]["manifest_sha256"],
        },
        "views": {"root_boards": root_boards, "profile_state": profile_state, "profile_collections": collections,
                  "root_profile_boards_comparison": _board_view_comparison(root_boards, collections["boards"])},
        "references": references,
        "electrical_semantics": "not-inferred",
    }
