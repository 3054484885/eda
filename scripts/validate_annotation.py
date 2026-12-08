"""Validate hardware annotations against the schema and immutable source record."""
import argparse
import hashlib
import json
from pathlib import Path
import sys

try:
    from jsonschema import Draft202012Validator, FormatChecker
except ImportError as exc:
    raise SystemExit("Missing dependency: install jsonschema (see requirements.txt)") from exc

ROOT = Path(__file__).resolve().parents[1]
SCHEMA_PATH = ROOT / "knowledge/schemas/evidence-annotation.schema.json"


def validate_source_reference(store_root, record_id, expected_sha, path):
    hash_path = "/target/source_sha256" if path == "/target/source_record_id" else path
    record_path = Path(store_root) / "records" / f"{record_id}.json"
    if not record_path.is_file():
        return [{"path": path, "message": "source record does not exist"}]
    try:
        record = json.loads(record_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        return [{"path": path, "message": f"source record is unreadable: {exc}"}]

    if record.get("record_id") != record_id:
        return [{"path": path, "message": "record id does not match its filename"}]
    record_core = {key: value for key, value in record.items() if key not in {"record_id", "ingested_at"}}
    record_identity = hashlib.sha256(json.dumps(
        record_core, ensure_ascii=False, sort_keys=True, separators=(",", ":")
    ).encode("utf-8")).hexdigest()
    if record_identity != record_id:
        return [{"path": path, "message": "source record integrity check failed"}]
    if record.get("sha256") != expected_sha:
        return [{"path": hash_path, "message": "source hash does not match the referenced record"}]
    object_path = Path(store_root) / "objects" / record["sha256"][:2] / record["sha256"]
    try:
        source_data = object_path.read_bytes()
    except OSError:
        return [{"path": hash_path, "message": "source object is missing or unreadable"}]
    if hashlib.sha256(source_data).hexdigest() != record["sha256"]:
        return [{"path": hash_path, "message": "source object digest does not match its record"}]
    if len(source_data) != record.get("byte_length"):
        return [{"path": hash_path, "message": "source object length does not match its record"}]
    return []


def evidence_nodes(value, path=""):
    if isinstance(value, dict):
        for key, child in value.items():
            child_path = f"{path}/{key}"
            if key == "evidence" and isinstance(child, dict):
                yield child_path, child
            yield from evidence_nodes(child, child_path)
    elif isinstance(value, list):
        for index, child in enumerate(value):
            yield from evidence_nodes(child, f"{path}/{index}")


def validate(path, store_root=ROOT / "knowledge"):
    schema = json.loads(SCHEMA_PATH.read_text(encoding="utf-8"))
    Draft202012Validator.check_schema(schema)
    annotation = json.loads(Path(path).read_text(encoding="utf-8"))
    validator = Draft202012Validator(schema, format_checker=FormatChecker())
    errors = sorted(validator.iter_errors(annotation), key=lambda error: list(map(str, error.absolute_path)))
    if errors:
        return [{"path": "/" + "/".join(map(str, error.absolute_path)), "message": error.message}
                for error in errors]

    target = annotation["target"]
    errors = validate_source_reference(store_root, target["source_record_id"], target["source_sha256"],
                                       "/target/source_record_id")
    if errors:
        return errors
    checked = {(target["source_record_id"], target["source_sha256"])}
    for evidence_path, evidence in evidence_nodes(annotation):
        record_id = evidence.get("source_record_id", target["source_record_id"])
        expected_sha = evidence.get("source_sha256", target["source_sha256"] if record_id == target["source_record_id"] else None)
        if expected_sha is None:
            return [{"path": evidence_path, "message": "alternate evidence sources require source_sha256"}]
        reference = (record_id, expected_sha)
        if reference in checked:
            continue
        errors = validate_source_reference(store_root, record_id, expected_sha, evidence_path)
        if errors:
            return errors
        checked.add(reference)
    return []


def main():
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("annotation", type=Path)
    parser.add_argument("--root", type=Path, default=ROOT / "knowledge",
                        help="evidence store root (default: repository knowledge directory)")
    args = parser.parse_args()
    try:
        errors = validate(args.annotation, args.root)
    except (OSError, json.JSONDecodeError, KeyError, TypeError) as exc:
        errors = [{"path": "/", "message": str(exc)}]
    print(json.dumps({"ok": not errors, "errors": errors}, ensure_ascii=False, indent=2))
    return 0 if not errors else 1


if __name__ == "__main__":
    raise SystemExit(main())
