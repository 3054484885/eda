"""Fixed, read-only ZIP extraction bridge for the TypeScript import verifier.

Input and output use stdin/stdout JSON. No archive members are written to disk.
The bridge reuses the established bounded ZIP/CRC/path/strict JSON readers.
"""
from __future__ import annotations

import base64
import json
import sys

from elibz2_source import inspect_bytes as inspect_library
from epro2_source import inspect_bytes as inspect_project, strict_metadata_json

MAX_INPUT = 1500000


def extract_pair(value):
    if not isinstance(value, dict) or set(value) != {'source_base64', 'target_base64'}:
        raise ValueError('Explicit source and target archives required')
    result = {}
    for side, inspect in (('source', inspect_library), ('target', inspect_project)):
        encoded = value[side + '_base64']
        if not isinstance(encoded, str) or not 1 <= len(encoded) <= 700000:
            raise ValueError('Bounded archive base64 required')
        raw = base64.b64decode(encoded, validate=True)
        if not 1 <= len(raw) <= 512 * 1024 or base64.b64encode(raw).decode('ascii') != encoded:
            raise ValueError('Canonical bounded archive encoding required')
        inventory, source = inspect(raw)
        text = source.decode('utf-8', errors='strict')
        result[side] = {'inventory': inventory, 'source_text': text}
    return result


def main():
    raw = sys.stdin.buffer.read(MAX_INPUT + 1)
    if len(raw) > MAX_INPUT:
        raise ValueError('Archive pair input limit')
    value = strict_metadata_json(raw)
    result = extract_pair(value)
    sys.stdout.buffer.write(json.dumps(result, ensure_ascii=True, allow_nan=False).encode('ascii'))


if __name__ == '__main__':
    try:
        main()
    except (ValueError, OSError, RuntimeError) as exc:
        # Archive text is never a command or an output path.
        sys.stderr.write(type(exc).__name__ + ': archive pair extraction rejected\n')
        sys.exit(1)
