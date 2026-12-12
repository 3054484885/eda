"""Compile visual graph candidates to offline EasyEDA canonical connectivity.

Explicit target bindings are caller claims, not authenticated host readings.
This bridge neither loads libraries nor authorizes writes. It does not infer
physical pin numbers, missing source pins, NC intent or electrical equivalence.
"""
from __future__ import annotations

import copy
import json
import re

from scripts import model_circuit_candidates as candidates


def _keys(value, required):
    if not isinstance(value, dict) or set(value) != set(required):
        raise ValueError("Unexpected or missing binding fields")


def _text(value):
    return (isinstance(value, str) and bool(value.strip()) and len(value) <= 4096
            and not any(ord(char) < 32 or 0xD800 <= ord(char) <= 0xDFFF for char in value))


def compile_connectivity(content, manifest, bindings, context):
    """Return canonical 1.4 data plus separate candidate/binding provenance.

    Content and manifest must be supplied together from the current candidate
    invocation. A self-consistent serialized report is NOT authenticated input.
    All graph components/pins/nets must be mapped; no selected partial graph.
    """
    schema = json.loads(candidates.SCHEMA_PATH.read_bytes())
    candidates.validate_graph(content, manifest, schema)
    _keys(context, ("projectId", "documentId"))
    if not all(_text(value) for value in context.values()):
        raise ValueError("Explicit target project and document identities required")
    _keys(bindings, ("circuit_id", "evidence", "components", "nets"))
    if content["status"] != "candidates" or not _text(bindings["evidence"]):
        raise ValueError("Circuit candidates and binding evidence required")
    circuits = [circuit for circuit in content["circuits"] if circuit["id"] == bindings["circuit_id"]]
    if len(circuits) != 1:
        raise ValueError("Explicit source circuit not found")
    circuit = circuits[0]
    if not isinstance(bindings["components"], list) or not isinstance(bindings["nets"], list):
        raise ValueError("Explicit component and net bindings required")
    source_components = {item["id"]: item for item in circuit["components"]}
    if len(bindings["components"]) != len(source_components):
        raise ValueError("Target component inventory does not cover source circuit")
    seen_source, seen_ids, seen_refs, endpoint_targets = set(), set(), set(), {}
    components = []
    for binding in bindings["components"]:
        _keys(binding, ("source_component_id", "id", "ref", "deviceUuid", "libraryUuid", "evidence", "pins"))
        if not all(_text(binding[key]) for key in ("source_component_id", "id", "ref", "evidence")):
            raise ValueError("Explicit component identity/evidence required")
        if not re.fullmatch(r"[A-Za-z]+[1-9][0-9]*", binding["ref"]):
            raise ValueError("Only classic target designators supported")
        for key in ("deviceUuid", "libraryUuid"):
            if not isinstance(binding[key], str) or not re.fullmatch(r"[0-9a-fA-F]{32}", binding[key]):
                raise ValueError("Explicit target library/device UUID required")
        for value, seen in ((binding["source_component_id"], seen_source),
                            (binding["id"], seen_ids), (binding["ref"], seen_refs)):
            if value in seen:
                raise ValueError("Duplicate target or source component identity")
            seen.add(value)
        source = source_components.get(binding["source_component_id"])
        if source is None:
            raise ValueError("Unknown source component")
        source_pins = {pin["id"]: pin for pin in source["pins"]}
        if not isinstance(binding["pins"], list) or len(binding["pins"]) != len(source_pins):
            raise ValueError("Complete source pin mapping required")
        pins, source_ids, numbers = [], set(), set()
        for mapping in binding["pins"]:
            _keys(mapping, ("source_pin_id", "number", "name", "evidence"))
            if (not all(_text(mapping[key]) for key in ("source_pin_id", "number", "evidence"))
                    or not isinstance(mapping["name"], str)
                    or (mapping["name"] != "" and not _text(mapping["name"]))):
                raise ValueError("Explicit physical pin identity/name/evidence required")
            pin = source_pins.get(mapping["source_pin_id"])
            if pin is None or mapping["source_pin_id"] in source_ids or mapping["number"] in numbers:
                raise ValueError("Unknown or duplicate pin binding")
            source_ids.add(mapping["source_pin_id"])
            numbers.add(mapping["number"])
            if pin["connection_state"] == "unknown":
                raise ValueError("Unknown source connection cannot be compiled")
            if pin["number"] is not None and pin["number"] != mapping["number"]:
                raise ValueError("Observed pin number cannot be silently renumbered")
            if pin["name"] is not None and pin["name"] != mapping["name"]:
                raise ValueError("Observed pin name differs from target")
            output = {"number": mapping["number"]}
            if mapping["name"]:
                output["name"] = mapping["name"]
            if pin["connection_state"] == "nc":
                output["noConnected"] = True
            elif pin["connection_state"] == "unconnected":
                output["connectionState"] = "unconnected"
            pins.append(output)
            endpoint_targets[(source["id"], pin["id"])] = (binding["id"], mapping["number"])
        components.append({"id": binding["id"], "ref": binding["ref"],
            "device": {"deviceUuid": binding["deviceUuid"], "libraryUuid": binding["libraryUuid"]}, "pins": pins})
    source_nets = {net["id"]: net for net in circuit["nets"]}
    if len(bindings["nets"]) != len(source_nets):
        raise ValueError("Complete source net mapping required")
    nets, connections, source_net_ids, target_net_ids, names = [], [], set(), set(), set()
    for mapping in bindings["nets"]:
        _keys(mapping, ("source_net_id", "id", "name", "evidence"))
        if not all(_text(value) for value in mapping.values()):
            raise ValueError("Explicit net name/identity/evidence required")
        source = source_nets.get(mapping["source_net_id"])
        if source is None:
            raise ValueError("Unknown source net")
        for value, seen in ((mapping["source_net_id"], source_net_ids),
                            (mapping["id"], target_net_ids), (mapping["name"], names)):
            if value in seen:
                raise ValueError("Duplicate net mapping or target name would merge candidate networks")
            seen.add(value)
        if source["name"] is not None and source["name"] != mapping["name"]:
            raise ValueError("Observed net label cannot be silently renamed")
        nets.append({"id": mapping["id"], "name": mapping["name"]})
        for endpoint in source["members"]:
            component_id, number = endpoint_targets[(endpoint["component_id"], endpoint["pin_id"])]
            connections.append({"componentId": component_id, "pinNumber": number,
                                "netId": mapping["id"], "kind": "pin_net"})
    connectivity = {"schemaVersion": "1.4", **context, "components": components,
                    "nets": nets, "connections": connections}
    return {"schema_version": 1, "kind": "visual-circuit-connectivity-candidate",
        "connectivity": connectivity,
        "provenance": {"source_manifest": copy.deepcopy(manifest),
            "source_circuit": copy.deepcopy(circuit), "bindings": copy.deepcopy(bindings)},
        "generation": {"state": "offline-candidate", "host_write": "not-authorized-by-this-result",
            "blockers": ["visual-topology-not-independently-verified", "source-record-eligibility-not-verified",
                "target-bindings-caller-declared-not-host-verified", "physical-pin-inventory-not-host-verified",
                "electrical-and-package-equivalence-not-verified", "candidate-boundary-completeness-not-verified",
                "geometry-and-persistence-not-verified"]},
        "limitations": ["No EDA mutation, geometry, ERC/DRC, simulation or manufacturing acceptance",
            "Explicit mappings do not authenticate source pixels, model accuracy, NC claims or library compatibility",
            "Source circuit unresolved items remain in provenance; no engineering validation is granted"]}
