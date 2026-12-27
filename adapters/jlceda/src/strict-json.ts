/** Parse one standalone JSON value. Transport framing is the caller's responsibility. */
export function parseStrictJson(text: string): unknown {
  const parsed: unknown = JSON.parse(text);
  // JSON.parse silently keeps the last duplicate key. Reject ambiguity in valid JSON,
  // including escaped aliases such as "ok" and "\u006fk". This walker never evaluates text.
  let offset = 0;
  // JSON.parse already checked syntax. Only escaped object keys need decoding
  // for duplicate detection; string values can be traversed without decoding.
  const isWhitespace = (ch: string | undefined) => ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n';
  const whitespace = () => { while (isWhitespace(text[offset])) offset++; };
  const string = (decodeKey: boolean): string => {
    const start = offset++;
    let escaped = false;
    while (offset < text.length) {
      const ch = text[offset++];
      if (ch === '\\') { escaped = true; offset++; }
      else if (ch === '"') break;
    }
    if (!decodeKey) return '';
    return escaped ? JSON.parse(text.slice(start, offset)) as string : text.slice(start+1, offset-1);
  };
  const walk = (): void => {
    whitespace();
    const ch = text[offset];
    if (ch === '{') {
      offset++; whitespace();
      const keys = new Set<string>();
      while (text[offset] !== '}') {
        const key = string(true);
        if (keys.has(key)) throw new Error('Duplicate JSON key in CLI response');
        keys.add(key); whitespace(); offset++; walk(); whitespace();
        if (text[offset] !== ',') break;
        offset++; whitespace();
      }
      offset++;
    } else if (ch === '[') {
      offset++; whitespace();
      while (text[offset] !== ']') {
        walk(); whitespace();
        if (text[offset] !== ',') break;
        offset++;
      }
      offset++;
    } else if (ch === '"') { string(false); }
    else {
      const start = offset;
      while (offset < text.length) {
        const token = text[offset];
        if (token === ',' || token === ']' || token === '}' || isWhitespace(token)) break;
        offset++;
      }
      // Syntax is already valid. Check numbers during the duplicate-key walk
      // instead of calling a JSON reviver on every property and array element.
      if (ch !== 'n' && ch !== 'f' && ch !== 't') {
        const value = Number(text.slice(start, offset));
        if (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value)))
          throw new Error('Non-finite or unsafe integer in CLI JSON; original output retained');
      }
    }
  };
  walk();
  return parsed;
}
