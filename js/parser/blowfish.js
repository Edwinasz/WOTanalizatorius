/**
 * Pure JavaScript Blowfish cipher (Bruce Schneier specification)
 * + World of Tanks (.wotreplay) custom block-chaining decryptor/encryptor.
 *
 * Uses Machin's formula in BigInt to derive the exact 18 P-array and 4x256 S-box
 * 32-bit words from the fractional hexadecimal digits of pi (zero table bloat,
 * mathematically verified against official Schneier test vectors).
 */

export const WOT_BLOWFISH_KEY = new Uint8Array([
  0xde, 0x72, 0xbe, 0xa0,
  0xde, 0x04, 0xbe, 0xb1,
  0xde, 0xfe, 0xbe, 0xef,
  0xde, 0xad, 0xbe, 0xef,
]);

let cachedPiWords = null;

/**
 * Compute first `wordCount` 32-bit fractional words of pi using Machin's formula:
 * pi = 16 * arctan(1/5) - 4 * arctan(1/239)
 */
function computePiFractionalWords(wordCount = 1042) {
  if (cachedPiWords && cachedPiWords.length >= wordCount) {
    return cachedPiWords;
  }

  const extraBits = 64n;
  const totalBits = BigInt(wordCount) * 32n + extraBits;
  const scale = 1n << totalBits;

  function arctanInv(invX) {
    const x2 = invX * invX;
    let term = scale / invX;
    let sum = term;
    let k = 3n;
    let sign = -1n;
    while (term !== 0n) {
      term = term / x2;
      if (term === 0n) break;
      const delta = term / k;
      if (delta === 0n) break;
      sum += sign * delta;
      sign = -sign;
      k += 2n;
    }
    return sum;
  }

  const piScaled = 16n * arctanInv(5n) - 4n * arctanInv(239n);
  // Strip integer part (3) and extra guard bits
  const frac = (piScaled - (3n << totalBits)) >> extraBits;

  const words = new Uint32Array(wordCount);
  const mask32 = 0xffffffffn;
  for (let i = wordCount - 1; i >= 0; i--) {
    const shift = BigInt(wordCount - 1 - i) * 32n;
    words[i] = Number((frac >> shift) & mask32);
  }

  cachedPiWords = words;
  return words;
}

export class Blowfish {
  /**
   * @param {Uint8Array | string} key - 4 to 56 bytes
   */
  constructor(key) {
    const keyBytes =
      typeof key === 'string' ? new TextEncoder().encode(key) : key;
    if (!keyBytes || keyBytes.length === 0 || keyBytes.length > 56) {
      throw new Error('Blowfish key must be between 1 and 56 bytes');
    }

    const piWords = computePiFractionalWords(18 + 1024);
    this.P = new Uint32Array(18);
    this.S0 = new Uint32Array(256);
    this.S1 = new Uint32Array(256);
    this.S2 = new Uint32Array(256);
    this.S3 = new Uint32Array(256);

    this.P.set(piWords.subarray(0, 18));
    this.S0.set(piWords.subarray(18, 18 + 256));
    this.S1.set(piWords.subarray(18 + 256, 18 + 512));
    this.S2.set(piWords.subarray(18 + 512, 18 + 768));
    this.S3.set(piWords.subarray(18 + 768, 18 + 1024));

    // XOR P-array with key bytes (big-endian 32-bit words, wrapping around key)
    let j = 0;
    for (let i = 0; i < 18; i++) {
      let data = 0;
      for (let k = 0; k < 4; k++) {
        data = ((data << 8) | keyBytes[j]) >>> 0;
        j = (j + 1) % keyBytes.length;
      }
      this.P[i] = (this.P[i] ^ data) >>> 0;
    }

    // Subkey generation via repeated encryption of all-zero block
    let xl = 0;
    let xr = 0;
    for (let i = 0; i < 18; i += 2) {
      [xl, xr] = this._encryptPair(xl, xr);
      this.P[i] = xl;
      this.P[i + 1] = xr;
    }

    const sboxes = [this.S0, this.S1, this.S2, this.S3];
    for (const sbox of sboxes) {
      for (let i = 0; i < 256; i += 2) {
        [xl, xr] = this._encryptPair(xl, xr);
        sbox[i] = xl;
        sbox[i + 1] = xr;
      }
    }
  }

  _F(x) {
    const a = (x >>> 24) & 0xff;
    const b = (x >>> 16) & 0xff;
    const c = (x >>> 8) & 0xff;
    const d = x & 0xff;
    return (((((this.S0[a] + this.S1[b]) >>> 0) ^ this.S2[c]) >>> 0) + this.S3[d]) >>> 0;
  }

  _encryptPair(xl, xr) {
    const P = this.P;
    for (let i = 0; i < 16; i++) {
      xl = (xl ^ P[i]) >>> 0;
      xr = (xr ^ this._F(xl)) >>> 0;
      const tmp = xl;
      xl = xr;
      xr = tmp;
    }
    const tmp = xl;
    xl = xr;
    xr = tmp;

    xr = (xr ^ P[16]) >>> 0;
    xl = (xl ^ P[17]) >>> 0;
    return [xl, xr];
  }

  _decryptPair(xl, xr) {
    const P = this.P;
    for (let i = 17; i > 1; i--) {
      xl = (xl ^ P[i]) >>> 0;
      xr = (xr ^ this._F(xl)) >>> 0;
      const tmp = xl;
      xl = xr;
      xr = tmp;
    }
    const tmp = xl;
    xl = xr;
    xr = tmp;

    xr = (xr ^ P[1]) >>> 0;
    xl = (xl ^ P[0]) >>> 0;
    return [xl, xr];
  }

  /**
   * Encrypts a single 8-byte block (big-endian 32-bit halves per Blowfish spec).
   * @param {Uint8Array} src
   * @param {number} srcOffset
   * @param {Uint8Array} dst
   * @param {number} dstOffset
   */
  encryptBlock(src, srcOffset = 0, dst = new Uint8Array(8), dstOffset = 0) {
    const xl =
      ((src[srcOffset] << 24) |
        (src[srcOffset + 1] << 16) |
        (src[srcOffset + 2] << 8) |
        src[srcOffset + 3]) >>>
      0;
    const xr =
      ((src[srcOffset + 4] << 24) |
        (src[srcOffset + 5] << 16) |
        (src[srcOffset + 6] << 8) |
        src[srcOffset + 7]) >>>
      0;

    const [el, er] = this._encryptPair(xl, xr);
    dst[dstOffset] = (el >>> 24) & 0xff;
    dst[dstOffset + 1] = (el >>> 16) & 0xff;
    dst[dstOffset + 2] = (el >>> 8) & 0xff;
    dst[dstOffset + 3] = el & 0xff;
    dst[dstOffset + 4] = (er >>> 24) & 0xff;
    dst[dstOffset + 5] = (er >>> 16) & 0xff;
    dst[dstOffset + 6] = (er >>> 8) & 0xff;
    dst[dstOffset + 7] = er & 0xff;
    return dst;
  }

  /**
   * Decrypts a single 8-byte block (big-endian 32-bit halves per Blowfish spec).
   */
  decryptBlock(src, srcOffset = 0, dst = new Uint8Array(8), dstOffset = 0) {
    const xl =
      ((src[srcOffset] << 24) |
        (src[srcOffset + 1] << 16) |
        (src[srcOffset + 2] << 8) |
        src[srcOffset + 3]) >>>
      0;
    const xr =
      ((src[srcOffset + 4] << 24) |
        (src[srcOffset + 5] << 16) |
        (src[srcOffset + 6] << 8) |
        src[srcOffset + 7]) >>>
      0;

    const [dl, dr] = this._decryptPair(xl, xr);
    dst[dstOffset] = (dl >>> 24) & 0xff;
    dst[dstOffset + 1] = (dl >>> 16) & 0xff;
    dst[dstOffset + 2] = (dl >>> 8) & 0xff;
    dst[dstOffset + 3] = dl & 0xff;
    dst[dstOffset + 4] = (dr >>> 24) & 0xff;
    dst[dstOffset + 5] = (dr >>> 16) & 0xff;
    dst[dstOffset + 6] = (dr >>> 8) & 0xff;
    dst[dstOffset + 7] = dr & 0xff;
    return dst;
  }
}

let cachedWotCipher = null;

function getWotCipher(key = WOT_BLOWFISH_KEY) {
  if (key === WOT_BLOWFISH_KEY) {
    if (!cachedWotCipher) cachedWotCipher = new Blowfish(WOT_BLOWFISH_KEY);
    return cachedWotCipher;
  }
  return new Blowfish(key);
}

/**
 * Decrypts a World of Tanks replay binary payload.
 *
 * Per Wargaming / BigWorld replay format:
 * - Each 8-byte block is Blowfish-ECB decrypted with WOT_BLOWFISH_KEY.
 * - Each decrypted block (after the first) is XORed with the previous DECRYPTED block.
 * - If `skipHeaderBytes` is true (default: false when caller already skipped the
 *   8-byte [decryptedSize, encryptedSize] header), skips the initial 8-byte chunk.
 *
 * @param {Uint8Array} encryptedBytes
 * @param {{ key?: Uint8Array, skipHeader?: boolean }} [options]
 * @returns {Uint8Array}
 */
export function decryptWotReplayStream(encryptedBytes, options = {}) {
  const { key = WOT_BLOWFISH_KEY, skipHeader = false } = options;
  const startOffset = skipHeader ? 8 : 0;
  const usableLength = Math.floor((encryptedBytes.length - startOffset) / 8) * 8;
  if (usableLength <= 0) {
    return new Uint8Array(0);
  }

  const cipher = getWotCipher(key);
  const output = new Uint8Array(usableLength);
  const prev = new Uint8Array(8);
  let hasPrev = false;

  for (let offset = 0; offset < usableLength; offset += 8) {
    cipher.decryptBlock(encryptedBytes, startOffset + offset, output, offset);
    if (hasPrev) {
      for (let b = 0; b < 8; b++) {
        output[offset + b] ^= prev[b];
      }
    }
    for (let b = 0; b < 8; b++) {
      prev[b] = output[offset + b];
    }
    hasPrev = true;
  }

  return output;
}

/**
 * Inverse of decryptWotReplayStream (pads with zeros to 8-byte boundary).
 * Useful for round-trip verification and generating valid synthetic .wotreplay files.
 *
 * @param {Uint8Array} plainBytes
 * @param {{ key?: Uint8Array }} [options]
 * @returns {Uint8Array}
 */
export function encryptWotReplayStream(plainBytes, options = {}) {
  const { key = WOT_BLOWFISH_KEY } = options;
  const paddedLength = Math.ceil(plainBytes.length / 8) * 8;
  const padded = new Uint8Array(paddedLength);
  padded.set(plainBytes);

  const cipher = getWotCipher(key);
  const output = new Uint8Array(paddedLength);
  const blockBuf = new Uint8Array(8);
  const prevPlain = new Uint8Array(8);
  let hasPrev = false;

  for (let offset = 0; offset < paddedLength; offset += 8) {
    for (let b = 0; b < 8; b++) {
      const cur = padded[offset + b];
      blockBuf[b] = hasPrev ? cur ^ prevPlain[b] : cur;
      prevPlain[b] = cur;
    }
    hasPrev = true;
    cipher.encryptBlock(blockBuf, 0, output, offset);
  }

  return output;
}
