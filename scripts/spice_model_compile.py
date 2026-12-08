"""Compile an explicit source-bound numerical experiment, never engineering approval."""
from __future__ import annotations

from copy import deepcopy
from decimal import Decimal
import json
from pathlib import Path
import re

from jsonschema import Draft202012Validator

from spice_model_inventory import build_inventory
from spice_runner import digest, number, strict_json, MAX_POINTS

ROOT = Path(__file__).resolve().parents[1]
SCHEMA = ROOT / 'knowledge/schemas/spice-model-circuit-v1.schema.json'
MAX_NETLIST = 256 * 1024
NAME = re.compile(r'[A-Za-z_][A-Za-z0-9_]{0,127}\Z')
NODE = re.compile(r'[A-Za-z0-9_]{1,128}\Z')
LEX = re.compile(r'\s*(?:(?P<num>(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?(?:[A-Za-z]+)?)|(?P<name>[A-Za-z_][A-Za-z0-9_]*)|(?P<op><=|>=|==|!=|[+*/^<>=(),{}-]))')
NUM = re.compile(r'(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?(?:T|G|MEG|K|M|U|N|P|F|V)?\Z', re.I)


def require(condition, message):
    if not condition:
        raise ValueError(message)


def tokens(text):
    require(type(text) is str and len(text) <= 65536, 'Expression byte budget exceeded')
    result, offset = [], 0
    text = text.strip()
    while offset < len(text):
        match = LEX.match(text, offset)
        require(match is not None, 'Unsupported expression character or syntax')
        value = match.group(match.lastgroup)
        if match.lastgroup == 'num':
            require(NUM.fullmatch(value) is not None, 'Unsupported numeric suffix')
        result.append((match.lastgroup, value))
        offset = match.end()
    require(len(result) <= 4096, 'Expression token budget exceeded')
    return result


class Expression:
    def __init__(self, items):
        self.items, self.index, self.depth = items, 0, 0

    def peek(self, value=None):
        return self.index < len(self.items) and (value is None or self.items[self.index][1] == value)

    def take(self, value):
        require(self.peek(value), 'Missing expression token: ' + value)
        self.index += 1

    def parse(self, minimum=0):
        self.depth += 1
        require(self.depth <= 64, 'Expression nesting budget exceeded')
        require(self.peek(), 'Empty expression')
        kind, value = self.items[self.index]
        self.index += 1
        if value in ('+', '-'):
            self.parse(5)
        elif value in ('{', '('):
            self.parse()
            self.take('}' if value == '{' else ')')
        elif kind == 'num':
            pass
        elif kind == 'name':
            if self.peek('('):
                function = value.upper()
                require(function in ('V', 'IF', 'MIN', 'MAX', 'ABS', 'SQRT'), 'Unsupported expression function: ' + value)
                self.take('(')
                if function == 'V':
                    count = 0
                    while True:
                        require(self.peek(), 'Missing V node')
                        node_kind, node = self.items[self.index]
                        require(node_kind in ('name', 'num') and NODE.fullmatch(node) is not None, 'V requires literal node identities')
                        self.index += 1
                        count += 1
                        if not self.peek(','):
                            break
                        self.take(',')
                    require(count in (1, 2), 'V requires one or two nodes')
                else:
                    count = 0
                    while True:
                        self.parse()
                        count += 1
                        if not self.peek(','):
                            break
                        self.take(',')
                    require(count == {'IF': 3, 'MIN': 2, 'MAX': 2, 'ABS': 1, 'SQRT': 1}[function], 'Expression function arity mismatch')
                self.take(')')
        else:
            raise ValueError('Unsupported expression atom')
        precedence = {'<': 1, '>': 1, '<=': 1, '>=': 1, '==': 1, '!=': 1, '+': 2, '-': 2, '*': 3, '/': 3, '^': 4}
        while self.peek() and self.items[self.index][1] in precedence:
            op = self.items[self.index][1]
            level = precedence[op]
            if level < minimum:
                break
            self.index += 1
            self.parse(level if op == '^' else level + 1)
        self.depth -= 1


def expression(text):
    parser = Expression(tokens(text))
    parser.parse()
    require(parser.index == len(parser.items), 'Unexpected expression trailing tokens')


def assignments(text, *, allow_empty=False):
    items = tokens(text)
    if not items:
        require(allow_empty, 'Explicit parameter assignments required')
        return
    parser = Expression(items)
    seen = set()
    while parser.peek():
        kind, name = items[parser.index]
        require(kind == 'name' and name.casefold() not in seen, 'Unique parameter assignment name required')
        seen.add(name.casefold())
        parser.index += 1
        parser.take('=')
        parser.parse()


def audit_model(model_bytes: bytes, encoding: str, inventory: dict):
    """Return ASCII logical source bytes after a closed, non-executing audit.

    Recomputes inventory, then accepts a finite grammar; expressions remain
    solver expressions and are never evaluated here. This is not an OS sandbox.
    """
    expected = build_inventory(model_bytes, encoding)
    require(expected == inventory, 'Inventory differs from exact source reconstruction')
    require(inventory['summary']['inventory'] != 'rejected', 'Rejected model inventory')
    require(all(c['resolution'] == 'resolved' for s in inventory['subcircuits'] for c in s['calls']), 'All model calls must resolve with exact arity')
    require(bool(inventory['subcircuits']), 'At least one explicit subcircuit required')
    allowed_line_indexes = set()
    for sub in inventory['subcircuits']:
        require(NAME.fullmatch(sub['name']) is not None, 'Restricted model subcircuit identity required')
        require(all(NODE.fullmatch(p['name']) for p in sub['ports']), 'Restricted model port identities required')
        assignments(sub['parameters_text'], allow_empty=True)
        declaration = next(i for i, line in enumerate(inventory['logical_lines']) if line['line_start'] == sub['declaration']['line_start'])
        ending = next(i for i, line in enumerate(inventory['logical_lines']) if line['line_start'] == sub['end']['line_start'])
        allowed_line_indexes.update([declaration, ending, *sub['body_line_indexes']])
    require(allowed_line_indexes == set(range(len(inventory['logical_lines']))), 'Top-level model statements unsupported')
    lines = []
    for item in inventory['logical_lines']:
        line = item['text']
        punctuation_view = re.sub(r'\bPARAMS\s*:', '', line, flags=re.I)
        require(line.isascii() and not any(c in punctuation_view for c in ('"', "'", '`', ';', '\\', '$', ':')),
                'Model strings, paths, comments, or unsupported punctuation forbidden')
        words = line.split()
        head = words[0].upper()
        if head == '.SUBCKT':
            # Inventory already parsed ordered nodes and PARAMS boundary.
            require(re.fullmatch(r'\.SUBCKT\s+[A-Za-z_][A-Za-z0-9_]*\s+[A-Za-z0-9_\s]+(?:PARAMS\s*:.*)?', line, re.I) is not None, 'Restricted subcircuit declaration syntax')
        elif head == '.ENDS':
            require(len(words) <= 2, 'Unexpected end syntax')
        elif head == '.PARAM':
            assignments(line[len(words[0]):])
        elif head == '.MODEL':
            match = re.fullmatch(r'\.MODEL\s+([A-Za-z_][A-Za-z0-9_]*)\s+D\s*\((.*)\)\s*', line, re.I)
            require(match is not None, 'Only explicit diode .MODEL declarations supported')
            # Same name may be locally scoped in different subcircuits; solver
            # resolves scope. Inventory remains source-only, no global rewrite.
            assignments(match[2])
        elif head.startswith('.'):
            raise ValueError('Unsupported executable model directive: ' + words[0])
        else:
            require(NAME.fullmatch(words[0]) is not None, 'Restricted model instance identity required')
            kind = head[0]
            require(kind in 'RCVEFGHXD', 'Unsupported executable model device')
            if kind == 'X':
                prefix = re.split(r'\bPARAMS\s*:', line, maxsplit=1, flags=re.I)
                call_words = prefix[0].split()
                require(all(NODE.fullmatch(w) for w in call_words[1:-1]) and NAME.fullmatch(call_words[-1]), 'Restricted call syntax required')
                if len(prefix) == 2:
                    assignments(prefix[1], allow_empty=True)
            elif kind in 'RCV':
                require(len(words) >= 4 and all(NODE.fullmatch(w) for w in words[1:3]), 'Restricted two-terminal device syntax')
                tail = ' '.join(words[3:])
                if kind == 'V' and tail.upper().startswith('DC '):
                    tail = tail[3:]
                tc = re.split(r'\bTC\s*=', tail, maxsplit=1, flags=re.I)
                require(len(tc) == 1 or kind == 'R', 'TC only supported on resistors')
                expression(tc[0])
                if len(tc) == 2:
                    coefficients = tc[1].split(',')
                    require(len(coefficients) in (1, 2), 'TC coefficient count')
                    for coefficient in coefficients:
                        expression(coefficient)
            elif kind in 'EG':
                require(len(words) >= 4 and all(NODE.fullmatch(w) for w in words[1:3]), 'Restricted controlled-source terminals')
                tail = ' '.join(words[3:])
                value = re.fullmatch(r'VALUE\s*(\{.*\})', tail, re.I)
                if value:
                    expression(value[1])
                else:
                    require(len(words) >= 6 and all(NODE.fullmatch(w) for w in words[3:5]), 'Restricted linear controlled-source syntax')
                    expression(' '.join(words[5:]))
            elif kind in 'FH':
                require(len(words) >= 5 and all(NODE.fullmatch(w) for w in words[1:3]) and NAME.fullmatch(words[3]), 'Restricted current-controlled source syntax')
                expression(' '.join(words[4:]))
            elif kind == 'D':
                require(len(words) == 4 and all(NODE.fullmatch(w) for w in words[1:3]) and NAME.fullmatch(words[3]), 'Restricted diode instance syntax')
        lines.append(line)
    normalized = ('\n'.join(lines) + '\n').encode('ascii')
    require(len(normalized) <= MAX_NETLIST, 'Model netlist byte budget exceeded')
    return normalized


def compile_circuit(request: dict, packet: dict, model_bytes: bytes):
    require(type(request) is dict, 'Request must be a JSON object')
    # The direct library API has the same finite JSON budget as the file runner.
    # This check never interprets request strings as model syntax.
    strict_json(json.dumps(request, allow_nan=False, ensure_ascii=True).encode('ascii'))
    schema_bytes = SCHEMA.read_bytes()
    schema = strict_json(schema_bytes)
    Draft202012Validator.check_schema(schema)
    Draft202012Validator(schema).validate(request)
    require(type(request['schema_version']) is int, 'Version must be integer')
    require(packet.get('kind') == 'spice-model-evidence-packet' and packet.get('schema_version') == 1, 'Source-bound evidence packet required')
    require(packet['summary']['association'] != 'rejected', 'Rejected evidence association')
    source_hash = digest(model_bytes)
    model = request['model']
    require(source_hash == model['source_sha256'] == packet['inventory']['source']['sha256'], 'Model source hash mismatch')
    require(model['subcircuit'] == packet['selected_subcircuit'], 'Exact selected subcircuit required')
    expected_codes = {issue['code'] for issue in packet['issues']}
    require(set(model['acknowledged_issue_codes']) == expected_codes, 'Issue acknowledgements must exactly match packet issues')
    normalized = audit_model(model_bytes, packet['inventory']['source']['encoding'], packet['inventory'])
    selected = [s for s in packet['inventory']['subcircuits'] if s['name'] == model['subcircuit']]
    require(len(selected) == 1, 'Exact unique selected subcircuit required')
    ports = selected[0]['ports']
    bindings = model['ports']
    require([p['model_port'] for p in bindings] == [p['name'] for p in ports], 'Model ports must exactly follow declaration order')
    nodes = request['nodes']
    require('0' in nodes and len(set(n.casefold() for n in nodes)) == len(nodes), 'Explicit ground and case-distinct node identities required')
    mapping = {node: ('0' if node == '0' else 'n' + str(i)) for i, node in enumerate(nodes)}
    require(all(p['node'] in mapping for p in bindings), 'Model port uses undeclared node')
    used = {p['node'] for p in bindings}
    require(len(set(c['id'].casefold() for c in request['components'])) == len(request['components']), 'Duplicate component identity')
    roots = {node: node for node in nodes}
    def root(node):
        while roots[node] != node:
            node = roots[node]
        return node
    lines = ['Bounded source-bound subcircuit numerical experiment v1', '.options numdgt=15']
    component_map = []
    for i, item in enumerate(request['components'], 1):
        a, b = item['nodes']
        require(a in mapping and b in mapping and a != b, 'Unknown or identical component terminals')
        used.update((a, b))
        kind = item['type']
        if kind.startswith('V'):
            left, right = root(a), root(b)
            require(left != right, 'Ideal voltage-source loop unsupported')
            roots[left] = right
        solver_id = ('V' if kind.startswith('V') else kind) + str(i)
        prefix = f'{solver_id} {mapping[a]} {mapping[b]} '
        if kind in ('R', 'C'):
            line = prefix + number(item['value_si'], positive=True)
        elif kind == 'VDC':
            line = prefix + 'DC ' + number(item['dc_v'])
        else:
            pulse = item['pulse']
            values = [number(pulse[k], positive=k in ('rise_s', 'fall_s', 'width_s', 'period_s'), nonnegative=k == 'delay_s')
                      for k in ('low_v', 'high_v', 'delay_s', 'rise_s', 'fall_s', 'width_s', 'period_s')]
            require(sum(Decimal(pulse[k]) for k in ('rise_s', 'fall_s', 'width_s')) <= Decimal(pulse['period_s']), 'Pulse duration exceeds period')
            line = prefix + 'DC ' + values[0] + ' PULSE(' + ' '.join(values) + ')'
        lines.append(line)
        component_map.append(dict(component_id=item['id'], solver_id=solver_id, type=kind, nodes=item['nodes']))
    require(used == set(nodes), 'Declared but unused node')
    lines.append('XMODEL ' + ' '.join(mapping[p['node']] for p in bindings) + ' ' + model['subcircuit'])
    lines.extend(normalized.decode('ascii').splitlines())
    lines.append('.save ' + ' '.join('v(' + mapping[n] + ')' for n in nodes if n != '0'))
    analysis = request['analysis']
    if analysis['type'] == 'op':
        lines.append('.op')
    else:
        step, stop = number(analysis['step_s'], positive=True), number(analysis['stop_s'], positive=True)
        require(Decimal(stop) >= Decimal(step) and Decimal(stop) / Decimal(step) <= MAX_POINTS // 4, 'Transient step/stop budget violated')
        lines.append(f'.tran {step} {stop} 0 {step}')
    lines.append('.end')
    netlist = ('\n'.join(lines) + '\n').encode('ascii')
    require(len(netlist) <= MAX_NETLIST, 'Generated netlist byte budget exceeded')
    return netlist, dict(nodes=mapping, components=component_map, model=dict(
        source_sha256=source_hash, subcircuit=model['subcircuit'], ports=deepcopy(bindings),
        packet_record_id=model['packet_record_id'], compatibility=model['compatibility'],
        packet_summary=deepcopy(packet['summary']), issues=deepcopy(packet['issues']),
        acknowledgement='caller-observed-not-engineering-approval',
        normalization='logical-lines-ascii-comments-removed')), digest(schema_bytes)
