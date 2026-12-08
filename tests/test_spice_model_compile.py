"""Closed model grammar and explicit numerical-request compilation."""
from copy import deepcopy
from pathlib import Path
import sys
import unittest
from jsonschema.exceptions import ValidationError

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
import spice_model_compile as compiler
from spice_model_inventory import build_inventory
from spice_runner import digest

MODEL = b'* original fixture\n.SUBCKT DIV IN OUT GND\nRUP IN OUT 1k\nRDOWN OUT GND 2k\n.ENDS DIV\n'


def packet(data=MODEL):
    return dict(schema_version=1, kind='spice-model-evidence-packet', selected_subcircuit='DIV',
                inventory=build_inventory(data, 'utf-8'), issues=[], summary=dict(association='traceable-candidate', engineering='unverified'))


def request(data=MODEL):
    return dict(schema_version=1, kind='spice-model-circuit-request', circuit_id='divider', execution_scope='numerical-experiment',
                nodes=['0', 'VIN', 'OUT'], components=[dict(id='supply', type='VDC', nodes=['VIN', '0'], dc_v='12')],
                analysis=dict(type='op'), model=dict(packet_record_id='a'*64, source_sha256=digest(data), subcircuit='DIV',
                compatibility='native', ports=[dict(model_port='IN', node='VIN'), dict(model_port='OUT', node='OUT'), dict(model_port='GND', node='0')],
                acknowledged_issue_codes=[]))


class CompileTests(unittest.TestCase):
    def test_explicit_model_mapping_and_all_samples(self):
        netlist, mapping, schema = compiler.compile_circuit(request(), packet(), MODEL)
        self.assertIn(b'XMODEL n1 n2 0 DIV\n', netlist)
        self.assertIn(b'.save v(n1) v(n2)\n.op\n.end\n', netlist)
        self.assertNotIn(b'original fixture', netlist)
        self.assertEqual(mapping['model']['ports'], request()['model']['ports'])
        self.assertEqual(mapping['model']['packet_summary']['engineering'], 'unverified')
        self.assertEqual(len(schema), 64)
        self.assertEqual(mapping['nodes'], {'0': '0', 'VIN': 'n1', 'OUT': 'n2'})
        self.assertEqual(compiler.compile_circuit(request(), packet(), MODEL)[0], netlist)

    def test_source_and_inventory_and_subcircuit_binding(self):
        for mutate in (lambda r,p:r['model'].update(source_sha256='0'*64), lambda r,p:r['model'].update(subcircuit='div'),
                       lambda r,p:p['inventory']['logical_lines'][0].update(text='.SUBCKT OTHER IN OUT'),
                       lambda r,p:p['summary'].update(association='rejected')):
            r,p=request(),packet()
            mutate(r,p)
            with self.assertRaises(ValueError):
                compiler.compile_circuit(r,p,MODEL)

    def test_inline_model_compatibility_is_explicit_native_or_psa(self):
        for mode in ('native', 'psa'):
            r=request()
            r['model']['compatibility']=mode
            _,mapping,_=compiler.compile_circuit(r,packet(),MODEL)
            self.assertEqual(mapping['model']['compatibility'],mode)
        r=request()
        r['model']['compatibility']='ps'
        with self.assertRaises(ValidationError):
            compiler.compile_circuit(r,packet(),MODEL)

    def test_issue_acknowledgements_are_exact_and_not_approval(self):
        p=packet()
        p['issues']=[dict(code='mapping-unknown'),dict(code='mapping-unknown'),dict(code='model-review')]
        for codes in ([], ['mapping-unknown'], ['mapping-unknown','model-review','invented']):
            r=request()
            r['model']['acknowledged_issue_codes']=codes
            with self.assertRaisesRegex(ValueError,'acknowledgements'):
                compiler.compile_circuit(r,p,MODEL)
        r=request()
        r['model']['acknowledged_issue_codes']=['mapping-unknown','model-review']
        _,mapping,_=compiler.compile_circuit(r,p,MODEL)
        self.assertEqual(mapping['model']['acknowledgement'],'caller-observed-not-engineering-approval')
        mapping['model']['issues'].clear()
        self.assertEqual(len(p['issues']),3)

    def test_order_coverage_case_and_unknown_nodes(self):
        for mutate in (lambda r:r['model']['ports'].reverse(),lambda r:r['model']['ports'].pop(),
                       lambda r:r['model']['ports'][0].update(model_port='in'),lambda r:r['model']['ports'][1].update(model_port='IN'),
                       lambda r:r['model']['ports'][0].update(node='MISSING'),lambda r:r['nodes'].append('vin'),
                       lambda r:r['nodes'].remove('0'),lambda r:r['nodes'].append('UNUSED')):
            r=request()
            mutate(r)
            with self.assertRaises(ValueError):
                compiler.compile_circuit(r,packet(),MODEL)

    def test_external_components_unknown_numeric_and_voltage_loop(self):
        for mutate in (lambda r:r['components'][0].update(dc_v=None),lambda r:r['components'][0].update(nodes=['VIN','VIN']),
                       lambda r:r['components'].append(dict(id='supply2',type='VDC',nodes=['VIN','0'],dc_v='12')),
                       lambda r:r['components'].append(dict(id='SUPPLY',type='R',nodes=['VIN','0'],value_si='1'))):
            r=request()
            mutate(r)
            with self.assertRaises(ValueError):
                compiler.compile_circuit(r,packet(),MODEL)

    def test_pulse_and_transient_share_numeric_bounds(self):
        r=request()
        r['components'][0]=dict(id='supply',type='VPULSE',nodes=['VIN','0'],pulse=dict(low_v='0',high_v='12',delay_s='0',rise_s='0.00001',fall_s='0.00001',width_s='0.01',period_s='0.02'))
        r['analysis']=dict(type='tran',step_s='0.00001',stop_s='0.02')
        self.assertIn(b'PULSE(',compiler.compile_circuit(r,packet(),MODEL)[0])
        for key,value in [('step_s',None),('step_s','0'),('stop_s','0.000001'),('stop_s','1e18')]:
            bad=deepcopy(r)
            bad['analysis'][key]=value
            with self.assertRaises(ValueError):
                compiler.compile_circuit(bad,packet(),MODEL)
        r['components'][0]['pulse']['width_s']='0.03'
        with self.assertRaisesRegex(ValueError,'duration'):
            compiler.compile_circuit(r,packet(),MODEL)

    def test_executable_directives_and_unknown_functions_rejected(self):
        statements=['.control','.include secret.lib','.lib path TT','.func f(x) x','.global GND','.option foo=1',
                    '.MODEL BAD NPN (IS=1e-15)','B1 IN GND V=1','E1 OUT GND VALUE {pwl(1)}',
                    'E1 OUT GND VALUE {file(1)}','E1 OUT GND VALUE {"path"}','E1 OUT GND VALUE {`command`}',
                    'E1 OUT GND VALUE {IF(1,2)}','E1 OUT GND VALUE {V(IN+1)}','E1 OUT GND VALUE {1;command}',
                    'R1 IN OUT 1k extra','R1 IN OUT 1foo']
        for statement in statements:
            source=MODEL.replace(b'RUP IN OUT 1k',statement.encode())
            with self.subTest(statement=statement),self.assertRaises(ValueError):
                compiler.audit_model(source,'utf-8',build_inventory(source,'utf-8'))

    def test_lexical_complete_is_not_execution_permission(self):
        source=MODEL.replace(b'RUP IN OUT 1k',b'L1 IN OUT 1m')
        inventory=build_inventory(source,'utf-8')
        self.assertEqual(inventory['summary']['inventory'],'complete')
        with self.assertRaisesRegex(ValueError,'Unsupported executable model device'):
            compiler.audit_model(source,'utf-8',inventory)

    def test_closed_functions_and_primitive_grammar(self):
        source=b'.SUBCKT A IN OUT GND PARAMS: Z=1\n.PARAM R=1k T=.1\nR1 IN OUT {R} TC=0,0\nC1 OUT GND {1e-6*SQRT(T)}\nV1 IN GND 0V\nE1 OUT GND VALUE {IF(V(IN)>0,MIN(MAX(ABS(V(OUT,GND)),1),2),{Z})}\nF1 OUT GND V1 1\nH1 OUT GND V1 {1+2}\nG1 OUT GND IN GND 1\nD1 OUT GND DD\n.MODEL DD D (IS=1e-15 N=.01 TT=1e-11)\n.ENDS A\n'
        normalized=compiler.audit_model(source,'utf-8',build_inventory(source,'utf-8'))
        self.assertEqual(normalized,source)

    def test_external_statements_and_unresolved_calls_rejected(self):
        for source in (b'.PARAM X=1\n'+MODEL, MODEL.replace(b'RUP IN OUT 1k',b'X1 IN OUT MISSING')):
            with self.assertRaises(ValueError):
                compiler.audit_model(source,'utf-8',build_inventory(source,'utf-8'))

    def test_unreferenced_port_keeps_distinct_node_and_review(self):
        source=MODEL.replace(b'GND\n',b'GND AUX\n',1)
        p=packet(source)
        p['issues']=[dict(code='port-not-referenced')]
        r=request(source)
        r['nodes'].append('AUXILIARY')
        r['model']['ports'].append(dict(model_port='AUX',node='AUXILIARY'))
        r['model']['acknowledged_issue_codes']=['port-not-referenced']
        _,mapping,_=compiler.compile_circuit(r,p,source)
        self.assertEqual(mapping['model']['issues'],p['issues'])
        self.assertEqual(mapping['nodes']['AUXILIARY'],'n3')

    def test_expression_and_output_budgets(self):
        with self.assertRaisesRegex(ValueError,'nesting'):
            compiler.expression('('*65+'1'+')'*65)
        with self.assertRaisesRegex(ValueError,'token budget'):
            compiler.expression('1+'*3000+'1')
        source=b'.SUBCKT A IN OUT\n'+b''.join(f'R{i} IN OUT 1\n'.encode() for i in range(20000))+b'.ENDS\n'
        with self.assertRaisesRegex(ValueError,'byte budget'):
            compiler.audit_model(source,'utf-8',build_inventory(source,'utf-8'))

    def test_direct_api_request_json_budget_and_unknown_fields(self):
        for value in (float('nan'), float('inf')):
            r=request()
            r['components'][0]['dc_v']=value
            with self.assertRaises(ValueError):
                compiler.compile_circuit(r,packet(),MODEL)
        r=request()
        r['unknown']='x'*(1024*1024+1)
        with self.assertRaisesRegex(ValueError,'JSON exceeds 1 MiB'):
            compiler.compile_circuit(r,packet(),MODEL)
        r=request()
        r['model']['parameters']={'arbitrary':1}
        with self.assertRaises(ValidationError):
            compiler.compile_circuit(r,packet(),MODEL)


if __name__=='__main__':
    unittest.main()
