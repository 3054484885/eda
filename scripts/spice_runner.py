"""Bounded ideal R/C/V ngspice orchestration; never an electrical acceptance claim."""
from __future__ import annotations

import argparse
from decimal import Decimal
import hashlib
from importlib.metadata import version
import inspect
import json
import math
import os
from pathlib import Path
import re
import subprocess
import sys
import threading
import time

from jsonschema import Draft202012Validator, ValidationError

ROOT = Path(__file__).resolve().parents[1]
SCHEMA = ROOT / 'knowledge/schemas/spice-simulation-v1.schema.json'
MAX_INPUT = 1024 * 1024
MAX_OUTPUT = 1024 * 1024
MAX_FILE = 16 * 1024 * 1024
MAX_POINTS = 100000
MAX_SAMPLES = 250000
MAX_RUN_BYTES = 32 * 1024 * 1024


def digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def strict_json(data: bytes):
    if len(data) > MAX_INPUT:
        raise ValueError('JSON exceeds 1 MiB')
    def pairs(items):
        result = {}
        for key, value in items:
            if key in result:
                raise ValueError('Duplicate JSON key')
            result[key] = value
        return result
    def bad_constant(value):
        raise ValueError('Nonfinite JSON constant: ' + value)
    def numeric(value):
        parsed = float(value) if any(ch in value for ch in '.eE') else int(value)
        if not math.isfinite(parsed) or isinstance(parsed, int) and abs(parsed) > 9007199254740991:
            raise ValueError('Nonfinite or unsafe JSON number')
        return parsed
    return json.loads(data.decode('utf-8'), object_pairs_hook=pairs, parse_constant=bad_constant,
                      parse_float=numeric, parse_int=numeric)


def d_path(path, *, exists=True) -> Path:
    path = Path(path)
    if not re.match(r'^D:[\\/]', str(path), re.I) or ':' in str(path)[2:]:
        raise ValueError('Absolute D: project path required')
    actual = path.resolve(strict=exists)
    if actual.drive.lower() != 'd:':
        raise ValueError('Resolved project path must remain on D:')
    return actual


def identity(path: Path, maximum=MAX_FILE):
    if path.is_symlink() or not path.is_file():
        raise ValueError('Regular file required: ' + str(path))
    size = path.stat().st_size
    if size > maximum:
        raise ValueError('File budget exceeded: ' + str(path))
    data = path.read_bytes()
    if len(data) != size:
        raise ValueError('File changed while reading')
    return {'path': str(path), 'bytes': size, 'sha256': digest(data)}


def inventory(directory: Path, *, only_d=True):
    result = []
    total = 0
    entries = 0
    for current, directories, files in os.walk(directory, followlinks=False):
        for name in sorted(directories + files):
            entries += 1
            if entries > 128:
                raise ValueError('Solver inventory entry budget exceeded')
            item = Path(current) / name
            if item.is_symlink() or (hasattr(item, 'is_junction') and item.is_junction()):
                raise ValueError('Solver symlink/junction forbidden')
            resolved = d_path(item) if only_d else item.resolve(strict=True)
            if not resolved.is_relative_to(directory):
                raise ValueError('Solver inventory path escaped')
            if item.is_file():
                item_id = identity(item, 64 * 1024 * 1024)
                total += item_id['bytes']
                if total > 64 * 1024 * 1024:
                    raise ValueError('Solver inventory byte budget exceeded')
                result.append(item_id)
            elif not item.is_dir():
                raise ValueError('Nonregular solver entry')
    return sorted(result, key=lambda item: item['path'])


def implementation_identity():
    return {'backend': identity(Path(__file__).resolve()), 'schema': identity(SCHEMA),
            'jsonschema': {'version': version('jsonschema'),
                           'validator_module': identity(Path(inspect.getfile(Draft202012Validator)).resolve())}}


def number(value, *, positive=False, nonnegative=False) -> str:
    if value is None:
        raise ValueError('Unknown SI value prevents simulation')
    parsed = Decimal(value)
    if not parsed.is_finite() or abs(parsed) > Decimal('1e18') or (parsed and abs(parsed) < Decimal('1e-18')):
        raise ValueError('SI number outside supported finite magnitude')
    if positive and parsed <= 0 or nonnegative and parsed < 0:
        raise ValueError('SI sign constraint violated')
    return str(parsed)


def generate_netlist(request):
    schema_bytes = SCHEMA.read_bytes()
    schema = strict_json(schema_bytes)
    Draft202012Validator.check_schema(schema)
    Draft202012Validator(schema).validate(request)
    nodes = request['nodes']
    if '0' not in nodes or len({node.casefold() for node in nodes}) != len(nodes):
        raise ValueError('Explicit ground 0 and case-distinct node identities required')
    mapping = {node: ('0' if node == '0' else 'n' + str(index)) for index, node in enumerate(nodes)}
    components = request['components']
    if len({item['id'].casefold() for item in components}) != len(components):
        raise ValueError('Duplicate component identity')
    used = set()
    lines = ['Bounded ideal R C V circuit v1', '.options numdgt=15']
    component_map = []
    dc_links = {node: set() for node in nodes}
    voltage_roots = {node: node for node in nodes}
    def root(node):
        while voltage_roots[node] != node:
            node = voltage_roots[node]
        return node
    for index, item in enumerate(components):
        a, b = item['nodes']
        if a not in mapping or b not in mapping or a == b:
            raise ValueError('Unknown or identical component terminals')
        used.update((a, b))
        kind = item['type']
        if kind != 'C':
            dc_links[a].add(b)
            dc_links[b].add(a)
        if kind.startswith('V'):
            left, right = root(a), root(b)
            if left == right:
                raise ValueError('Ideal voltage-source loop unsupported')
            voltage_roots[left] = right
        name = ('V' if kind.startswith('V') else kind) + str(index + 1)
        prefix = f'{name} {mapping[a]} {mapping[b]} '
        if kind in ('R', 'C'):
            line = prefix + number(item['value_si'], positive=True)
        elif kind == 'VDC':
            line = prefix + 'DC ' + number(item['dc_v'])
        else:
            pulse = item['pulse']
            values = [number(pulse[key], positive=key in ('rise_s', 'fall_s', 'width_s', 'period_s'),
                             nonnegative=key == 'delay_s') for key in
                      ('low_v', 'high_v', 'delay_s', 'rise_s', 'fall_s', 'width_s', 'period_s')]
            if sum(Decimal(pulse[key]) for key in ('rise_s', 'fall_s', 'width_s')) > Decimal(pulse['period_s']):
                raise ValueError('Pulse rise + width + fall exceeds period')
            line = prefix + 'DC ' + values[0] + ' PULSE(' + ' '.join(values) + ')'
        lines.append(line)
        component_map.append({'component_id': item['id'], 'solver_id': name, 'type': kind, 'nodes': item['nodes']})
    if used != set(nodes):
        raise ValueError('Declared but unused node')
    reached, pending = set(), ['0']
    while pending:
        node = pending.pop()
        if node not in reached:
            reached.add(node)
            pending.extend(dc_links[node] - reached)
    if reached != set(nodes):
        raise ValueError('Each node requires a DC R/V path to explicit ground')
    lines.append('.save ' + ' '.join('v(' + mapping[node] + ')' for node in nodes if node != '0'))
    analysis = request['analysis']
    if analysis['type'] == 'op':
        lines.append('.op')
    else:
        step = number(analysis['step_s'], positive=True)
        stop = number(analysis['stop_s'], positive=True)
        if Decimal(stop) < Decimal(step) or Decimal(stop) / Decimal(step) > MAX_POINTS // 4:
            raise ValueError('Transient step/stop budget violated')
        lines.append(f'.tran {step} {stop} 0 {step}')
    lines.append('.end')
    netlist = ('\n'.join(lines) + '\n').encode('ascii')
    if len(netlist) > 65536:
        raise ValueError('Generated netlist budget exceeded')
    return netlist, {'nodes': mapping, 'components': component_map}, digest(schema_bytes)


def parse_raw(data: bytes, request, mapping):
    """One real ASCII plot, contiguous indexes, exact observed node set, finite SI values."""
    if len(data) > MAX_FILE:
        raise ValueError('Rawfile byte budget exceeded')
    text = data.decode('ascii')
    if text.count('\n') > MAX_SAMPLES + 512:
        raise ValueError('Raw line budget exceeded')
    lines = text.splitlines()
    try:
        variables_at = lines.index('Variables:')
        values_at = lines.index('Values:')
    except ValueError as exc:
        raise ValueError('Missing ASCII raw sections') from exc
    headers = {}
    for line in lines[:variables_at]:
        if ':' not in line:
            raise ValueError('Malformed raw header')
        key, value = line.split(':', 1)
        if key in headers:
            raise ValueError('Duplicate raw header')
        headers[key] = value.strip()
    expected_plot = 'Operating Point' if request['analysis']['type'] == 'op' else 'Transient Analysis'
    if headers.get('Flags') != 'real' or headers.get('Plotname') != expected_plot:
        raise ValueError('Unsupported raw flags or analysis identity')
    def integer(key):
        value = headers.get(key, '')
        if not re.fullmatch(r'[0-9]{1,9}', value):
            raise ValueError('Malformed raw integer')
        return int(value)
    count, points = integer('No. Variables'), integer('No. Points')
    if not 1 <= points <= MAX_POINTS or not 1 <= count <= 128:
        raise ValueError('Raw variable/point budget violated')
    if points * count > MAX_SAMPLES:
        raise ValueError('Raw scalar sample budget exceeded')
    if request['analysis']['type'] == 'op' and points != 1:
        raise ValueError('Operating point requires exactly one row')
    expected = {'v(' + value + ')': node for node, value in mapping['nodes'].items() if node != '0'}
    types = {name: 'voltage' for name in expected}
    if request['analysis']['type'] == 'tran':
        types['time'] = 'time'
    variables = []
    for index, line in enumerate(lines[variables_at + 1:values_at]):
        fields = line.split()
        if len(fields) != 3 or fields[0] != str(index) or types.get(fields[1]) != fields[2]:
            raise ValueError('Raw variable identity/type/index mismatch')
        variables.append(fields[1])
    if count != len(variables) or set(variables) != set(types) or len(set(variables)) != count:
        raise ValueError('Raw variable coverage mismatch')
    rows = [line.split() for line in lines[values_at + 1:] if line.strip()]
    if len(rows) != count * points:
        raise ValueError('Raw row count mismatch/truncation/multiple plots')
    vectors = {name: [] for name in variables}
    numeric = re.compile(r'^[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?$')
    for point in range(points):
        for column, name in enumerate(variables):
            fields = rows[point * count + column]
            if len(fields) != (2 if column == 0 else 1) or column == 0 and fields[0] != str(point):
                raise ValueError('Raw sample index/arity mismatch')
            literal = fields[-1]
            if len(literal) > 128 or not numeric.fullmatch(literal):
                raise ValueError('Malformed raw number')
            value = float(literal)
            if not math.isfinite(value):
                raise ValueError('Nonfinite raw result')
            vectors[name].append(value)
    times = vectors.get('time')
    if times is not None:
        stop = float(Decimal(request['analysis']['stop_s']))
        if times[0] != 0 or any(b <= a for a, b in zip(times, times[1:])) or not math.isclose(times[-1], stop, rel_tol=1e-9, abs_tol=0):
            raise ValueError('Transient time coverage/order mismatch')
    return {'analysis': request['analysis']['type'], 'points': points, 'time_s': times,
            'node_voltages_v': {node: vectors[name] for name, node in expected.items()},
            'ground': {'node_id': '0', 'potential_v': 0, 'basis': 'explicit-reference-not-sampled'},
            'raw_headers': headers, 'solver_variables': variables}


def run_process(command, cwd: Path, environment: dict, timeout_ms: int):
    """No shell. Output and generated-file budgets are enforced while child runs."""
    started = time.monotonic()
    output = [bytearray(), bytearray()]
    lock = threading.Lock()
    exceeded = threading.Event()
    process = subprocess.Popen(command, cwd=cwd, env=environment, stdin=subprocess.DEVNULL,
                               stdout=subprocess.PIPE, stderr=subprocess.PIPE, shell=False)
    def reader(pipe, slot):
        while chunk := pipe.read(4096):
            with lock:
                available = MAX_OUTPUT - sum(map(len, output))
                output[slot].extend(chunk[:max(0, available)])
                if len(chunk) > available:
                    exceeded.set()
        pipe.close()
    threads = [threading.Thread(target=reader, args=(process.stdout, 0), daemon=True),
               threading.Thread(target=reader, args=(process.stderr, 1), daemon=True)]
    for thread in threads:
        thread.start()
    state, error = 'completed', None
    try:
        while True:
            entries = list(cwd.iterdir())
            files = [path for path in entries if path.is_file()]
            sizes = [path.stat().st_size for path in files]
            if len(entries) > 16 or sum(sizes) > MAX_RUN_BYTES or any(size > MAX_FILE for size in sizes):
                state, error = 'output-limit', 'Run directory file budget exceeded'
            elif exceeded.is_set():
                state, error = 'output-limit', 'Captured stream budget exceeded'
            elif (time.monotonic() - started) * 1000 > timeout_ms:
                state, error = 'timeout', 'Solver deadline exceeded'
            elif process.poll() is not None:
                break
            if state != 'completed':
                break
            time.sleep(0.01)
    except OSError as problem:
        state, error = 'incomplete', 'Run monitoring failed: ' + str(problem)
    finally:
        if process.poll() is None:
            process.kill()
        process.wait(timeout=5)
    for thread in threads:
        thread.join(timeout=5)
    if any(thread.is_alive() for thread in threads):
        state, error = 'incomplete', 'Stream reader did not finish'
    elif exceeded.is_set():
        state, error = 'output-limit', 'Captured stream budget exceeded'
    return {'transport': state, 'exit_code': process.returncode, 'error': error,
            'duration_ms': round((time.monotonic() - started) * 1000),
            'stdout_bytes': bytes(output[0]), 'stderr_bytes': bytes(output[1])}


def simulate(request_path, solver_path, run_directory, *, timeout_ms=15000, only_d=True, runner=run_process):
    return _simulate(request_path, solver_path, run_directory, timeout_ms=timeout_ms, only_d=only_d,
                     runner=runner, compiler=generate_netlist, observer=implementation_identity)


def _simulate(request_path, solver_path, run_directory, *, timeout_ms, only_d, runner,
              compiler, observer, startup=b'* Controlled empty startup; no external scripts or models.\n',
              report_kind='spice-simulation-report', scope_limits=None):
    """Shared trusted-Python orchestration; public CLIs provide validated compilers.

    This is not a raw-netlist CLI or a security boundary against Python callers.
    """
    if type(timeout_ms) is not int or not 100 <= timeout_ms <= 30000:
        raise ValueError('timeout-ms outside [100,30000]')
    resolve = d_path if only_d else lambda p, **kw: Path(p).resolve(strict=kw.get('exists', True))
    source, solver = resolve(request_path), resolve(solver_path)
    directory = resolve(run_directory, exists=False)
    if directory.exists() or not directory.parent.is_dir():
        raise ValueError('Run directory must be new with an existing parent')
    if directory.is_relative_to(solver.parent):
        raise ValueError('Run directory must be outside solver dependency tree')
    if only_d:
        resolve(Path.cwd())
        for key in ('TEMP', 'TMP'):
            resolve(os.environ.get(key, ''))
    source_id = identity(source, MAX_INPUT)
    source_bytes = source.read_bytes()
    request = strict_json(source_bytes)
    netlist, mapping, schema_sha = compiler(request)
    before = {'input': source_id, 'solver_directory': inventory(solver.parent, only_d=only_d), 'implementation': observer(),
              'python': identity(Path(sys.executable).resolve(), 256 * 1024 * 1024)}
    if before['implementation']['schema']['sha256'] != schema_sha:
        raise ValueError('Schema changed during request generation')
    if source_id['sha256'] != digest(source_bytes):
        raise ValueError('Request changed before generation')
    directory.mkdir()
    scripts_dir = directory / 'empty-scripts'
    scripts_dir.mkdir()
    init_path = scripts_dir / 'spinit'
    init_path.write_bytes(startup)
    init_id = identity(init_path)
    (directory / 'request.json').write_bytes(source_bytes)
    (directory / 'circuit.cir').write_bytes(netlist)
    fixed_env = {'SPICE_ASCIIRAWFILE': '1', 'SPICE_SCRIPTS': str(scripts_dir), 'SPICE_LIB_DIR': str(scripts_dir),
                 'NGSPICE_INPUT_DIR': str(directory), 'TEMP': str(directory), 'TMP': str(directory), 'TMPDIR': str(directory)}
    environment = {key: os.environ[key] for key in ('SystemRoot', 'WINDIR', 'PROCESSOR_ARCHITECTURE', 'NUMBER_OF_PROCESSORS') if key in os.environ}
    environment.update(fixed_env)
    args = [str(solver), '-n', '-b', '-r', 'waveform.raw', '-o', 'solver.log', 'circuit.cir']
    diagnostics = []
    try:
        raw = runner(args, directory, environment, timeout_ms)
    except (OSError, subprocess.SubprocessError) as error:
        raw = {'transport': 'spawn-error', 'exit_code': None, 'error': str(error), 'duration_ms': 0,
               'stdout_bytes': b'', 'stderr_bytes': b''}
    stdout, stderr = raw.pop('stdout_bytes'), raw.pop('stderr_bytes')
    for name, data in [('stdout.bin', stdout), ('stderr.bin', stderr)]:
        (directory / name).write_bytes(data)
    result = None
    files = {}
    try:
        if raw['transport'] != 'completed' or raw['exit_code'] != 0 or stderr:
            raise ValueError('Solver transport/exit/stderr incomplete')
        for name in ('request.json', 'circuit.cir', 'waveform.raw', 'solver.log'):
            files[name] = identity(directory / name)
        if files['request.json']['sha256'] != source_id['sha256'] or files['circuit.cir']['sha256'] != digest(netlist):
            raise ValueError('Generated input files changed')
        if identity(init_path) != init_id or list(scripts_dir.iterdir()) != [init_path]:
            raise ValueError('Controlled startup directory changed')
        expected_entries = {'request.json', 'circuit.cir', 'waveform.raw', 'solver.log', 'stdout.bin', 'stderr.bin', 'empty-scripts'}
        if {path.name for path in directory.iterdir()} != expected_entries:
            raise ValueError('Unexpected run directory entries')
        result = parse_raw((directory / 'waveform.raw').read_bytes(), request, mapping)
        log = (directory / 'solver.log').read_text(encoding='utf-8', errors='replace')
        if re.search(r'(?im)\b(?:warning|error|fatal|singular matrix|timestep too small|no convergence|analysis interrupted)\b', log):
            raise ValueError('Solver log contains diagnostic requiring review')
    except (ValueError, OSError, UnicodeError) as error:
        diagnostics.append(str(error))
    after = None
    try:
        after = {'input': identity(source, MAX_INPUT), 'solver_directory': inventory(solver.parent, only_d=only_d), 'implementation': observer(),
                 'python': identity(Path(sys.executable).resolve(), 256 * 1024 * 1024)}
        if before != after:
            raise ValueError('Input/solver/Python identity changed during execution')
    except (ValueError, OSError) as error:
        diagnostics.append('Postcheck: ' + str(error))
    # Preserve raw/log identities even on transport failures when bounded files exist.
    for name in ('request.json', 'circuit.cir', 'waveform.raw', 'solver.log', 'stdout.bin', 'stderr.bin', 'empty-scripts/spinit'):
        try:
            files[name] = identity(directory / name)
        except (ValueError, OSError) as error:
            if name not in files:
                files[name] = {'state': 'unavailable', 'reason': str(error)}
    report = {'schema_version': 1, 'kind': report_kind, 'request': request,
              'request_schema_sha256': schema_sha, 'mapping': mapping, 'before': before, 'after': after,
              'generated_netlist': netlist.decode('ascii'), 'generated_netlist_sha256': digest(netlist),
              'configuration': {'arguments': args, 'environment': fixed_env, 'inherited_environment_keys': sorted(set(environment) - set(fixed_env)),
                                'cwd': str(directory), 'timeout_ms': timeout_ms, 'shell': False, 'retries': 0,
                                'python_version': sys.version, 'max_captured_bytes': MAX_OUTPUT, 'max_file_bytes': MAX_FILE,
                                'max_points': MAX_POINTS, 'max_scalar_samples': MAX_SAMPLES,
                                'max_run_bytes': MAX_RUN_BYTES, 'only_d_project_paths': only_d},
              'process': {**raw, 'stdout': stdout.decode('utf-8', 'replace'), 'stderr': stderr.decode('utf-8', 'replace'),
                          'stdout_sha256': digest(stdout), 'stderr_sha256': digest(stderr)},
              'files': files, 'numerical_result': result, 'diagnostics': diagnostics,
              'summary': {'state': 'completed' if not diagnostics else 'incomplete',
                          'numerical_solution': 'observed' if not diagnostics else 'unknown',
                          'electrical_acceptance': 'not-run', 'host_verification': 'not-run', 'record': 'unverified'},
              'limits': (scope_limits if scope_limits is not None else ['Explicit ideal R/C/independent DC or pulse voltage sources only; not chip/PCB/parasitic/thermal/EMI simulation.',
                         'Numerical solver output is not electrical acceptance, model validity, datasheet matching or engineering review.',
                         'Caller trusts solver/Python and OS libraries; path checks and budgets are not an OS/process sandbox.',
                         'jsonschema version and validator module are observed; this report is not a complete transitive dependency lock.',
                         'Before/after hashes cannot exclude transient changes or authenticate the publisher.'])}
    encoded = (json.dumps(report, ensure_ascii=False, allow_nan=False, indent=2) + '\n').encode('utf-8')
    total_bytes = sum(item.get('bytes', 0) for item in files.values())
    if len(encoded) > MAX_FILE or total_bytes + len(encoded) > MAX_RUN_BYTES:
        diagnostics.append('Final report/run byte budget exceeded; waveform omitted from JSON, raw remains bounded evidence')
        report['numerical_result'] = None
        report['summary'].update(state='incomplete', numerical_solution='unknown')
        encoded = (json.dumps(report, ensure_ascii=False, allow_nan=False, indent=2) + '\n').encode('utf-8')
    (directory / 'report.json').write_bytes(encoded)
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument('--request', required=True)
    parser.add_argument('--solver', required=True)
    parser.add_argument('--run-dir', required=True)
    parser.add_argument('--timeout-ms', type=int, default=15000)
    options = parser.parse_args()
    try:
        report = simulate(options.request, options.solver, options.run_dir, timeout_ms=options.timeout_ms)
        print(json.dumps({'run_directory': str(Path(options.run_dir).resolve()), 'summary': report['summary']}, ensure_ascii=False))
        return 0 if report['summary']['state'] == 'completed' else 1
    except (ValueError, OSError, ArithmeticError, ValidationError) as error:
        print(json.dumps({'error': str(error)}, ensure_ascii=False), file=sys.stderr)
        return 1


if __name__ == '__main__':
    sys.exit(main())
