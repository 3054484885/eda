"""Non-executing bounded lexical inventory of explicit SPICE subcircuit libraries.

This module never runs a solver, interprets expressions, follows includes, or
asserts electrical connectivity, simulator compatibility or model accuracy.
"""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path
import re
import sys

from jsonschema import Draft202012Validator

from spice_runner import d_path, strict_json

ROOT = Path(__file__).resolve().parents[1]
SCHEMA = ROOT / 'knowledge/schemas/spice-model-inventory-v1.schema.json'
MAX_BYTES = 2 * 1024 * 1024
MAX_LINES = 50000
MAX_LINE = 65536
MAX_SUBCIRCUITS = 1024
MAX_PORTS = 256
MAX_TOTAL_PORTS = 8192
MAX_REPORT = 32 * 1024 * 1024
IDENTIFIER = re.compile(r'^[A-Za-z0-9_.$:!%/\[\]-]{1,128}$')
PARAMS = re.compile(r'\bPARAMS\s*:', re.I)
TOKEN = re.compile(r'[A-Za-z0-9_.$:!%/\[\]-]+')
FORBIDDEN = re.compile(r'(?:^|\s)\.(?:inc|include|lib|control|endc|exec|shell|protect|unprotect|hdl|verilog|end)\b', re.I)
KNOWN_DIRECTIVES = {'.model', '.param', '.func'}
KNOWN_PRIMITIVES = set('RCLDQMEFGHVISWKB')


def digest(data: bytes):
    return hashlib.sha256(data).hexdigest()


def require(condition, message):
    if not condition:
        raise ValueError(message)


def span(line):
    return {key: line[key] for key in ('line_start', 'line_end', 'source_sha256')}


def build_inventory(data: bytes, encoding: str):
    """Build deterministic observations from exact bytes and explicit encoding.

    Structural ambiguity, encoding and resource violations raise ValueError.
    Preserved unsupported or forbidden statements produce diagnostic states.
    No state authorizes execution. Names and ports retain original spelling.
    """
    require(type(data) is bytes and 0 < len(data) <= MAX_BYTES, 'Source must be 1 byte..2 MiB of bytes')
    require(encoding in ('utf-8', 'cp1252'), 'Explicit utf-8 or cp1252 encoding required')
    try:
        text = data.decode(encoding, errors='strict')
    except UnicodeDecodeError as error:
        raise ValueError('Source decoding failed without replacement') from error
    require(not any(ord(ch) < 32 and ch not in '\t\r\n' for ch in text), 'Nontext/control bytes forbidden')
    require('\x7f' not in text, 'Nontext/control bytes forbidden')
    # Only CR/LF are line separators. str.splitlines would hide other controls.
    require('\r' not in text.replace('\r\n', ''), 'Bare CR line endings unsupported')
    physical_bytes = data.splitlines(keepends=True)
    physical_text = text.splitlines(keepends=True)
    require(1 <= len(physical_bytes) == len(physical_text) <= MAX_LINES, 'Physical line budget exceeded')
    require(all(len(item.rstrip('\r\n')) <= MAX_LINE for item in physical_text), 'Physical line too long')
    logical = []
    diagnostics = []

    def diagnostic(code, severity, message, line):
        require(len(diagnostics) < 100000, 'Diagnostic budget exceeded')
        diagnostics.append(dict(code=code, severity=severity, message=message,
                                line_start=line['line_start'], line_end=line['line_end']))

    for number, raw in enumerate(physical_text, 1):
        stripped = raw.rstrip('\r\n').strip()
        if not stripped or stripped.startswith('*'):
            if re.search(r'\$CDNENC(?:START|FINISH)|BEGIN\s+ENCRYPTED', stripped, re.I):
                diagnostic('encrypted-source', 'error', 'Encrypted source marker; contents not inventoried as a model',
                           dict(line_start=number, line_end=number))
            continue
        if stripped.startswith('+'):
            require(bool(logical), 'Orphan continuation line')
            item = logical[-1]
            require(len(item['physical_line_numbers']) < 1024, 'Continuation segment budget exceeded')
            item['text'] += ' ' + stripped[1:].strip()
            require(len(item['text']) <= MAX_LINE, 'Logical line too long')
            item['line_end'] = number
            item['physical_line_numbers'].append(number)
        else:
            logical.append(dict(line_start=number, line_end=number,
                                physical_line_numbers=[number], text=stripped, source_sha256=''))
    for item in logical:
        item['source_sha256'] = digest(b''.join(physical_bytes[item['line_start'] - 1:item['line_end']]))
    subcircuits, by_name, current, total_ports = [], {}, None, 0
    element_ids = set()

    def identities(values, description):
        require(all(IDENTIFIER.fullmatch(value) for value in values), 'Unsupported ' + description + ' identity')
        folded = [value.casefold() for value in values]
        require(len(set(folded)) == len(folded), 'Duplicate casefold ' + description + ' identity')

    def parse_call(line):
        raw = line['text'].split(';', 1)[0]
        pieces = PARAMS.split(raw, maxsplit=1)
        tokens = pieces[0].split()
        require(len(tokens[0]) <= 128, 'Instance ID too long')
        unsupported = len(tokens) < 3 or any('=' in value for value in tokens)
        if unsupported:
            diagnostic('unsupported-call-syntax', 'review', 'Cannot determine call nodes and target without guessing', line)
            return dict(instance=tokens[0], nodes=[], subcircuit=None, parameters_text='',
                        span=span(line), resolution='unsupported')
        nodes, target = tokens[1:-1], tokens[-1]
        if len(nodes) > MAX_PORTS or not all(IDENTIFIER.fullmatch(v) for v in nodes + [target, tokens[0]]):
            diagnostic('unsupported-call-syntax', 'review', 'Unsupported call identities or arity', line)
            return dict(instance=tokens[0], nodes=[], subcircuit=None, parameters_text='',
                        span=span(line), resolution='unsupported')
        return dict(instance=tokens[0], nodes=nodes, subcircuit=target,
                    parameters_text=pieces[1].strip() if len(pieces) == 2 else '', span=span(line), resolution='unknown')

    for index, line in enumerate(logical):
        raw = line['text']
        tokens = raw.split()
        first = tokens[0]
        directive = first.casefold()
        if any(ord(ch) > 127 for ch in raw):
            diagnostic('nonascii-statement', 'error', 'Non-ASCII model statement requires another parser', line)
        if FORBIDDEN.search(raw):
            diagnostic('forbidden-statement', 'error', 'External/control/encryption/end statement is not supported', line)
        if '$CDNENC' in raw.upper():
            diagnostic('encrypted-source', 'error', 'Encrypted source marker', line)
        if ';' in raw:
            diagnostic('inline-comment-dialect', 'review', 'Semicolon tail excluded from lexical port reference scan', line)
        if directive == '.subckt':
            require(current is None, 'Nested subcircuit declaration')
            pieces = PARAMS.split(raw, maxsplit=1)
            head = pieces[0].split()
            require(len(head) >= 3 and not any('=' in value for value in head[1:]), 'Subcircuit needs explicit name and ports before PARAMS:')
            name, ports = head[1], head[2:]
            identities([name], 'subcircuit')
            identities(ports, 'port')
            require(1 <= len(ports) <= MAX_PORTS, 'Subcircuit port budget exceeded')
            require(name.casefold() not in by_name, 'Duplicate casefold subcircuit identity')
            require(len(subcircuits) < MAX_SUBCIRCUITS, 'Subcircuit budget exceeded')
            total_ports += len(ports)
            require(total_ports <= MAX_TOTAL_PORTS, 'Total port budget exceeded')
            current = dict(name=name, ports=[dict(ordinal=i, name=p, lexical_body_reference=False) for i, p in enumerate(ports, 1)],
                           parameters_text=pieces[1].strip() if len(pieces) == 2 else '',
                           declaration=span(line), end=None, calls=[], body_line_indexes=[])
            subcircuits.append(current)
            by_name[name.casefold()] = current
            element_ids = set()
        elif directive == '.ends':
            require(current is not None, 'Orphan .ENDS statement')
            require(len(tokens) in (1, 2), 'Unexpected .ENDS trailing tokens')
            require(len(tokens) == 1 or tokens[1].casefold() == current['name'].casefold(), 'Subcircuit .ENDS identity mismatch')
            current['end'] = span(line)
            current = None
        else:
            if current is not None:
                current['body_line_indexes'].append(index)
            if directive.startswith('.'):
                if directive not in KNOWN_DIRECTIVES and not FORBIDDEN.search(raw):
                    diagnostic('unsupported-directive', 'review', 'Directive preserved but not understood: ' + first[:128], line)
            elif current is None:
                diagnostic('statement-outside-subcircuit', 'review', 'Non-directive statement outside subcircuit preserved', line)
            else:
                require(IDENTIFIER.fullmatch(first) is not None, 'Unsupported device instance identity')
                require(first.casefold() not in element_ids, 'Duplicate casefold device instance identity')
                element_ids.add(first.casefold())
                if first[0].upper() == 'X':
                    current['calls'].append(parse_call(line))
                elif first[0].upper() not in KNOWN_PRIMITIVES:
                    diagnostic('unsupported-device-prefix', 'review', 'Device syntax preserved, prefix not supported: ' + first[:128], line)
    require(current is None, 'Unclosed subcircuit declaration')
    if not subcircuits:
        diagnostic('no-subcircuits', 'review', 'No explicit subcircuit declarations found', dict(line_start=1, line_end=len(physical_text)))

    for sub in subcircuits:
        body_tokens = set()
        for index in sub['body_line_indexes']:
            body_tokens.update(value.casefold() for value in TOKEN.findall(logical[index]['text'].split(';', 1)[0]))
        for port in sub['ports']:
            port['lexical_body_reference'] = port['name'].casefold() in body_tokens
            if not port['lexical_body_reference']:
                diagnostic('port-not-lexically-referenced', 'review',
                           'Declared port has no lexical body token reference; not an NC or no-model proof: ' + port['name'], sub['declaration'])
        for call in sub['calls']:
            if call['resolution'] == 'unsupported':
                continue
            target = by_name.get(call['subcircuit'].casefold())
            if target is None:
                diagnostic('unresolved-subcircuit-call', 'review', 'Call target not declared in this source: ' + call['subcircuit'], call['span'])
            elif len(call['nodes']) != len(target['ports']):
                call['resolution'] = 'arity-mismatch'
                diagnostic('subcircuit-call-arity', 'error', 'Call node count differs from target port count', call['span'])
            else:
                call['resolution'] = 'resolved'

    # Iterative traversal avoids recursion overflow on long but bounded chains.
    colors = {}
    for start in by_name:
        if colors.get(start):
            continue
        stack = [(start, False)]
        while stack:
            name, exiting = stack.pop()
            if exiting:
                colors[name] = 2
                continue
            if colors.get(name) == 2:
                continue
            if colors.get(name) == 1:
                diagnostic('recursive-subcircuit-call', 'error', 'Recursive subcircuit call graph; no execution attempted', by_name[name]['declaration'])
                continue
            colors[name] = 1
            stack.append((name, True))
            for call in reversed(by_name[name]['calls']):
                if call['resolution'] == 'resolved':
                    stack.append((call['subcircuit'].casefold(), False))

    schema_bytes = SCHEMA.read_bytes()
    result = dict(schema_version=1, kind='spice-model-inventory',
                  source=dict(sha256=digest(data), bytes=len(data), encoding=encoding, physical_lines=len(physical_text)),
                  producer=dict(name='spice_model_inventory', version='1.0.0', source_sha256=digest(Path(__file__).read_bytes()), schema_sha256=digest(schema_bytes)),
                  logical_lines=logical, subcircuits=subcircuits, diagnostics=diagnostics,
                  summary=dict(inventory='rejected' if any(d['severity'] == 'error' for d in diagnostics) else 'requires-review' if diagnostics else 'complete',
                               execution='not-run', compatibility='unknown', engineering='unverified'))
    Draft202012Validator(strict_json(schema_bytes)).validate(result)
    require(len(json.dumps(result, ensure_ascii=False, allow_nan=False).encode('utf-8')) <= MAX_REPORT, 'Report byte budget exceeded')
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source', type=Path, required=True)
    parser.add_argument('--encoding', choices=['utf-8', 'cp1252'], required=True)
    parser.add_argument('--output', type=Path, required=True)
    options = parser.parse_args()
    require(not options.source.is_symlink(), 'Source symlink unsupported')
    source = d_path(options.source)
    output = d_path(options.output, exists=False)
    require(source.is_file() and source.stat().st_size <= MAX_BYTES, 'Regular bounded source required')
    require(output.parent.is_dir() and not output.exists(), 'New output and existing parent required')
    with source.open('rb') as stream:
        data = stream.read(MAX_BYTES + 1)
    report = build_inventory(data, options.encoding)
    with source.open('rb') as stream:
        require(stream.read(MAX_BYTES + 1) == data, 'Source changed during inventory')
    encoded = json.dumps(report, ensure_ascii=False, allow_nan=False, indent=2).encode('utf-8') + b'\n'
    require(len(encoded) <= MAX_REPORT, 'Encoded report byte budget exceeded')
    with output.open('xb') as stream:
        stream.write(encoded)
    print(json.dumps({'output': str(output), 'source_sha256': report['source']['sha256'], 'summary': report['summary']}))
    return 1 if report['summary']['inventory'] == 'rejected' else 0


if __name__ == '__main__':
    try:
        sys.exit(main())
    except (ValueError, OSError) as problem:
        print(json.dumps({'error': str(problem)}), file=sys.stderr)
        sys.exit(1)
