"""Private native-v4 provenance, ordinary consumers and native-only supersession protocol.

Development plans and declared synthetic modules are not independent labels or host output.
All source documents, complete artifacts and CLI logs remain private in the D: run folder.
"""
import argparse
import json
from pathlib import Path
import subprocess
import sys

import evidence_base as eb
import kb
import native_fields as fields_v4
import native_stat_candidates as native
from verify_jlceda_enet import normalize_source
from verify_native_stat_candidates import authority, require


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source-root", type=Path, required=True)
    parser.add_argument("--structure-id", required=True)
    parser.add_argument("--plan", type=Path, required=True)
    parser.add_argument("--kernel", type=Path, required=True)
    parser.add_argument("--run-dir", type=Path, required=True)
    args = parser.parse_args()
    source, run, plan_path, kernel = map(native.project_path, (args.source_root, args.run_dir, args.plan, args.kernel))
    require(not run.exists() and not run.is_relative_to(source) and not source.is_relative_to(run),
            "Use a new run folder outside the original store")
    require(kernel.is_file(), "Build the explicit local C++ kernel before this protocol")
    plan = native.strict_json(native.limited_bytes(plan_path, 1024 * 1024))
    original = authority(source)
    run.mkdir(parents=True)
    checkout = Path(__file__).resolve().parents[1]
    commands = []

    def cli(script, root, *arguments, fails=False):
        command = [sys.executable, str(checkout / "scripts" / script), "--root", str(root), *map(str, arguments)]
        result = subprocess.run(command, cwd=checkout, capture_output=True, timeout=300)
        number = len(commands) + 1
        prefix = run / f"command-{number:02d}"
        prefix.with_suffix(".stdout").write_bytes(result.stdout)
        prefix.with_suffix(".stderr").write_bytes(result.stderr)
        commands.append(dict(number=number, command=command, returncode=result.returncode, expected_failure=fails,
                             stdout_sha256=kb.digest(result.stdout), stderr_sha256=kb.digest(result.stderr)))
        (run / "commands.json").write_bytes(eb.encode(commands))
        if fails:
            require(result.returncode != 0, f"CLI {number} unexpectedly accepted stale dependency")
            return None
        require(result.returncode == 0, f"CLI {number} failed; inspect private stderr")
        response = json.loads(result.stdout)
        require(response.get("ok", True), f"CLI {number} reported failure")
        return response

    cli("evidence_base.py", source, "backup", run / "seed.zip")
    store, restored = run / "knowledge", run / "restored"
    cli("evidence_base.py", source, "restore", run / "seed.zip", store)
    cli("evidence_base.py", store, "index")
    cli("evidence_base.py", store, "evaluation-snapshot", "--output", run / "before.json")
    produced = cli("native_stat_candidates.py", store, "propose", args.structure_id, "--output", run / "native.json")
    native_id = produced["run_record_id"]
    plan["native_run_record_id"] = native_id
    (run / "binding-plan.json").write_bytes(eb.encode(plan))
    bound = cli("native_field_bindings.py", store, "propose", "--plan", run / "binding-plan.json",
                "--output", run / "binding.json", "--fields", run / "v3.json")
    binding_id = bound["run_record_id"]
    cli("native_fields.py", store, "export", binding_id, "--output", run / "v4.json")
    v4 = eb.read_json(run / "v4.json")
    require(v4 == fields_v4.build(store, binding_id), "CLI export differs from source reconstruction")
    require(v4["fields"] == eb.read_json(run / "v3.json")["fields"], "v4 lost an original requested candidate")
    cli("evidence_base.py", store, "index")
    cli("evidence_base.py", store, "evaluation-snapshot", "--output", run / "proposal-only.json")
    require(eb.read_json(run / "before.json") == eb.read_json(run / "proposal-only.json"), "Unimported proposals entered retrieval")
    # Legacy coexistence is deliberate. v3 is not retroactively migrated or rewritten.
    legacy_id = cli("evidence_base.py", store, "import-assertions", run / "v3.json")["record_id"]
    field_id = cli("evidence_base.py", store, "import-assertions", run / "v4.json")["record_id"]
    require(eb.load_record(store, field_id)[0]["derived_from"] == binding_id, "v4 did not inherit native ancestry")
    cli("evidence_base.py", store, "index")
    all_fields = cli("evidence_base.py", store, "fields")["results"]
    owned = [u for u in all_fields if u["record_id"] == field_id]
    require(len(owned) == len(v4["fields"]), "v4 ordinary field coverage incomplete")
    for u in owned:
        require(u["assertion_schema_version"] == 4 and u["native_binding"]["binding_run_record_id"] == binding_id,
                "Ordinary field lost native identity")
        require(u["semantic_check"]["state"] == ("requires-review" if u["value_state"] == "known" else "unknown"),
                "Native v4 candidate was promoted")
        resolved = cli("evidence_base.py", store, "resolve", u["chunk_id"])
        require(resolved["evidence"] == u and resolved["supports"] == u["supports"], "resolve lost complete native field")
    target = next(u for u in owned if u["value_state"] == "known")
    filters = ["--filter", f"field={target['field']['field']}", "--filter", "semantic_state=requires-review"]
    found = cli("evidence_base.py", store, "search", target["field"]["field"], "--limit", "100", *filters)
    require(any(u["chunk_id"] == target["chunk_id"] for u in found["results"]), "v4 search did not retrieve exact field")
    context = cli("evidence_base.py", store, "context", target["field"]["field"], "--budget", "1000000", "--limit", "100", *filters)
    selected = next((u for u in context["evidence"] if u["chunk_id"] == target["chunk_id"]), None)
    require(selected is not None and selected["native_binding"] == target["native_binding"]
            and selected["supports"] == target["supports"] and target["text"] in context["context"],
            "Context lost native binding, full support or semantic qualification")
    small = cli("evidence_base.py", store, "context", target["field"]["field"], "--budget", "200", "--limit", "100", *filters)
    require(not small["evidence"] and any(u["chunk_id"] == target["chunk_id"] for u in small["omissions"]),
            "Small context leaked partial field")
    cli("evidence_base.py", store, "export-units", "--output", run / "units.json")
    cli("evidence_base.py", store, "doctor")

    metadata = eb.load_record(store, eb.load_structure(store, args.structure_id)[1]["record_id"])[0]["metadata"]
    # Declared synthetic module with exact source metadata, not a real EDA project or port model.
    enet = dict(version="2.0.0", components={"part": dict(
        props={"Unique ID": "part", "Designator": "U1", "Maker": metadata["manufacturer"],
               "MPN": metadata["mpn"], "Package": metadata["package"]},
        pinInfoMap={"1": dict(name="DECLARED", number="1", net="DECLARED", props={})})},
        designRule={}, differentialPair={}, netClass={}, equalLengthNetGroup={})
    enet_source = json.dumps(enet, ensure_ascii=False, separators=(",", ":"))
    normalization = normalize_source(enet_source)
    (run / "synthetic-enet.json").write_bytes(eb.encode(normalization))
    (run / "selection.json").write_bytes(eb.encode(["part"]))
    candidate = cli("enet_module_store.py", store, "import", "--report", run / "synthetic-enet.json",
                    "--selection", run / "selection.json", "--source-uri", "synthetic://r21/declared-module",
                    "--license", "LicenseRef-Synthetic-EDA-fixture")["candidate_record_id"]
    module_plan = dict(schema_version=1, kind="module-evidence-plan", binding_id="r21-private-development",
                       candidate_record_id=candidate, links=[
                           dict(component_id="part", pin_id=None, field_record_id=field_id, field_index=i,
                                identity_properties=dict(manufacturer="Maker", mpn="MPN", package="Package"))
                           for i in range(len(v4["fields"]))])
    (run / "module-plan.json").write_bytes(eb.encode(module_plan))
    packet_id = cli("module_evidence.py", store, "import", "--plan", run / "module-plan.json")["packet_record_id"]
    packet = cli("module_evidence.py", store, "resolve", "--record", packet_id)
    deps = {d["record_id"] for d in packet["packet"]["dependencies"]}
    require({field_id, binding_id, native_id, args.structure_id, target["source_record_id"]} <= deps,
            "Module did not include complete native dependency chain")
    names = [f["field"] for f in v4["fields"]]
    range_plan = dict(schema_version=1, kind="range-constraint-plan", check_id="r21-private-development",
                      packet_record_id=packet_id, component_id="part", conditions=v4["fields"][0]["conditions"],
                      requested=dict(lower=dict(value="2", unit="V"), upper=dict(value="3", unit="V")),
                      bounds=dict(lower=dict(association_index=names.index("output_voltage_minimum"), expected_field="output_voltage_minimum"),
                                  upper=dict(association_index=names.index("output_voltage_maximum"), expected_field="output_voltage_maximum")))
    (run / "range-plan.json").write_bytes(eb.encode(range_plan))
    evaluation_id = cli("range_constraints.py", store, "--kernel", kernel, "import", "--plan", run / "range-plan.json")["record_id"]
    evaluation = cli("range_constraints.py", store, "--kernel", kernel, "resolve", "--record", evaluation_id)
    for side in ("lower", "upper"):
        q = evaluation["evaluation"]["qualifications"][side]
        require(not q["eligible"] and "semantic-support-incomplete" in q["reason_codes"], "R8 used a lexical candidate as qualified bound")
    # R8 uses the range-kernel vocabulary: null evidence bounds produce
    # indeterminate (with both normalized available values still null).
    # Qualification is the safety gate; the response must never claim covered.
    calculation = evaluation["evaluation"]["calculation"]["response"]
    require(calculation["status"] == "indeterminate"
            and calculation["normalized"]["available_lower"] is None
            and calculation["normalized"]["available_upper"] is None,
            "R8 failed to preserve unavailable candidate bounds")
    cli("evidence_base.py", store, "index")
    cli("evidence_base.py", store, "evaluation-snapshot", "--output", run / "current.json")
    cli("evidence_base.py", store, "backup", run / "current.zip")
    cli("evidence_base.py", store, "restore", run / "current.zip", restored)
    cli("evidence_base.py", restored, "index")
    cli("evidence_base.py", restored, "evaluation-snapshot", "--output", run / "restored.json")
    require(eb.read_json(run / "current.json") == eb.read_json(run / "restored.json"), "Restored full retrieval snapshot differs")
    require(cli("module_evidence.py", restored, "resolve", "--record", packet_id) == packet, "Restored module differs")
    require(cli("range_constraints.py", restored, "--kernel", kernel, "resolve", "--record", evaluation_id) == evaluation,
            "Restored R8 result differs")
    cli("evidence_base.py", restored, "doctor")
    require(authority(store) == authority(restored), "Restored authoritative bytes differ")
    current_authority_count = len(authority(store))

    # Replace only the native run through ordinary immutable ingestion, leaving source and structure untouched.
    old = eb.load_record(store, native_id)[0]
    cli("kb.py", store, "ingest", run / "native.json", "--uri", "run://r21/native-revision-experiment",
        "--kind", "pipeline-run", "--derived-from", args.structure_id, "--license", old["license"], "--supersedes", native_id)
    for script, arguments in [
        ("evidence_base.py", ("fields",)),
        ("evidence_base.py", ("resolve", target["chunk_id"])),
        ("evidence_base.py", ("import-assertions", run / "v4.json")),
        ("module_evidence.py", ("resolve", "--record", packet_id)),
        ("range_constraints.py", ("--kernel", kernel, "resolve", "--record", evaluation_id)),
    ]:
        cli(script, store, *arguments, fails=True)
    cli("evidence_base.py", store, "index")
    remaining = cli("evidence_base.py", store, "fields")["results"]
    require(not any(u["record_id"] == field_id for u in remaining), "Native v4 survived ancestor supersession")
    require(sum(u["record_id"] == legacy_id for u in remaining) == len(v4["fields"]), "Legacy v3 behavior was silently changed")
    current_ids = {r["record_id"] for r in eb.active_records(eb.verified_records(store))}
    require(args.structure_id in current_ids and target["source_record_id"] in current_ids, "Experiment replaced more than native ancestry")
    history = cli("module_evidence.py", store, "resolve", "--record", packet_id, "--historical")
    require(history["packet"] == packet["packet"] and not history["provenance"]["dependencies_active"], "Explicit historical module failed")
    history_range = cli("range_constraints.py", store, "--kernel", kernel, "resolve", "--record", evaluation_id, "--historical")
    require(history_range["evaluation"] == evaluation["evaluation"] and not history_range["provenance"]["active"], "Historical R8 reconstruction changed")
    cli("evidence_base.py", store, "doctor")
    require(authority(source) == original, "Original private source store changed")
    summary = dict(schema_version=1, phase_id="EDA-R21", status="passed", cli_count=len(commands),
                   expected_cli_failures=sum(c["expected_failure"] for c in commands),
                   protocol_sha256=kb.file_digest(Path(__file__)), native_field_provider_sha256=kb.file_digest(Path(fields_v4.__file__)),
                   field_schema_sha256=kb.file_digest(checkout / "knowledge/schemas/field-assertions-v4.schema.json"),
                   native_run_record_id=native_id, binding_run_record_id=binding_id, field_record_id=field_id,
                   legacy_field_record_id=legacy_id, module_packet_record_id=packet_id, range_evaluation_record_id=evaluation_id,
                   source_record_id=target["source_record_id"], source_sha256=target["source_sha256"], structure_record_id=args.structure_id,
                   v4_sha256=eb.identity(v4), counts={s: sum(f["value_state"] == s for f in v4["fields"]) for s in ("known", "unknown")},
                   current_authority_files=current_authority_count, restored_retrieval_units=len(eb.read_json(run / "restored.json")["units"]),
                   source_authority_unchanged=True, restored_authority_equal=True, restored_retrieval_equal=True,
                   native_ancestor_expires_default_consumers=True, legacy_v3_not_rewritten=True,
                   module_native_dependencies_complete=True, candidate_bounds_rejected=True,
                   historical_module_and_range_equal=True, recognition_accuracy_measured=False, engineering_qualification=False,
                   scope="Explicit plans on observed PDF and declared synthetic module; no AI extraction, host project or independent labels")
    (run / "summary.json").write_bytes(eb.encode(summary))
    print(json.dumps(summary, ensure_ascii=True))


if __name__ == "__main__":
    main()
