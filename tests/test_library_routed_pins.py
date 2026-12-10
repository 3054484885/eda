"""Synthetic cross-source diagnostics, not real device accuracy labels."""
from pathlib import Path
import copy,json,subprocess,sys,tempfile,unittest
ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'scripts'))
import evidence_base as eb
import kb
import library_page_store as store
import library_routed_pins as target
from test_library_page_store import native_source
from verify_pin_candidates import create_case


class LibraryRoutedTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory(dir=ROOT/'.runtime');self.addCleanup(self.temp.cleanup)
        self.folder=Path(self.temp.name);self.source_root=self.folder/'source';self.library_root=self.folder/'library'
        self.sid,self.doc,self.source=create_case(self.source_root,self.folder)

    def archive(self,name='VIN',number='01',mpn='TEST-PIN',override=False):
        lines=native_source().decode('utf-8').splitlines(keepends=True)
        # This fixture has no control-record separator inside strings.
        out=[]
        for line in lines:
            a,b=line.rstrip('\n').split('||');outer=json.loads(a);payload=json.loads(b[:-1])
            if outer['type']=='META' and 'attributes' in payload:
                payload['attributes'].update({'Manufacturer Part':mpn,'Manufacturer':'Synthetic'})
            if outer['type']=='PAD':payload['num']=number
            if outer['type']=='ATTR' and payload.get('key')=='Pin Number':payload['value']=number
            out.append(json.dumps(outer)+'||'+json.dumps(payload)+'|\n')
            if outer['type']=='PIN':
                out.append(json.dumps(dict(type='ATTR',id='name',ticket=1))+'||'+json.dumps(dict(parentId='pin',key='Pin Name',value=name))+'|\n')
        if override:
            out.append(json.dumps(dict(type='ATTR',id='override',ticket=1))+'||'+json.dumps(dict(parentId='c-pin',key='Pin Name',value='OTHER'))+'|\n')
        path=self.folder/'native.epru';path.write_text(''.join(out),encoding='utf-8')
        rid=kb.add(self.library_root,path,'test://native',kind='pipeline-run')
        plan=dict(schema_version=1,kind='jlceda-library-page-archive-plan',source_record_id=rid,page_uuid='page',scalar_context=None)
        path=self.folder/'plan.json';path.write_bytes(eb.encode(plan))
        self.rid=store.archive(self.library_root,path)['evidence_record_id']

    def build(self,**options):
        return target.build(self.source_root,self.sid,self.library_root,self.rid,'c',selected_adapter='explicit-pin-table-v1',**options)

    def test_exact_name_does_not_authorize_package_or_missing_coverage(self):
        self.archive();result=self.build()
        self.assertEqual(result['identity_state'],'exact')
        self.assertEqual(result['counts'],dict(source_fields=3,literal_exact=1,literal_different=0,unknown=2))
        self.assertEqual(result['rows'][0]['literal_name_comparison'],'exact')
        self.assertEqual(result['design_use'],'not-authorized');self.assertEqual(result['completeness'],'not-proven')
        self.assertEqual(result['package_applicability'],'not-proven')
        self.assertEqual(result['rows'][0]['symbol_pin']['name']['value'],'VIN')

    def test_wrong_name_and_identity_remain_explicit(self):
        self.archive(name='GND',mpn='OTHER')
        row=self.build()['rows'][0]
        self.assertEqual(row['literal_name_comparison'],'different')
        self.assertIn('source-device-identity-different',row['shortages'])

    def test_leading_zero_and_null_name_do_not_become_matches(self):
        self.archive(number='1',name=None);out=self.build()
        self.assertEqual(out['counts']['literal_exact'],0)
        self.assertEqual(len(out['symbol_only']),1)
        self.assertEqual(out['symbol_only'][0]['number']['value'],'1')

    def test_instance_name_override_preserves_unresolved_binding(self):
        self.archive(override=True);out=self.build()
        self.assertEqual(out['rows'][0]['literal_name_comparison'],'exact')
        self.assertIn('library-binding-incomplete',out['rows'][0]['shortages'])
        self.assertIn('unresolved-effective-pin-attributes',out['library_binding']['number_comparison']['shortages'])
        self.assertEqual(out['design_use'],'not-authorized')

    def test_restore_cli_and_no_authority_changes(self):
        self.archive()
        before={str(root):{p.name:p.read_bytes() for p in (root/'records').glob('*.json')} for root in (self.source_root,self.library_root)}
        expected=self.build()
        for root in (self.source_root,self.library_root):
            eb.backup(root,self.folder/(root.name+'.zip'));eb.restore(self.folder/(root.name+'.zip'),self.folder/(root.name+'-restored'))
        actual=target.build(self.folder/'source-restored',self.sid,self.folder/'library-restored',self.rid,'c',selected_adapter='explicit-pin-table-v1')
        self.assertEqual(actual,expected)
        proc=subprocess.run([sys.executable,str(Path(target.__file__)),'--source-root',str(self.source_root),'--structure',self.sid,
            '--library-root',str(self.library_root),'--library-record',self.rid,'--component','c','--adapter','explicit-pin-table-v1'],capture_output=True)
        self.assertEqual(proc.returncode,0,proc.stdout);self.assertEqual(kb.read_json_from_bytes(proc.stdout),expected)
        for root in (self.source_root,self.library_root):self.assertEqual(before[str(root)],{p.name:p.read_bytes() for p in (root/'records').glob('*.json')})

    def test_superseded_source_and_unrouted_adapter_refused(self):
        self.archive()
        with self.assertRaisesRegex(ValueError,'not routed'):
            target.build(self.source_root,self.sid,self.library_root,self.rid,'c',selected_adapter='interpreted-pin-table-v1')
        rec,path=eb.load_record(self.source_root,self.source);changed=self.folder/'changed.pdf';changed.write_bytes(path.read_bytes()+b'\n%changed')
        kb.add(self.source_root,changed,rec['source_uri'],kind=rec['kind'],metadata=rec['metadata'])
        with self.assertRaisesRegex(ValueError,'Superseded|Inactive|inactive|evaluation-derived'):self.build()


if __name__=='__main__':unittest.main()
