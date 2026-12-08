"""Synthetic T03 native-table/field/CLI evidence. Bindings are explicit fixtures."""
import argparse
import copy
import json
from pathlib import Path
import platform
import subprocess
import sys

import evidence_base as eb
import field_semantics as fs
import kb
from verify_public_baseline import require


def create_case(root, directory):
    import pymupdf as fitz
    path = directory / 'semantic-table.pdf'
    with fitz.open() as pdf:
        page = pdf.new_page(width=600, height=800)
        page.insert_text((30, 50), 'Recommended operating conditions')
        page.insert_text((30, 90), 'temperature: 25 degC')
        xs, ys = [30, 250, 340, 430, 560], [140, 170, 200, 230, 260]
        for x in xs: page.draw_line((x, ys[0]), (x, ys[-1]))
        for y in ys: page.draw_line((xs[0], y), (xs[-1], y))
        rows = [['Parameter', 'Min', 'Max', 'Unit'], ['Supply voltage', '0', '3.6', 'V'],
                ['Output voltage', '1.2', '3.3', 'V'], ['Quiescent current', '0.000002', '0.000010', 'A']]
        for index, row in enumerate(rows):
            for x, value in zip([36, 256, 346, 436], row): page.insert_text((x, 160 + index * 30), value, fontsize=9)
        pdf.save(path)
    source = kb.add(root, path, 'test://t03/synthetic', kind='datasheet', metadata={
        'manufacturer': 'Synthetic', 'mpn': 'TEST-POWER', 'package': 'QFN-4', 'revision': 'A'})
    parsed = eb.parse_pdf(root, source)
    doc, rec = eb.load_structure(root, parsed['structure_record_id'])
    page = doc['pages'][0]
    table = page['tables'][0]
    def text_anchor(phrase, role):
        b = next(b for b in page['blocks'] if b['text'] == phrase)
        return {'structure_record_id': parsed['structure_record_id'], 'page': 1, 'block_id': b['id'], 'quote': b['text'], 'role': role}
    field = {'entity': {'manufacturer': 'Synthetic', 'mpn': 'TEST-POWER', 'package': 'QFN-4', 'document_revision': 'A'},
             'field': 'supply_voltage_maximum', 'category': 'recommended', 'value': 3.6, 'unit': 'V',
             'conditions': {'temperature': '25 degC'}, 'assessment': 'extracted', 'value_state': 'known',
             'reason': 'Explicit synthetic binding, not model extraction',
             'evidence': {'structure_record_id': parsed['structure_record_id'], 'page': 1, 'block_id': table['id'],
                          'quote': 'Supply voltage | 0 | 3.6 | V'},
             'supporting_evidence': [text_anchor('Recommended operating conditions', 'header'),
                                     text_anchor('temperature: 25 degC', 'condition')],
             'semantic_binding': {'kind': 'table-cell', 'row': 1, 'value_column': 2, 'parameter_column': 0,
                                  'unit_column': 3, 'category_support': 0, 'condition_supports': {'temperature': 1}}}
    return {'schema_version': 3, 'set_id': 't03-synthetic', 'structure_record_id': parsed['structure_record_id'],
            'source_sha256': rec['sha256'], 'fields': [field]}, doc, source


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--run-dir', type=Path, default=Path('.runtime/t03'))
    args = parser.parse_args()
    checkout, run = Path(__file__).resolve().parents[1], args.run_dir.resolve()
    if not run.is_relative_to(checkout / '.runtime') or (sys.platform == 'win32' and run.drive.upper() != 'D:'):
        parser.error('Run directory must be inside this checkout .runtime on D:')
    if run.exists(): parser.error('Run directory must not exist')
    run.mkdir(parents=True)
    root = run / 'store'
    payload, doc, source = create_case(root, run)
    steps = []
    def cli(store, *arguments, expected=0):
        p = subprocess.run([sys.executable, str(checkout / 'scripts/evidence_base.py'), '--root', str(store),
                            *map(str, arguments)], capture_output=True, encoding='utf-8')
        value = json.loads(p.stdout)
        require(p.returncode == expected, f'{arguments[0]} exit {p.returncode}, expected {expected}: {value}')
        steps.append({'operation': arguments[0], 'exit_code': p.returncode, 'expected_exit_code': expected})
        return value
    failures = []
    for name, change in [('999V', {'value': 999}), ('wrong-unit', {'unit': 'mV'}),
                         ('wrong-parameter', {'field': 'output_voltage_maximum'}),
                         ('wrong-category', {'category': 'absolute-maximum'}),
                         ('wrong-column', {'value': 0}), ('wrong-condition', {'conditions': {'temperature': '85 degC'}})]:
        wrong = copy.deepcopy(payload); wrong['fields'][0].update(change)
        path = run / (name + '.json'); path.write_bytes(eb.encode(wrong))
        before = len(kb.read_records(root))
        rejection = cli(root, 'import-assertions', path, expected=1)
        require('Semantic contradiction' in rejection['message'], 'Expected semantic rejection')
        require(len(kb.read_records(root)) == before, 'Rejected candidate changed store')
        failures.append({'case': name, **rejection})
    (run / 'rejections.json').write_bytes(eb.encode(failures))
    fields = payload['fields']
    minimum = copy.deepcopy(fields[0]); minimum.update(field='supply_voltage_minimum', value=0)
    minimum['semantic_binding']['value_column'] = 1
    fields.append(minimum)
    unknown = copy.deepcopy(fields[0]); unknown.update(field='efficiency_typical', value_state='unknown', value=None,
        unit=None, evidence=None, supporting_evidence=[], semantic_binding=None, reason='Not extracted')
    fields.append(unknown)
    path = run / 'assertions.json'; path.write_bytes(eb.encode(payload))
    imported = cli(root, 'import-assertions', path)
    require([r['semantic_check']['state'] for r in imported['semantic_checks']] == ['rule-supported','rule-supported','unknown'], 'Positive/unknown states changed')
    # Legacy false claims remain archived for audit, explicitly contradicted.
    legacy = copy.deepcopy(payload); legacy.update(schema_version=2, set_id='t03-legacy')
    legacy['fields'] = legacy['fields'][:1]
    legacy['fields'][0].pop('semantic_binding'); legacy['fields'][0]['value'] = 999
    path = run / 'legacy.json'; path.write_bytes(eb.encode(legacy))
    cli(root, 'import-assertions', path)
    cli(root, 'index')
    good = cli(root, 'fields', '--filter', 'semantic_state=rule-supported')['results']
    bad = cli(root, 'fields', '--filter', 'semantic_state=contradicted')['results']
    require(len(good) == 2 and len(bad) == 1, 'Semantic filtering lost states')
    cli(root, 'resolve', good[0]['chunk_id'])
    pack = cli(root, 'context', 'supply', '--filter', 'semantic_state=rule-supported', '--budget', '24000')
    require(len(pack['evidence']) == 2 and 'rule-supported' in pack['context'] and 'not engineering verification' in pack['context'], 'Context lost semantic scope')
    (run / 'context.json').write_bytes(eb.encode(pack))
    cli(root, 'export-units', '--output', run / 'units.json')
    cli(root, 'backup', run / 'backup.zip')
    restored = run / 'restored'
    cli(root, 'restore', run / 'backup.zip', restored); cli(restored, 'index')
    cli(restored, 'export-units', '--output', run / 'restored-units.json')
    require(eb.read_json(run/'units.json')['units'] == eb.read_json(run/'restored-units.json')['units'], 'Restore changed checks')
    cli(root, 'doctor'); cli(restored, 'doctor')
    summary = {'schema_version': 1, 'scope': 'T03 synthetic explicit bindings/CLI/recovery; no AI or EDA accuracy',
               'python': platform.python_version(), 'evidence_version': eb.VERSION, 'ruleset': fs.VERSION,
               'implementation_sha256': kb.file_digest(Path(eb.__file__)), 'rules_sha256': kb.file_digest(Path(fs.__file__)),
               'schema_sha256': kb.file_digest(checkout/'knowledge/schemas/field-assertions-v3.schema.json'),
               'source_record_id': source, 'rejected_semantic_cases': [f['case'] for f in failures],
               'rule_supported_fields': 2, 'unknown_preserved': True, 'legacy_contradiction_visible': True,
               'restore_units_identical': True, 'both_doctors_ok': True, 'steps': steps}
    (run/'summary.json').write_bytes(eb.encode(summary))
    print(json.dumps(summary,ensure_ascii=False,indent=2))


if __name__ == '__main__': main()
