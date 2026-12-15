/**
 * Streaming Multi-File ZIP Archive Utility using fflate.
 * Streams files in chunks directly into a FileSink (Direct-to-Disk or OPFS)
 * so multi-GB bundles never blow browser RAM or freeze the UI thread.
 */

import { Zip, ZipDeflate, ZipPassThrough } from 'fflate';
import { sanitizeFileName } from './validation';
import { createFileSink, requestDirectSavePlan } from './fileSink';
import { isCompressibleFile } from './streamCompression';

export interface ReceivedFileItem {
  name: string;
  path?: string;
  type?: string;
  size?: number;
  blob: Blob;
}

const ZIP_STREAM_CHUNK_SIZE = 1024 * 1024; // 1 MiB streaming slices

/**
 * Streams multiple Blobs into a single ZIP archive and triggers browser download
 * (or saves directly to disk via File System Access API when available).
 */
export async function downloadFilesAsZip(
  files: ReceivedFileItem[],
  zipFilename = 'sharepin_files.zip',
  onProgress?: (bytesProcessed: number, totalBytes: number) => void
): Promise<void> {
  if (files.length === 0) return;

  const safeName = sanitizeFileName(zipFilename);
  const totalBytes = files.reduce((sum, f) => sum + (f.blob.size || f.size || 0), 0);

  // Offer direct-to-disk save picker if bundling large total (> 50 MiB) on supported browsers
  let directPlan = null;
  if (totalBytes >= 50 * 1024 * 1024) {
    directPlan = await requestDirectSavePlan([{ name: safeName }]);
  }

  const sink = await createFileSink(safeName, 'application/zip', totalBytes, directPlan);

  let writeChain = Promise.resolve();
  let zipError: unknown = null;

  const zip = new Zip((err, data, final) => {
    if (err) {
      zipError = err;
      return;
    }
    if (data && data.byteLength > 0) {
      const copy = data.slice();
      writeChain = writeChain.then(() => sink.write(copy));
    }
    if (final) {
      // Wait handled below after zip.end()
    }
  });

  let processedBytes = 0;

  for (const item of files) {
    if (zipError) throw zipError;

    const entryPath = (item.path || item.name).replace(/^\/+/, '');
    const useStoreOnly =
      item.blob.size >= 10 * 1024 * 1024 ||
      !isCompressibleFile(item.name, item.type);

    const entry = useStoreOnly
      ? new ZipPassThrough(entryPath)
      : new ZipDeflate(entryPath, { level: 4 });

    zip.add(entry);

    let offset = 0;
    while (offset < item.blob.size) {
      if (zipError) throw zipError;
      const end = Math.min(offset + ZIP_STREAM_CHUNK_SIZE, item.blob.size);
      const buf = await item.blob.slice(offset, end).arrayBuffer();
      const isLastChunk = end >= item.blob.size;
      entry.push(new Uint8Array(buf), isLastChunk);
      offset = end;
      processedBytes += buf.byteLength;
      onProgress?.(processedBytes, totalBytes);
      // Wait for pending sink writes if queue grows
      await writeChain;
    }

    if (item.blob.size === 0) {
      entry.push(new Uint8Array(0), true);
    }
  }

  zip.end();
  await writeChain;

  if (zipError) {
    await sink.abort?.();
    throw zipError;
  }

  const zipBlob = await sink.close();

  if (!sink.savedDirectly) {
    const url = URL.createObjectURL(zipBlob);
    const a = document.createElement('a');
    a.href = url;
    a.download = safeName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }
}
