"""Package columns must not be merged, guessed or silently stripped of unresolved rows."""
import copy
from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]/'scripts'))
import evidence_base as eb
import kb
import package_pins as pp
from verify_pin_candidates import create_case


def table():
    rows = [['No.\n(QFN)', 'No.\n(HSOP)', 'Type', 'Description'],
            ['1 - 2', '01', 'OUT', 'Output'], ['3', '2', 'F\nSW', 'Frequency'],
            ['', '', 'Exposed pad', 'Read note']]
    xs = [0, 60, 120, 180, 400]
    cells = [[[xs[c], r*20, xs[c+1], (r+1)*20] for c in range(4)] for r in range(4)]
    return dict(id='package-table', bbox=[0, 0, 400, 80], rows=rows, row_cells=cells,
                header=dict(external=False, bbox=[0, 0, 400, 20], names=rows[0].copy()))


class PackagePinTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(); self.addCleanup(self.tmp.cleanup)
        self.base = Path(self.tmp.name); self.root = self.base/'store'
        _, self.doc, source = create_case(self.root, self.base)
        record, path = eb.load_record(self.root, source)
        self.source = kb.add(self.root, path, 'test://package/source', kind='datasheet',
                             metadata={'manufacturer': 'Synthetic', 'mpn': 'PKG', 'revision': 'A'})
        self.doc['source_record_id'] = self.source
        self.doc['source_sha256'] = record['sha256']
        self.doc['pages'][0]['tables'] = [table()]

    def derive(self, label='HSOP', requested=()):
        sid = eb.save_artifact(self.root, self.doc, 'test://package/structure', 'document-structure', self.source)
        return sid, pp.propose(self.root, sid, label, requested)

    def test_selected_column_raw_names_and_unresolved_pad(self):
        before = eb.encode(self.doc)
        _, (payload, report) = self.derive()
        self.assertEqual([(f['entity']['pin'], f['value']) for f in payload['fields']], [('01', 'OUT'), ('2', 'F\nSW')])
        self.assertTrue(all(f['entity']['package']=='HSOP' for f in payload['fields']))
        self.assertEqual(report['tables'][0]['rows'][-1]['state'], 'unresolved-identifier')
        self.assertEqual(report['design_use'], 'not-authorized')
        self.assertEqual(before, eb.encode(self.doc))

    def test_exact_label_ranges_unknown_and_nc(self):
        _, (p, r) = self.derive('hsop', ['1'])
        self.assertEqual(p['fields'][0]['value_state'], 'unknown')
        self.assertEqual(r['tables'][0]['state'], 'package-not-selected')
        _, (p, r) = self.derive('QFN', ['3'])
        self.assertEqual(r['counts']['known'], 0)
        self.assertEqual(r['tables'][0]['rows'][1]['state'], 'table-withheld')
        self.assertEqual(p['fields'][0]['value_state'], 'unknown')
        self.doc['pages'][0]['tables'][0]['rows'][1][2] = 'NC'
        _, (p, _) = self.derive()
        self.assertEqual(p['fields'][0]['value_state'], 'known')

    def test_duplicates_count_even_invalid_names(self):
        t = self.doc['pages'][0]['tables'][0]
        t['rows'][2][1]='01'; t['rows'][2][2]=''
        _, (p, r) = self.derive()
        self.assertIsNone(p)
        self.assertEqual(r['tables'][0]['rows'][0]['state'], 'duplicate-pin')
        self.assertEqual(r['tables'][0]['rows'][1]['state'], 'invalid-name')

    def test_geometry_and_ambiguous_headers(self):
        for mutate in (lambda t:t['rows'][0].__setitem__(1,'No.\n(QFN)'),
                       lambda t:t['rows'][0].__setitem__(2,'Mystery'),
                       lambda t:t['header'].update(external=True),
                       lambda t:t['row_cells'][0].__setitem__(1,None)):
            t=table(); mutate(t); t['header']['names']=t['rows'][0].copy()
            self.assertIsNone(pp.mapping(t))
        self.doc['pages'][0]['tables'][0]['row_cells'][1][1][2]=170
        _, (p,r)=self.derive()
        self.assertEqual(r['tables'][0]['rows'][0]['state'],'ambiguous-geometry')
        self.assertEqual(len(p['fields']),1)

    def test_archive_restore_forgery_and_inactive_source(self):
        sid,_=self.derive()
        result=pp.export(self.root,sid,'HSOP',self.base/'pins.json',self.base/'report.json')
        before=pp.resolve_proposal(self.root,result['run_record_id'])
        eb.import_assertions(self.root,self.base/'pins.json')
        eb.build_index(self.root);self.assertTrue(eb.doctor(self.root)['ok'])
        eb.backup(self.root,self.base/'backup.zip');eb.restore(self.base/'backup.zip',self.base/'restored')
        self.assertEqual(before,pp.resolve_proposal(self.base/'restored',result['run_record_id']))
        forged=copy.deepcopy(before[1]);forged['tables'][0]['rows'][-1]['state']='candidate'
        rid=eb.save_artifact(self.root,forged,'test://forged-package','pipeline-run',sid)
        with self.assertRaisesRegex(ValueError,'replay'):pp.resolve_proposal(self.root,rid)
        kb.add(self.root,self.base/'pins.json','test://replacement',kind='pipeline-run',supersedes=[sid])
        with self.assertRaisesRegex(ValueError,'inactive'):pp.resolve_proposal(self.root,result['run_record_id'])

    def test_invalid_requests_and_output_paths(self):
        sid,_=self.derive()
        for label,pins in (('',[]),(' HSOP',[]),('HSOP',['1','1']),('HSOP',['1-2'])):
            with self.assertRaises(ValueError):pp.propose(self.root,sid,label,pins)
        with self.assertRaises(ValueError):pp.export(self.root,sid,'HSOP',self.root/'bad.json',self.base/'report.json')
        record,path=eb.load_record(self.root,self.source)
        src=kb.add(self.root,path,'test://conflicting',kind='datasheet',metadata={'package':'QFN'})
        self.doc['source_record_id']=src
        s=eb.save_artifact(self.root,self.doc,'test://conflicting-structure','document-structure',src)
        with self.assertRaisesRegex(ValueError,'conflicts'):pp.propose(self.root,s,'HSOP')


if __name__=='__main__':unittest.main()
