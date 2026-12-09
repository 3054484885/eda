"""Explicit observed-v2 evidence resolution retains v1 and immutable archive semantics."""
import copy
import json
import test_schematic_evidence_store as base
import evidence_base as eb
import enet_module_store as enet
from verify_jlceda_enet_v2 import normalize_source


class SchematicEvidenceV2Tests(base.SchematicEvidenceTests):
    def setUp(self):
        super().setUp()
        source=json.loads(self.report.read_bytes())['source_text']
        self.report.write_bytes(eb.encode(normalize_source(source)))
        self.ids=enet.import_candidate(self.root,self.report,['a','b'],'source://enet-v2','test-license',source_version=2)
        self.request['plan'].update(schema_version=2,candidate_record_id=self.ids['candidate_record_id'],boundary_ports=[])

    def test_explicit_v2_and_no_implicit_upgrade(self):
        ready=self.resolve()
        self.assertEqual(ready['plan']['schema_version'],2)
        self.assertEqual(ready['plan']['enet']['schema_version'],2)
        self.assertEqual(ready['plan']['boundary_ports'],[])
        request=copy.deepcopy(self.request)
        request['plan']['schema_version']=1
        del request['plan']['boundary_ports']
        with self.assertRaisesRegex(ValueError,'does not consume'):
            self.resolve(request)

    def test_v2_boundary_schema_and_exact_passthrough(self):
        port=dict(net='VDD',target_component='port',target_pin='01',external_peers=[dict(component_id='peer',pin_id='01')])
        request=copy.deepcopy(self.request);request['plan']['boundary_ports']=[port]
        self.assertEqual(self.resolve(request)['plan']['boundary_ports'],[port])
        for change in [lambda p:p.pop('boundary_ports'),lambda p:p.update(boundary_ports=[dict(port,extra=True)]),lambda p:p.update(schema_version=True)]:
            invalid=copy.deepcopy(request);change(invalid['plan'])
            with self.assertRaises(ValueError):self.resolve(invalid)

    def test_large_v2_native_resolves_without_changing_legacy_budget(self):
        content=b'x'*(store_budget()+1)
        native=self.add(content,'source://large-v2')
        request=copy.deepcopy(self.request);request['plan']['native_record_id']=native
        ready=self.resolve(request)
        self.assertEqual(ready['plan']['native_source_text'].encode(),content)

    def test_tampered_object_utf8_and_size_budgets_reject(self):
        import schematic_evidence_store as store
        for content in [b'\xff', b'x'*(store.MAX_NATIVE+1)]:
            native=self.add(content,'source://'+base.kb.digest(content))
            request=copy.deepcopy(self.request);request['plan']['native_record_id']=native
            with self.assertRaises(Exception):self.resolve(request)
        _,path=eb.load_record(self.root,self.native_id)
        path.write_bytes(b'tampered')
        with self.assertRaisesRegex(ValueError,'integrity'):self.resolve()


def store_budget():
    import schematic_evidence_store as store
    return store.MAX_PLAN
