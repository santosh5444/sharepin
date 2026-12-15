import { useState, useCallback, useRef } from 'react';
import { FileTransferService, FileTransferOptions, TransferTransport } from '../services/fileTransfer';
import { TransferManifest, TransferProgress, FileMetadata, DEFAULT_CHUNK_SIZE } from '../types/transfer';
import { cleanupStaleOpfsTempFiles, DirectSavePlan } from '../utils/fileSink';

export interface CompletedFileItem {
  name: string;
  path?: string;
  size: number;
  type: string;
  blob: Blob;
  sha256?: string;
  savedDirectly?: boolean;
}

export function useFileTransfer(
  transport: TransferTransport | TransferTransport[] | null,
  options: { maxMessageSize?: number } = {}
) {
  const [progress, setProgress] = useState<TransferProgress | undefined>(undefined);
  const [manifest, setManifest] = useState<TransferManifest | null>(null);
  const [receivedFiles, setReceivedFiles] = useState<CompletedFileItem[]>([]);
  const transferServiceRef = useRef<FileTransferService | null>(null);

  const prepareManifest = useCallback(async (files: File[]): Promise<TransferManifest> => {
    const fileMetas: FileMetadata[] = [];
    let totalBytes = 0;

    for (let i = 0; i < files.length; i++) {
      const f = files[i]!;
      totalBytes += f.size;
      const chunkCount = Math.ceil(f.size / DEFAULT_CHUNK_SIZE) || 1;

      fileMetas.push({
        id: crypto.randomUUID(),
        name: f.name,
        path: (f as any).webkitRelativePath || f.name,
        size: f.size,
        type: f.type || 'application/octet-stream',
        chunkCount,
        chunkSize: DEFAULT_CHUNK_SIZE,
        lastModified: f.lastModified,
      });
    }

    const newManifest: TransferManifest = {
      manifestId: crypto.randomUUID(),
      files: fileMetas,
      totalBytes,
      totalFiles: files.length,
    };

    setManifest(newManifest);
    return newManifest;
  }, []);

  const addLane = useCallback((lane: TransferTransport) => {
    transferServiceRef.current?.addLane(lane);
  }, []);

  const startSending = useCallback(async (files: File[]) => {
    if (!transport || (Array.isArray(transport) && transport.length === 0)) {
      throw new Error('Transfer transport is not open');
    }

    const service = new FileTransferService(transport, {
      maxMessageSize: options.maxMessageSize,
    });
    transferServiceRef.current = service;

    await service.sendFiles(files, (p) => {
      setProgress({ ...p });
    });
  }, [transport, options.maxMessageSize]);

  const startReceiving = useCallback(
    async (incomingManifest: TransferManifest, directSavePlan?: DirectSavePlan | null) => {
      if (!transport || (Array.isArray(transport) && transport.length === 0)) {
        throw new Error('Transfer transport is not open');
      }

      // Clean up any orphaned temp files from earlier sessions before writing
      cleanupStaleOpfsTempFiles().catch(() => {});

      const serviceOpts: FileTransferOptions = {
        maxMessageSize: options.maxMessageSize,
        directSavePlan: directSavePlan ?? null,
      };

      const service = new FileTransferService(transport, serviceOpts);
      transferServiceRef.current = service;
      setReceivedFiles([]);

      await service.receiveFiles(
        incomingManifest,
        (p) => {
          setProgress({ ...p });
        },
        (_fileIndex, metadata, blob, savedDirectly) => {
          setReceivedFiles((prev) => [
            ...prev,
            {
              name: metadata.name,
              path: metadata.path,
              size: metadata.size,
              type: metadata.type,
              blob,
              sha256: metadata.sha256,
              savedDirectly,
            },
          ]);

          // Skip browser download prompt if already streamed directly to chosen disk handle
          if (!savedDirectly) {
            FileTransferService.triggerDownload(blob, metadata.name);
          }
        }
      );
    },
    [transport, options.maxMessageSize]
  );

  const cancel = useCallback(() => {
    transferServiceRef.current?.cancel();
    setProgress((prev) => (prev ? { ...prev, status: 'CANCELLED' } : undefined));
  }, []);

  const clearReceived = useCallback(() => {
    setReceivedFiles([]);
    setProgress(undefined);
    cleanupStaleOpfsTempFiles(true).catch(() => {});
  }, []);

  return {
    progress,
    setProgress,
    manifest,
    setManifest,
    receivedFiles,
    prepareManifest,
    addLane,
    startSending,
    startReceiving,
    cancel,
    clearReceived,
  };
}
