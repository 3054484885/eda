"""Verify a fixed, explicitly annotated TI source case and JSON evidence recovery.

No model execution or download occurs here. Vendor bytes and experiments stay
private. This protocol tests provenance, not automated extraction accuracy.
"""
from __future__ import annotations

import argparse
from copy import deepcopy
import hashlib
import json
from pathlib import Path
import subprocess
import sys

import evidence_base as eb
from enet_module_store import d_path
from verify_jlceda_probe import require, same_json

PDF_SHA = '1646fb2e4f8cf8c2cbd93aaf22edad368571619ad062476deca8ee29f95c65d3'
MODEL_SHA = '9b56d7c68b75d3c0fd1e0b55f5ddc448f89f82984f026ff31acdf89bde4bd7e1'


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def authority(root):
    return {p.relative_to(root).as_posix(): digest(p)
            for folder in ('objects', 'records') for p in sorted((root/folder).rglob('*')) if p.is_file()}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--datasheet', type=Path, required=True)
    parser.add_argument('--model', type=Path, required=True)
    parser.add_argument('--run-dir', type=Path, required=True)
    args = parser.parse_args()
    checkout = Path(__file__).resolve().parents[1]
    pdf, model = d_path(args.datasheet), d_path(args.model)
    require(digest(pdf) == PDF_SHA and digest(model) == MODEL_SHA, 'Not the frozen source revisions')
    run = d_path(args.run_dir)
    require(run.is_relative_to(checkout/'.runtime') and not run.exists(), 'Fresh private runtime directory required')
    run.mkdir()
    store, commands = run/'knowledge', []

    def save(name, value):
        path = run/name
        path.write_bytes(eb.encode(value))
        return path

    frozen = {}
    for relative in ('scripts/spice_model_inventory.py', 'scripts/spice_model_evidence.py',
                     'scripts/verify_spice_model_evidence.py',
                     'knowledge/schemas/spice-model-inventory-v1.schema.json',
                     'knowledge/schemas/spice-model-evidence-plan-v1.schema.json'):
        source = checkout/relative
        target = run/('snapshot-'+source.name)
        target.write_bytes(source.read_bytes())
        frozen[relative] = {'sha256': digest(target), 'snapshot': target.name}
    save('frozen-implementation.json', frozen)

    def invoke(label, script, arguments, expected=0):
        command = [sys.executable, '-O', str(checkout/'scripts'/script), *map(str, arguments)]
        result = subprocess.run(command, cwd=checkout, capture_output=True, timeout=240)
        out, err = run/(label+'.stdout.txt'), run/(label+'.stderr.txt')
        out.write_bytes(result.stdout)
        err.write_bytes(result.stderr)
        commands.append(dict(label=label, arguments=command, exit_code=result.returncode,
                             expected_exit=expected, stdout_sha256=digest(out), stderr_sha256=digest(err)))
        save('commands.json', commands)
        require(result.returncode == expected, 'Unexpected CLI result: '+label+': '+result.stderr.decode('utf-8', 'replace')[:800])
        return json.loads(result.stdout) if expected == 0 else None

    device = dict(manufacturer='Texas Instruments', mpn='LM317DCYR', package='DCY (SOT-223, 4)',
                  document_revision='SLVS044Z')
    identity = save('source-identity.json', dict(title='TI LM317 frozen source case',
                    manufacturer=device['manufacturer'], mpn=device['mpn'], package=device['package'],
                    revision=device['document_revision'], identity_method='explicit-developer-source-inspection',
                    document_revision_note='Main text April 2025; ordering addendum March 2026; packaging September 2026'))
    source_id = invoke('ingest-pdf', 'kb.py', ['--root', store, 'ingest', pdf,
        '--uri', 'https://www.ti.com/lit/ds/symlink/lm317.pdf', '--kind', 'datasheet',
        '--license', 'LicenseRef-TI-Document-Not-Automatically-Public', '--metadata-file', identity])['record_id']
    structure_id = invoke('parse-pdf', 'evidence_base.py', ['--root', store, 'parse-pdf', source_id])['structure_record_id']
    doc, source = eb.load_structure(store, structure_id)
    require(len(doc['pages']) == 45, 'Unexpected page count')
    require(any('LM317DCYR' in b['text'] for b in doc['pages'][29]['blocks']), 'Exact orderable MPN source missing')

    def anchor(page, text, role=None):
        blocks = [b for b in doc['pages'][page-1]['blocks'] if text in b['text']]
        require(len(blocks) >= 1, 'Source block missing: '+text)
        block = blocks[0]
        item = dict(structure_record_id=structure_id, page=page, block_id=block['id'], quote=block['text'])
        if role:
            item['role'] = role
        return item

    identity_supports = [anchor(1, 'SLVS044Z', 'identity'),
                         anchor(30, 'LM317DCYR', 'identity'), anchor(1, 'DCY (SOT-223, 4)', 'identity')]
    fields = []
    for pin, name, row in [('3', 'INPUT', 'Input voltage pin'), ('1', 'ADJUST', 'Output voltage adjustment pin'),
                           ('2', 'OUTPUT', 'Output voltage pin')]:
        pin_supports = deepcopy(identity_supports)
        pin_supports.append(anchor(5, 'Figure 5-1', 'condition'))
        pin_supports.append(anchor(5, 'SOT-223', 'condition'))
        pin_supports = list({json.dumps(item, sort_keys=True): item for item in pin_supports}.values())
        fields.append(dict(entity=dict(device, pin=pin), field='pin_name', category='pin', value=name, unit='',
            value_state='known', conditions={'scope': 'Explicit DCY pin assignment; tab mapping is separate'},
            assessment='extracted', reason='Explicit developer annotation; not automatic or engineering verified',
            evidence=anchor(5, row), supporting_evidence=pin_supports))
    for field, category, value, unit, row, heading in [
            ('output_voltage_maximum', 'recommended', 37, 'V', 'Output voltage', '6.3 Recommended'),
            ('input_output_differential_minimum', 'recommended', 3, 'V', 'Input-to-output differential voltage', '6.3 Recommended'),
            ('input_output_differential_minimum', 'absolute-maximum', -0.3, 'V', 'Input-output voltage differential', '6.1 Absolute')]:
        fields.append(dict(entity=device, field=field, category=category, value=value, unit=unit,
            value_state='known', conditions={'scope': 'Explicit row/category annotation; condition compatibility not evaluated'},
            assessment='extracted', reason='Developer label from frozen PDF; evidence position is not semantic proof',
            evidence=anchor(6, row), supporting_evidence=deepcopy(identity_supports)+[anchor(6, heading, 'condition')]))
    assertions = save('developer-fields.json', dict(schema_version=2, set_id='r16-ti-explicit-source-case',
        structure_record_id=structure_id, source_sha256=source['sha256'], fields=fields))
    field_id = invoke('import-fields', 'evidence_base.py', ['--root', store, 'import-assertions', assertions])['record_id']
    model_id = invoke('ingest-model', 'kb.py', ['--root', store, 'ingest', model,
        '--uri', 'https://www.ti.com/lit/zip/SLVMC40#LM317_TRANS.LIB', '--kind', 'pipeline-run',
        '--license', 'LicenseRef-TI-Model-Original-Restrictions'])['record_id']
    lines = model.read_bytes().decode('cp1252').splitlines()
    claims = []
    for field, value in [('part', 'LM317'), ('revision', 'Final 1.00'), ('simulator', 'PSPICE'),
                         ('analysis', 'TRANSIENT'), ('datasheet_revision', 'SLVS044V')]:
        matches = [(i, line) for i, line in enumerate(lines, 1) if value in line]
        require(matches, 'Claim not in frozen model: '+field)
        i, quote = matches[0]
        claims.append(dict(field=field, value=value, line_start=i, line_end=i, quote=quote))
    plan = dict(schema_version=1, kind='spice-model-evidence-plan', binding_id='r16-ti-lm317dcyr',
        model_record_id=model_id, encoding='cp1252', subcircuit='LM317_TRANS', device=device, model_claims=claims,
        ports=[dict(model_port=name, datasheet_field=None if index is None else
                    dict(field_record_id=field_id, field_index=index),
                    reason='Explicit developer correspondence; physical mapping not verified')
               for name, index in [('IN', 0), ('ADJ', 1), ('OUT_0', 2), ('OUT_1', None)]],
        operating_fields=[dict(field_record_id=field_id, field_index=i) for i in (3, 4, 5)])
    plan_file = save('model-plan.json', plan)
    archived = invoke('archive-packet', 'spice_model_evidence.py', ['--root', store, 'import', '--plan', plan_file])
    packet_id = archived['packet_record_id']
    resolved = invoke('resolve-packet', 'spice_model_evidence.py', ['--root', store, 'resolve', '--record', packet_id])
    packet = resolved['packet']
    codes = {i['code'] for i in packet['issues']}
    require({'model-part-not-exact-target-mpn', 'model-datasheet-revision-differs',
             'model-port-pin-unknown', 'model-port-lexically-unreferenced'} <= codes, 'Expected uncertainty lost')
    require(packet['ports'][3]['binding'] is None, 'Fourth port assigned without evidence')
    require(packet['summary']['association'] == 'requires-review' and packet['summary']['engineering'] == 'unverified',
            'Association incorrectly promoted')
    require([f['field_unit']['field']['category'] for f in packet['operating_fields']] ==
            ['recommended', 'recommended', 'absolute-maximum'], 'Rating categories merged')
    save('resolved-packet.json', resolved)
    invoke('index', 'evidence_base.py', ['--root', store, 'index'])
    doctor = invoke('doctor', 'evidence_base.py', ['--root', store, 'doctor'])
    require(doctor['ok'], 'Original doctor failed')
    snapshot = eb.evaluation_snapshot(store)
    diagnostics = {model_id, archived['plan_record_id'], packet_id}
    require(not diagnostics.intersection(u['record_id'] for u in snapshot['units']), 'Model diagnostics entered retrieval')
    invoke('backup', 'evidence_base.py', ['--root', store, 'backup', run/'backup.zip'])
    restored = run/'restored'
    invoke('restore', 'evidence_base.py', ['--root', store, 'restore', run/'backup.zip', restored])
    invoke('restored-index', 'evidence_base.py', ['--root', restored, 'index'])
    restored_doctor = invoke('restored-doctor', 'evidence_base.py', ['--root', restored, 'doctor'])
    again = invoke('restored-resolve', 'spice_model_evidence.py', ['--root', restored, 'resolve', '--record', packet_id])
    require(restored_doctor['ok'] and authority(store) == authority(restored), 'Authority not byte-equal after recovery')
    require(same_json(resolved, again), 'Restored packet differs')
    for relative, item in frozen.items():
        require(digest(checkout/relative) == item['sha256'], 'Implementation changed during experiment')
    require(digest(pdf) == PDF_SHA and digest(model) == MODEL_SHA, 'Source bytes changed')
    records = eb.verified_records(store)
    require(all(r['status'] == 'unverified' for r in records), 'Unauthorised record status')
    result = dict(kind='spice-model-evidence-source-case', source_sha256=PDF_SHA, model_sha256=MODEL_SHA,
        source_pages=45, field_labels=6, label_origin='explicit-developer-annotations-not-AI',
        command_count=len(commands), record_count=len(records), authority_file_count=len(authority(store)),
        searchable_units=len(snapshot['units']), diagnostic_units=0, packet_record_id=packet_id,
        issues=sorted(codes), packet_summary=packet['summary'], original_doctor_ok=doctor['ok'],
        restored_doctor_ok=restored_doctor['ok'], byte_equal_authority=True, packet_equal_after_restore=True,
        engineering_acceptance='not-run', frozen_implementation=frozen)
    save('result.json', result)
    print(json.dumps(result, ensure_ascii=True))


if __name__ == '__main__':
    main()
