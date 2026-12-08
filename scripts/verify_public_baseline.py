"""Reproduce the public baseline with synthetic inputs, never the private store."""
import argparse
import importlib.metadata
import json
from pathlib import Path
import platform
import subprocess
import sys

import evidence_base as eb
import kb


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--run-dir', type=Path, default=Path('.runtime/t00'))
    args = parser.parse_args()
    run = args.run_dir.resolve()
    allowed = Path(__file__).resolve().parents[1] / '.runtime'
    if (sys.platform == 'win32' and run.drive.upper() != 'D:') or not run.is_relative_to(allowed):
        parser.error('Run directory must be inside this checkout .runtime on D:')
    if run.exists():
        parser.error('Run directory must not exist; select another --run-dir')
    run.mkdir(parents=True)
    store = run / 'store'
    kb.initialize(store)
    import pymupdf
    pdf_path = run / 'synthetic.pdf'
    with pymupdf.open() as pdf:
        page = pdf.new_page()
        page.insert_text((60, 60), 'SYNTHETIC-001 recommended supply 3.3 V. No engineering claim.')
        pdf.save(pdf_path)
    source = kb.add(store, pdf_path, 'test://t00/synthetic', kind='datasheet',
                    metadata={'mpn': 'SYNTHETIC-001', 'package': 'SYNTHETIC', 'manufacturer': 'Test'})
    parsed = eb.parse_pdf(store, source)
    built = eb.build_index(store)
    before = eb.search(store, 'recommended supply', filters={'mpn': 'SYNTHETIC-001'})
    require(before['results'], 'Synthetic source must be retrievable')
    resolved = eb.resolve(store, before['results'][0]['chunk_id'])
    require(resolved['ok'], 'Source resolution must succeed')
    context = eb.context_pack(store, 'recommended supply', filters={'mpn': 'SYNTHETIC-001'})
    (run / 'context.json').write_bytes(eb.encode(context))
    export = subprocess.run([sys.executable, str(Path(__file__).with_name('evidence_base.py')),
                             '--root', str(store), 'export-units', '--output', str(run / 'units.json')],
                            capture_output=True, text=True, encoding='utf-8', check=True)
    exported = json.loads(export.stdout)
    require(exported.get('ok') and exported.get('units', 0) > 0, 'JSON export must contain units')
    archive = eb.backup(store, run / 'backup.zip')
    restored = run / 'restored'
    recovery = eb.restore(run / 'backup.zip', restored)
    require(recovery['ok'], 'Restore must pass integrity checks')
    eb.build_index(restored)
    after = eb.search(restored, 'recommended supply', filters={'mpn': 'SYNTHETIC-001'})
    rank_before = [(r['chunk_id'], r['score']) for r in before['results']]
    rank_after = [(r['chunk_id'], r['score']) for r in after['results']]
    ranking_equal = rank_before == rank_after
    require(ranking_equal, 'Restore must preserve ranking and score')
    original_doctor, restored_doctor = eb.doctor(store), eb.doctor(restored)
    require(original_doctor['ok'] and restored_doctor['ok'], 'Both doctors must pass')
    summary = {'schema_version': 1, 'scope': 'Synthetic public baseline, no AI or EDA execution',
               'python': platform.python_version(), 'platform': platform.system(),
               'dependencies': {name: importlib.metadata.version(name) for name in ['jsonschema', 'PyMuPDF']},
               'source_record_id': source, 'structure_record_id': parsed['structure_record_id'],
               'corpus_id': built['corpus_id'], 'export_units': exported['units'],
               'backup_files': archive['files'], 'restore_ok': recovery['ok'],
               'ranking_and_score_equal': ranking_equal, 'original_doctor_ok': original_doctor['ok'],
               'restored_doctor_ok': restored_doctor['ok']}
    (run / 'summary.json').write_bytes(eb.encode(summary))
    print(json.dumps(summary, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
