"""Select an evidence subgraph from one validated ENET export; not a design solver."""
from __future__ import annotations

from copy import deepcopy
import hashlib

from jsonschema import Draft202012Validator

from verify_jlceda_enet import pointer, utf16, validate_report
from verify_jlceda_enet_v2 import validate_report as validate_report_v2
from verify_jlceda_probe import ROOT, require, same_json, strict_loads

PROFILE = ROOT / "knowledge/config/enet-module-candidate-v1.json"
SCHEMA = ROOT / "knowledge/schemas/enet-module-candidate-v1.schema.json"


def _contract(version=1):
    require(type(version) is int and version in (1, 2), "Unsupported module candidate version")
    profile_path = PROFILE if version == 1 else ROOT / 'knowledge/config/enet-module-candidate-v2.json'
    schema_path = SCHEMA if version == 1 else ROOT / 'knowledge/schemas/enet-module-candidate-v2.schema.json'
    profile = strict_loads(profile_path.read_text("utf-8"))
    require(profile["profile_id"] == f"enet-module-candidate-v{version}", "Unsupported module candidate profile")
    return profile, Draft202012Validator(strict_loads(schema_path.read_text("utf-8")))


def _report(report_bytes, version=1):
    require(type(report_bytes) is bytes, "Source report must be exact bytes")
    report = strict_loads(report_bytes.decode("utf-8"))
    checked = (validate_report if version == 1 else validate_report_v2)(report)
    require(type(report.get('schema_version')) is int and report['schema_version'] == version,
            'Source report version differs from explicit module version')
    require(checked["state"] == "normalized", "Module selection requires a normalized source report")
    return report


def build_candidate(report_bytes: bytes, component_ids: list[str], *, source_version=1) -> dict:
    """Copy selected components and preserve every exported peer on their touched nets."""
    _contract(source_version)
    report = _report(report_bytes, source_version)
    require(type(component_ids) is list and bool(component_ids) and
            all(isinstance(cid, str) and bool(cid) for cid in component_ids), "Selection must be a nonempty string-ID list")
    require(len(set(component_ids)) == len(component_ids), "Duplicate selected component ID")
    selected = set(component_ids)
    graph = report["graph"]
    by_id = {c["id"]: c for c in graph["components"]}
    require(selected <= by_id.keys(), "Unknown selected component ID")
    ordered_ids = sorted(selected, key=utf16)
    components = [deepcopy(by_id[cid]) for cid in ordered_ids]
    nets, external_ids = [], set()
    for net in graph["nets"]:
        selected_pins = [deepcopy(ref) for ref in net["pins"] if ref["component_id"] in selected]
        if not selected_pins:
            continue
        external_pins = [deepcopy(ref) for ref in net["pins"] if ref["component_id"] not in selected]
        external_ids.update(ref["component_id"] for ref in external_pins)
        nets.append(dict(name=net["name"], scope="boundary-export" if external_pins else "internal-export",
                         selected_pins=selected_pins, external_pins=external_pins))
    unconnected = [deepcopy(ref) for ref in graph["unconnected_pins"] if ref["component_id"] in selected]
    external = [{key: deepcopy(by_id[cid][key]) for key in ("id", "source_pointer", "props")}
                for cid in sorted(external_ids, key=utf16)]
    profile, validator = _contract(source_version)
    candidate = dict(schema_version=source_version, kind="enet-module-candidate", profile_id=profile["profile_id"],
                     source_report_sha256=hashlib.sha256(report_bytes).hexdigest(), source_sha256=report["source_sha256"],
                     selection=dict(component_ids=ordered_ids), components=components, nets=nets,
                     unconnected_pins=unconnected, external_components=external,
                     summary=dict(component_count=len(components), pin_count=sum(len(c["pins"]) for c in components),
                                  internal_net_count=sum(n["scope"] == "internal-export" for n in nets),
                                  boundary_net_count=sum(n["scope"] == "boundary-export" for n in nets),
                                  external_component_count=len(external), unconnected_pin_count=len(unconnected)),
                     assessment="candidate-unreviewed", function="unknown", functional_completeness="not-established",
                     operating_conditions="unknown", physical_pin_verification="not-run", electrical_verification="not-run",
                     persistence_verification="not-run", limits=deepcopy(profile["limits"]))
    validator.validate(candidate)
    return candidate


def validate_candidate(candidate: dict, report_bytes: bytes) -> dict:
    """Rebuild from the original report bytes; a matching schema alone is insufficient."""
    version = candidate.get('schema_version')
    _, validator = _contract(version)
    validator.validate(candidate)
    expected = build_candidate(report_bytes, candidate["selection"]["component_ids"], source_version=version)
    require(same_json(candidate, expected), "Candidate differs from its complete source-derived selection")
    return dict(source_report_sha256=candidate["source_report_sha256"], source_sha256=candidate["source_sha256"],
                summary=deepcopy(candidate["summary"]), assessment=candidate["assessment"],
                scope="Source-derived export subgraph only; not functional or engineering acceptance")


def _lookup_consistency(candidate):
    """Check local graph references without claiming source authenticity or omitted-peer detection."""
    version = candidate.get('schema_version')
    profile, validator = _contract(version)
    validator.validate(candidate)
    require(same_json(candidate["limits"], profile["limits"]), "Candidate limits differ from profile")
    components, external = candidate["components"], candidate["external_components"]
    ids, external_ids = [c["id"] for c in components], [c["id"] for c in external]
    require(ids == sorted(set(ids), key=utf16) and ids == candidate["selection"]["component_ids"], "Selected component IDs disagree")
    require(external_ids == sorted(set(external_ids), key=utf16) and not set(ids) & set(external_ids), "Invalid external IDs")
    pins = {}
    for c in components + external:
        require(c["source_pointer"] == "/components/" + pointer(c["id"]), "Wrong component source pointer")
        require("Unique ID" not in c["props"] or c["props"]["Unique ID"] == c["id"], "Wrong component property identity")
    for c in components:
        pin_ids = [p["id"] for p in c["pins"]]
        require(pin_ids == sorted(set(pin_ids), key=utf16), "Invalid selected pin identities")
        for p in c["pins"]:
            require(p["number"] == p["id"] and p["source_pointer"] == c["source_pointer"] + "/pinInfoMap/" + pointer(p["id"]), "Wrong pin identity/pointer")
            require(p["connection_state"] == ("net-reported" if p["net"] else "unconnected-reported"), "Wrong reported pin state")
            if version == 2:
                present = p['props_state'] == 'object-reported'
                require((isinstance(p['props'], dict) if present else p['props'] is None), 'Wrong pin props presence')
                require(p['props_source_pointer'] == (p['source_pointer']+'/props' if present else None), 'Wrong pin props pointer')
            require(p['props'] is None or "Pin Number" not in p["props"] or p["props"]["Pin Number"] == p["id"], "Wrong pin property identity")
            pins[(c["id"], p["id"])] = p
    net_names = [n["name"] for n in candidate["nets"]]
    require(net_names == sorted(set(net_names), key=utf16), "Invalid net identities")
    seen, peers, external_pin_ids = set(), set(), set()
    for n in candidate["nets"]:
        require(n["scope"] == ("boundary-export" if n["external_pins"] else "internal-export"), "Wrong net boundary state")
        for group, is_external in ((n["selected_pins"], False), (n["external_pins"], True)):
            refs = [(r["component_id"], r["pin_id"]) for r in group]
            require(refs == sorted(set(refs), key=lambda r: (utf16(r[0]), utf16(r[1]))), "Invalid or duplicate net pin references")
            for ref in group:
                key = (ref["component_id"], ref["pin_id"])
                require(ref["source_pointer"] == "/components/" + pointer(key[0]) + "/pinInfoMap/" + pointer(key[1]), "Wrong reference pointer")
                if is_external:
                    require(key[0] in external_ids and key not in external_pin_ids, "External pin component absent or duplicated")
                    external_pin_ids.add(key)
                    peers.add(key[0])
                else:
                    require(key in pins and key not in seen and pins[key]["net"] == n["name"], "Wrong selected net membership")
                    seen.add(key)
    disconnected_ids = [(r["component_id"], r["pin_id"]) for r in candidate["unconnected_pins"]]
    require(disconnected_ids == sorted(set(disconnected_ids), key=lambda r: (utf16(r[0]), utf16(r[1]))), "Invalid unconnected pin order")
    for ref in candidate["unconnected_pins"]:
        key = (ref["component_id"], ref["pin_id"])
        require(key in pins and key not in seen and pins[key]["net"] == "" and ref["source_pointer"] == pins[key]["source_pointer"], "Wrong unconnected membership")
        seen.add(key)
    require(seen == set(pins) and peers == set(external_ids), "Incomplete local pin/external membership")
    summary = dict(component_count=len(ids), pin_count=len(pins), internal_net_count=sum(n["scope"] == "internal-export" for n in candidate["nets"]),
                   boundary_net_count=sum(n["scope"] == "boundary-export" for n in candidate["nets"]),
                   external_component_count=len(external_ids), unconnected_pin_count=len(candidate["unconnected_pins"]))
    require(same_json(summary, candidate["summary"]), "Wrong candidate summary")


def lookup(candidate: dict, component_id: str | None = None, pin_id: str | None = None,
           net_name: str | None = None) -> dict:
    """Exact identity lookup; keep full touched-net peer lists even for a narrow query."""
    _lookup_consistency(candidate)
    for value in (component_id, pin_id, net_name):
        require(value is None or (isinstance(value, str) and bool(value)), "Lookup identities must be nonempty strings")
    selected = {c["id"]: c for c in candidate["components"]}
    external = {c["id"]: c for c in candidate["external_components"]}
    if component_id is not None:
        require(component_id in selected or component_id in external, "Unknown component ID")
    if pin_id is not None:
        require(component_id is not None and component_id in selected, "Pin lookup requires a selected component; external pin details are not stored")
        require(any(p["id"] == pin_id for p in selected[component_id]["pins"]), "Unknown pin ID")
    if net_name is not None:
        require(any(n["name"] == net_name for n in candidate["nets"]), "Unknown net name")

    def matches_ref(ref):
        return (component_id is None or ref["component_id"] == component_id) and (pin_id is None or ref["pin_id"] == pin_id)

    nets = [n for n in candidate["nets"] if (net_name is None or n["name"] == net_name) and
            (component_id is None or any(matches_ref(ref) for ref in n["selected_pins"] + n["external_pins"]))]
    unconnected = [ref for ref in candidate["unconnected_pins"] if net_name is None and matches_ref(ref)]
    found_components = []
    for c in candidate["components"]:
        if component_id is not None and c["id"] != component_id:
            continue
        pins = [p for p in c["pins"] if (pin_id is None or p["id"] == pin_id) and (net_name is None or p["net"] == net_name)]
        if net_name is not None and not pins:
            continue
        found_components.append(dict(c, pins=pins))
    # Narrow selected-component/pin queries still return complete peer metadata for every returned net.
    peer_ids = {ref["component_id"] for n in nets for ref in n["external_pins"]}
    if component_id in external:
        # A known explicit external identity remains available even when a second filter has no matching net.
        peer_ids.add(component_id)
    found_external = [c for c in candidate["external_components"] if c["id"] in peer_ids]
    return deepcopy(dict(query=dict(component_id=component_id, pin_id=pin_id, net_name=net_name),
                         source_report_sha256=candidate["source_report_sha256"], components=found_components,
                         external_components=found_external, nets=nets, unconnected_pins=unconnected,
                         assessment=candidate["assessment"], scope="Exact candidate identities; full touched-net peer lists preserved",
                         source_verification="not-performed-by-lookup", limits=candidate["limits"]))
