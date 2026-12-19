import { describe, it, expect } from 'vitest';
import { packChunk, unpackPacket } from '../../src/utils/packetProtocol';
import { computeSHA256 } from '../../src/utils/fileIntegrity';
import { FileTransferService } from '../../src/services/fileTransfer';
import { PacketType, DEFAULT_CHUNK_SIZE, TransferManifest } from '../../src/types/transfer';

class MockDataChannel {
  public readyState: RTCDataChannelState = 'open';
  public binaryType: BinaryType = 'arraybuffer';
  public bufferedAmount = 0;
  public bufferedAmountLowThreshold = 0;
  public peer: MockDataChannel | null = null;
  private listeners = new Map<string, Set<EventListener>>();

  constructor(private delayMs = 0) {}

  addEventListener(type: string, listener: EventListener): void {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(listener);
  }

  removeEventListener(type: string, listener: EventListener): void {
    this.listeners.get(type)?.delete(listener);
  }

  send(data: ArrayBuffer | Uint8Array): void {
    const buf = data instanceof Uint8Array
      ? data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength)
      : data.slice(0);
    const dispatch = () => {
      if (!this.peer) return;
      const ev = { data: buf } as MessageEvent;
      for (const listener of this.peer.listeners.get('message') || []) {
        listener(ev);
      }
    };
    if (this.delayMs > 0) {
      setTimeout(dispatch, this.delayMs);
    } else {
      queueMicrotask(dispatch);
    }
  }
}

function createMockLanePair(delayAtoB = 0, delayBtoA = 0): [MockDataChannel, MockDataChannel] {
  const a = new MockDataChannel(delayAtoB);
  const b = new MockDataChannel(delayBtoA);
  a.peer = b;
  b.peer = a;
  return [a, b];
}

describe('Transfer Pipeline Loopback Integration', () => {
  it('streams multi-chunk binary file and verifies SHA-256 checksum', async () => {
    const totalSize = 150 * 1024;
    const testData = new Uint8Array(totalSize);
    for (let i = 0; i < totalSize; i++) {
      testData[i] = i % 256;
    }

    const expectedHash = await computeSHA256(testData);
    const totalChunks = Math.ceil(totalSize / DEFAULT_CHUNK_SIZE);
    const sentPackets: Uint8Array[] = [];

    for (let chunkIndex = 0; chunkIndex < totalChunks; chunkIndex++) {
      const start = chunkIndex * DEFAULT_CHUNK_SIZE;
      const end = Math.min(start + DEFAULT_CHUNK_SIZE, totalSize);
      const slice = testData.subarray(start, end);
      sentPackets.push(packChunk(PacketType.FILE_CHUNK, 0, chunkIndex, slice));
    }

    const receivedChunks: Uint8Array[] = [];
    let receivedBytes = 0;

    for (const packet of sentPackets) {
      const unpacked = unpackPacket(packet);
      expect(unpacked).not.toBeNull();
      expect(unpacked?.type).toBe(PacketType.FILE_CHUNK);
      receivedChunks.push(unpacked!.payload);
      receivedBytes += unpacked!.payloadLength;
    }

    expect(receivedBytes).toBe(totalSize);

    const reconstructed = new Uint8Array(totalSize);
    let offset = 0;
    for (const chunk of receivedChunks) {
      reconstructed.set(chunk, offset);
      offset += chunk.byteLength;
    }

    const actualHash = await computeSHA256(reconstructed);
    expect(actualHash).toBe(expectedHash);
  });

  it('transfers multi-chunk file across 4 parallel lanes with out-of-order delivery and reassembles cleanly', async () => {
    // Variable lane delays force out-of-order chunk arrival across lanes
    const [s0, r0] = createMockLanePair(2, 0);
    const [s1, r1] = createMockLanePair(8, 0);
    const [s2, r2] = createMockLanePair(1, 0);
    const [s3, r3] = createMockLanePair(5, 0);

    const fileSize = 600 * 1024; // ~600 KiB across multiple chunks
    const raw = new Uint8Array(fileSize);
    for (let i = 0; i < fileSize; i++) {
      raw[i] = (i * 17 + 3) % 256;
    }
    const expectedHash = await computeSHA256(raw);

    // Mock File using Blob + name
    const blob = new Blob([raw], { type: 'application/octet-stream' });
    const mockFile = Object.assign(blob, {
      name: 'multi-lane-test.bin',
      lastModified: Date.now(),
    }) as unknown as File;

    const manifest: TransferManifest = {
      manifestId: 'loopback-4lane',
      totalFiles: 1,
      totalBytes: fileSize,
      files: [
        {
          id: 'f1',
          name: 'multi-lane-test.bin',
          size: fileSize,
          type: 'application/octet-stream',
          chunkCount: Math.ceil(fileSize / (64 * 1024)),
          chunkSize: 64 * 1024,
          sha256: expectedHash,
        },
      ],
    };

    const sender = new FileTransferService(
      [s0 as unknown as RTCDataChannel, s1 as unknown as RTCDataChannel, s2 as unknown as RTCDataChannel, s3 as unknown as RTCDataChannel],
      { maxMessageSize: 64 * 1024 }
    );
    const receiver = new FileTransferService(
      [r0 as unknown as RTCDataChannel, r1 as unknown as RTCDataChannel, r2 as unknown as RTCDataChannel, r3 as unknown as RTCDataChannel]
    );

    const receivedBlobs: Blob[] = [];

    await Promise.all([
      receiver.receiveFiles(manifest, () => {}, (_idx, _meta, outBlob) => {
        receivedBlobs.push(outBlob);
      }),
      sender.sendFiles([mockFile], () => {}),
    ]);

    expect(receivedBlobs.length).toBe(1);
    const receivedBytes = new Uint8Array(await receivedBlobs[0]!.arrayBuffer());
    expect(receivedBytes.byteLength).toBe(fileSize);
    expect(await computeSHA256(receivedBytes)).toBe(expectedHash);
  });

  it('supports pausing and resuming mid-transfer without corrupting file data', async () => {
    const [s0, r0] = createMockLanePair(2, 2);

    const fileSize = 512 * 1024;
    const raw = new Uint8Array(fileSize);
    for (let i = 0; i < fileSize; i++) {
      raw[i] = (i * 13 + 5) % 256;
    }
    const expectedHash = await computeSHA256(raw);

    const mockFile = Object.assign(new Blob([raw], { type: 'application/octet-stream' }), {
      name: 'pause-resume-test.bin',
      lastModified: Date.now(),
    }) as unknown as File;

    const manifest: TransferManifest = {
      manifestId: 'loopback-pause-resume',
      totalFiles: 1,
      totalBytes: fileSize,
      files: [
        {
          id: 'f-pr',
          name: 'pause-resume-test.bin',
          size: fileSize,
          type: 'application/octet-stream',
          chunkCount: Math.ceil(fileSize / (64 * 1024)),
          chunkSize: 64 * 1024,
          sha256: expectedHash,
        },
      ],
    };

    const sender = new FileTransferService(s0 as unknown as RTCDataChannel, { maxMessageSize: 64 * 1024 });
    const receiver = new FileTransferService(r0 as unknown as RTCDataChannel);

    let sawPaused = false;
    let pausedOnce = false;
    const receivedBlobs: Blob[] = [];

    await Promise.all([
      receiver.receiveFiles(
        manifest,
        (p) => {
          if (p.status === 'PAUSED') sawPaused = true;
        },
        (_idx, _meta, outBlob) => {
          receivedBlobs.push(outBlob);
        }
      ),
      sender.sendFiles([mockFile], (p) => {
        if (!pausedOnce && p.totalBytesTransferred > 0 && p.status === 'TRANSFERRING') {
          pausedOnce = true;
          sender.pause(true);
          setTimeout(() => sender.resume(true), 30);
        }
        if (p.status === 'PAUSED') sawPaused = true;
      }),
    ]);

    expect(sawPaused).toBe(true);
    expect(receivedBlobs.length).toBe(1);
    const outBytes = new Uint8Array(await receivedBlobs[0]!.arrayBuffer());
    expect(await computeSHA256(outBytes)).toBe(expectedHash);
  });
});
