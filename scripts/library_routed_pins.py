"""Replay archived JLCEDA library declarations and compare exact source pin names.

Read-only diagnostics. No aliases, package inference or physical mapping approval.
"""
from __future__ import annotations
import argparse
from collections import Counter
from copy import deepcopy
from pathlib import Path
import json

import evidence_base as eb
import kb
import library_page_store as library
import pin_source_router as router
from enet_module_store import d_path


def field(value, state):
    return value if state == 'string' and isinstance(value, str) and value.strip() == value and value else None


def compare(left, right):
    return 'unknown' if left is None or right is None else 'exact' if left == right else 'different'


def build(source_root, structure_id, library_root, library_record_id, component_id, *,
          selected_adapter, package_label=None, header_record_id=None):
    source_root, library_root = d_path(source_root), d_path(library_root)
    # Acquire distinct stores in deterministic order, including cross-store callers.
    from contextlib import ExitStack
    with ExitStack() as scopes:
        for root in sorted(set((source_root, library_root)), key=lambda p: str(p).casefold()):
            scopes.enter_context(eb.verification_scope(root))
        return deepcopy(_build(source_root, structure_id, library_root, library_record_id,
            component_id, selected_adapter, package_label, header_record_id))


def _build(source_root, structure_id, library_root, library_record_id, component_id,
           selected_adapter, package_label, header_record_id):
    # Never trust a caller-authored normalized binding or saved diagnostic report.
    capture = library.query(library_root, library_record_id, component_id)
    return _compare_capture(source_root, structure_id, capture, selected_adapter,
                            package_label, header_record_id)


def _compare_capture(source_root, structure_id, capture, selected_adapter,
                     package_label, header_record_id):
    # Internal shared comparison. Public entry points must replay their fixed archive provider.
    binding = capture['binding']
    routing = router.route(source_root, structure_id, (), package_label, header_record_id)
    choices = [r for r in routing['results'] if r['adapter'] == selected_adapter]
    if len(choices) != 1:
        raise ValueError('Selected source adapter not routed')
    payload = choices[0]['payload']
    source_fields = (payload or {}).get('fields', [])
    _, source = eb.load_structure(source_root, structure_id)
    declarations = binding['device_declarations'] or {}
    source_identity = {k: source.get('metadata', {}).get(k) or None for k in ('manufacturer', 'mpn', 'package')}
    declared_identity = {key: field(declarations.get(attr), 'string') for key, attr in
                         (('manufacturer', 'Manufacturer'), ('mpn', 'Manufacturer Part'))}
    # Footprint title and package column are observations, not equivalent package identifiers.
    identity_checks = {key: dict(source=source_identity[key], device_declaration=declared_identity[key],
                                state=compare(source_identity[key], declared_identity[key]))
                       for key in declared_identity}
    identity_state = ('different' if any(v['state'] == 'different' for v in identity_checks.values()) else
                      'unknown' if any(v['state'] == 'unknown' for v in identity_checks.values()) else 'exact')
    pins = binding['component']['pins']
    pads = (binding['footprint'] or {}).get('pads', [])
    pin_counts = Counter(field(p['number']['value'], p['number']['state']) for p in pins)
    pad_counts = Counter(field(p['number'], p['number_state']) for p in pads)
    source_counts = Counter(f['entity'].get('pin') for f in source_fields)
    rows = []
    for source_field in source_fields:
        number = source_field['entity'].get('pin')
        candidates = [p for p in pins if field(p['number']['value'], p['number']['state']) == number] if number else []
        matched = candidates[0] if len(candidates) == 1 and source_counts[number] == 1 else None
        source_name = source_field['value'] if source_field['value_state'] == 'known' else None
        name = field(matched['name']['value'], matched['name']['state']) if matched else None
        unique_pad = number is not None and pad_counts[number] == 1
        statuses = []
        if not matched: statuses.append('missing-or-ambiguous-symbol-number')
        if not unique_pad: statuses.append('missing-or-ambiguous-pad-number')
        if source_name is None: statuses.append('unknown-source-name')
        if name is None: statuses.append('unknown-symbol-name')
        if identity_state != 'exact': statuses.append('source-device-identity-' + identity_state)
        if binding['number_comparison']['shortages']: statuses.append('library-binding-incomplete')
        rows.append(dict(number=number, source_name=source_name, source_state=source_field['value_state'],
            source_evidence=deepcopy(source_field['evidence']), symbol_name=name,
            symbol_number_count=pin_counts[number] if number else 0,
            pad_number_count=pad_counts[number] if number else 0,
            symbol_pin=deepcopy(matched),
            pad=deepcopy(next(p for p in pads if field(p['number'], p['number_state']) == number)) if unique_pad else None,
            literal_name_comparison=compare(source_name, name), shortages=statuses))
    source_numbers = {f['entity'].get('pin') for f in source_fields if f['entity'].get('pin') is not None}
    symbol_only = [deepcopy(p) for p in pins if field(p['number']['value'], p['number']['state']) not in source_numbers]
    pad_only = [deepcopy(p) for p in pads if field(p['number'], p['number_state']) not in source_numbers]
    return dict(schema_version=1, kind='jlceda-source-library-pin-diagnostic',
        structure_record_id=structure_id, source_sha256=source['sha256'],
        library_provenance=capture['provenance'], selected_adapter=selected_adapter,
        package_label=package_label, header_record_id=header_record_id,
        source_identity=source_identity, device_identity=declared_identity,
        identity_checks=identity_checks, identity_state=identity_state,
        rows=rows, symbol_only=symbol_only, pad_only=pad_only,
        counts=dict(source_fields=len(rows), literal_exact=sum(r['literal_name_comparison']=='exact' for r in rows),
                    literal_different=sum(r['literal_name_comparison']=='different' for r in rows),
                    unknown=sum(r['literal_name_comparison']=='unknown' for r in rows)),
        library_binding=binding, source_routing=routing,
        implementation_sha256=kb.file_digest(Path(__file__)),
        completeness='not-proven', package_applicability='not-proven',
        physical_pin_correspondence='not-proven', design_use='not-authorized',
        limitations=['Source/device fields are literal declarations, not authenticated manufacturer identity.',
            'Device defaults and instance overrides are not resolved; no alias or package-name normalization.',
            'Equal names and numbers do not prove electrical function, physical mapping or ordering applicability.',
            'Only the explicit page/component and selected source adapter are compared; source coverage may be partial.',
            'Read-only replay; no field import, EDA writes, ERC/DRC, simulation or approval.'])


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--source-root',type=Path,required=True);p.add_argument('--structure',required=True)
    p.add_argument('--library-root',type=Path,required=True);p.add_argument('--library-record',required=True)
    p.add_argument('--component',required=True);p.add_argument('--adapter',required=True)
    p.add_argument('--package');p.add_argument('--header-record')
    a=p.parse_args()
    try:
        out=build(a.source_root,a.structure,a.library_root,a.library_record,a.component,
                  selected_adapter=a.adapter,package_label=a.package,header_record_id=a.header_record)
        print(json.dumps(out,ensure_ascii=True,allow_nan=False));return 0
    except Exception as exc:
        print(json.dumps(dict(ok=False,error=type(exc).__name__,message=str(exc)[:512])));return 1


if __name__=='__main__':raise SystemExit(main())
