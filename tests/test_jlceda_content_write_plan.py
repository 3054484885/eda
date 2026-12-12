from __future__ import annotations

import copy
import hashlib
import json
import unittest

from jsonschema import ValidationError

from scripts.validate_jlceda_content_write_plan import validate_plan


def valid_plan():
    digest = hashlib.sha256(b"fixture").hexdigest()
    return {
        "schema_version": 1,
        "kind": "jlceda-content-write-plan",
        "plan_id": "probe-component-1",
        "host": {"version": "4.1.117", "binary_sha256": "a" * 64},
        "target": {
            "project_uuid": "project-1", "project_root": "D:\\isolated\\fixture",
            "target_kind": "schematic_page", "schematic_name": "Schematic1",
            "page_name": "P1", "target_uuid": "page-1",
        },
        "operation": {
            "kind": "schematic_component_add", "api": "SCH_SourcePrimitiveComponent.add",
            "arguments": {
                "projectId": "project-1", "schematicName": "Schematic1", "pageName": "P1",
                "libraryUuid": "lib-1", "name": "C", "x": 100, "y": 100,
                "designator": "C1", "rotation": 0, "mirror": False, "properties": {"Value": "1uF"},
            },
        },
        "source": [{"record_id": "record-1", "kind": "library_observation", "sha256": digest, "locator": "library://lib-1"}],
        "expected_readback": {
            "identity": {"library_uuid": "lib-1", "device_uuid": "dev-1", "designator": "C1"},
            "geometry": {"x": 100, "y": 100, "rotation": 0, "mirror": False},
            "pins": [{"number": "1", "x": 100, "y": 90, "net": None, "no_connected": True}],
        },
        "policy": {"preserve_existing": True, "allow_delete": False, "require_reopen_readback": True},
    }


class ContentWritePlanTests(unittest.TestCase):
    def test_valid_plan(self):
        result = validate_plan(valid_plan())
        self.assertTrue(result["valid"])

    def test_c_drive_is_rejected(self):
        plan = valid_plan()
        plan["target"]["project_root"] = "C:\\forbidden"
        with self.assertRaises((ValidationError, ValueError)):
            validate_plan(plan)

    def test_reserved_identity_property_is_rejected(self):
        plan = valid_plan()
        plan["operation"]["arguments"]["properties"]["Footprint"] = "bad"
        with self.assertRaises(ValueError):
            validate_plan(plan)

    def test_api_and_identity_must_match(self):
        plan = valid_plan()
        plan["operation"]["api"] = "eda.sch_PrimitiveComponent.create"
        with self.assertRaises(ValueError):
            validate_plan(plan)

    def test_duplicate_expected_pin_is_rejected(self):
        plan = valid_plan()
        plan["expected_readback"]["pins"].append(copy.deepcopy(plan["expected_readback"]["pins"][0]))
        with self.assertRaises(ValueError):
            validate_plan(plan)

    def test_duplicate_json_keys_are_rejected_by_strict_loader(self):
        from scripts.validate_jlceda_content_write_plan import strict_loads
        with self.assertRaises(ValueError):
            strict_loads('{"schema_version":1,"schema_version":1}')


if __name__ == "__main__":
    unittest.main()
