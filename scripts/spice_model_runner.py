"""Run an explicit source-bound model experiment; engineering acceptance stays unknown."""
from __future__ import annotations

import argparse
import json
from pathlib import Path
import sys

from jsonschema import ValidationError

import evidence_base as eb
from enet_module_store import limited_bytes
import spice_model_evidence as me
import spice_model_inventory as mi
import spice_runner as sr

ROOT = Path(__file__).resolve().parents[1]
SCHEMA = ROOT/'knowledge/schemas/spice-model-circuit-v1.schema.json'
LIMITS = [
    'Explicit numerical experiment with one source-bound model; not exact MPN/silicon/package qualification.',
    'Circuit model-port nodes are caller-declared testbench connections, not verified physical pin/pad mappings.',
    'Acknowledged diagnostics remain unresolved; acknowledgement is not engineering approval or authenticated review.',
    'Numerical completion is not startup/load-step/rating/thermal/PCB/EMI/hardware acceptance.',
    'Finite grammar and polling budgets are not an OS sandbox or a complete transitive dependency lock.',
    'Before/after identity observations do not exclude transient mutations or authenticate publishers.',
]


def simulate_model(root, request_path, solver_path, run_directory, *, timeout_ms=15000,
                   only_d=True, runner=sr.run_process):
    # Import lazily: the compiler is an independent, contract-tested consumer.
    import spice_model_compile as compiler
    resolve = sr.d_path if only_d else lambda p, **kw: Path(p).resolve(strict=kw.get('exists', True))
    store, request_file = resolve(root), resolve(request_path)
    request = sr.strict_json(limited_bytes(request_file, sr.MAX_INPUT))
    # Schema validation precedes access by model identity; malformed inputs never start a solver.
    me.schema(SCHEMA.name).validate(request)
    packet_id = request['model']['packet_record_id']

    def read_binding():
        try:
            result = me.resolve_packet(store, packet_id)
            packet = result['packet']
            record, model_path = eb.load_record(store, packet['model_record_id'])
            raw = limited_bytes(model_path, me.MAX_MODEL)
            if sr.digest(raw) != record['sha256']:
                raise ValueError('Model source changed while reading')
            return result, raw
        except (ValidationError, KeyError) as error:
            raise ValueError('Model evidence reconstruction failed: '+str(error)) from error

    bound, model_bytes = read_binding()
    packet = bound['packet']
    frozen_binding = sr.digest(eb.encode(bound))
    frozen_request = eb.encode(request)

    def compile_request(current):
        if eb.encode(current) != frozen_request:
            raise ValueError('Request changed before compilation')
        return compiler.compile_circuit(current, packet, model_bytes)

    def observer():
        current, raw = read_binding()
        if sr.digest(eb.encode(current)) != frozen_binding or raw != model_bytes:
            raise ValueError('Source binding or its active dependencies changed')
        base = sr.implementation_identity()
        # The shared engine checks its top-level schema hash against compiler output.
        base['ideal_schema'] = base.pop('schema')
        base.update(schema=sr.identity(SCHEMA), model_runner=sr.identity(Path(__file__).resolve()),
                    model_compiler=sr.identity(Path(compiler.__file__).resolve()),
                    model_evidence=sr.identity(Path(me.__file__).resolve()),
                    model_inventory=sr.identity(Path(mi.__file__).resolve()),
                    model_inventory_schema=sr.identity(mi.SCHEMA),
                    model_plan_schema=sr.identity(ROOT/'knowledge/schemas/spice-model-evidence-plan-v1.schema.json'),
                    binding=dict(packet_record_id=packet_id, reconstructed_sha256=frozen_binding,
                                 source_sha256=sr.digest(model_bytes), active=True,
                                 summary=packet['summary']))
        return base

    startup = b'* Explicit model experiment startup\n'
    if request['model']['compatibility'] == 'psa':
        startup += b'set ngbehavior=psa\n'
    return sr._simulate(request_file, solver_path, run_directory, timeout_ms=timeout_ms, only_d=only_d,
                        runner=runner, compiler=compile_request, observer=observer, startup=startup,
                        report_kind='spice-model-simulation-report', scope_limits=LIMITS.copy())


def main():
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument('--root', required=True)
    parser.add_argument('--request', required=True)
    parser.add_argument('--solver', required=True)
    parser.add_argument('--run-dir', required=True)
    parser.add_argument('--timeout-ms', type=int, default=15000)
    args = parser.parse_args()
    try:
        report = simulate_model(args.root, args.request, args.solver, args.run_dir, timeout_ms=args.timeout_ms)
        print(json.dumps(dict(run_directory=str(Path(args.run_dir).resolve()), summary=report['summary']), ensure_ascii=True))
        return 0 if report['summary']['state'] == 'completed' else 1
    except (ValueError, OSError, ArithmeticError, ValidationError) as error:
        print(json.dumps({'error': str(error)}, ensure_ascii=True), file=sys.stderr)
        return 1


if __name__ == '__main__':
    sys.exit(main())
