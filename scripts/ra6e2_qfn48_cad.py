"""Read the symbol and three land patterns from the pinned Renesas X0162054 library."""

from hashlib import sha256
from io import BytesIO
from math import isfinite
from struct import unpack_from
from zipfile import ZipFile


CAD_SHA256 = "bd740b59fe399981456a798a2401bd94006483a8b23366a23468d29b85862a1d"
CAD_BYTES = 3626117
SYMBOL = "R7FA6E2BB3CNE#BA0"
FOOTPRINT = "QFN50P700X700X80-49_PWQN0048KC-A"
FOOTPRINT_STORAGE = "QFN50P700X700X80-49_PWQN0048KC-"
PIN_NUMBERS = {str(number) for number in range(1, 50)}


def _uint32(data, offset, context):
    if offset + 4 > len(data):
        raise ValueError(f"{context}: missing record length at {offset}")
    return unpack_from("<I", data, offset)[0]


def _slice(data, offset, size, context):
    end = offset + size
    if end > len(data):
        raise ValueError(f"{context}: truncated record at {offset}")
    return data[offset:end], end


def _short_string(data, offset, context):
    if offset >= len(data):
        raise ValueError(f"{context}: missing string at {offset}")
    return _slice(data, offset + 1, data[offset], context)


def _evidence(data, start, end):
    return {"offset": start, "bytes": end - start, "sha256": sha256(data[start:end]).hexdigest()}


def _add_number(rows, number, observation, context):
    if number not in PIN_NUMBERS or number in rows:
        raise ValueError(f"{context}: unexpected or duplicate number {number!r}")
    rows[number] = observation


def _symbol_pins(data):
    pins = {}
    offset = 0
    while offset < len(data):
        context = f"SchLib frame at {offset}"
        header = _uint32(data, offset, context)
        kind, size = header >> 24, header & 0xFFFFFF
        body, end = _slice(data, offset + 4, size, context)
        if kind == 1 and body.startswith(b"\x02\0\0\0"):
            # Description precedes the 13 fixed bytes ending in the pin color.
            _, start = _short_string(body, 12, context)
            name, next_string = _short_string(body, start + 13, context)
            designator, next_string = _short_string(body, next_string, context)
            for _ in range(3):  # The swap pin, swap part/sequence and default value.
                _, next_string = _short_string(body, next_string, context)
            if not name or next_string != len(body):
                raise ValueError(f"{context}: invalid pin strings")
            number = designator.decode("ascii")
            _add_number(pins, number, dict(name=name.decode("ascii"), **_evidence(data, offset, end)), context)
        elif kind != 0 or not body.startswith(b"|RECORD=") or not body.endswith(b"\0"):
            raise ValueError(f"{context}: invalid symbol record")
        offset = end
    if pins.keys() != PIN_NUMBERS:
        raise ValueError("SchLib: incomplete pin numbers")
    return pins


def _land_pattern(data, header, name):
    name_size = _uint32(data, 0, name)
    name_block, offset = _slice(data, 4, name_size, name)
    pattern, end = _short_string(name_block, 0, name)
    if pattern != name.encode("ascii") or end != len(name_block):
        raise ValueError(f"{name}: unexpected footprint name")

    pads = {}
    # These are the primitive types present in the pinned library. Pads have six
    # blocks, text has two, and the other observed primitive types have one.
    subrecords = {1: 1, 2: 6, 4: 1, 5: 2, 6: 1, 12: 1}
    primitive_count = 0
    while offset < len(data):
        context = f"{name} primitive at {offset}"
        start = offset
        kind = data[offset]
        offset += 1
        if kind not in subrecords:
            raise ValueError(f"{context}: unknown primitive type {kind}")
        blocks = []
        for _ in range(subrecords[kind]):
            size = _uint32(data, offset, context)
            block, offset = _slice(data, offset + 4, size, context)
            blocks.append(block)
        primitive_count += 1
        if kind != 2:
            continue
        pad_name, end = _short_string(blocks[0], 0, context)
        geometry = blocks[4]
        if end != len(blocks[0]) or len(geometry) < 110:
            raise ValueError(f"{context}: invalid pad name or geometry")
        # KiCad Pads6 documents signed PCB coordinates at 10,000 raw units/mil.
        x, y, width, height, _, _, _, _, hole = unpack_from("<9i", geometry, 13)
        layer, shape = geometry[0], geometry[49]
        rotation = unpack_from("<d", geometry, 52)[0]
        if layer != 1 or width <= 0 or height <= 0 or hole < 0 or not isfinite(rotation):
            raise ValueError(f"{context}: invalid top copper pad geometry")
        number = pad_name.decode("ascii")
        _add_number(pads, number, dict(x=x, y=y, width=width, height=height, hole=hole,
                                      layer=layer, shape_code=shape, rotation=rotation,
                                      **_evidence(data, start, offset)), context)
    if len(header) != 4 or primitive_count != _uint32(header, 0, name):
        raise ValueError(f"{name}: primitive count does not match the header")
    if pads.keys() != PIN_NUMBERS:
        raise ValueError(f"{name}: incomplete pad numbers")
    return pads


def _member(archive, olefile, name, storage, *, header=False):
    member = archive.read(name)
    with olefile.OleFileIO(BytesIO(member)) as compound:
        data = compound.openstream([storage, "Data"]).read()
        count = compound.openstream([storage, "Header"]).read() if header else None
    info = {"member": name, "member_bytes": len(member), "member_sha256": sha256(member).hexdigest(),
            "stream": f"/{storage}/Data", "stream_bytes": len(data), "stream_sha256": sha256(data).hexdigest()}
    return data, count, info


def inspect_cad(raw: bytes) -> dict:
    """Keep CAD records in memory. The offsets and hashes refer to source stream bytes."""
    if len(raw) != CAD_BYTES or sha256(raw).hexdigest() != CAD_SHA256:
        raise ValueError("unrecognized Renesas X0162054 CAD archive")
    import olefile

    with ZipFile(BytesIO(raw)) as archive:
        data, _, symbol = _member(archive, olefile, f"{SYMBOL}.SchLib", SYMBOL)
        pins = _symbol_pins(data)
        variants = {}
        for suffix in "LMN":
            name = f"{FOOTPRINT}_{suffix}"
            data, header, info = _member(archive, olefile, f"{name}.PcbLib", FOOTPRINT_STORAGE, header=True)
            pads = _land_pattern(data, header, name)
            variants[suffix] = dict(info, pads=pads, pad_order=list(pads))

    return {"document": "X0162054", "sha256": CAD_SHA256, "bytes": CAD_BYTES,
            "pcb_units_per_mil": 10_000, "symbol": symbol, "symbol_pins": pins,
            "symbol_pin_order": list(pins), "variants": variants}
