"""Preserved synthetic T01 CLI/consumer/recovery evidence, without model calls."""
import argparse
import copy
import json
from pathlib import Path
import platform
import subprocess
import sys

import evidence_base as eb
import kb
from verify_public_baseline import require


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--run-dir', type=Path, default=Path('.runtime/t01'))
    args = parser.parse_args()
    checkout = Path(__file__).resolve().parents[1]
    run = args.run_dir.resolve()
    if not run.is_relative_to(checkout / '.runtime') or (sys.platform == 'win32' and run.drive.upper() != 'D:'):
        parser.error('Run directory must be inside this checkout .runtime on D:')
    if run.exists():
        parser.error('Run directory must not exist')
    run.mkdir(parents=True)
    root = run / 'store'
    import pymupdf
    path = run / 'synthetic.pdf'
    with pymupdf.open() as pdf:
        page = pdf.new_page()
        page.insert_text((50, 50), 'SYNTHETIC-POWER: minimum supply 0 V. Example only.')
        page = pdf.new_page()
        page.insert_text((50, 50), 'Condition: 25 degC only. Footnote: output disabled is false.')
        pdf.save(path)
    source = kb.add(root, path, 'test://t01/synthetic', kind='datasheet', metadata={
        'manufacturer': 'Synthetic', 'mpn': 'SYNTHETIC-POWER', 'package': 'TEST', 'revision': 'A'})
    parsed = eb.parse_pdf(root, source)
    structure_id = parsed['structure_record_id']
    doc, rec = eb.load_structure(root, structure_id)

    def anchor(index):
        page = doc['pages'][index]
        block = page['blocks'][0]
        return {'structure_record_id': structure_id, 'page': index + 1,
                'block_id': block['id'], 'quote': block['text']}

    field = {'entity': {'manufacturer': 'Synthetic', 'mpn': 'SYNTHETIC-POWER', 'package': 'TEST', 'document_revision': 'A'},
             'field': 'supply_minimum', 'category': 'recommended', 'value': 0, 'unit': 'V',
             'conditions': {'temperature': '25 degC'}, 'assessment': 'extracted',
             'value_state': 'known', 'reason': 'Explicit synthetic test candidate, not model extraction',
             'evidence': anchor(0), 'supporting_evidence': [{**anchor(1), 'role': 'condition'}]}
    unknown = copy.deepcopy(field)
    unknown.update(field='efficiency', value_state='unknown', value=None, unit=None,
                   evidence=None, supporting_evidence=[], reason='Not extracted; no efficiency result claimed')
    assertions = {'schema_version': 2, 'set_id': 't01-synthetic', 'structure_record_id': structure_id,
                  'source_sha256': rec['sha256'], 'fields': [field, unknown]}
    assertions_path = run / 'assertions.json'
    assertions_path.write_bytes(eb.encode(assertions))
    script = str(checkout / 'scripts/evidence_base.py')
    steps = []

    def cli(store, *arguments):
        result = subprocess.run([sys.executable, script, '--root', str(store), *map(str, arguments)],
                                capture_output=True, encoding='utf-8', check=True)
        value = json.loads(result.stdout)
        require(value.get('ok') is not False, 'CLI returned failure: ' + arguments[0])
        steps.append({'operation': arguments[0], 'exit_code': result.returncode})
        return value

    imported = cli(root, 'import-assertions', assertions_path)
    cli(root, 'index')
    before = cli(root, 'fields')['results']
    require(len(before) == 2, 'Known and unknown fields must survive indexing')
    known = next(x for x in before if x['value_state'] == 'known')
    require(known['field']['value'] == 0 and len(known['supports']) == 2, 'Zero and cross-page support lost')
    resolved = cli(root, 'resolve', known['chunk_id'])
    require(len(resolved['supports']) == 2, 'Resolve lost auxiliary evidence')
    pack = cli(root, 'context', 'supply', '--filter', 'kind=field', '--budget', '12000')
    require('25 degC' in pack['context'] and 'unverified' in pack['context'], 'Context lost condition or review boundary')
    cli(root, 'export-units', '--output', run / 'units.json')
    (run / 'context.json').write_bytes(eb.encode(pack))
    cli(root, 'backup', run / 'backup.zip')
    restored = run / 'restored'
    cli(root, 'restore', run / 'backup.zip', restored)
    cli(restored, 'index')
    require(cli(restored, 'fields')['results'] == before, 'Restore changed fields or supports')
    require(cli(root, 'doctor')['ok'] and cli(restored, 'doctor')['ok'], 'Doctor must pass both stores')
    summary = {'schema_version': 1, 'scope': 'T01 synthetic v2 contract/CLI/consumer/recovery; no model or EDA run',
               'python': platform.python_version(), 'evidence_version': eb.VERSION,
               'implementation_sha256': kb.file_digest(Path(eb.__file__)),
               'schema_sha256': kb.file_digest(checkout / 'knowledge/schemas/field-assertions-v2.schema.json'),
               'source_record_id': source, 'assertions_record_id': imported['record_id'],
               'field_count': len(before), 'value_states': sorted(x['value_state'] for x in before),
               'known_zero_preserved': True, 'cross_page_support_count': len(resolved['supports']),
               'restore_fields_identical': True, 'both_doctors_ok': True, 'steps': steps}
    (run / 'summary.json').write_bytes(eb.encode(summary))
    print(json.dumps(summary, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
