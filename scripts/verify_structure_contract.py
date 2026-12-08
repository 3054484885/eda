"""Actual native-PDF/CLI/recovery exercise for T02; no model or EDA calls."""
import argparse
import json
from pathlib import Path
import platform
import subprocess
import sys

import evidence_base as eb
import kb
import structure_chunks as sc
from verify_public_baseline import require


def native_fixture(path):
    import pymupdf as fitz
    with fitz.open() as pdf:
        for number, top in [(1, 240), (2, 40)]:
            page = pdf.new_page(width=600, height=1000)
            bottom = top + 33 * 20
            for x in [20, 280, 410, 570]: page.draw_line((x, top), (x, bottom))
            for y in range(top, bottom + 1, 20): page.draw_line((20, y), (570, y))
            rows = [['Parameter', 'Min V', 'Max V']] + [
                [f'ROW{number}-{i:02d} voltage parameter example', '0', '3.6'] for i in range(32)]
            for index, row in enumerate(rows):
                for x, text in zip([26, 286, 416], row):
                    page.insert_text((x, top + 14 + index * 20), text, fontsize=8)
            page.insert_text((20, 940), f'Note-{number}: synthetic condition at 25 degC; context only.', fontsize=9)
            if number == 2: page.set_rotation(90)
        page = pdf.new_page(width=600, height=1000)
        pix = fitz.Pixmap(fitz.csRGB, fitz.IRect(0, 0, 10, 10), False)
        pix.clear_with(255)
        page.insert_image(fitz.Rect(0, 0, 600, 1000), pixmap=pix)
        pdf.save(path)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--run-dir', type=Path, default=Path('.runtime/t02'))
    args = parser.parse_args()
    checkout = Path(__file__).resolve().parents[1]
    run = args.run_dir.resolve()
    if not run.is_relative_to(checkout / '.runtime') or (sys.platform == 'win32' and run.drive.upper() != 'D:'):
        parser.error('Run directory must be inside this checkout .runtime on D:')
    if run.exists(): parser.error('Run directory must not exist')
    run.mkdir(parents=True)
    path, root = run / 'native-tables.pdf', run / 'store'
    native_fixture(path)
    source = kb.add(root, path, 'test://t02/native', kind='datasheet', metadata={'title': 'Synthetic T02 tables'})
    steps = []
    def cli(store, *arguments):
        result = subprocess.run([sys.executable, str(checkout / 'scripts/evidence_base.py'), '--root', str(store),
                                 *map(str, arguments)], capture_output=True, encoding='utf-8', check=True)
        value = json.loads(result.stdout)
        require(value.get('ok') is not False, 'CLI returned failure: ' + arguments[0])
        steps.append({'operation': arguments[0], 'exit_code': result.returncode})
        return value
    parsed = cli(root, 'parse-pdf', source)
    doc, _ = eb.load_structure(root, parsed['structure_record_id'])
    require(doc['schema_version'] == 2, 'Structure v2 missing')
    require(doc['pages'][1]['original_rotation'] == 90, 'Original rotation lost')
    require(any(x['page'] == 3 and x['code'] == 'OCR_REQUIRED' for x in doc['warnings']), 'Scan unsupported status lost')
    for page in doc['pages'][:2]:
        require(len(page['tables']) == 1, 'Native grid must be one table')
        require(page['tables'][0]['header']['names'] == ['Parameter', 'Min V', 'Max V'], 'Header or units changed')
        require(len(page['tables'][0]['rows']) == 33, 'Native rows lost')
    cli(root, 'index')
    cli(root, 'export-units', '--output', run / 'units.json')
    units = eb.read_json(run / 'units.json')['units']
    tables = [u for u in units if u['kind'] == 'table']
    require(len(tables) > 2, 'Long tables must produce row groups')
    for number in [1, 2]:
        require(sorted(i for u in tables if u['locator']['page'] == number for i in u['locator']['row_indices']) == list(range(1, 33)), 'Rows duplicated, lost or header indexed as data')
    require(all(len(u['table_evidence']['continuation_candidates']) == 1 for u in tables), 'Cross-page candidates missing')
    found = cli(root, 'search', 'ROW1-00', '--filter', 'kind=table')['results']
    require(found, 'Native table not searchable')
    resolved = cli(root, 'resolve', found[0]['chunk_id'])
    require({s['page'] for s in resolved['supports']} == {1, 2}, 'Cross-page supports lost')
    pack = cli(root, 'context', 'ROW1-00', '--filter', 'kind=table', '--budget', '30000')
    require(pack['evidence'] and all(note in pack['context'] for note in ['Note-1', 'Note-2', 'candidate']), 'Context lost notes/uncertainty')
    (run / 'context.json').write_bytes(eb.encode(pack))
    small = cli(root, 'context', 'ROW1-00', '--filter', 'kind=table', '--budget', '500')
    require(not small['evidence'] and small['omissions'], 'Small budget must omit, not cut table')
    (run / 'small-context.json').write_bytes(eb.encode(small))
    cli(root, 'backup', run / 'backup.zip')
    restored = run / 'restored'
    cli(root, 'restore', run / 'backup.zip', restored)
    cli(restored, 'index')
    cli(restored, 'export-units', '--output', run / 'restored-units.json')
    require(units == eb.read_json(run / 'restored-units.json')['units'], 'Restore changed row groups or supports')
    cli(root, 'doctor'); cli(restored, 'doctor')
    summary = {'schema_version': 1, 'scope': 'T02 synthetic native PDF/CLI/recovery; no semantic model or EDA acceptance',
               'python': platform.python_version(), 'evidence_version': eb.VERSION,
               'implementation_sha256': kb.file_digest(Path(eb.__file__)),
               'chunker_sha256': kb.file_digest(Path(sc.__file__)),
               'schema_sha256': kb.file_digest(checkout / 'knowledge/schemas/table-evidence-v1.schema.json'),
               'source_record_id': source, 'structure_record_id': parsed['structure_record_id'],
               'native_pages': 2, 'data_rows': 64, 'table_units': len(tables),
               'row_coverage_exact': True, 'headers_and_units_preserved': True,
               'cross_page_relations': 'candidate-only', 'rotation_preserved': True, 'scan_state': 'OCR_REQUIRED',
               'complete_support_pages': [1, 2], 'small_budget_omits_whole_units': True,
               'restore_units_identical': True, 'both_doctors_ok': True, 'steps': steps}
    (run / 'summary.json').write_bytes(eb.encode(summary))
    print(json.dumps(summary, ensure_ascii=False, indent=2))


if __name__ == '__main__': main()
