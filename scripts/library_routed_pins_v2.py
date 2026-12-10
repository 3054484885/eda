"""Replay deletion-retaining library archives before exact source-pin comparison."""
from __future__ import annotations
import argparse
from contextlib import ExitStack
from copy import deepcopy
import json
from pathlib import Path

import evidence_base as eb
import kb
import library_page_store_v2 as library
import library_routed_pins as shared
from enet_module_store import d_path


def build(source_root, structure_id, library_root, library_record_id, component_id, *,
          selected_adapter, package_label=None, header_record_id=None):
    source_root, library_root = d_path(source_root), d_path(library_root)
    with ExitStack() as scopes:
        for root in sorted(set((source_root, library_root)), key=lambda p: str(p).casefold()):
            scopes.enter_context(eb.verification_scope(root))
        capture = library.query(library_root, library_record_id, component_id)
        result = shared._compare_capture(source_root, structure_id, capture, selected_adapter,
                                         package_label, header_record_id)
        result['schema_version'] = 2
        result['implementation_sha256'] = kb.file_digest(Path(__file__))
        result['comparison_implementation_sha256'] = kb.file_digest(Path(shared.__file__))
        result['limitations'].append('Explicit library v2 replay retains deletion evidence; no migration or v1 fallback.')
        return deepcopy(result)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source-root', type=Path, required=True); parser.add_argument('--structure', required=True)
    parser.add_argument('--library-root', type=Path, required=True); parser.add_argument('--library-record', required=True)
    parser.add_argument('--component', required=True); parser.add_argument('--adapter', required=True)
    parser.add_argument('--package'); parser.add_argument('--header-record')
    args = parser.parse_args()
    try:
        out = build(args.source_root, args.structure, args.library_root, args.library_record, args.component,
                    selected_adapter=args.adapter, package_label=args.package, header_record_id=args.header_record)
        print(json.dumps(out, ensure_ascii=True, allow_nan=False)); return 0
    except Exception as exc:
        print(json.dumps(dict(ok=False, error=type(exc).__name__, message=str(exc)[:512]))); return 1


if __name__ == '__main__': raise SystemExit(main())
