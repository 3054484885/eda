from copy import deepcopy
from pathlib import Path
import subprocess
import sys
import unittest

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'scripts'))
import catalog_packages as cp
import evidence_base as eb
import kb
import ordering_candidates as oc
import test_ordering_candidates as fixtures


def table(body):
    return '<table><tr>'+''.join('<th>'+x+'</th>' for x in cp.HEADERS)+'</tr>'+body+'</table>'


def row(code='A#PBF',href='/package.pdf',extra=''):
    return f'<tr><td><strong>{code}</strong></td><td><a href="{href}">2-Lead MSOP</a></td><td>Notes {extra}</td><td><a href="https://cad.example/model">CAD</a></td></tr>'


class CatalogTests(unittest.TestCase):
    URI='https://www.analog.com/en/products/example.html'

    def setUp(self):
        self.fixture=fixtures.OrderingTests();self.fixture.setUp();self.addCleanup(self.fixture.doCleanups)
        self.base=self.fixture.base;self.root=self.fixture.root;self.order=self.fixture.derive()
        self.html=self.base/'catalog.html';self.html.write_text(table(row()),encoding='utf-8')
        self.source=kb.add(self.root,self.html,self.URI,kind='pipeline-run',metadata=dict(role='catalog-page-html-v1'))

    def derive(self):return cp.derive(self.root,self.source,self.order)['record_id']

    def test_exact_join_relative_link_and_original_row(self):
        rid=self.derive();v=cp.resolve(self.root,rid)
        self.assertEqual(v['catalog']['counts'],dict(tables=1,rows=1,candidates=1))
        self.assertEqual([r['state'] for r in v['joins']],['exact-code-link-candidate','catalog-missing','catalog-missing','catalog-missing'])
        r=cp.query(self.root,rid,'A#PBF')['catalog_matches'][0]
        self.assertEqual(r['drawing_links'][0]['url'],'https://www.analog.com/package.pdf')
        self.assertEqual(r['source_row']['raw_html'],row())
        raw=self.html.read_bytes().decode('utf-8');s=r['source_row']
        self.assertEqual(raw[s['start_char']:s['end_char']],row())
        self.assertEqual(cp.query(self.root,rid,'A')['catalog_matches'],[])
        self.assertEqual(cp.query(self.root,rid,'a#PBF')['catalog_matches'],[])
        self.assertEqual(v['applicability'],'not-evaluated')
        v['catalog']['rows'].clear();self.assertEqual(len(cp.resolve(self.root,rid)['catalog']['rows']),1)

    def test_duplicates_spans_nested_tables_and_script_not_candidates(self):
        v=cp.extract(table(row()+row()).encode(),self.URI)
        self.assertEqual([r['state'] for r in v['rows']],['duplicate-code']*2)
        for body in [row().replace('<td><strong>','<td colspan="2"><strong>'),
                     row(extra='<table><tr><td>nested</td></tr></table>'),
                     row(extra='<script>do not execute</script>'),
                     row().replace('href="/package.pdf"','href="/package.pdf" href="/other.pdf"'),
                     row(code='A#PBF<br>B#PBF'),
                     row(code='<div>A#PBF</div>B#PBF'),
                     row().replace('<tr>','<tr id="a" id="b">')]:
            self.assertEqual(cp.extract(table(body).encode(),self.URI)['rows'][0]['state'],'unresolved')

    def test_unsafe_missing_and_placeholder_links_withheld(self):
        for href in ['javascript:alert(1)','http://example.com/a.pdf','https://user:pass@example.com/a.pdf',
                     '#','https://example.com/has space.pdf',' /package.pdf','https://example.com\\x.pdf','https://','']:
            v=cp.extract(table(row(href=href)).encode(),self.URI)
            self.assertEqual(v['counts']['candidates'],0,href)
        for html in [row().replace('<a href="/package.pdf">2-Lead MSOP</a>',''),
                     row().replace('</a></td><td>Notes','</a><a href="/b.pdf">other</a></td><td>Notes')]:
            self.assertEqual(cp.extract(table(html).encode(),self.URI)['counts']['candidates'],0)

    def test_exact_headers_malformed_html_source_url_and_positions(self):
        self.assertEqual(cp.extract(table(row()).replace('Part Model','Model').encode(),self.URI)['counts']['tables'],0)
        for text in ['<table><tr><td>unclosed','<table><tr><td>x</th></tr></table>']:
            with self.assertRaises(ValueError):cp.extract(text.encode(),self.URI)
        for uri in ['https://evil.example/a','http://www.analog.com/x','https://analog.com.evil.example/x']:
            with self.assertRaisesRegex(ValueError,'ADI source'):cp.extract(table(row()).encode(),uri)
        raw=('前言\n'+table(row()).replace('</tr>','</TR >')).encode('utf-8')
        r=cp.extract(raw,self.URI)['rows'][0]['source_row'];decoded=raw.decode('utf-8')
        self.assertEqual(r['raw_html'],decoded[r['start_char']:r['end_char']])
        self.assertTrue(r['raw_html'].endswith('</TR >'))

    def test_cli_restore_forgery_output_and_both_dependency_revisions(self):
        cmd=[sys.executable,str(cp.ROOT/'scripts/catalog_packages.py'),'--root',str(self.root)]
        r=subprocess.run(cmd+['derive','--source',self.source,'--ordering',self.order],capture_output=True,text=True)
        self.assertEqual(r.returncode,0,r.stdout+r.stderr)
        rid=kb.read_json_from_bytes(r.stdout.encode())['record_id'];before=cp.resolve(self.root,rid)
        forged=deepcopy(before);forged['catalog']['rows'][0]['drawing_links'][0]['url']='https://evil.example/forged'
        fid=eb.save_artifact(self.root,forged,'test://forged-catalog','pipeline-run',self.source)
        with self.assertRaisesRegex(ValueError,'full current replay'):cp.resolve(self.root,fid)
        wrong=eb.save_artifact(self.root,before,'test://wrong-parent','pipeline-run',self.order)
        with self.assertRaisesRegex(ValueError,'parent mismatch'):cp.resolve(self.root,wrong)
        eb.build_index(self.root)
        self.assertFalse(any(u.get('record_id') in (rid,self.source) for u in eb.evaluation_snapshot(self.root)['units']))
        eb.backup(self.root,self.base/'backup.zip');restored=self.base/'restored'
        eb.restore(self.base/'backup.zip',restored);eb.build_index(restored)
        self.assertEqual(cp.resolve(restored,rid),before);self.assertTrue(eb.doctor(restored)['ok'])
        out=self.base/'query.json';args=cmd+['query','--record',rid,'--code','A#PBF','--out',str(out)]
        self.assertEqual(subprocess.run(args,capture_output=True).returncode,0)
        original=out.read_bytes();self.assertNotEqual(subprocess.run(args,capture_output=True).returncode,0);self.assertEqual(out.read_bytes(),original)
        args[-1]=str(self.root/'untracked.json');self.assertNotEqual(subprocess.run(args,capture_output=True).returncode,0)
        kb.add(self.root,self.fixture.path,'test://new-datasheet',kind='datasheet',supersedes=[self.fixture.source])
        with self.assertRaisesRegex(ValueError,'inactive'):cp.resolve(self.root,rid)
        kb.add(restored,self.html,self.URI,kind='pipeline-run',metadata=dict(role='catalog-page-html-v1'),supersedes=[self.source])
        with self.assertRaisesRegex(ValueError,'inactive'):cp.resolve(restored,rid)


if __name__=='__main__':unittest.main()
