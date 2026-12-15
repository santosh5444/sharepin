/**
 * File integrity verification using cryptographic hash (SHA-256)
 * Supports hardware SubtleCrypto for small/medium buffers and incremental
 * streaming SHA-256 for multi-gigabyte Blobs/Files without memory spikes.
 */

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

export class IncrementalSHA256 {
  private state = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  private block = new Uint8Array(64);
  private blockLen = 0;
  private totalBytes = 0;
  private w = new Uint32Array(64);

  public update(data: Uint8Array): void {
    const len = data.byteLength;
    if (len === 0) return;

    this.totalBytes += len;
    let offset = 0;

    if (this.blockLen > 0) {
      const needed = 64 - this.blockLen;
      if (len < needed) {
        this.block.set(data, this.blockLen);
        this.blockLen += len;
        return;
      }
      this.block.set(data.subarray(0, needed), this.blockLen);
      this.compressBlock(this.block, 0);
      this.blockLen = 0;
      offset = needed;
    }

    while (offset + 64 <= len) {
      this.compressBlock(data, offset);
      offset += 64;
    }

    if (offset < len) {
      this.block.set(data.subarray(offset), 0);
      this.blockLen = len - offset;
    }
  }

  public digestHex(): string {
    const padBlock = new Uint8Array(this.blockLen < 56 ? 64 : 128);
    padBlock.set(this.block.subarray(0, this.blockLen), 0);
    padBlock[this.blockLen] = 0x80;

    const bitLen = BigInt(this.totalBytes) * 8n;
    const view = new DataView(padBlock.buffer);
    const lenOffset = padBlock.length - 8;
    view.setUint32(lenOffset, Number((bitLen >> 32n) & 0xffffffffn), false);
    view.setUint32(lenOffset + 4, Number(bitLen & 0xffffffffn), false);

    this.compressBlock(padBlock, 0);
    if (padBlock.length === 128) {
      this.compressBlock(padBlock, 64);
    }

    let hex = '';
    for (let i = 0; i < 8; i++) {
      hex += this.state[i]!.toString(16).padStart(8, '0');
    }
    return hex;
  }

  private compressBlock(buf: Uint8Array, offset: number): void {
    const w = this.w;
    for (let i = 0; i < 16; i++) {
      const j = offset + i * 4;
      w[i] =
        ((buf[j]! << 24) |
          (buf[j + 1]! << 16) |
          (buf[j + 2]! << 8) |
          buf[j + 3]!) >>> 0;
    }

    for (let i = 16; i < 64; i++) {
      const s0 =
        (((w[i - 15]! >>> 7) | (w[i - 15]! << 25)) ^
          ((w[i - 15]! >>> 18) | (w[i - 15]! << 14)) ^
          (w[i - 15]! >>> 3)) >>> 0;
      const s1 =
        (((w[i - 2]! >>> 17) | (w[i - 2]! << 15)) ^
          ((w[i - 2]! >>> 19) | (w[i - 2]! << 13)) ^
          (w[i - 2]! >>> 10)) >>> 0;
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
    }

    let a = this.state[0]!;
    let b = this.state[1]!;
    let c = this.state[2]!;
    let d = this.state[3]!;
    let e = this.state[4]!;
    let f = this.state[5]!;
    let g = this.state[6]!;
    let h = this.state[7]!;

    for (let i = 0; i < 64; i++) {
      const S1 = (((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7))) >>> 0;
      const ch = ((e & f) ^ (~e & g)) >>> 0;
      const temp1 = (h + S1 + ch + SHA256_K[i]! + w[i]!) >>> 0;
      const S0 = (((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10))) >>> 0;
      const maj = ((a & b) ^ (a & c) ^ (b & c)) >>> 0;
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    this.state[0] = (this.state[0]! + a) >>> 0;
    this.state[1] = (this.state[1]! + b) >>> 0;
    this.state[2] = (this.state[2]! + c) >>> 0;
    this.state[3] = (this.state[3]! + d) >>> 0;
    this.state[4] = (this.state[4]! + e) >>> 0;
    this.state[5] = (this.state[5]! + f) >>> 0;
    this.state[6] = (this.state[6]! + g) >>> 0;
    this.state[7] = (this.state[7]! + h) >>> 0;
  }
}

/**
 * Computes SHA-256 hex string for a given ArrayBuffer or Uint8Array using SubtleCrypto.
 */
export async function computeSHA256(data: ArrayBuffer | Uint8Array): Promise<string> {
  const buffer = data instanceof Uint8Array
    ? data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength)
    : data;
  const hashBuffer = await crypto.subtle.digest('SHA-256', buffer as ArrayBuffer);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map((b) => b.toString(16).padStart(2, '0')).join('');
}

const STREAM_HASH_THRESHOLD = 32 * 1024 * 1024; // 32 MiB
const STREAM_HASH_CHUNK_SIZE = 4 * 1024 * 1024; // 4 MiB

/**
 * Computes SHA-256 of a File or Blob without loading multi-GB files into RAM.
 */
export async function computeFileSHA256(
  file: Blob,
  onProgress?: (bytesProcessed: number, totalBytes: number) => void
): Promise<string> {
  if (file.size <= STREAM_HASH_THRESHOLD) {
    const buffer = await file.arrayBuffer();
    if (onProgress) onProgress(file.size, file.size);
    return computeSHA256(buffer);
  }

  const hasher = new IncrementalSHA256();
  let offset = 0;

  while (offset < file.size) {
    const end = Math.min(offset + STREAM_HASH_CHUNK_SIZE, file.size);
    const sliceBuf = await file.slice(offset, end).arrayBuffer();
    hasher.update(new Uint8Array(sliceBuf));
    offset = end;
    if (onProgress) onProgress(offset, file.size);
  }

  return hasher.digestHex();
}
