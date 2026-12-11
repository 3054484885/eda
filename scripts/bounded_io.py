"""Bound read requests without treating file contents as instructions."""
READ_BLOCK_BYTES = 64 * 1024


def limited_bytes(path, limit):
    if not isinstance(limit, int) or isinstance(limit, bool) or limit < 0:
        raise ValueError('Invalid byte budget')
    chunks = []
    remaining = limit + 1
    with path.open('rb') as stream:
        while remaining:
            chunk = stream.read(min(READ_BLOCK_BYTES, remaining))
            if not chunk:
                break
            chunks.append(chunk)
            remaining -= len(chunk)
    data = b''.join(chunks)
    if len(data) > limit:
        raise ValueError('Input exceeds byte budget')
    return data
