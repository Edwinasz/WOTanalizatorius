/**
 * Lightweight Python Pickle (Protocols 0–4) decoder in pure JavaScript.
 * Used to decode World of Tanks BigWorld ArenaUpdate payloads (vehicle lists,
 * non-AOI teammate positions, kill events, base capture states, period updates).
 */

const MARK = Symbol('PICKLE_MARK');
const utf8Decoder = new TextDecoder('utf-8', { fatal: false });
const latin1Decoder = new TextDecoder('latin1');

function decodeSignedBigIntLE(bytes) {
  if (bytes.length === 0) return 0;
  let result = 0n;
  for (let i = bytes.length - 1; i >= 0; i--) {
    result = (result << 8n) | BigInt(bytes[i]);
  }
  const signBit = 1n << BigInt(bytes.length * 8 - 1);
  if (result & signBit) {
    result -= 1n << BigInt(bytes.length * 8);
  }
  const asNum = Number(result);
  return Number.isSafeInteger(asNum) ? asNum : result;
}

function setSafeDictEntry(obj, key, value) {
  const strKey = key === null || key === undefined ? 'null' : String(key);
  if (strKey === '__proto__' || strKey === 'constructor' || strKey === 'prototype') {
    return;
  }
  obj[strKey] = value;
}

/**
 * Decodes a Python pickle stream starting at `startOffset`.
 * @param {Uint8Array} bytes
 * @param {number} [startOffset=0]
 * @returns {{ value: any, bytesRead: number }}
 */
export function unpickle(bytes, startOffset = 0) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = startOffset;
  const end = bytes.length;
  const stack = [];
  const memo = new Map();
  let memoCounter = 0;

  function ensure(n) {
    if (pos + n > end) {
      throw new Error(`Pickle unexpected EOF at ${pos} (needed ${n})`);
    }
  }

  function readLine() {
    let lf = pos;
    while (lf < end && bytes[lf] !== 0x0a) lf++;
    const slice = bytes.subarray(pos, lf);
    pos = lf < end ? lf + 1 : end;
    return latin1Decoder.decode(slice).replace(/\r$/, '');
  }

  function popMark() {
    let idx = stack.length - 1;
    while (idx >= 0 && stack[idx] !== MARK) idx--;
    if (idx < 0) throw new Error('Pickle MARK not found');
    const items = stack.slice(idx + 1);
    stack.length = idx;
    return items;
  }

  let steps = 0;
  const maxSteps = 500000;

  while (pos < end && steps < maxSteps) {
    steps++;
    const op = bytes[pos++];

    switch (op) {
      // STOP ('.')
      case 0x2e:
        return {
          value: stack.length > 0 ? stack[stack.length - 1] : null,
          bytesRead: pos - startOffset,
        };

      // PROTO (0x80)
      case 0x80:
        ensure(1);
        pos += 1;
        break;

      // FRAME (0x95) - protocol 4
      case 0x95:
        ensure(8);
        pos += 8;
        break;

      // MARK ('(')
      case 0x28:
        stack.push(MARK);
        break;

      // NONE ('N')
      case 0x4e:
        stack.push(null);
        break;

      // NEWTRUE (0x88)
      case 0x88:
        stack.push(true);
        break;

      // NEWFALSE (0x89)
      case 0x89:
        stack.push(false);
        break;

      // EMPTY_TUPLE (')')
      case 0x29:
        stack.push([]);
        break;

      // EMPTY_LIST (']')
      case 0x5d:
        stack.push([]);
        break;

      // EMPTY_DICT ('}')
      case 0x7d:
        stack.push({});
        break;

      // EMPTY_SET (0x8f)
      case 0x8f:
        stack.push([]);
        break;

      // TUPLE ('t')
      case 0x74:
        stack.push(popMark());
        break;

      // TUPLE1 (0x85)
      case 0x85: {
        const a = stack.pop();
        stack.push([a]);
        break;
      }

      // TUPLE2 (0x86)
      case 0x86: {
        const b = stack.pop();
        const a = stack.pop();
        stack.push([a, b]);
        break;
      }

      // TUPLE3 (0x87)
      case 0x87: {
        const c = stack.pop();
        const b = stack.pop();
        const a = stack.pop();
        stack.push([a, b, c]);
        break;
      }

      // LIST ('l')
      case 0x6c:
        stack.push(popMark());
        break;

      // DICT ('d')
      case 0x64: {
        const items = popMark();
        const obj = {};
        for (let i = 0; i + 1 < items.length; i += 2) {
          setSafeDictEntry(obj, items[i], items[i + 1]);
        }
        stack.push(obj);
        break;
      }

      // APPEND ('a')
      case 0x61: {
        const val = stack.pop();
        const list = stack[stack.length - 1];
        if (Array.isArray(list)) list.push(val);
        break;
      }

      // APPENDS ('e')
      case 0x65: {
        const items = popMark();
        const list = stack[stack.length - 1];
        if (Array.isArray(list)) {
          for (const it of items) list.push(it);
        }
        break;
      }

      // ADDITEMS (0x90) - protocol 4 set items
      case 0x90: {
        const items = popMark();
        const setArr = stack[stack.length - 1];
        if (Array.isArray(setArr)) {
          for (const it of items) setArr.push(it);
        }
        break;
      }

      // SETITEM ('s')
      case 0x73: {
        const val = stack.pop();
        const key = stack.pop();
        const dict = stack[stack.length - 1];
        if (dict && typeof dict === 'object') {
          setSafeDictEntry(dict, key, val);
        }
        break;
      }

      // SETITEMS ('u')
      case 0x75: {
        const items = popMark();
        const dict = stack[stack.length - 1];
        if (dict && typeof dict === 'object') {
          for (let i = 0; i + 1 < items.length; i += 2) {
            setSafeDictEntry(dict, items[i], items[i + 1]);
          }
        }
        break;
      }

      // BININT1 ('K')
      case 0x4b:
        ensure(1);
        stack.push(bytes[pos++]);
        break;

      // BININT2 ('M')
      case 0x4d:
        ensure(2);
        stack.push(view.getUint16(pos, true));
        pos += 2;
        break;

      // BININT ('J')
      case 0x4a:
        ensure(4);
        stack.push(view.getInt32(pos, true));
        pos += 4;
        break;

      // INT ('I')
      case 0x49: {
        const line = readLine();
        if (line === '01') stack.push(true);
        else if (line === '00') stack.push(false);
        else stack.push(parseInt(line, 10));
        break;
      }

      // LONG ('L')
      case 0x4c: {
        const line = readLine().replace(/L$/, '');
        const bi = BigInt(line);
        const asNum = Number(bi);
        stack.push(Number.isSafeInteger(asNum) ? asNum : bi);
        break;
      }

      // LONG1 (0x8a)
      case 0x8a: {
        ensure(1);
        const n = bytes[pos++];
        ensure(n);
        stack.push(decodeSignedBigIntLE(bytes.subarray(pos, pos + n)));
        pos += n;
        break;
      }

      // LONG4 (0x8b)
      case 0x8b: {
        ensure(4);
        const n = view.getInt32(pos, true);
        pos += 4;
        if (n < 0 || pos + n > end) throw new Error('Invalid LONG4 length');
        stack.push(decodeSignedBigIntLE(bytes.subarray(pos, pos + n)));
        pos += n;
        break;
      }

      // BINFLOAT ('G') - IEEE 754 big-endian double
      case 0x47:
        ensure(8);
        stack.push(view.getFloat64(pos, false));
        pos += 8;
        break;

      // FLOAT ('F')
      case 0x46:
        stack.push(parseFloat(readLine()));
        break;

      // SHORT_BINSTRING ('U')
      case 0x55: {
        ensure(1);
        const len = bytes[pos++];
        ensure(len);
        stack.push(utf8Decoder.decode(bytes.subarray(pos, pos + len)));
        pos += len;
        break;
      }

      // BINSTRING ('T')
      case 0x54: {
        ensure(4);
        const len = view.getInt32(pos, true);
        pos += 4;
        if (len < 0 || pos + len > end) throw new Error('Invalid BINSTRING length');
        stack.push(utf8Decoder.decode(bytes.subarray(pos, pos + len)));
        pos += len;
        break;
      }

      // STRING ('S')
      case 0x53: {
        const raw = readLine();
        const trimmed =
          (raw.startsWith("'") && raw.endsWith("'")) ||
          (raw.startsWith('"') && raw.endsWith('"'))
            ? raw.slice(1, -1)
            : raw;
        stack.push(trimmed);
        break;
      }

      // SHORT_BINUNICODE (0x8c)
      case 0x8c: {
        ensure(1);
        const len = bytes[pos++];
        ensure(len);
        stack.push(utf8Decoder.decode(bytes.subarray(pos, pos + len)));
        pos += len;
        break;
      }

      // BINUNICODE ('X')
      case 0x58: {
        ensure(4);
        const len = view.getUint32(pos, true);
        pos += 4;
        ensure(len);
        stack.push(utf8Decoder.decode(bytes.subarray(pos, pos + len)));
        pos += len;
        break;
      }

      // BINUNICODE8 (0x8d)
      case 0x8d: {
        ensure(8);
        const len = Number(view.getBigUint64(pos, true));
        pos += 8;
        ensure(len);
        stack.push(utf8Decoder.decode(bytes.subarray(pos, pos + len)));
        pos += len;
        break;
      }

      // SHORT_BINBYTES ('C')
      case 0x43: {
        ensure(1);
        const len = bytes[pos++];
        ensure(len);
        stack.push(bytes.slice(pos, pos + len));
        pos += len;
        break;
      }

      // BINBYTES ('B')
      case 0x42: {
        ensure(4);
        const len = view.getUint32(pos, true);
        pos += 4;
        ensure(len);
        stack.push(bytes.slice(pos, pos + len));
        pos += len;
        break;
      }

      // BINBYTES8 (0x8e)
      case 0x8e: {
        ensure(8);
        const len = Number(view.getBigUint64(pos, true));
        pos += 8;
        ensure(len);
        stack.push(bytes.slice(pos, pos + len));
        pos += len;
        break;
      }

      // BINPUT ('q')
      case 0x71: {
        ensure(1);
        const idx = bytes[pos++];
        memo.set(idx, stack[stack.length - 1]);
        break;
      }

      // LONG_BINPUT ('r')
      case 0x72: {
        ensure(4);
        const idx = view.getUint32(pos, true);
        pos += 4;
        memo.set(idx, stack[stack.length - 1]);
        break;
      }

      // PUT ('p')
      case 0x70: {
        const idx = parseInt(readLine(), 10);
        memo.set(idx, stack[stack.length - 1]);
        break;
      }

      // MEMOIZE (0x94)
      case 0x94:
        memo.set(memoCounter++, stack[stack.length - 1]);
        break;

      // BINGET ('h')
      case 0x68: {
        ensure(1);
        const idx = bytes[pos++];
        stack.push(memo.get(idx));
        break;
      }

      // LONG_BINGET ('j')
      case 0x6a: {
        ensure(4);
        const idx = view.getUint32(pos, true);
        pos += 4;
        stack.push(memo.get(idx));
        break;
      }

      // GET ('g')
      case 0x67: {
        const idx = parseInt(readLine(), 10);
        stack.push(memo.get(idx));
        break;
      }

      // POP ('0')
      case 0x30:
        stack.pop();
        break;

      // POP_MARK ('1')
      case 0x31:
        popMark();
        break;

      // DUP ('2')
      case 0x32:
        if (stack.length > 0) stack.push(stack[stack.length - 1]);
        break;

      // GLOBAL ('c') - read module + name, push marker object
      case 0x63: {
        const mod = readLine();
        const name = readLine();
        stack.push({ __global__: `${mod}.${name}` });
        break;
      }

      // REDUCE ('R') - safe stub for sets / builtins
      case 0x52: {
        const args = stack.pop();
        const fn = stack.pop();
        if (fn && fn.__global__ && /set$/i.test(fn.__global__) && Array.isArray(args)) {
          stack.push(Array.isArray(args[0]) ? args[0] : args);
        } else {
          stack.push(args);
        }
        break;
      }

      default:
        throw new Error(`Unsupported pickle opcode 0x${op.toString(16)} at ${pos - 1}`);
    }
  }

  throw new Error('Pickle stream ended without STOP opcode');
}

/**
 * Safely attempts to decode a pickle payload at `offset`.
 * Returns null if decoding fails.
 */
export function tryUnpickle(bytes, offset = 0) {
  try {
    return unpickle(bytes, offset);
  } catch {
    return null;
  }
}

/**
 * Scans a byte buffer for a valid Protocol 2/3/4 pickle header (0x80 0x02..0x04)
 * and attempts to unpickle it.
 */
export function findAndUnpickle(bytes, maxScanOffset = 64) {
  const limit = Math.min(bytes.length - 2, maxScanOffset);
  for (let i = 0; i <= limit; i++) {
    if (bytes[i] === 0x80 && bytes[i + 1] >= 2 && bytes[i + 1] <= 4) {
      const decoded = tryUnpickle(bytes, i);
      if (decoded && decoded.value !== null && decoded.value !== undefined) {
        return { ...decoded, offset: i };
      }
    }
  }
  return null;
}
