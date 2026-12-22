/** Enough of the protobuf wire format to follow field numbers without a schema. */
export type Value = number | Buffer;

export function fields(buf: Buffer): [field: number, value: Value][] {
  const out: [number, Value][] = [];
  let i = 0;
  const varint = (): number => {
    let result = 0;
    let scale = 1;
    for (let n = 0; n < 10; n++) {
      const byte = buf[i++];
      if (byte === undefined) throw new Error('truncated');
      result += (byte & 0x7f) * scale;
      if (byte < 0x80) return result;
      scale *= 128;
    }
    throw new Error('bad varint');
  };
  while (i < buf.length) {
    const key = varint();
    const field = Math.floor(key / 8);
    if (field === 0) throw new Error('bad field');
    switch (key % 8) {
      case 0:
        out.push([field, varint()]);
        break;
      case 1:
        i += 8;
        break;
      case 5:
        i += 4;
        break;
      case 2: {
        const length = varint();
        if (i + length > buf.length) throw new Error('truncated');
        out.push([field, buf.subarray(i, i + length)]);
        i += length;
        break;
      }
      default:
        throw new Error('bad wire type');
    }
    if (i > buf.length) throw new Error('truncated');
  }
  return out;
}

/** Every value at a path of field numbers. Anything that doesn't parse along the way is skipped. */
export function at(buf: Buffer, ...path: number[]): Value[] {
  let current: Value[] = [buf];
  for (const field of path) {
    current = current.flatMap((value) => {
      if (typeof value === 'number') return [];
      try {
        return fields(value).flatMap(([f, v]) => (f === field ? [v] : []));
      } catch {
        return [];
      }
    });
  }
  return current;
}

export function text(value: Value | undefined): string {
  return value === undefined ? '' : typeof value === 'number' ? String(value) : value.toString('utf8');
}

export function number(value: Value | undefined): number | null {
  return typeof value === 'number' ? value : null;
}
