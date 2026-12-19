/**
 * File Transfer Engine (High-Throughput Multi-Lane + Pause/Resume + Zero-RAM Storage)
 *
 * Features:
 * - Multi-lane RTCDataChannel striping (up to 4 parallel SCTP channels)
 * - Pause / Resume control synced across peers
 * - Byte-offset checkpoint recovery on reconnect / WebRTC->Relay failover
 * - 4-chunk read-ahead disk prefetching pipeline
 * - SCTP maxMessageSize-aware framing (zero 20-byte overflow)
 * - Ordered chunk reassembly across parallel lanes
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
import {
  buildFileFingerprint,
  clearResumeCheckpoint,
  createFileSink,
  DirectSavePlan,
  FileSink,
  findValidOpfsResume,
  saveResumeCheckpoint,
  StorageMode,
} from '../utils/fileSink';
import { compressChunk, decompressChunk, isCompressibleFile } from '../utils/streamCompression';
import { sanitizeFileName } from '../utils/validation';

export type ProgressCallback = (progress: TransferProgress) => void;

export type TransferTransport = RTCDataChannel | WebSocket;

export interface FileTransferOptions {
  maxMessageSize?: number;
  directSavePlan?: DirectSavePlan | null;
  alreadyCompletedFiles?: number;
}

interface FileReceiveState {
  fileMeta: FileMetadata;
  fingerprint: string;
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
  private isPaused = false;
  private pauseWaiters: Array<() => void> = [];
  private onPauseStateChange?: (paused: boolean) => void;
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

  public isPausedState(): boolean {
    return this.isPaused;
  }

  public pause(notifyPeer = true): void {
    if (this.isPaused || this.isCancelled) return;
    this.isPaused = true;
    this.onPauseStateChange?.(true);

    if (notifyPeer) {
      try {
        const packet = packChunk(PacketType.PAUSE, 0, 0, new Uint8Array(0));
        const primary = this.lanes[0];
        if (primary && isLaneOpen(primary)) {
          primary.send(packet.buffer as ArrayBuffer);
        }
      } catch {}
    }
  }

  public resume(notifyPeer = true): void {
    if (!this.isPaused) return;
    this.isPaused = false;
    const waiters = this.pauseWaiters.splice(0);
    for (const resolve of waiters) {
      resolve();
    }
    this.onPauseStateChange?.(false);

    if (notifyPeer) {
      try {
        const packet = packChunk(PacketType.RESUME, 0, 0, new Uint8Array(0));
        const primary = this.lanes[0];
        if (primary && isLaneOpen(primary)) {
          primary.send(packet.buffer as ArrayBuffer);
        }
      } catch {}
    }
  }

  private async waitWhilePaused(): Promise<void> {
    if (!this.isPaused || this.isCancelled) return;
    await new Promise<void>((resolve) => {
      this.pauseWaiters.push(resolve);
    });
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

  private async pickBestLane(): Promise<TransferTransport> {
    while (!this.isCancelled) {
      await this.waitWhilePaused();
      if (this.isCancelled) break;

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
   * SENDER: Probes transport with chunkSize; receives optional resume offset in HANDSHAKE_ACK.
   */
  private async performHandshake(
    chunkSize: number,
    timeoutMs: number = 15000
  ): Promise<{ startFileIndex: number; startChunkIndex: number }> {
    const probePayload = new Uint8Array(4);
    new DataView(probePayload.buffer).setUint32(0, chunkSize, false);
    const probe = packChunk(PacketType.HANDSHAKE_PROBE, 0, 0, probePayload);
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
          if (unpacked.payload.byteLength >= 8) {
            const view = new DataView(
              unpacked.payload.buffer,
              unpacked.payload.byteOffset,
              unpacked.payload.byteLength
            );
            resolve({
              startFileIndex: view.getUint32(0, false),
              startChunkIndex: view.getUint32(4, false),
            });
          } else {
            resolve({ startFileIndex: 0, startChunkIndex: 0 });
          }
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
   * SENDER: Streams files with 4-chunk read-ahead, multi-lane striping, and pause/resume.
   */
  public async sendFiles(
    files: File[],
    onProgress: ProgressCallback
  ): Promise<void> {
    this.isCancelled = false;
    this.isPaused = false;
    const totalBytes = files.reduce((sum, f) => sum + f.size, 0);
    const chunkSize = this.getEffectiveChunkSize();
    const wakeLock = await this.acquireWakeLock();

    let latestSnapshot: TransferProgress = {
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
    };

    const handleControlMessage = async (event: Event) => {
      const msgEvent = event as MessageEvent;
      let rawData = msgEvent.data;
      if (typeof rawData === 'string') return;
      if (typeof Blob !== 'undefined' && rawData instanceof Blob) {
        rawData = await rawData.arrayBuffer();
      }
      const unpacked = unpackPacket(rawData);
      if (!unpacked) return;
      if (unpacked.type === PacketType.PAUSE) {
        this.pause(false);
      } else if (unpacked.type === PacketType.RESUME) {
        this.resume(false);
      } else if (unpacked.type === PacketType.CANCEL) {
        this.isCancelled = true;
        this.resume(false);
      }
    };

    this.onPauseStateChange = (paused) => {
      latestSnapshot = {
        ...latestSnapshot,
        status: paused ? 'PAUSED' : 'TRANSFERRING',
        speedBps: paused ? 0 : latestSnapshot.speedBps,
      };
      onProgress(latestSnapshot);
    };

    for (const lane of this.lanes) {
      lane.addEventListener('message', handleControlMessage);
    }

    try {
      onProgress(latestSnapshot);

      const { startFileIndex, startChunkIndex } = await this.performHandshake(chunkSize, 15000);

      let totalBytesTransferred = 0;
      for (let i = 0; i < Math.min(startFileIndex, files.length); i++) {
        totalBytesTransferred += files[i]!.size;
      }

      const startTime = Date.now();
      let lastMetricsTime = startTime;
      let sessionStartOffset = totalBytesTransferred;
      if (startFileIndex < files.length && startChunkIndex > 0) {
        const resumeBytes = Math.min(files[startFileIndex]!.size, startChunkIndex * chunkSize);
        totalBytesTransferred += resumeBytes;
        sessionStartOffset += resumeBytes;
      }
      let lastBytesSample = totalBytesTransferred;
      let currentSpeedBps = 0;

      const PREFETCH_WINDOW = 4;

      for (let fileIndex = startFileIndex; fileIndex < files.length; fileIndex++) {
        if (this.isCancelled) throw new Error('Transfer cancelled by user');

        const file = files[fileIndex]!;
        const totalChunks = Math.ceil(file.size / chunkSize) || 1;
        const firstChunk = fileIndex === startFileIndex ? Math.min(startChunkIndex, totalChunks) : 0;
        let fileBytesTransferred = Math.min(file.size, firstChunk * chunkSize);
        let shouldTryCompress = isCompressibleFile(file.name, file.type);

        const prefetchQueue = new Map<number, Promise<ArrayBuffer>>();
        const scheduleRead = (idx: number) => {
          if (idx >= totalChunks || prefetchQueue.has(idx)) return;
          const start = idx * chunkSize;
          const end = Math.min(start + chunkSize, file.size);
          prefetchQueue.set(idx, file.slice(start, end).arrayBuffer());
        };

        for (let p = firstChunk; p < Math.min(firstChunk + PREFETCH_WINDOW, totalChunks); p++) {
          scheduleRead(p);
        }

        for (let chunkIndex = firstChunk; chunkIndex < totalChunks; chunkIndex++) {
          await this.waitWhilePaused();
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

            const bytesDiff = Math.max(0, actualTransferred - lastBytesSample);
            const instantaneousSpeed = bytesDiff / (elapsedSinceMetrics || 0.001);
            currentSpeedBps =
              currentSpeedBps === 0
                ? instantaneousSpeed
                : currentSpeedBps * 0.65 + instantaneousSpeed * 0.35;

            const totalElapsedSec = Math.max(0.001, (now - startTime) / 1000);
            const sessionMoved = Math.max(0, actualTransferred - sessionStartOffset);
            const averageSpeedBps = sessionMoved / totalElapsedSec;

            lastMetricsTime = now;
            lastBytesSample = actualTransferred;

            const remainingBytes = Math.max(0, totalBytes - actualTransferred);
            const eta = currentSpeedBps > 0 ? remainingBytes / currentSpeedBps : null;

            latestSnapshot = {
              currentFileIndex: fileIndex,
              currentFileName: file.name,
              currentFileBytesTransferred: actualFileTransferred,
              currentFileSize: file.size,
              totalFiles: files.length,
              totalBytesTransferred: actualTransferred,
              totalBytes,
              speedBps: this.isPaused ? 0 : currentSpeedBps,
              averageSpeedBps,
              etaSeconds: eta,
              status: this.isPaused ? 'PAUSED' : 'TRANSFERRING',
              activeLanes: this.lanes.filter(isLaneOpen).length,
            };
            onProgress(latestSnapshot);
          }
        }

        await Promise.all(this.lanes.map((lane) => this.waitForLaneDrain(lane)));

        const endPacket = packChunk(PacketType.END_FILE, fileIndex, totalChunks, new Uint8Array(0));
        this.lanes[0]!.send(endPacket.buffer as ArrayBuffer);
      }

      const finalElapsed = Math.max(0.001, (Date.now() - startTime) / 1000);
      const avgSpeed = Math.max(0, totalBytes - sessionStartOffset) / finalElapsed;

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
      this.onPauseStateChange = undefined;
      for (const lane of this.lanes) {
        try {
          lane.removeEventListener('message', handleControlMessage);
        } catch {}
      }
      this.releaseWakeLock(wakeLock);
    }
  }

  /**
   * RECEIVER: Listens across all lanes, supports resume checkpoints and pause/resume.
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
    this.isPaused = false;

    const alreadyCompleted = Math.min(
      this.options.alreadyCompletedFiles || 0,
      manifest.totalFiles
    );

    if (manifest.totalFiles === 0 || alreadyCompleted >= manifest.totalFiles) {
      onProgress({
        currentFileIndex: Math.max(0, manifest.totalFiles - 1),
        currentFileName: manifest.files[manifest.totalFiles - 1]?.name || '',
        currentFileBytesTransferred: manifest.files[manifest.totalFiles - 1]?.size || 0,
        currentFileSize: manifest.files[manifest.totalFiles - 1]?.size || 0,
        totalFiles: manifest.totalFiles,
        totalBytesTransferred: manifest.totalBytes,
        totalBytes: manifest.totalBytes,
        speedBps: 0,
        averageSpeedBps: 0,
        etaSeconds: 0,
        status: 'COMPLETED',
      });
      return;
    }

    let totalBytesReceived = 0;
    for (let i = 0; i < alreadyCompleted; i++) {
      totalBytesReceived += manifest.files[i]?.size || 0;
    }
    let completedFilesCount = alreadyCompleted;
    const fileStates = new Map<number, FileReceiveState>();
    const startTime = Date.now();
    let lastMetricsTime = startTime;
    let lastBytesSample = totalBytesReceived;
    let sessionStartOffset = totalBytesReceived;
    let currentSpeedBps = 0;
    let activeStorageMode: StorageMode | undefined;
    let resumePlanPromise: Promise<{ startFileIndex: number; startChunkIndex: number }> | null = null;
    const wakeLock = await this.acquireWakeLock();

    let latestSnapshot: TransferProgress = {
      currentFileIndex: alreadyCompleted,
      currentFileName: manifest.files[alreadyCompleted]?.name || 'Files',
      currentFileBytesTransferred: 0,
      currentFileSize: manifest.files[alreadyCompleted]?.size || 0,
      totalFiles: manifest.totalFiles,
      totalBytesTransferred: totalBytesReceived,
      totalBytes: manifest.totalBytes,
      speedBps: 0,
      averageSpeedBps: 0,
      etaSeconds: null,
      status: 'TRANSFERRING',
      activeLanes: this.lanes.filter(isLaneOpen).length,
    };

    onProgress(latestSnapshot);

    return new Promise((resolve, reject) => {
      let settled = false;

      const cleanupAll = () => {
        this.onLaneAdded = undefined;
        this.onPauseStateChange = undefined;
        this.releaseWakeLock(wakeLock);
        for (const lane of this.lanes) {
          try {
            lane.removeEventListener('message', handleMessage);
            lane.removeEventListener('close', handleClose);
          } catch {}
        }
      };

      this.onPauseStateChange = (paused) => {
        latestSnapshot = {
          ...latestSnapshot,
          status: paused ? 'PAUSED' : 'TRANSFERRING',
          speedBps: paused ? 0 : latestSnapshot.speedBps,
        };
        onProgress(latestSnapshot);
      };

      const failAndCleanup = async (err: Error, preserveResumeTemp = false) => {
        if (settled) return;
        settled = true;
        cleanupAll();
        for (const state of fileStates.values()) {
          try {
            const sink = await state.sinkPromise;
            if (preserveResumeTemp && sink.tempId && sink.flushAndKeep) {
              const flushedBytes = await sink.flushAndKeep();
              if (flushedBytes > 0) {
                saveResumeCheckpoint({
                  fingerprint: state.fingerprint,
                  tempId: sink.tempId,
                  bytesWritten: flushedBytes,
                  updatedAt: Date.now(),
                });
              }
            } else {
              await sink.abort?.(false);
              clearResumeCheckpoint(state.fingerprint);
            }
          } catch {}
        }
        reject(err);
      };

      const getOrCreateFileState = (
        fileIndex: number,
        fileMeta: FileMetadata,
        resumeInfo?: { tempId: string; byteOffset: number; startChunkIndex: number }
      ): FileReceiveState => {
        let state = fileStates.get(fileIndex);
        if (!state) {
          const fingerprint = buildFileFingerprint(
            fileMeta.name,
            fileMeta.size,
            fileMeta.lastModified
          );

          const sinkPromise = createFileSink(
            fileMeta.name,
            fileMeta.type,
            fileMeta.size,
            this.options.directSavePlan,
            fileMeta.path,
            {
              resumeTempId: resumeInfo?.tempId,
              resumeByteOffset: resumeInfo?.byteOffset,
              onBatchFlushed: (flushedBytes, tempId) => {
                if (tempId && flushedBytes > 0) {
                  saveResumeCheckpoint({
                    fingerprint,
                    tempId,
                    bytesWritten: flushedBytes,
                    updatedAt: Date.now(),
                  });
                }
              },
            }
          ).then((sink) => {
            state!.storageMode = sink.storageMode;
            activeStorageMode = sink.storageMode;
            return sink;
          });

          state = {
            fileMeta,
            fingerprint,
            sinkPromise,
            pendingChunks: new Map(),
            nextChunkIndex: resumeInfo?.startChunkIndex || 0,
            bytesWritten: resumeInfo?.byteOffset || 0,
            expectedTotalChunks: null,
            writeChain: Promise.resolve(),
            finalized: false,
          };
          fileStates.set(fileIndex, state);
        }
        return state;
      };

      const computeResumePlanOnce = (senderChunkSize: number) => {
        if (resumePlanPromise) return resumePlanPromise;
        resumePlanPromise = (async () => {
          if (!this.options.directSavePlan && alreadyCompleted < manifest.totalFiles) {
            const targetMeta = manifest.files[alreadyCompleted]!;
            if (targetMeta.size >= 10 * 1024 * 1024) {
              const fp = buildFileFingerprint(
                targetMeta.name,
                targetMeta.size,
                targetMeta.lastModified
              );
              const found = await findValidOpfsResume(fp);
              if (found && found.bytesWritten > 0 && senderChunkSize > 0) {
                const startChunkIndex = Math.floor(found.bytesWritten / senderChunkSize);
                const alignedBytes = startChunkIndex * senderChunkSize;
                if (startChunkIndex > 0 && alignedBytes < targetMeta.size) {
                  getOrCreateFileState(alreadyCompleted, targetMeta, {
                    tempId: found.tempId,
                    byteOffset: alignedBytes,
                    startChunkIndex,
                  });
                  totalBytesReceived += alignedBytes;
                  lastBytesSample = totalBytesReceived;
                  sessionStartOffset = totalBytesReceived;
                  return { startFileIndex: alreadyCompleted, startChunkIndex };
                }
              }
            }
          }
          return { startFileIndex: alreadyCompleted, startChunkIndex: 0 };
        })();
        return resumePlanPromise;
      };

      const emitMetrics = (fileIndex: number, fileMeta: FileMetadata, fileBytes: number, force = false) => {
        const now = Date.now();
        const elapsed = (now - lastMetricsTime) / 1000;
        if (!force && elapsed < 0.2) return;

        const bytesDiff = Math.max(0, totalBytesReceived - lastBytesSample);
        const instSpeed = bytesDiff / (elapsed || 0.001);
        currentSpeedBps =
          currentSpeedBps === 0
            ? instSpeed
            : currentSpeedBps * 0.65 + instSpeed * 0.35;
        const sessionMoved = Math.max(0, totalBytesReceived - sessionStartOffset);
        const averageSpeedBps = sessionMoved / Math.max(0.001, (now - startTime) / 1000);

        lastMetricsTime = now;
        lastBytesSample = totalBytesReceived;

        const remaining = Math.max(0, manifest.totalBytes - totalBytesReceived);
        const eta = currentSpeedBps > 0 ? remaining / currentSpeedBps : null;

        latestSnapshot = {
          currentFileIndex: fileIndex,
          currentFileName: fileMeta.name,
          currentFileBytesTransferred: fileBytes,
          currentFileSize: fileMeta.size,
          totalFiles: manifest.totalFiles,
          totalBytesTransferred: totalBytesReceived,
          totalBytes: manifest.totalBytes,
          speedBps: this.isPaused ? 0 : currentSpeedBps,
          averageSpeedBps,
          etaSeconds: eta,
          status: this.isPaused ? 'PAUSED' : 'TRANSFERRING',
          activeLanes: this.lanes.filter(isLaneOpen).length,
          storageMode: activeStorageMode,
        };
        onProgress(latestSnapshot);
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
            clearResumeCheckpoint(state.fingerprint);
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
                await failAndCleanup(new Error(`Integrity check failed for ${state.fileMeta.name}`), false);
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
              const avgSpeed = Math.max(0, manifest.totalBytes - sessionStartOffset) / totalElapsedSec;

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
          failAndCleanup(err instanceof Error ? err : new Error(String(err)), true);
        });
      };

      const handleMessage = async (event: Event) => {
        if (settled) return;
        if (this.isCancelled) {
          await failAndCleanup(new Error('Transfer cancelled by user'), false);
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
          const senderChunkSize =
            unpacked.payload.byteLength >= 4
              ? new DataView(
                  unpacked.payload.buffer,
                  unpacked.payload.byteOffset,
                  unpacked.payload.byteLength
                ).getUint32(0, false)
              : DEFAULT_CHUNK_SIZE;

          const plan = await computeResumePlanOnce(senderChunkSize);
          const ackPayload = new Uint8Array(8);
          const ackView = new DataView(ackPayload.buffer);
          ackView.setUint32(0, plan.startFileIndex, false);
          ackView.setUint32(4, plan.startChunkIndex, false);

          const ack = packChunk(PacketType.HANDSHAKE_ACK, 0, 0, ackPayload);
          try {
            this.lanes[0]?.send(ack.buffer as ArrayBuffer);
          } catch {}
          return;
        }

        if (unpacked.type === PacketType.PAUSE) {
          this.pause(false);
          return;
        }

        if (unpacked.type === PacketType.RESUME) {
          this.resume(false);
          return;
        }

        if (unpacked.type === PacketType.CANCEL) {
          await failAndCleanup(new Error('Transfer cancelled by sender'), false);
          return;
        }

        const fileMeta = manifest.files[unpacked.fileIndex];
        if (!fileMeta) return;

        const state = getOrCreateFileState(unpacked.fileIndex, fileMeta);

        if (unpacked.type === PacketType.FILE_CHUNK) {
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
          failAndCleanup(new Error('Channel closed before file transfer finished'), true);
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
    this.resume(false);
    try {
      const cancelPacket = packChunk(PacketType.CANCEL, 0, 0, new Uint8Array(0));
      const primary = this.lanes[0];
      if (primary && isLaneOpen(primary)) {
        primary.send(cancelPacket.buffer as ArrayBuffer);
      }
    } catch {}
  }
}
