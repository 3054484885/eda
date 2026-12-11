"""Real TypeScript project CLI consumes sole reference topology authority."""
import json
from pathlib import Path
import subprocess
import tempfile
import unittest

from jsonschema import Draft202012Validator
from referencing import Registry, Resource

ROOT=Path(__file__).resolve().parents[1]
CONTRACT=json.loads((ROOT/'contracts/reference-schematic-source-v1.schema.json').read_text('utf-8'))
CANDIDATE=json.loads((ROOT/'knowledge/schemas/reference-circuit-candidate-v1.schema.json').read_text('utf-8'))
REGISTRY=Registry().with_resource('urn:eda:reference-circuit-candidate-v1',Resource.from_contents(CANDIDATE))
# Validate the published contract unchanged with its locally registered dependency.
VALIDATOR=Draft202012Validator(CONTRACT,registry=REGISTRY)


def fixture(single=False):
    p=json.loads((ROOT/'examples/jlceda/schematic-source-v1.json').read_text('utf-8'))
    if single:
        p['nets']=[dict(name='ALL',pins=[dict(component=c['id'],pin=pin) for c in p['components'] for pin in ['1','2']],paths=[[[80,100],[220,100]]])]
    candidate=dict(schema_version=1,kind='reference-circuit-candidate',assessment='candidate-unreviewed',
                   method='explicit-visual-transcription',region=dict(source_record_id='b'*64,page=1,bbox=[0,0,100,100]),
                   components=[dict(id=c['id'],label='synthetic '+c['id'],pins=[dict(id=pin,
                       net=next(n['name'] for n in p['nets'] if dict(component=c['id'],pin=pin) in n['pins']),
                       evidence_bbox=[1,1,5,5]) for pin in ['1','2']]) for c in p['components']])
    return dict(schema_version=1,kind='jlceda-reference-schematic-plan',namespace=p['namespace'],title=p['title'],
                unit=p['unit'],y_axis=p['y_axis'],candidate_record_id='a'*64,candidate=candidate,symbols=p['symbols'],
                bindings=[dict(reference_component=c['id'],target_component=c['id'],symbol=c['symbol'],designator=c['designator'],
                               value=c['value'],x=c['x'],y=c['y'],rotation=0,pins=[dict(reference_pin=pin,symbol_pin=pin) for pin in ['1','2']]) for c in p['components']],
                routes=[dict(net=n['name'],paths=n['paths']) for n in p['nets']])


class ReferenceSourceTests(unittest.TestCase):
    def cli(self,folder,p):
        path=folder/'input.json';path.write_text(json.dumps(p),encoding='utf-8')
        return subprocess.run(['node',str(ROOT/'adapters/jlceda/build/schematic-project-cli.js'),
                               '--input',str(path),'--output-dir',str(folder/'GeneratedSchematic')],
                              cwd=ROOT,capture_output=True,text=True,encoding='utf-8',timeout=30)

    def test_two_different_partitions_through_formal_cli(self):
        for single in [False,True]:
            with self.subTest(single=single),tempfile.TemporaryDirectory() as temp:
                folder=Path(temp);self.assertEqual(folder.drive.upper(),'D:')
                p=fixture(single);VALIDATOR.validate(p)
                done=self.cli(folder,p);self.assertEqual(done.returncode,0,done.stderr)
                report=json.loads(done.stdout)
                self.assertEqual(report['native_pin_net_comparison']['state'],'matching-candidate')
                self.assertEqual(len(report['reference_source']['nets']),1 if single else 2)
                self.assertNotIn('enet_source',report)
                self.assertEqual(report['reference_source']['source_authentication'],'not-performed')
                self.assertTrue((folder/'GeneratedSchematic/GeneratedSchematic.eprj3').is_file())

    def test_failure_before_output_and_no_duplicate_network_authority(self):
        cases=[]
        p=fixture();p['candidate']['components'][0]['pins'][0]['net']=None;cases.append(p)
        p=fixture();p['bindings'][0]['pins'].pop();cases.append(p)
        p=fixture();p['nets']=[];cases.append(p)
        p=fixture();p['candidate_record_id']+='\n';cases.append(p)
        for p in cases:
            with self.subTest(payload=p),tempfile.TemporaryDirectory() as temp:
                done=self.cli(Path(temp),p);self.assertNotEqual(done.returncode,0)
                self.assertFalse((Path(temp)/'GeneratedSchematic').exists())

    def test_schema_rejects_hash_newline_and_extra_networks(self):
        p=fixture();p['candidate_record_id']+='\n';self.assertFalse(VALIDATOR.is_valid(p))
        p=fixture();p['nets']=[];self.assertFalse(VALIDATOR.is_valid(p))

    def test_published_schema_resolves_and_validates_candidate_dependency(self):
        self.assertEqual(CONTRACT['properties']['candidate']['$ref'], CANDIDATE['$id'])
        VALIDATOR.validate(fixture())
        p=fixture();p['candidate']['assessment']='validated'
        self.assertFalse(VALIDATOR.is_valid(p))


if __name__=='__main__':unittest.main()
