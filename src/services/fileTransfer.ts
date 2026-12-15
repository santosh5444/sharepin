/**
 * File Transfer Engine (High-Throughput Multi-Lane + Zero-RAM Storage)
 *
 * Features:
 * - Multi-lane RTCDataChannel striping (up to 4 parallel SCTP channels)
 * - 4-chunk read-ahead disk prefetching pipeline
 * - SCTP maxMessageSize-aware framing (zero 20-byte overflow)
 * - Ordered chunk reassembly across parallel lanes (zero race conditions)
 * - Streaming zero-OOM SHA-256 verification
 * - Screen Wake Lock during active transfers
 */

import {
  FileMetadata,
  TransferManifest,
  TransferProgress,
  DEFAULT_CHUNK_SIZE,
  MAX_WEBRTC_CHUNK_SIZE,
  MIN_CHUNK_SIZE,
  HEADER_SIZE,
  BUFFERED_AMOUNT_LOW_THRESHOLD,
  BUFFERED_AMOUNT_HIGH_WATERMARK,
  WEBRTC_BUFFERED_LOW_THRESHOLD,
  WEBRTC_BUFFERED_HIGH_WATERMARK,
  PacketType,
} from '../types/transfer';
import { packChunk, unpackPacket } from '../utils/packetProtocol';
import { computeFileSHA256 } from '../utils/fileIntegrity';
import { createFileSink, DirectSavePlan, FileSink, StorageMode } from '../utils/fileSink';
import { compressChunk, decompressChunk, isCompressibleFile } from '../utils/streamCompression';
import { sanitizeFileName } from '../utils/validation';

export type ProgressCallback = (progress: TransferProgress) => void;

export type TransferTransport = RTCDataChannel | WebSocket;

export interface FileTransferOptions {
  maxMessageSize?: number;
  directSavePlan?: DirectSavePlan | null;
}

interface FileReceiveState {
  fileMeta: FileMetadata;
  sinkPromise: Promise<FileSink>;
  storageMode?: StorageMode;
  pendingChunks: Map<number, Promise<Uint8Array>>;
  nextChunkIndex: number;
  bytesWritten: number;
  expectedTotalChunks: number | null;
  writeChain: Promise<void>;
  finalized: boolean;
}

function isLaneOpen(transport: TransferTransport): boolean {
  const rs = (transport as any).readyState;
  return rs === 'open' || rs === 1;
}

function isWebRTCChannel(transport: TransferTransport): boolean {
  return (
    (typeof RTCDataChannel !== 'undefined' && transport instanceof RTCDataChannel) ||
    'bufferedAmountLowThreshold' in transport
  );
}

export class FileTransferService {
  private lanes: TransferTransport[];
  private options: FileTransferOptions;
  private isCancelled = false;
  private onLaneAdded?: (lane: TransferTransport) => void;

  constructor(
    transport: TransferTransport | TransferTransport[],
    options: FileTransferOptions = {}
  ) {
    this.lanes = Array.isArray(transport) ? [...transport] : [transport];
    this.options = options;

    for (const lane of this.lanes) {
      this.configureLane(lane);
    }
  }

  private configureLane(lane: TransferTransport): void {
    if ('binaryType' in lane) {
      try {
        (lane as any).binaryType = 'arraybuffer';
      } catch {}
    }
    if ('bufferedAmountLowThreshold' in lane) {
      try {
        (lane as RTCDataChannel).bufferedAmountLowThreshold = this.getLowThreshold(lane);
      } catch {}
    }
  }

  public addLane(lane: TransferTransport): void {
    if (this.lanes.includes(lane)) return;
    this.configureLane(lane);
    this.lanes.push(lane);
    this.onLaneAdded?.(lane);
  }

  private getLowThreshold(lane: TransferTransport): number {
    return isWebRTCChannel(lane)
      ? WEBRTC_BUFFERED_LOW_THRESHOLD
      : BUFFERED_AMOUNT_LOW_THRESHOLD;
  }

  private getHighWatermark(lane: TransferTransport): number {
    return isWebRTCChannel(lane)
      ? WEBRTC_BUFFERED_HIGH_WATERMARK
      : BUFFERED_AMOUNT_HIGH_WATERMARK;
  }

  private getEffectiveChunkSize(): number {
    const primary = this.lanes[0];
    if (!primary || !isWebRTCChannel(primary)) {
      return DEFAULT_CHUNK_SIZE;
    }

    const negotiatedMax = this.options.maxMessageSize || 256 * 1024;
    const targetMax = negotiatedMax >= 512 * 1024 ? MAX_WEBRTC_CHUNK_SIZE : DEFAULT_CHUNK_SIZE;
    return Math.max(MIN_CHUNK_SIZE, Math.min(targetMax, negotiatedMax - HEADER_SIZE));
  }

  private async acquireWakeLock(): Promise<any> {
    try {
      if (typeof navigator !== 'undefined' && (navigator as any).wakeLock?.request) {
        return await (navigator as any).wakeLock.request('screen');
      }
    } catch {}
    return null;
  }

  private releaseWakeLock(sentinel: any): void {
    try {
      sentinel?.release?.();
    } catch {}
  }

  /**
   * Waits until at least one open lane drains below its low-water threshold.
   */
  private async waitForAnyLaneDrain(lanes: TransferTransport[]): Promise<void> {
    const hasReady = lanes.some(
      (lane) => isLaneOpen(lane) && (lane.bufferedAmount || 0) < this.getHighWatermark(lane)
    );
    if (hasReady) return;

    return new Promise((resolve) => {
      let resolved = false;
      let timer: any = null;

      const finish = () => {
        if (resolved) return;
        resolved = true;
        if (timer) clearInterval(timer);
        for (const lane of lanes) {
          try {
            lane.removeEventListener('bufferedamountlow', handleLow);
          } catch {}
        }
        resolve();
      };

      const handleLow = () => {
        const ready = lanes.some(
          (l) => isLaneOpen(l) && (l.bufferedAmount || 0) <= this.getLowThreshold(l)
        );
        if (ready) finish();
      };

      for (const lane of lanes) {
        try {
          lane.addEventListener('bufferedamountlow', handleLow);
        } catch {}
      }

      // 2ms polling fallback avoids missed bufferedamountlow events across browsers & WebSockets
      timer = setInterval(() => {
        if (this.isCancelled) {
          finish();
          return;
        }
        const ready = lanes.some(
          (l) => !isLaneOpen(l) || (l.bufferedAmount || 0) <= this.getLowThreshold(l)
        );
        if (ready) finish();
      }, 2);
    });
  }

  /**
   * Flushes a single lane until its bufferedAmount is at or below its low threshold.
   */
  private async waitForLaneDrain(lane: TransferTransport): Promise<void> {
    const low = this.getLowThreshold(lane);
    if (!isLaneOpen(lane) || (lane.bufferedAmount || 0) <= low) {
      return;
    }

    return new Promise((resolve) => {
      let timer: any = null;
      const cleanup = () => {
        if (timer) clearInterval(timer);
        try {
          lane.removeEventListener('bufferedamountlow', handleLow);
        } catch {}
      };
      const handleLow = () => {
        cleanup();
        resolve();
      };
      try {
        lane.addEventListener('bufferedamountlow', handleLow);
      } catch {}

      timer = setInterval(() => {
        if (this.isCancelled || !isLaneOpen(lane) || (lane.bufferedAmount || 0) <= low) {
          cleanup();
          resolve();
        }
      }, 2);
    });
  }

  /**
   * Picks the open lane with the lowest bufferedAmount, waiting if all lanes are saturated.
   */
  private async pickBestLane(): Promise<TransferTransport> {
    while (!this.isCancelled) {
      const openLanes = this.lanes.filter(isLaneOpen);
      if (openLanes.length === 0) {
        throw new Error('Transfer transport closed');
      }

      let best = openLanes[0]!;
      let minBuffered = best.bufferedAmount || 0;

      for (let i = 1; i < openLanes.length; i++) {
        const candidate = openLanes[i]!;
        const amt = candidate.bufferedAmount || 0;
        if (amt < minBuffered) {
          minBuffered = amt;
          best = candidate;
        }
      }

      if (minBuffered < this.getHighWatermark(best)) {
        return best;
      }

      await this.waitForAnyLaneDrain(openLanes);
    }

    throw new Error('Transfer cancelled by user');
  }

  /**
   * SENDER: Probes transport with HANDSHAKE_PROBE packets until recipient responds with HANDSHAKE_ACK.
   */
  private async performHandshake(timeoutMs: number = 15000): Promise<void> {
    const probe = packChunk(PacketType.HANDSHAKE_PROBE, 0, 0, new Uint8Array(0));
    const primary = this.lanes[0]!;

    return new Promise((resolve, reject) => {
      let isDone = false;
      let intervalId: any = null;
      let timeoutId: any = null;

      const handleAck = async (event: Event) => {
        const msgEvent = event as MessageEvent;
        let rawData = msgEvent.data;
        if (typeof rawData === 'string') return;
        if (typeof Blob !== 'undefined' && rawData instanceof Blob) {
          rawData = await rawData.arrayBuffer();
        }
        const unpacked = unpackPacket(rawData);
        if (unpacked && unpacked.type === PacketType.HANDSHAKE_ACK) {
          isDone = true;
          cleanup();
          resolve();
        }
      };

      const cleanup = () => {
        if (intervalId) clearInterval(intervalId);
        if (timeoutId) clearTimeout(timeoutId);
        for (const lane of this.lanes) {
          try {
            lane.removeEventListener('message', handleAck);
          } catch {}
        }
      };

      for (const lane of this.lanes) {
        lane.addEventListener('message', handleAck);
      }

      try {
        primary.send(probe.buffer as ArrayBuffer);
      } catch {}

      intervalId = setInterval(() => {
        if (isDone || this.isCancelled) return;
        try {
          primary.send(probe.buffer as ArrayBuffer);
        } catch {}
      }, 80);

      timeoutId = setTimeout(() => {
        cleanup();
        reject(new Error('Recipient transport handshake timeout'));
      }, timeoutMs);
    });
  }

  /**
   * SENDER: Waits for recipient to confirm all files have been received and verified.
   */
  private async waitForCompletionAck(timeoutMs: number = 15000): Promise<void> {
    return new Promise((resolve) => {
      let timeoutId: any = null;

      const cleanup = () => {
        if (timeoutId) clearTimeout(timeoutId);
        for (const lane of this.lanes) {
          try {
            lane.removeEventListener('message', handleComplete);
          } catch {}
        }
      };

      const handleComplete = async (event: Event) => {
        const msgEvent = event as MessageEvent;
        let rawData = msgEvent.data;
        if (typeof rawData === 'string') return;
        if (typeof Blob !== 'undefined' && rawData instanceof Blob) {
          rawData = await rawData.arrayBuffer();
        }
        const unpacked = unpackPacket(rawData);
        if (unpacked && unpacked.type === PacketType.TRANSFER_COMPLETE) {
          cleanup();
          resolve();
        }
      };

      for (const lane of this.lanes) {
        lane.addEventListener('message', handleComplete);
      }

      timeoutId = setTimeout(() => {
        cleanup();
        resolve();
      }, timeoutMs);
    });
  }

  /**
   * SENDER: Streams files with 4-chunk read-ahead prefetching and multi-lane striping.
   */
  public async sendFiles(
    files: File[],
    onProgress: ProgressCallback
  ): Promise<void> {
    this.isCancelled = false;
    const totalBytes = files.reduce((sum, f) => sum + f.size, 0);
    let totalBytesTransferred = 0;
    const startTime = Date.now();
    let lastMetricsTime = startTime;
    let lastBytesSample = 0;
    let currentSpeedBps = 0;
    const chunkSize = this.getEffectiveChunkSize();
    const wakeLock = await this.acquireWakeLock();

    try {
      onProgress({
        currentFileIndex: 0,
        currentFileName: files[0]?.name || 'Files',
        currentFileBytesTransferred: 0,
        currentFileSize: files[0]?.size || 0,
        totalFiles: files.length,
        totalBytesTransferred: 0,
        totalBytes,
        speedBps: 0,
        averageSpeedBps: 0,
        etaSeconds: null,
        status: 'TRANSFERRING',
        activeLanes: this.lanes.filter(isLaneOpen).length,
      });

      await this.performHandshake(15000);

      const PREFETCH_WINDOW = 4;

      for (let fileIndex = 0; fileIndex < files.length; fileIndex++) {
        if (this.isCancelled) throw new Error('Transfer cancelled by user');

        const file = files[fileIndex]!;
        const totalChunks = Math.ceil(file.size / chunkSize) || 1;
        let fileBytesTransferred = 0;
        let shouldTryCompress = isCompressibleFile(file.name, file.type);

        // Sliding read-ahead queue keeps SSD/disk reads overlapping with network I/O
        const prefetchQueue = new Map<number, Promise<ArrayBuffer>>();
        const scheduleRead = (idx: number) => {
          if (idx >= totalChunks || prefetchQueue.has(idx)) return;
          const start = idx * chunkSize;
          const end = Math.min(start + chunkSize, file.size);
          prefetchQueue.set(idx, file.slice(start, end).arrayBuffer());
        };

        for (let p = 0; p < Math.min(PREFETCH_WINDOW, totalChunks); p++) {
          scheduleRead(p);
        }

        for (let chunkIndex = 0; chunkIndex < totalChunks; chunkIndex++) {
          if (this.isCancelled) throw new Error('Transfer cancelled by user');

          const chunkBuffer = await prefetchQueue.get(chunkIndex)!;
          prefetchQueue.delete(chunkIndex);
          scheduleRead(chunkIndex + PREFETCH_WINDOW);

          const payload = new Uint8Array(chunkBuffer);
          let finalPayload: Uint8Array<ArrayBufferLike> = payload;
          let flags = 0x00;

          if (shouldTryCompress && payload.byteLength >= 1024) {
            const compressed = await compressChunk(payload);
            if (compressed) {
              finalPayload = compressed;
              flags = 0x01;
            } else {
              // Stop spending CPU immediately if chunk 0 doesn't compress >= 12%
              shouldTryCompress = false;
            }
          }

          const packet = packChunk(
            PacketType.FILE_CHUNK,
            fileIndex,
            chunkIndex,
            finalPayload,
            flags
          );

          const lane = await this.pickBestLane();
          lane.send(packet.buffer as ArrayBuffer);

          fileBytesTransferred += payload.byteLength;
          totalBytesTransferred += payload.byteLength;

          const now = Date.now();
          const elapsedSinceMetrics = (now - lastMetricsTime) / 1000;
          if (elapsedSinceMetrics >= 0.2 || chunkIndex === totalChunks - 1) {
            const totalBuffered = this.lanes.reduce((sum, l) => sum + (l.bufferedAmount || 0), 0);
            const actualTransferred = Math.min(
              totalBytes,
              Math.max(0, totalBytesTransferred - totalBuffered)
            );
            const actualFileTransferred = Math.min(
              file.size,
              Math.max(0, fileBytesTransferred - totalBuffered)
            );

            const bytesDiff = actualTransferred - lastBytesSample;
            const instantaneousSpeed = Math.max(0, bytesDiff / (elapsedSinceMetrics || 0.001));
            currentSpeedBps =
              currentSpeedBps === 0
                ? instantaneousSpeed
                : currentSpeedBps * 0.65 + instantaneousSpeed * 0.35;

            const totalElapsedSec = Math.max(0.001, (now - startTime) / 1000);
            const averageSpeedBps = actualTransferred / totalElapsedSec;

            lastMetricsTime = now;
            lastBytesSample = actualTransferred;

            const remainingBytes = Math.max(0, totalBytes - actualTransferred);
            const eta = currentSpeedBps > 0 ? remainingBytes / currentSpeedBps : null;

            onProgress({
              currentFileIndex: fileIndex,
              currentFileName: file.name,
              currentFileBytesTransferred: actualFileTransferred,
              currentFileSize: file.size,
              totalFiles: files.length,
              totalBytesTransferred: actualTransferred,
              totalBytes,
              speedBps: currentSpeedBps,
              averageSpeedBps,
              etaSeconds: eta,
              status: 'TRANSFERRING',
              activeLanes: this.lanes.filter(isLaneOpen).length,
            });
          }
        }

        // Wait for all lanes to drain before emitting END_FILE on primary lane
        await Promise.all(this.lanes.map((lane) => this.waitForLaneDrain(lane)));

        const endPacket = packChunk(PacketType.END_FILE, fileIndex, totalChunks, new Uint8Array(0));
        this.lanes[0]!.send(endPacket.buffer as ArrayBuffer);
      }

      const finalElapsed = Math.max(0.001, (Date.now() - startTime) / 1000);
      const avgSpeed = totalBytes / finalElapsed;

      onProgress({
        currentFileIndex: Math.max(0, files.length - 1),
        currentFileName: files[files.length - 1]?.name || '',
        currentFileBytesTransferred: files[files.length - 1]?.size || 0,
        currentFileSize: files[files.length - 1]?.size || 0,
        totalFiles: files.length,
        totalBytesTransferred: totalBytes,
        totalBytes,
        speedBps: currentSpeedBps,
        averageSpeedBps: avgSpeed,
        etaSeconds: 0,
        status: 'VERIFYING_INTEGRITY',
        activeLanes: this.lanes.filter(isLaneOpen).length,
      });

      await this.waitForCompletionAck(15000);

      onProgress({
        currentFileIndex: Math.max(0, files.length - 1),
        currentFileName: files[files.length - 1]?.name || '',
        currentFileBytesTransferred: files[files.length - 1]?.size || 0,
        currentFileSize: files[files.length - 1]?.size || 0,
        totalFiles: files.length,
        totalBytesTransferred: totalBytes,
        totalBytes,
        speedBps: 0,
        averageSpeedBps: avgSpeed,
        etaSeconds: 0,
        status: 'COMPLETED',
        activeLanes: this.lanes.filter(isLaneOpen).length,
      });
    } finally {
      this.releaseWakeLock(wakeLock);
    }
  }

  /**
   * RECEIVER: Listens across all lanes, reassembles chunks in strict order, and streams to disk.
   */
  public async receiveFiles(
    manifest: TransferManifest,
    onProgress: ProgressCallback,
    onFileComplete?: (
      fileIndex: number,
      metadata: FileMetadata,
      blob: Blob,
      savedDirectly?: boolean
    ) => void
  ): Promise<void> {
    this.isCancelled = false;

    if (manifest.totalFiles === 0) {
      onProgress({
        currentFileIndex: 0,
        currentFileName: '',
        currentFileBytesTransferred: 0,
        currentFileSize: 0,
        totalFiles: 0,
        totalBytesTransferred: 0,
        totalBytes: 0,
        speedBps: 0,
        averageSpeedBps: 0,
        etaSeconds: 0,
        status: 'COMPLETED',
      });
      return;
    }

    let totalBytesReceived = 0;
    let completedFilesCount = 0;
    const fileStates = new Map<number, FileReceiveState>();
    const startTime = Date.now();
    let lastMetricsTime = startTime;
    let lastBytesSample = 0;
    let currentSpeedBps = 0;
    let activeStorageMode: StorageMode | undefined;
    const wakeLock = await this.acquireWakeLock();

    onProgress({
      currentFileIndex: 0,
      currentFileName: manifest.files[0]?.name || 'Files',
      currentFileBytesTransferred: 0,
      currentFileSize: manifest.files[0]?.size || 0,
      totalFiles: manifest.totalFiles,
      totalBytesTransferred: 0,
      totalBytes: manifest.totalBytes,
      speedBps: 0,
      averageSpeedBps: 0,
      etaSeconds: null,
      status: 'TRANSFERRING',
      activeLanes: this.lanes.filter(isLaneOpen).length,
    });

    return new Promise((resolve, reject) => {
      let settled = false;

      const cleanupAll = () => {
        this.onLaneAdded = undefined;
        this.releaseWakeLock(wakeLock);
        for (const lane of this.lanes) {
          try {
            lane.removeEventListener('message', handleMessage);
            lane.removeEventListener('close', handleClose);
          } catch {}
        }
      };

      const failAndCleanup = async (err: Error) => {
        if (settled) return;
        settled = true;
        cleanupAll();
        for (const state of fileStates.values()) {
          try {
            const sink = await state.sinkPromise;
            await sink.abort?.();
          } catch {}
        }
        reject(err);
      };

      const getOrCreateFileState = (fileIndex: number, fileMeta: FileMetadata): FileReceiveState => {
        let state = fileStates.get(fileIndex);
        if (!state) {
          const sinkPromise = createFileSink(
            fileMeta.name,
            fileMeta.type,
            fileMeta.size,
            this.options.directSavePlan,
            fileMeta.path
          ).then((sink) => {
            state!.storageMode = sink.storageMode;
            activeStorageMode = sink.storageMode;
            return sink;
          });

          state = {
            fileMeta,
            sinkPromise,
            pendingChunks: new Map(),
            nextChunkIndex: 0,
            bytesWritten: 0,
            expectedTotalChunks: null,
            writeChain: Promise.resolve(),
            finalized: false,
          };
          fileStates.set(fileIndex, state);
        }
        return state;
      };

      const emitMetrics = (fileIndex: number, fileMeta: FileMetadata, fileBytes: number, force = false) => {
        const now = Date.now();
        const elapsed = (now - lastMetricsTime) / 1000;
        if (!force && elapsed < 0.2) return;

        const bytesDiff = totalBytesReceived - lastBytesSample;
        const instSpeed = Math.max(0, bytesDiff / (elapsed || 0.001));
        currentSpeedBps =
          currentSpeedBps === 0
            ? instSpeed
            : currentSpeedBps * 0.65 + instSpeed * 0.35;
        const averageSpeedBps = totalBytesReceived / Math.max(0.001, (now - startTime) / 1000);

        lastMetricsTime = now;
        lastBytesSample = totalBytesReceived;

        const remaining = Math.max(0, manifest.totalBytes - totalBytesReceived);
        const eta = currentSpeedBps > 0 ? remaining / currentSpeedBps : null;

        onProgress({
          currentFileIndex: fileIndex,
          currentFileName: fileMeta.name,
          currentFileBytesTransferred: fileBytes,
          currentFileSize: fileMeta.size,
          totalFiles: manifest.totalFiles,
          totalBytesTransferred: totalBytesReceived,
          totalBytes: manifest.totalBytes,
          speedBps: currentSpeedBps,
          averageSpeedBps,
          etaSeconds: eta,
          status: 'TRANSFERRING',
          activeLanes: this.lanes.filter(isLaneOpen).length,
          storageMode: activeStorageMode,
        });
      };

      const scheduleDrain = (fileIndex: number, state: FileReceiveState) => {
        state.writeChain = state.writeChain.then(async () => {
          if (settled || this.isCancelled) return;
          const sink = await state.sinkPromise;

          while (state.pendingChunks.has(state.nextChunkIndex)) {
            const chunkPromise = state.pendingChunks.get(state.nextChunkIndex)!;
            state.pendingChunks.delete(state.nextChunkIndex);
            const chunkData = await chunkPromise;
            await sink.write(chunkData);

            state.nextChunkIndex++;
            state.bytesWritten += chunkData.byteLength;
            totalBytesReceived += chunkData.byteLength;

            emitMetrics(fileIndex, state.fileMeta, state.bytesWritten);
          }

          if (
            !state.finalized &&
            state.expectedTotalChunks !== null &&
            state.nextChunkIndex >= state.expectedTotalChunks
          ) {
            state.finalized = true;
            const combinedBlob = await sink.close();
            fileStates.delete(fileIndex);

            if (state.fileMeta.sha256) {
              onProgress({
                currentFileIndex: fileIndex,
                currentFileName: state.fileMeta.name,
                currentFileBytesTransferred: state.fileMeta.size,
                currentFileSize: state.fileMeta.size,
                totalFiles: manifest.totalFiles,
                totalBytesTransferred: totalBytesReceived,
                totalBytes: manifest.totalBytes,
                speedBps: currentSpeedBps,
                etaSeconds: null,
                status: 'VERIFYING_INTEGRITY',
                activeLanes: this.lanes.filter(isLaneOpen).length,
                storageMode: sink.storageMode,
              });

              const computed = await computeFileSHA256(combinedBlob);
              if (computed.toLowerCase() !== state.fileMeta.sha256.toLowerCase()) {
                await failAndCleanup(new Error(`Integrity check failed for ${state.fileMeta.name}`));
                return;
              }
            }

            onFileComplete?.(fileIndex, state.fileMeta, combinedBlob, sink.savedDirectly);
            completedFilesCount++;

            if (completedFilesCount >= manifest.totalFiles) {
              const completePacket = packChunk(PacketType.TRANSFER_COMPLETE, fileIndex, 0, new Uint8Array(0));
              try {
                this.lanes[0]?.send(completePacket.buffer as ArrayBuffer);
              } catch {}

              const totalElapsedSec = Math.max(0.001, (Date.now() - startTime) / 1000);
              const avgSpeed = manifest.totalBytes / totalElapsedSec;

              settled = true;
              cleanupAll();
              onProgress({
                currentFileIndex: fileIndex,
                currentFileName: state.fileMeta.name,
                currentFileBytesTransferred: state.fileMeta.size,
                currentFileSize: state.fileMeta.size,
                totalFiles: manifest.totalFiles,
                totalBytesTransferred: manifest.totalBytes,
                totalBytes: manifest.totalBytes,
                speedBps: 0,
                averageSpeedBps: avgSpeed,
                etaSeconds: 0,
                status: 'COMPLETED',
                activeLanes: this.lanes.filter(isLaneOpen).length,
                storageMode: sink.storageMode,
              });
              resolve();
            }
          }
        }).catch((err) => {
          failAndCleanup(err instanceof Error ? err : new Error(String(err)));
        });
      };

      const handleMessage = async (event: Event) => {
        if (settled) return;
        if (this.isCancelled) {
          await failAndCleanup(new Error('Transfer cancelled by user'));
          return;
        }

        const msgEvent = event as MessageEvent;
        let rawData = msgEvent.data;
        if (typeof rawData === 'string') return;
        if (typeof Blob !== 'undefined' && rawData instanceof Blob) {
          rawData = await rawData.arrayBuffer();
        }

        const unpacked = unpackPacket(rawData);
        if (!unpacked) return;

        if (unpacked.type === PacketType.HANDSHAKE_PROBE) {
          const ack = packChunk(PacketType.HANDSHAKE_ACK, 0, 0, new Uint8Array(0));
          try {
            this.lanes[0]?.send(ack.buffer as ArrayBuffer);
          } catch {}
          return;
        }

        if (unpacked.type === PacketType.CANCEL) {
          await failAndCleanup(new Error('Transfer cancelled by sender'));
          return;
        }

        const fileMeta = manifest.files[unpacked.fileIndex];
        if (!fileMeta) return;

        const state = getOrCreateFileState(unpacked.fileIndex, fileMeta);

        if (unpacked.type === PacketType.FILE_CHUNK) {
          // Copy slice out of packet buffer immediately so concurrent decompression is isolated
          const rawPayload = unpacked.payload;
          const decompressedPromise = (unpacked.flags & 0x01)
            ? decompressChunk(rawPayload)
            : Promise.resolve(rawPayload);

          state.pendingChunks.set(unpacked.chunkIndex, decompressedPromise);
          scheduleDrain(unpacked.fileIndex, state);
        } else if (unpacked.type === PacketType.END_FILE) {
          state.expectedTotalChunks = unpacked.chunkIndex;
          scheduleDrain(unpacked.fileIndex, state);
        }
      };

      const handleClose = () => {
        if (settled) return;
        const anyOpen = this.lanes.some(isLaneOpen);
        if (!anyOpen && completedFilesCount < manifest.totalFiles) {
          failAndCleanup(new Error('Channel closed before file transfer finished'));
        }
      };

      const attachLane = (lane: TransferTransport) => {
        lane.addEventListener('message', handleMessage);
        lane.addEventListener('close', handleClose);
      };

      for (const lane of this.lanes) {
        attachLane(lane);
      }

      this.onLaneAdded = attachLane;
    });
  }

  /**
   * Triggers download of received Blob to user's device
   */
  public static triggerDownload(blob: Blob, originalName: string): void {
    const safeName = sanitizeFileName(originalName);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = safeName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }

  public cancel(): void {
    this.isCancelled = true;
    try {
      const cancelPacket = packChunk(PacketType.CANCEL, 0, 0, new Uint8Array(0));
      const primary = this.lanes[0];
      if (primary && isLaneOpen(primary)) {
        primary.send(cancelPacket.buffer as ArrayBuffer);
      }
    } catch {}
  }
}
