"""Route a source structure to existing pin-table adapters without writing records."""
from __future__ import annotations
from pathlib import Path
import copy
import evidence_base as eb
import kb
import pin_candidates as explicit
import pin_headers
import interpreted_pins
import package_pins
from enet_module_store import d_path
from jsonschema import Draft202012Validator

ADAPTER = 'pin-source-router-v1'
LIMITATIONS = [
    'Read-only routing; adapter reports and candidate payloads are not imported or design-authorized.',
    'Package-column routing requires an exact caller-supplied package label; no package is guessed.',
    'Adapters retain independent schemas and refusal reasons; this router does not merge pin maps.',
]


def route(root, structure_id, requested_pins=(), package_label=None, header_record_id=None):
    root = d_path(root)
    with eb.verification_scope(root):
        requested_pins = list(requested_pins)
        package_pins.active_chain(root, structure_id)
        _, source = eb.load_structure(root, structure_id)
        results = []
        payload, report = explicit.propose(root, structure_id, requested_pins)
        results.append(_result(explicit.ADAPTER, payload, report))
        header = pin_headers.propose(root, structure_id)
        if header_record_id is not None:
            checked = interpreted_pins.checked_header(root, header_record_id)
            if checked['structure_record_id'] != structure_id:
                raise ValueError('Header record belongs to a different structure')
            interpreted = interpreted_pins.propose(root, header_record_id, requested_pins)
            results.append(_result(interpreted_pins.ADAPTER, *interpreted))
        if package_label is not None:
            package = package_pins.propose(root, structure_id, package_label, requested_pins)
            results.append(_result(package_pins.ADAPTER, *package))
        result = {'schema_version': 1, 'kind': 'pin-source-routing', 'adapter': ADAPTER,
                'structure_record_id': structure_id, 'source_sha256': source['sha256'],
                'requested_pins': list(requested_pins), 'package_label': package_label,
                'header_record_id': header_record_id, 'header_candidates': header,
                'header_state': 'record-replayed' if header_record_id is not None else 'not-archived',
                'implementation_sha256': kb.file_digest(Path(__file__)),
                'results': results, 'limitations': LIMITATIONS}
        schema = eb.read_json(Path(__file__).resolve().parents[1] / 'knowledge/schemas/pin-source-routing-v1.schema.json')
        Draft202012Validator(schema).validate(result)
        return result


def _result(adapter, payload, report):
    return {'adapter': adapter, 'payload': copy.deepcopy(payload), 'report': copy.deepcopy(report),
            'known': sum(f.get('value_state') == 'known' for f in (payload or {}).get('fields', [])),
            'unknown': sum(f.get('value_state') == 'unknown' for f in (payload or {}).get('fields', [])),
            'status': report.get('status', 'candidates' if any(f.get('value_state') == 'known' for f in (payload or {}).get('fields', [])) else 'unsupported')}


def main():
    import argparse, json
    parser = argparse.ArgumentParser()
    parser.add_argument('--root', type=Path, required=True)
    parser.add_argument('--structure', required=True)
    parser.add_argument('--requested-pin', action='append', default=[])
    parser.add_argument('--package')
    parser.add_argument('--header-record')
    args = parser.parse_args()
    try:
        print(json.dumps(route(args.root, args.structure, args.requested_pin, args.package, args.header_record), ensure_ascii=True, indent=2))
    except Exception as exc:
        print(json.dumps({'ok': False, 'error': type(exc).__name__, 'message': str(exc)}, ensure_ascii=True))
        return 1
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
