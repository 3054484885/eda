"""Failure-closed tests for independent paired capture receipt reconciliation."""
import base64
import hashlib
import json
from pathlib import Path
import sys
import tempfile
import unittest

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'scripts'))
from verify_scoped_paired_export import verify
from audit_jlceda_archive_body import PAIRED_STATUS


def dump(path, value):
    path.write_text(json.dumps(value, separators=(',', ':')), encoding='utf-8')

def inv(path, data):
    return {'path':path,'bytes':len(data),'sha256':hashlib.sha256(data).hexdigest()}

def mutate(fn, value):
    x=json.loads(json.dumps(value)); fn(x); return x

class PairedVerifierTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory(dir=ROOT/'.runtime'); self.addCleanup(self.tmp.cleanup)
        self.root=Path(self.tmp.name)
        project='a'*64; page='b'*32; board='c'*32; schem='d'*32; run='e'*36; session='session-1'; invd='f'*64; engine='9'*64
        raw=b'{"projectId":"'+project.encode()+b'","components":{"R1":{}}}'
        archive=b'epro2-test-bytes'
        (self.root/'project-archive.epro2').write_bytes(archive); (self.root/'project-netlist.enet').write_bytes(raw)
        files=[inv('project.eprj3',b'manifest'),inv('s.esch2',b'source')]
        selected={'kind':'isolated-scoped-page-preflight','inventory_sha256':invd,'inventory':files,
                  'selected':{'project_uuid':project,'board_uuid':board,'page_uuid':page,'schematic_uuid':schem,
                              'path':'s.esch2','sha256':files[1]['sha256']}}
        before={'uuid':page,'parentProjectUuid':project,'tabId':'tab-1','documentType':1}
        export_request={'schema_version':1,'kind':'owned-project-export-request','archiveOnly':True,'captureEnet':True,
                        'maxBytes':786432,'page':{'project_uuid':project,'page_uuid':page}}
        reqbytes=json.dumps(export_request,ensure_ascii=True,indent=2).encode()+b'\n'
        (self.root/'archive-request.json').write_bytes(reqbytes)
        file={'name':'project.epro2','size':len(archive),'base64':base64.b64encode(archive).decode(),'sha256':hashlib.sha256(archive).hexdigest()}
        net={'size':len(raw),'base64':base64.b64encode(raw).decode(),'sha256':hashlib.sha256(raw).hexdigest(),
             'project_uuid':project,'context_page_uuid':page,'context_tab_id':'tab-1','page_scope':'unknown',
             'revision_authority':'unknown','component_count':1}
        export={'schema_version':1,'kind':'owned-project-export','status':'project-archive-exported-unverified',
                'design_write':'not-run','engineering_verified':False,'request':export_request,'steps':[],
                'before':before,'after':before,'file':file,'enet':net}
        payload={'schema_version':1,'scope':'archive-context-only','design_write':'not-run','project':{'uuid':project},
                 'after':before,'board_uuid':board,'board_identity':'host-board-uuid','netlist_scope':'not-run',
                 'engineering_verified':False,'project_export':export}
        renderer_payload=json.loads(json.dumps(payload))
        renderer_payload['project_export']['file']['sha256']=None
        renderer_payload['project_export']['enet']['sha256']=None
        frame={'sessionId':session,'invocationId':'invocation-1','reply':{'ok':True,'json':json.dumps(renderer_payload,separators=(',',':'))}}
        handshake={'ack':{'ok':True,'accepted':True,'invocationId':'invocation-1'},'frame':frame,'payload':payload,
                   'scope':'read-only-handshake','design_write':'not-run'}
        probe={'supervisor_run_id':run,'pid':1234,'mode':'project-export','status':'probe-operations-returned',
               'engine_sha256':engine,'host_started':True,'design_write':'not-run','project_bytes_unchanged':True,
               'owned_host_session_id':session,'scoped_page_preflight':selected,
               'project_files':{'before':files,'after':files},'project_export':None,
               'host_observation':{'active_before':True,'reused':False,'active_after_dispose':False,
                  'editor':{'renderer_id':77,'session_id':session,'window_destroyed':True,'handshake':handshake}}}
        self.ids={'project':project,'page':page,'board':board,'schem':schem,'run':run,'session':session,
                  'inventory':invd,'engine':engine,'files':files,'request':export_request,'export':export,
                  'payload':payload,'frame':frame,'probe':probe}
        dump(self.root/'launch.json',{'supervisor_run_id':run,'pid':1234,'project_uuid':project,'board_uuid':board,
              'page_uuid':page,'inventory_sha256':invd,'archive_request_sha256':hashlib.sha256(reqbytes).hexdigest()})
        dump(self.root/'lifecycle-observation.json',{'supervisor_run_id':run,'pid':1234,'exited':True,'exit_code':0,
              'possible_residual_pids':[],'census_error':None})
        dump(self.root/'pre-launch-source-inventory.json',{'supervisor_run_id':run,'original':files,'copy':files})
        dump(self.root/'external-source-comparison.json',{'supervisor_run_id':run,'pid':1234,'original':'equal','copy':'equal',
              'original_error':None,'copy_error':None,'original_inventory':files,'copy_inventory':files})
        receipt={'status':PAIRED_STATUS,'supervisor_run_id':run,'pid':1234,'session_id':session,'invocation_id':'invocation-1',
            'inventory_sha256':invd,'archive_sha256':file['sha256'],'archive_bytes':len(archive),
            'project_bytes_unchanged':True,'revision_authority':'unknown','engineering_verified':False,
            'project_uuid':project,'page_uuid':page,'board_uuid':board,'schematic_uuid':schem,
            'source_page_file_sha256':files[1]['sha256'],'enet_context_tab_id':'tab-1','enet_bytes':len(raw),
            'enet_sha256':net['sha256'],'enet_component_count':1,'enet_page_scope':'unknown','archive_scope':'project-export',
            'renderer_id':77,'owned_host_session_id':session,'engine_sha256':engine,'enet_byte_encoding':'utf-8-of-host-returned-string',
            'atomic_snapshot':False,'process_exit_code':0}
        dump(self.root/'supervisor-result.json',receipt)
        dump(self.root/'build-identity.json',{'engine_sha256':engine})
        dump(self.root/'probe-result.json',probe)
        self.context={'expected_run_id':run,'expected_engine_sha256':engine}

    def test_valid_synthetic_saved_run_is_consistent_but_not_authenticated(self):
        result=verify(self.root,**self.context)
        self.assertEqual(result['status'],'saved-paired-observation-consistent')
        self.assertFalse(result['producer_authenticated'])
        self.assertEqual(result['revision_authority'],'unknown')

    def test_rejects_identity_substitution_even_when_file_digests_match(self):
        path=self.root/'supervisor-result.json'; original=json.loads(path.read_text())
        for field,value in [('supervisor_run_id','0'*36),('session_id','changed'),('invocation_id','changed'),
                            ('renderer_id',78),('page_uuid','changed-page'),('board_uuid','changed-board'),
                            ('engine_sha256','0'*64)]:
            with self.subTest(field=field):
                dump(path,mutate(lambda x:x.update({field:value}),original))
                with self.assertRaises(ValueError): verify(self.root,**self.context)
        dump(path,original)

    def test_rejects_cross_run_sidecars_inventory_swap_and_file_swap(self):
        for name,edit in [
            ('lifecycle-observation.json',lambda x:x.update(supervisor_run_id='0'*36)),
            ('pre-launch-source-inventory.json',lambda x:x.update(supervisor_run_id='0'*36)),
            ('external-source-comparison.json',lambda x:x.update(pid=9)),
            ('external-source-comparison.json',lambda x:x.update(original_inventory=[])),
            ('probe-result.json',lambda x:x['host_observation']['editor'].update(renderer_id=78)),
            ('probe-result.json',lambda x:x['host_observation']['editor']['handshake']['frame'].update(invocationId='old')),
        ]:
            with self.subTest(name=name,edit=edit):
                orig=json.loads((self.root/name).read_text()); dump(self.root/name,mutate(edit,orig))
                with self.assertRaises(ValueError): verify(self.root,**self.context)
                dump(self.root/name,orig)
        p=self.root/'project-netlist.enet'; raw=p.read_bytes(); p.write_bytes(self.root.joinpath('project-archive.epro2').read_bytes())
        with self.assertRaises(ValueError): verify(self.root,**self.context)
        p.write_bytes(raw)

    def test_rejects_missing_artifact_failure_or_authority_escalation(self):
        (self.root/'project-netlist.enet').unlink()
        with self.assertRaises(ValueError): verify(self.root,**self.context)

if __name__=='__main__': unittest.main()
