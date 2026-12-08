"""Private source-bound candidate-field CLI, retrieval and restore experiment.

The supplied binding plan is development input, never independent gold labels.
Original licensed sources, full proposals and logs remain in the local run folder.
"""
import argparse
import json
from pathlib import Path
import subprocess
import sys

import evidence_base as eb
import kb
import native_stat_candidates as native
from verify_native_stat_candidates import authority, require


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source-root", type=Path, required=True)
    parser.add_argument("--plan", type=Path, required=True)
    parser.add_argument("--run-dir", type=Path, required=True)
    args = parser.parse_args()
    source, run, plan_path = map(native.project_path, (args.source_root, args.run_dir, args.plan))
    require(not run.exists() and not run.is_relative_to(source) and not source.is_relative_to(run),
            "Use a new run folder outside the original store")
    plan_bytes = native.limited_bytes(plan_path, 1024 * 1024)
    plan = native.strict_json(plan_bytes)
    run.mkdir(parents=True)
    (run / "binding-plan.json").write_bytes(plan_bytes)
    checkout = Path(__file__).resolve().parents[1]
    commands, original = [], authority(source)

    def cli(script, root, *arguments):
        command = [sys.executable, str(checkout / "scripts" / script), "--root", str(root), *map(str, arguments)]
        result = subprocess.run(command, cwd=checkout, capture_output=True)
        number = len(commands) + 1
        prefix = run / f"command-{number:02d}"
        prefix.with_suffix(".stdout").write_bytes(result.stdout)
        prefix.with_suffix(".stderr").write_bytes(result.stderr)
        commands.append(dict(number=number, command=command, returncode=result.returncode,
                             stdout_sha256=kb.digest(result.stdout), stderr_sha256=kb.digest(result.stderr)))
        (run / "commands.json").write_bytes(eb.encode(commands))
        require(result.returncode == 0, f"CLI command {number} failed; inspect private stderr")
        response = json.loads(result.stdout)
        require(response.get("ok", True), f"CLI command {number} reported failure")
        return response

    cli("evidence_base.py", source, "backup", run / "seed.zip")
    store, restored = run / "knowledge", run / "restored"
    cli("evidence_base.py", source, "restore", run / "seed.zip", store)
    cli("evidence_base.py", store, "index")
    cli("evidence_base.py", store, "evaluation-snapshot", "--output", run / "before.json")
    produced = cli("native_field_bindings.py", store, "propose", "--plan", run / "binding-plan.json",
                   "--output", run / "binding-report.json", "--fields", run / "assertions.json")
    run_id = produced["run_record_id"]
    shown = cli("native_field_bindings.py", store, "show", run_id)
    report = eb.read_json(run / "binding-report.json")
    require(shown["report"] == report and shown["reconstructed"], "Report did not reconstruct from source")
    assertions = eb.read_json(run / "assertions.json")
    require(report["assertions"] == assertions, "Exported v3 differs from report")
    require(len(assertions["fields"]) == len(plan["bindings"]), "A requested binding was silently omitted")
    require(any(f["value_state"] == "known" for f in assertions["fields"]), "This protocol needs positive candidates")
    require(any(f["value_state"] == "unknown" for f in assertions["fields"]), "This protocol needs an unknown case")
    # The run report itself must not enter retrieval. No field import yet.
    cli("evidence_base.py", store, "index")
    cli("evidence_base.py", store, "evaluation-snapshot", "--output", run / "proposal-only.json")
    require(eb.read_json(run / "before.json") == eb.read_json(run / "proposal-only.json"),
            "Pipeline report entered the searchable corpus")
    imported = cli("evidence_base.py", store, "import-assertions", run / "assertions.json")
    field_id = imported["record_id"]
    guarded = cli("native_field_bindings.py", store, "verify-fields", run_id, field_id)
    require(guarded["run_record_id"] == run_id and guarded["field_record_id"] == field_id
            and guarded["assertions_sha256"] == eb.identity(assertions)
            and guarded["native_dependencies_checked"] is True, "Native consumer guard did not verify requested artifacts")
    cli("evidence_base.py", store, "index")
    all_fields = cli("evidence_base.py", store, "fields")
    owned = [u for u in all_fields["results"] if u["record_id"] == field_id]
    require(len(owned) == len(assertions["fields"]), "Imported field coverage differs")
    by_chunk = {u["chunk_id"]: u for u in owned}
    for unit in owned:
        field = unit["field"]
        expected = "requires-review" if field["value_state"] == "known" else "unknown"
        require(unit["semantic_check"]["state"] == expected, "Candidate silently promoted")
        require(field["assessment"] == "extracted" and field["semantic_binding"] is None,
                "Candidate acquired unearned review or binding")
        resolved = cli("evidence_base.py", store, "resolve", unit["chunk_id"])
        require(resolved["evidence"] == unit and resolved["supports"] == unit["supports"],
                "Full source evidence lost during resolve")
    target = next(u for u in owned if u["value_state"] == "known")
    query = target["field"]["field"]
    filters = ["--filter", f"source_record_id={target['source_record_id']}",
               "--filter", f"field={query}", "--filter", "semantic_state=requires-review"]
    results = cli("evidence_base.py", store, "search", query, "--limit", "100", *filters)
    require(any(u["chunk_id"] == target["chunk_id"] for u in results["results"]), "Exact candidate was not retrieved")
    context = cli("evidence_base.py", store, "context", query, "--budget", "1000000", "--limit", "100", *filters)
    target_context = next((u for u in context["evidence"] if u["chunk_id"] == target["chunk_id"]), None)
    require(target_context is not None and target_context["supports"] == target["supports"]
            and target_context["semantic_check"] == target["semantic_check"], "Candidate metadata lost from context")
    require(target["text"] in context["context"], "Context did not preserve entire target field including qualification and supports")
    small = cli("evidence_base.py", store, "context", query, "--budget", "200", "--limit", "100", *filters)
    require(not small["evidence"] and any(o["chunk_id"] == target["chunk_id"] for o in small["omissions"]),
            "Small budget exposed partial candidate evidence")
    cli("evidence_base.py", store, "doctor")
    cli("evidence_base.py", store, "evaluation-snapshot", "--output", run / "after.json")
    cli("evidence_base.py", store, "backup", run / "bound-fields.zip")
    cli("evidence_base.py", store, "restore", run / "bound-fields.zip", restored)
    cli("evidence_base.py", restored, "index")
    replayed = cli("native_field_bindings.py", restored, "show", run_id)
    require(replayed == shown, "Restored native report differs")
    restored_guard = cli("native_field_bindings.py", restored, "verify-fields", run_id, field_id)
    require(restored_guard == guarded, "Restored native consumption guard differs")
    restored_fields = cli("evidence_base.py", restored, "fields")
    require({u["chunk_id"]: u for u in restored_fields["results"] if u["record_id"] == field_id} == by_chunk,
            "Restored complete field payloads differ")
    cli("evidence_base.py", restored, "evaluation-snapshot", "--output", run / "restored.json")
    require(eb.read_json(run / "after.json") == eb.read_json(run / "restored.json"), "Restored retrieval snapshot differs")
    cli("evidence_base.py", restored, "doctor")
    require(authority(store) == authority(restored), "Restore changed authoritative bytes")
    require(original == authority(source), "Original private source authority changed")
    counts = {state: sum(f["value_state"] == state for f in assertions["fields"]) for state in ("known", "unknown")}
    summary = dict(schema_version=1, phase_id="EDA-R20", status="passed", cli_count=len(commands),
                   protocol_sha256=kb.file_digest(Path(__file__)), canonical_plan_sha256=eb.identity(plan),
                   run_record_id=run_id, field_record_id=field_id, counts=counts,
                   report_sha256=eb.identity(report), assertions_sha256=eb.identity(assertions),
                   source_record_id=report["source_record_id"], source_sha256=report["source_sha256"],
                   structure_record_id=assertions["structure_record_id"], implementation=report["implementation"],
                   native_run_record_id=plan["native_run_record_id"], authority_files=len(authority(store)),
                   field_units=len(owned), restored_retrieval_units=len(eb.read_json(run / "restored.json")["units"]),
                   report_excluded_before_import=True, source_authority_unchanged=True,
                   restored_authority_equal=True, restored_retrieval_equal=True,
                   requires_review_preserved=True, small_context_omits_whole_field=True,
                   recognition_accuracy_measured=False, engineering_qualification=False,
                   scope="Explicit developer binding plan on previously observed native PDF; no model or independent labels")
    (run / "summary.json").write_bytes(eb.encode(summary))
    print(json.dumps(summary, ensure_ascii=True))


if __name__ == "__main__":
    main()
