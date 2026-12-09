"""Independent consumer rejects source/trace disagreement and preserves diagnostics."""
from copy import deepcopy
import json
from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'scripts'))
from verify_jlceda_probe import ROOT
from verify_jlceda_library import validate_report
from library_capture_payload import library_summary
from verify_jlceda_tree_roundtrip import archive_roundtrip
from jsonschema import ValidationError
from test_jlceda_tree import fixture as tree_fixture


def fixture():
    tree=tree_fixture()
    request=dict(tree['request'],device_uuid='device',library_uuid='device-lib')
    template=json.loads((ROOT/'knowledge/config/jlceda-library-template-v1.json').read_text())
    project=tree['invocation']['value']['before']
    device=dict(uuid='device',libraryUuid='device-lib',subPartNames=['A','B'],association=dict(symbol=dict(uuid='symbol',libraryUuid='symbol-lib',type=2),footprint=dict(uuid='footprint',libraryUuid='footprint-lib')))
    rows=[]
    def row(op,args,v):rows.append(dict(operation=op,args=args,state='captured',value=deepcopy(v),error=None))
    row('project-before',[],project);row('ready-before',['project-1'],'ready');row('device-before',['device','device-lib'],device)
    row('symbol',['symbol','symbol-lib'],dict(uuid='symbol',libraryUuid='symbol-lib'))
    for part in ['A','B']:
        row('symbol-geometry',['symbol','symbol-lib',part],dict(uuid='symbol',subPartName=part,pins=[dict(pinId='p1',pinNumber='1',x=0,y=0,rotation=0)]))
    row('footprint',['footprint','footprint-lib'],dict(uuid='footprint',libraryUuid='footprint-lib'))
    row('footprint-geometry',['footprint','footprint-lib'],dict(uuid='footprint',pads=[dict(padId='p1',padNumber='1',x=0,y=0,rotation=0)]))
    row('device-after',['device','device-lib'],device);row('project-after',[],project);row('ready-after',['project-1'],'ready')
    value=dict(schema_version=1,project_uuid='project-1',device_uuid='device',library_uuid='device-lib',reads=rows,state='captured',error=None)
    def call(args,v):return dict(arguments=args,value=v,result=dict(transport='completed',exit_code=0,stdout=json.dumps(dict(ok=True,value=v)),stderr='',error=None,duration_ms=1))
    return dict(schema_version=1,kind='jlceda-library-capture',request=request,tree_report=tree,
                documentation=[call(args,dict(returns=dict(type=t),isAsync=True)) for args,t in zip(template['documentation'],template['returns'])],
                host_template_sha256=template['sha256'],invocation=call(['invoke','--session',request['session'],'--code',template['source'],'--args',json.dumps({k:request[k] for k in ['project_uuid','device_uuid','library_uuid']}),'--timeout','1000'],value),
                binary_sha256_after_invoke='a'*64,summary=library_summary(value,request),state='observed',error=None)


class LibraryCaptureTests(unittest.TestCase):
    def test_cross_library_multipart_preserved(self):
        report=fixture();s=validate_report(report)['summary']
        self.assertEqual(s['subpart_count'],2)
        self.assertEqual(s['design_use'],'not-authorized')
        self.assertEqual(s['symbol_coordinate_unit'],'10-mil')
        self.assertEqual(s['footprint_coordinate_unit'],'mil')

    def test_trace_failures_do_not_become_complete_even_when_rehashed(self):
        for mutate in [lambda v:v['reads'].pop(),lambda v:v['reads'][4]['args'].pop(),lambda v:v['reads'][4]['value'].update(subPartName='wrong'),lambda v:v['reads'][2]['value']['association'].update(symbolUuid='wrong'),lambda v:v['reads'][3]['value'].update(libraryUuid='wrong'),lambda v:v['reads'][7]['value']['pads'][0].update(x=True),lambda v:v['reads'][4].update(state='undefined')]:
            r=fixture();mutate(r['invocation']['value']);r['invocation']['result']['stdout']=json.dumps(dict(ok=True,value=r['invocation']['value']))
            with self.assertRaises(ValueError):validate_report(r)

    def test_captured_text_template_and_summary_must_agree(self):
        for mutate in [lambda r:r['invocation']['value']['reads'].pop(),lambda r:r.update(host_template_sha256='0'*64),lambda r:r['summary'].update(subpart_count=1),lambda r:r['documentation'][0]['arguments'].append('--unexpected'),lambda r:r['tree_report']['request'].update(device_uuid='wrong')]:
            r=fixture();mutate(r)
            with self.assertRaises((ValueError,ValidationError)):validate_report(r)

    def test_archive_restore_replays_without_search_pollution(self):
        with tempfile.TemporaryDirectory(dir=ROOT/'.runtime') as d:
            base=Path(d);p=base/'report.json';p.write_text(json.dumps(fixture()),encoding='utf-8')
            summary=archive_roundtrip(p,base/'roundtrip',validate_report,ROOT/'knowledge/config/jlceda-library-template-v1.json','library')
            self.assertEqual(summary['report_state'],'observed');self.assertTrue(summary['state_preserved']);self.assertEqual(summary['search_units'],0)


if __name__=='__main__':unittest.main()
