import { describe, it, expect } from 'vitest';
import { computeSHA256, IncrementalSHA256 } from '../../src/utils/fileIntegrity';

describe('File Integrity SHA-256 Hashing', () => {
  it('correctly hashes byte buffer to standard SHA-256 hex string', async () => {
    const encoder = new TextEncoder();
    const data = encoder.encode('hello world');
    const hash = await computeSHA256(data);
    expect(hash).toBe('b94d27b9934d3e08a52e52d7da7dabfac484efe37a5380ee9088f7ace2efcde9');
  });

  it('correctly hashes empty buffer', async () => {
    const empty = new Uint8Array(0);
    const hash = await computeSHA256(empty);
    expect(hash).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  });

  it('matches SubtleCrypto when IncrementalSHA256 processes arbitrary chunk boundaries', async () => {
    const size = 256 * 1024 + 137;
    const payload = new Uint8Array(size);
    for (let i = 0; i < size; i++) {
      payload[i] = (i * 31 + 7) % 256;
    }

    const expected = await computeSHA256(payload);

    const hasher = new IncrementalSHA256();
    // Feed irregular slices (1, 13, 64, 1023, 65537...)
    const sliceSizes = [1, 13, 64, 1023, 65537, 50000];
    let offset = 0;
    let idx = 0;
    while (offset < payload.byteLength) {
      const step = sliceSizes[idx % sliceSizes.length]!;
      const end = Math.min(offset + step, payload.byteLength);
      hasher.update(payload.subarray(offset, end));
      offset = end;
      idx++;
    }

    expect(hasher.digestHex()).toBe(expected);
  });
});
