"""Screen complete explicit ENET selections against deletion-retaining library v2."""
from __future__ import annotations

import argparse
from copy import deepcopy
import json
from pathlib import Path
import subprocess

from jsonschema.exceptions import ValidationError

import evidence_base as eb
import enet_module_store as em
import kb
import library_page_store_v2 as library
import module_library_screen as shared
from verify_jlceda_probe import require

SCHEMA = library.ROOT / 'knowledge/schemas/module-library-screen-plan-v2.schema.json'


def validate_plan(plan):
    try:
        eb.configuration_validator(SCHEMA).validate(plan)
    except ValidationError:
        raise ValueError('Module library screen v2 plan schema rejected') from None
    # Only the version changes; retain the existing bounds and bijection guards.
    legacy_shape = deepcopy(plan)
    legacy_shape['schema_version'] = 1
    shared.validate_plan(legacy_shape)
    require(type(plan['schema_version']) is int, 'Integer v2 screen version required')


def build(root, plan, *, require_active=True):
    root = em.d_path(root)
    require(type(require_active) is bool, 'Active/history policy must be boolean')
    validate_plan(plan)
    with eb.verification_scope(root):
        library.common.dependencies(root, [plan['candidate_record_id'], plan['library_record_id']], require_active)
        module = em.resolve_candidate(root, plan['candidate_record_id'], require_active=require_active)
        require(module['candidate']['schema_version'] == 2, 'Explicit observed ENET v2 module required')
        capture = library.resolve(root, plan['library_record_id'], require_active=require_active)
        result = shared._compare_replayed(plan, module, capture)
        result['schema_version'] = 2
        # Include whole-page deletions as well as the selected binding deletions.
        # Unselected deletions are context, not a claim that every module is broken.
        result['library_page_deletions'] = deepcopy(capture['packet']['observation']['deleted_records'])
        result['implementation'].update(screen=kb.file_digest(Path(__file__)),
            plan_schema=kb.file_digest(SCHEMA), comparison=kb.file_digest(Path(shared.__file__)),
            comparison_schema=kb.file_digest(shared.SCHEMA))
        result['limitations'].append('Explicit v2 library only; deletion evidence retained, no history replay or default inheritance.')
        require(len(eb.encode(result)) <= shared.MAX_OUTPUT, 'Screen v2 output byte budget exceeded')
        return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root', required=True, type=Path)
    parser.add_argument('--plan', required=True, type=Path)
    parser.add_argument('--output', required=True, type=Path)
    parser.add_argument('--historical', action='store_true')
    args = parser.parse_args()
    try:
        output = em.d_path(args.output)
        require(not output.exists(), 'Screen output already exists')
        require(not output.is_relative_to(em.d_path(args.root)), 'Screen output must be outside the authority store')
        plan = library.common.parse_json(em.limited_bytes(em.d_path(args.plan), shared.MAX_PLAN), shared.MAX_PLAN)
        result = build(args.root, plan, require_active=not args.historical)
        with output.open('xb') as stream:
            stream.write(eb.encode(result))
        print(json.dumps(dict(ok=True, summary=result['summary'], design_use=result['design_use'])))
    except (ValueError, OSError, KeyError, TypeError, RecursionError, subprocess.SubprocessError) as exc:
        print(json.dumps(dict(ok=False, error=type(exc).__name__, message=str(exc)[:512])))
        raise SystemExit(1) from None


if __name__ == '__main__': main()
