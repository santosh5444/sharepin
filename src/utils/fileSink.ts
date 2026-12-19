/**
 * File Sink Utility (Direct-to-Disk, OPFS Worker SyncAccessHandle, OPFS Writable, & RAM)
 *
 * Tier 1: File System Access API (`direct-disk`) — streams directly to user-selected file/folder (0 temp space, 0 copy).
 * Tier 2: OPFS Web Worker `createSyncAccessHandle` (`opfs-worker`) — 3-5x faster disk I/O, supports byte-offset resume.
 * Tier 3: OPFS Main-Thread `createWritable` (`opfs`) — fallback zero-RAM disk sink for >= 10 MiB files, supports resume.
 * Tier 4: In-Memory Blob (`memory`) — micro-latency sink for small files (< 10 MiB).
 */

import { sanitizeFileName } from './validation';

export type StorageMode = 'direct-disk' | 'opfs-worker' | 'opfs' | 'memory';

export interface FileSink {
  storageMode: StorageMode;
  savedDirectly?: boolean;
  tempId?: string;
  write(chunk: Uint8Array): Promise<void> | void;
  flushAndKeep?(): Promise<number>;
  close(): Promise<Blob>;
  abort?(preserveTemp?: boolean): Promise<void>;
}

export interface FileSinkOptions {
  resumeTempId?: string;
  resumeByteOffset?: number;
  onBatchFlushed?: (flushedBytes: number, tempId?: string) => void;
}

export interface ResumeCheckpoint {
  fingerprint: string;
  tempId: string;
  bytesWritten: number;
  updatedAt: number;
}

export type DirectSavePlan =
  | { mode: 'single-file'; fileHandle: FileSystemFileHandle }
  | { mode: 'directory'; dirHandle: FileSystemDirectoryHandle };

const OPFS_THRESHOLD_BYTES = 10 * 1024 * 1024; // 10 MiB
const WRITE_BATCH_SIZE = 8 * 1024 * 1024; // 8 MiB batches minimize disk/IPC syscalls
const OPFS_PREFIX = 'sharepin_';
const OPFS_STALE_AGE_MS = 6 * 60 * 60 * 1000; // 6 hours (allows multi-GB resume)
const RESUME_STORAGE_PREFIX = 'sharepin_resume_';

export function buildFileFingerprint(name: string, size: number, lastModified?: number): string {
  return `${name}::${size}::${lastModified || 0}`;
}

export function saveResumeCheckpoint(checkpoint: ResumeCheckpoint): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(
      `${RESUME_STORAGE_PREFIX}${checkpoint.fingerprint}`,
      JSON.stringify(checkpoint)
    );
  } catch {}
}

export function clearResumeCheckpoint(fingerprint: string): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.removeItem(`${RESUME_STORAGE_PREFIX}${fingerprint}`);
  } catch {}
}

export async function findValidOpfsResume(
  fingerprint: string
): Promise<{ tempId: string; bytesWritten: number } | null> {
  try {
    if (typeof localStorage === 'undefined' || typeof navigator === 'undefined' || !navigator.storage?.getDirectory) {
      return null;
    }
    const raw = localStorage.getItem(`${RESUME_STORAGE_PREFIX}${fingerprint}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as ResumeCheckpoint;
    if (!parsed?.tempId || !parsed.bytesWritten || parsed.bytesWritten <= 0) return null;
    if (Date.now() - (parsed.updatedAt || 0) > OPFS_STALE_AGE_MS) {
      clearResumeCheckpoint(fingerprint);
      return null;
    }

    const root = await navigator.storage.getDirectory();
    const handle = await root.getFileHandle(parsed.tempId);
    const file = await handle.getFile();
    if (file.size < parsed.bytesWritten) {
      return null;
    }
    return { tempId: parsed.tempId, bytesWritten: parsed.bytesWritten };
  } catch {
    clearResumeCheckpoint(fingerprint);
    return null;
  }
}

export function isDirectDiskSupported(fileCount = 1): boolean {
  if (typeof window === 'undefined') return false;
  if (fileCount <= 1) {
    return typeof (window as any).showSaveFilePicker === 'function';
  }
  return typeof (window as any).showDirectoryPicker === 'function';
}

export async function getStorageEstimate(): Promise<{
  availableBytes: number;
  quotaBytes: number;
} | null> {
  try {
    if (typeof navigator !== 'undefined' && navigator.storage?.estimate) {
      const est = await navigator.storage.estimate();
      if (typeof est.quota === 'number' && typeof est.usage === 'number') {
        return {
          availableBytes: Math.max(0, est.quota - est.usage),
          quotaBytes: est.quota,
        };
      }
    }
  } catch {}
  return null;
}

export async function requestDirectSavePlan(
  files: Array<{ name: string; path?: string }>
): Promise<DirectSavePlan | null> {
  if (typeof window === 'undefined' || files.length === 0) return null;

  try {
    if (files.length === 1 && typeof (window as any).showSaveFilePicker === 'function') {
      const safeName = sanitizeFileName(files[0]!.name);
      const fileHandle: FileSystemFileHandle = await (window as any).showSaveFilePicker({
        suggestedName: safeName,
      });
      return { mode: 'single-file', fileHandle };
    }

    if (typeof (window as any).showDirectoryPicker === 'function') {
      const dirHandle: FileSystemDirectoryHandle = await (window as any).showDirectoryPicker({
        mode: 'readwrite',
      });
      return { mode: 'directory', dirHandle };
    }
  } catch (err: any) {
    if (err?.name === 'AbortError') {
      return null;
    }
    console.warn('Direct save picker unavailable or failed:', err);
  }

  return null;
}

export async function resolveDirectFileHandle(
  plan: DirectSavePlan,
  filename: string,
  relativePath?: string
): Promise<FileSystemFileHandle> {
  if (plan.mode === 'single-file') {
    return plan.fileHandle;
  }

  let currentDir = plan.dirHandle;
  const rawPath = (relativePath || filename).replace(/\\/g, '/');
  const segments = rawPath
    .split('/')
    .map((s) => s.trim())
    .filter((s) => s && s !== '.' && s !== '..');

  const safeLeaf = sanitizeFileName(segments.pop() || filename);

  for (const dirSegment of segments) {
    const safeDir = sanitizeFileName(dirSegment);
    if (safeDir) {
      currentDir = await currentDir.getDirectoryHandle(safeDir, { create: true });
    }
  }

  return currentDir.getFileHandle(safeLeaf, { create: true });
}

/**
 * Cleans up orphaned SharePin temp files in OPFS from older/crashed sessions.
 */
export async function cleanupStaleOpfsTempFiles(forceAll = false): Promise<void> {
  try {
    if (typeof navigator === 'undefined' || !navigator.storage?.getDirectory) return;
    const root = await navigator.storage.getDirectory();
    const now = Date.now();
    // @ts-expect-error entries() exists on FileSystemDirectoryHandle in modern browsers
    for await (const [name] of root.entries()) {
      if (typeof name === 'string' && name.startsWith(OPFS_PREFIX) && name.endsWith('.tmp')) {
        if (forceAll) {
          await root.removeEntry(name).catch(() => {});
          continue;
        }
        const match = /^sharepin_(\d+)_/.exec(name);
        const ts = match ? Number(match[1]) : 0;
        if (!ts || now - ts > OPFS_STALE_AGE_MS) {
          await root.removeEntry(name).catch(() => {});
        }
      }
    }
  } catch {}
}

function createBatchedWritableSink(
  writable: FileSystemWritableFileStream,
  storageMode: StorageMode,
  finalize: () => Promise<Blob>,
  options: {
    tempId?: string;
    initialBytes?: number;
    onBatchFlushed?: (flushedBytes: number, tempId?: string) => void;
    onRemoveTemp?: () => Promise<void>;
  } = {}
): FileSink {
  let writeBuffer: Uint8Array[] = [];
  let bufferedBytes = 0;
  let totalFlushed = options.initialBytes || 0;

  const flushBuffer = async () => {
    if (bufferedBytes === 0) return;
    const batch = new Blob(writeBuffer as unknown as BlobPart[]);
    const batchLen = bufferedBytes;
    writeBuffer = [];
    bufferedBytes = 0;
    await writable.write(batch);
    totalFlushed += batchLen;
    options.onBatchFlushed?.(totalFlushed, options.tempId);
  };

  return {
    storageMode,
    savedDirectly: storageMode === 'direct-disk',
    tempId: options.tempId,
    async write(chunk: Uint8Array) {
      const owned =
        chunk.byteOffset === 0 && chunk.byteLength === chunk.buffer.byteLength
          ? chunk
          : chunk.slice();
      writeBuffer.push(owned);
      bufferedBytes += owned.byteLength;
      if (bufferedBytes >= WRITE_BATCH_SIZE) {
        await flushBuffer();
      }
    },
    async flushAndKeep(): Promise<number> {
      await flushBuffer();
      await writable.close();
      return totalFlushed;
    },
    async close(): Promise<Blob> {
      await flushBuffer();
      await writable.close();
      return finalize();
    },
    async abort(preserveTemp = false): Promise<void> {
      if (preserveTemp && options.tempId) {
        try {
          await flushBuffer();
          await writable.close();
          return;
        } catch {}
      }
      writeBuffer = [];
      bufferedBytes = 0;
      try {
        await writable.abort();
      } catch {}
      if (!preserveTemp && options.onRemoveTemp) {
        await options.onRemoveTemp();
      }
    },
  };
}

const OPFS_WORKER_SOURCE = `
let syncHandle = null;
let writeOffset = 0;

self.onmessage = async (ev) => {
  const { id, cmd, tempId, buffer, resumeByteOffset } = ev.data;
  try {
    if (cmd === 'open') {
      const root = await navigator.storage.getDirectory();
      const handle = await root.getFileHandle(tempId, { create: true });
      if (typeof handle.createSyncAccessHandle !== 'function') {
        throw new Error('SyncAccessHandle not supported');
      }
      syncHandle = await handle.createSyncAccessHandle();
      const startAt = typeof resumeByteOffset === 'number' && resumeByteOffset > 0 ? resumeByteOffset : 0;
      syncHandle.truncate(startAt);
      writeOffset = startAt;
      self.postMessage({ id, ok: true });
    } else if (cmd === 'write') {
      const bytes = new Uint8Array(buffer);
      let written = 0;
      while (written < bytes.byteLength) {
        const count = syncHandle.write(bytes.subarray(written), { at: writeOffset });
        if (count <= 0) throw new Error('OPFS sync write stalled');
        written += count;
        writeOffset += count;
      }
      self.postMessage({ id, ok: true });
    } else if (cmd === 'flush') {
      if (syncHandle) {
        syncHandle.flush();
      }
      self.postMessage({ id, ok: true });
    } else if (cmd === 'close') {
      if (syncHandle) {
        syncHandle.flush();
        syncHandle.close();
        syncHandle = null;
      }
      self.postMessage({ id, ok: true });
    } else if (cmd === 'abort') {
      if (syncHandle) {
        try { syncHandle.close(); } catch {}
        syncHandle = null;
      }
      self.postMessage({ id, ok: true });
    }
  } catch (err) {
    self.postMessage({ id, ok: false, error: err && err.message ? err.message : String(err) });
  }
};
`;

async function tryCreateOpfsWorkerSink(
  root: FileSystemDirectoryHandle,
  tempId: string,
  options: FileSinkOptions = {}
): Promise<FileSink | null> {
  if (typeof Worker === 'undefined' || typeof Blob === 'undefined' || typeof URL === 'undefined') {
    return null;
  }

  let workerUrl = '';
  let worker: Worker | null = null;

  try {
    const workerBlob = new Blob([OPFS_WORKER_SOURCE], { type: 'application/javascript' });
    workerUrl = URL.createObjectURL(workerBlob);
    worker = new Worker(workerUrl);

    let msgId = 0;
    const pending = new Map<number, { resolve: () => void; reject: (e: Error) => void }>();

    worker.onmessage = (ev) => {
      const { id, ok, error } = ev.data || {};
      const entry = pending.get(id);
      if (!entry) return;
      pending.delete(id);
      if (ok) entry.resolve();
      else entry.reject(new Error(error || 'OPFS worker error'));
    };

    worker.onerror = (ev) => {
      const err = new Error(ev.message || 'OPFS worker crashed');
      for (const entry of pending.values()) {
        entry.reject(err);
      }
      pending.clear();
    };

    const callWorker = (payload: Record<string, any>, transfer: Transferable[] = []) => {
      const id = ++msgId;
      return new Promise<void>((resolve, reject) => {
        pending.set(id, { resolve, reject });
        worker!.postMessage({ id, ...payload }, transfer);
      });
    };

    const initialBytes = options.resumeByteOffset || 0;
    await callWorker({ cmd: 'open', tempId, resumeByteOffset: initialBytes });

    let writeBuffer: Uint8Array[] = [];
    let bufferedBytes = 0;
    let totalFlushed = initialBytes;

    const flushToWorker = async () => {
      if (bufferedBytes === 0) return;
      const combined = new Uint8Array(bufferedBytes);
      let offset = 0;
      for (const part of writeBuffer) {
        combined.set(part, offset);
        offset += part.byteLength;
      }
      const batchLen = bufferedBytes;
      writeBuffer = [];
      bufferedBytes = 0;
      await callWorker({ cmd: 'write', buffer: combined.buffer }, [combined.buffer]);
      totalFlushed += batchLen;
      options.onBatchFlushed?.(totalFlushed, tempId);
    };

    const cleanupWorker = () => {
      try { worker?.terminate(); } catch {}
      if (workerUrl) {
        try { URL.revokeObjectURL(workerUrl); } catch {}
      }
    };

    return {
      storageMode: 'opfs-worker',
      tempId,
      async write(chunk: Uint8Array) {
        const owned =
          chunk.byteOffset === 0 && chunk.byteLength === chunk.buffer.byteLength
            ? chunk
            : chunk.slice();
        writeBuffer.push(owned);
        bufferedBytes += owned.byteLength;
        if (bufferedBytes >= WRITE_BATCH_SIZE) {
          await flushToWorker();
        }
      },
      async flushAndKeep(): Promise<number> {
        await flushToWorker();
        await callWorker({ cmd: 'close' });
        cleanupWorker();
        return totalFlushed;
      },
      async close(): Promise<Blob> {
        await flushToWorker();
        await callWorker({ cmd: 'close' });
        cleanupWorker();
        const handle = await root.getFileHandle(tempId);
        return handle.getFile();
      },
      async abort(preserveTemp = false): Promise<void> {
        if (preserveTemp) {
          try {
            await flushToWorker();
            await callWorker({ cmd: 'close' });
            cleanupWorker();
            return;
          } catch {}
        }
        writeBuffer = [];
        bufferedBytes = 0;
        try {
          await callWorker({ cmd: 'abort' });
        } catch {}
        cleanupWorker();
        if (!preserveTemp) {
          await root.removeEntry(tempId).catch(() => {});
        }
      },
    };
  } catch {
    try { worker?.terminate(); } catch {}
    if (workerUrl) {
      try { URL.revokeObjectURL(workerUrl); } catch {}
    }
    return null;
  }
}

export async function createFileSink(
  filename: string,
  mimeType: string,
  fileSize: number,
  directPlan?: DirectSavePlan | null,
  relativePath?: string,
  sinkOptions: FileSinkOptions = {}
): Promise<FileSink> {
  // Tier 1: Direct-to-disk streaming via File System Access API
  if (directPlan) {
    try {
      const targetHandle = await resolveDirectFileHandle(directPlan, filename, relativePath);
      const writable = await targetHandle.createWritable();
      return createBatchedWritableSink(
        writable,
        'direct-disk',
        () => targetHandle.getFile(),
        { onBatchFlushed: sinkOptions.onBatchFlushed }
      );
    } catch (err) {
      console.warn('Direct-to-disk sink failed, falling back to OPFS:', err);
    }
  }

  // Tier 2 & 3: OPFS disk streaming for files >= 10 MiB (supports byte-offset resume)
  if (
    typeof navigator !== 'undefined' &&
    navigator.storage &&
    typeof navigator.storage.getDirectory === 'function' &&
    fileSize >= OPFS_THRESHOLD_BYTES
  ) {
    try {
      const root = await navigator.storage.getDirectory();
      const tempId =
        sinkOptions.resumeTempId ||
        `${OPFS_PREFIX}${Date.now()}_${Math.random().toString(36).slice(2)}.tmp`;

      // Prefer SyncAccessHandle Web Worker (3-5x faster + Safari/Firefox compatible)
      const workerSink = await tryCreateOpfsWorkerSink(root, tempId, sinkOptions);
      if (workerSink) {
        return workerSink;
      }

      // Fallback: main-thread OPFS FileSystemWritableFileStream
      const handle = await root.getFileHandle(tempId, { create: true });
      const resumeOffset = sinkOptions.resumeByteOffset || 0;
      const writable = resumeOffset > 0
        ? await handle.createWritable({ keepExistingData: true })
        : await handle.createWritable();

      if (resumeOffset > 0) {
        await writable.truncate(resumeOffset);
        await writable.seek(resumeOffset);
      }

      return createBatchedWritableSink(
        writable,
        'opfs',
        () => handle.getFile(),
        {
          tempId,
          initialBytes: resumeOffset,
          onBatchFlushed: sinkOptions.onBatchFlushed,
          onRemoveTemp: async () => {
            await root.removeEntry(tempId).catch(() => {});
          },
        }
      );
    } catch {
      // Graceful fallback to memory buffer if OPFS is unavailable or quota-restricted
    }
  }

  // Tier 4: Fast in-memory buffer sink for smaller files (< 10 MiB)
  const chunks: Uint8Array[] = [];
  return {
    storageMode: 'memory',
    write(chunk: Uint8Array) {
      const owned =
        chunk.byteOffset === 0 && chunk.byteLength === chunk.buffer.byteLength
          ? chunk
          : chunk.slice();
      chunks.push(owned);
    },
    async close(): Promise<Blob> {
      const blob = new Blob(chunks as unknown as BlobPart[], {
        type: mimeType || 'application/octet-stream',
      });
      chunks.length = 0;
      return blob;
    },
    async abort(): Promise<void> {
      chunks.length = 0;
    },
  };
}
