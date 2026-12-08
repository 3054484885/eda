from copy import deepcopy
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import unittest

from jsonschema import ValidationError

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from enet_module import ROOT, build_candidate, lookup, validate_candidate
from verify_jlceda_enet import normalize_source


def report_bytes():
    def pin(number, net):
        return dict(name="terminal", number=number, net=net, props={"Pin Number": number, "extra": {"a": [True, None]}})
    def component(cid, pairs):
        return dict(props={"Unique ID": cid, "Designator": "U1", "NO_CONNECT": "yes"}, pinInfoMap={p: pin(p, n) for p, n in pairs})
    source = dict(version="2.0.0", components={"beta": component("beta", [("1", "shared"), ("2", "outside")]),
                   "alpha": component("alpha", [("01", "shared"), ("2", ""), ("3", "solo")]),
                   "gamma": component("gamma", [("1", "outside")])},
                  designRule={}, differentialPair={}, netClass={}, equalLengthNetGroup={})
    report = normalize_source(json.dumps(source, ensure_ascii=False))
    return (json.dumps(report, ensure_ascii=False, indent=2) + "\n").encode("utf-8")


class EnetModuleTests(unittest.TestCase):
    def test_partial_selection_keeps_complete_touched_net_external_peers(self):
        raw = report_bytes()
        c = build_candidate(raw, ["alpha"])
        self.assertEqual(c["selection"], dict(component_ids=["alpha"]))
        self.assertEqual(c["source_report_sha256"], hashlib.sha256(raw).hexdigest())
        self.assertEqual(c["summary"], dict(component_count=1, pin_count=3, internal_net_count=1, boundary_net_count=1,
                                             external_component_count=1, unconnected_pin_count=1))
        self.assertEqual([n["name"] for n in c["nets"]], ["shared", "solo"])
        self.assertEqual(c["nets"][0]["scope"], "boundary-export")
        self.assertEqual(c["nets"][0]["external_pins"], [dict(component_id="beta", pin_id="1", source_pointer="/components/beta/pinInfoMap/1")])
        self.assertEqual([p["id"] for p in c["components"][0]["pins"]], ["01", "2", "3"])
        self.assertEqual(c["components"][0]["pins"][1]["intentional_nc"], "unknown")
        self.assertEqual(c["external_components"][0]["id"], "beta")
        self.assertNotIn("pins", c["external_components"][0])
        self.assertEqual(c["function"], "unknown")
        self.assertEqual(c["assessment"], "candidate-unreviewed")
        self.assertEqual(validate_candidate(c, raw)["summary"], c["summary"])

    def test_selection_closure_and_full_selection_do_not_merge_same_designators(self):
        raw = report_bytes()
        c = build_candidate(raw, ["beta", "alpha"])
        self.assertEqual(c["selection"]["component_ids"], ["alpha", "beta"])
        self.assertEqual(c["summary"]["internal_net_count"], 2)
        self.assertEqual(c["summary"]["boundary_net_count"], 1)
        self.assertEqual(c["external_components"][0]["id"], "gamma")
        full = build_candidate(raw, ["gamma", "beta", "alpha"])
        self.assertEqual(full["external_components"], [])
        self.assertEqual(full["summary"]["boundary_net_count"], 0)
        self.assertEqual(full["summary"]["internal_net_count"], 3)
        self.assertEqual(full["summary"]["component_count"], 3)

    def test_known_component_with_empty_pin_inventory_is_not_unknown_identity(self):
        source = dict(version="2.0.0", components={"blank": dict(props={}, pinInfoMap={})},
                      designRule={}, differentialPair={}, netClass={}, equalLengthNetGroup={})
        raw = json.dumps(normalize_source(json.dumps(source))).encode("utf-8")
        candidate = build_candidate(raw, ["blank"])
        self.assertEqual(candidate["summary"]["pin_count"], 0)
        result = lookup(candidate, component_id="blank")
        self.assertEqual(result["components"][0]["id"], "blank")
        self.assertEqual(result["components"][0]["pins"], [])
        self.assertEqual(result["nets"], [])
        with self.assertRaises(ValueError):
            lookup(candidate, component_id="blank", pin_id="1")

    def test_empty_unknown_duplicate_and_non_identity_selections_reject(self):
        raw = report_bytes()
        for selected in ([], [""], ["unknown"], ["U1"], ["alpha", "alpha"], [1], "alpha", ["alp"]):
            with self.subTest(selected=selected), self.assertRaises(ValueError):
                build_candidate(raw, selected)
        for data in (raw.decode("utf-8"), bytearray(raw), b"not-json", b"\xff"):
            with self.subTest(data=type(data)), self.assertRaises((ValueError, UnicodeError)):
                build_candidate(data, ["alpha"])

    def test_all_non_normalized_reports_and_forged_graph_reject(self):
        for source in ("", "{}", "{", '{"version":"2.0.0","components":[]}'):
            report = normalize_source(source)
            with self.assertRaises(ValueError):
                build_candidate(json.dumps(report).encode("utf-8"), ["alpha"])
        r = json.loads(report_bytes())
        r["graph"]["components"][0]["props"]["Designator"] = "forged"
        with self.assertRaises(ValueError):
            build_candidate(json.dumps(r).encode("utf-8"), ["alpha"])

    def test_complete_rebuild_rejects_hash_pointer_summary_boundary_and_peer_tampering(self):
        raw = report_bytes()
        changes = [lambda c: c.update(source_report_sha256="0" * 64), lambda c: c.update(source_sha256="0" * 64),
                   lambda c: c["components"][0].update(source_pointer="/forged"), lambda c: c["summary"].update(pin_count=99),
                   lambda c: c["nets"][0].update(scope="internal-export"), lambda c: c["nets"][0].update(external_pins=[]),
                   lambda c: c.update(external_components=[]), lambda c: c["components"][0]["props"].update(Designator="changed"),
                   lambda c: c["components"][0]["pins"][1].update(intentional_nc="known"), lambda c: c.update(schema_version=True)]
        for change in changes:
            c = build_candidate(raw, ["alpha"])
            change(c)
            with self.subTest(change=change), self.assertRaises((ValueError, ValidationError)):
                validate_candidate(c, raw)
        c = build_candidate(raw, ["alpha"])
        same_report_new_bytes = json.dumps(json.loads(raw), separators=(",", ":")).encode("utf-8")
        with self.assertRaises(ValueError):
            validate_candidate(c, same_report_new_bytes)

    def test_exact_lookup_handles_known_empty_combinations_and_preserves_net_peer_lists(self):
        c = build_candidate(report_bytes(), ["alpha"])
        result = lookup(c, component_id="alpha", pin_id="01")
        self.assertEqual(len(result["components"][0]["pins"]), 1)
        self.assertEqual(result["nets"][0]["external_pins"][0]["component_id"], "beta")
        empty = lookup(c, component_id="alpha", pin_id="2", net_name="solo")
        self.assertEqual(empty["components"], [])
        self.assertEqual(empty["nets"], [])
        unconnected = lookup(c, component_id="alpha", pin_id="2")
        self.assertEqual(unconnected["nets"], [])
        self.assertEqual(unconnected["unconnected_pins"][0]["pin_id"], "2")
        peer = lookup(c, component_id="beta")
        self.assertEqual(peer["components"], [])
        self.assertEqual(peer["external_components"][0]["id"], "beta")
        self.assertEqual(peer["nets"][0]["name"], "shared")
        self.assertEqual(lookup(c, net_name="solo")["external_components"], [])
        self.assertEqual(lookup(c)["source_verification"], "not-performed-by-lookup")

    def test_lookup_rejects_unknown_exact_id_and_external_pin_details(self):
        c = build_candidate(report_bytes(), ["alpha"])
        for args in (dict(component_id="alp"), dict(component_id="U1"), dict(component_id="gamma"), dict(pin_id="01"),
                     dict(component_id="alpha", pin_id="1"), dict(component_id="beta", pin_id="1"), dict(net_name="share"),
                     dict(net_name="outside"), dict(component_id=""), dict(net_name="")):
            with self.subTest(args=args), self.assertRaises(ValueError):
                lookup(c, **args)

    def test_narrow_boundary_queries_keep_every_external_peer_metadata(self):
        c = build_candidate(report_bytes(), ["alpha"])
        for query in (dict(component_id="alpha"), dict(component_id="alpha", pin_id="01"), dict(net_name="shared")):
            result = lookup(c, **query)
            self.assertEqual(result["external_components"], c["external_components"])
            self.assertEqual(result["external_components"][0]["props"]["Unique ID"], "beta")
            self.assertEqual(result["external_components"][0]["source_pointer"], "/components/beta")
        no_shared_match = lookup(c, component_id="beta", net_name="solo")
        self.assertEqual(no_shared_match["nets"], [])
        self.assertEqual(no_shared_match["external_components"][0]["id"], "beta")

    def test_lookup_locally_rejects_malformed_membership_but_does_not_claim_source_verification(self):
        c = build_candidate(report_bytes(), ["alpha"])
        for change in (lambda v: v["nets"][0].update(scope="internal-export"), lambda v: v["nets"][0]["selected_pins"][0].update(pin_id="other"),
                       lambda v: v["summary"].update(pin_count=5), lambda v: v["components"][0].update(source_pointer="/wrong"),
                       lambda v: v["unconnected_pins"].clear()):
            v = deepcopy(c)
            change(v)
            with self.assertRaises(ValueError):
                lookup(v)

    def test_deep_copy_return_values_and_nested_pin_properties_are_isolated(self):
        raw = report_bytes()
        c = build_candidate(raw, ["alpha"])
        result = lookup(c)
        result["components"][0]["pins"][0]["props"]["extra"]["a"].append("mutate")
        result["limits"].append("mutate")
        self.assertEqual(len(c["components"][0]["pins"][0]["props"]["extra"]["a"]), 2)
        self.assertNotIn("mutate", c["limits"])
        self.assertEqual(build_candidate(raw, ["alpha"]), c)

    def test_proto_pointer_and_utf16_identity_sorting(self):
        source = dict(version="2.0.0", components={}, designRule={}, differentialPair={}, netClass={}, equalLengthNetGroup={})
        for cid in ("\ue000", "😀", "__proto__", "a/b~"):
            source["components"][cid] = dict(props={"Unique ID": cid}, pinInfoMap={"01/~": dict(name="p", number="01/~", net="共享/~", props={})})
        raw = json.dumps(normalize_source(json.dumps(source, ensure_ascii=False)), ensure_ascii=False).encode("utf-8")
        c = build_candidate(raw, ["\ue000", "😀", "a/b~"])
        self.assertEqual(c["selection"]["component_ids"], ["a/b~", "😀", "\ue000"])
        self.assertEqual(c["components"][0]["pins"][0]["source_pointer"], "/components/a~1b~0/pinInfoMap/01~1~0")
        self.assertEqual(c["external_components"][0]["id"], "__proto__")
        self.assertEqual(validate_candidate(c, raw)["assessment"], "candidate-unreviewed")

    def test_python_optimized_mode_keeps_explicit_failure_checks(self):
        code = "from enet_module import build_candidate; build_candidate(b'{}', ['x'])"
        env = __import__("os").environ.copy()
        env["PYTHONPATH"] = str(ROOT / "scripts")
        result = subprocess.run([sys.executable, "-O", "-c", code], env=env, capture_output=True, text=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("ValidationError", result.stderr)


if __name__ == "__main__":
    unittest.main()
