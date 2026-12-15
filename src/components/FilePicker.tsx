import React, { useRef, useState, useEffect } from 'react';
import { UploadCloud, FolderUp, FilePlus, AlertCircle } from 'lucide-react';

interface FilePickerProps {
  onFilesSelected: (files: File[]) => void;
  disabled?: boolean;
}

async function readAllEntriesFromDirectory(dirEntry: any): Promise<any[]> {
  const reader = dirEntry.createReader();
  const entries: any[] = [];

  // readEntries may return batches of 100 on Chromium
  while (true) {
    const batch = await new Promise<any[]>((resolve, reject) => {
      reader.readEntries(resolve, reject);
    });
    if (!batch || batch.length === 0) break;
    entries.push(...batch);
  }
  return entries;
}

async function collectFilesFromEntry(entry: any, prefix = ''): Promise<File[]> {
  if (entry.isFile) {
    const file = await new Promise<File>((resolve, reject) => {
      entry.file(resolve, reject);
    });
    const relPath = prefix ? `${prefix}/${file.name}` : file.name;
    if (prefix) {
      try {
        Object.defineProperty(file, 'webkitRelativePath', {
          value: relPath,
          configurable: true,
        });
      } catch {}
    }
    return [file];
  }

  if (entry.isDirectory) {
    const subEntries = await readAllEntriesFromDirectory(entry);
    const nextPrefix = prefix ? `${prefix}/${entry.name}` : entry.name;
    const nested = await Promise.all(
      subEntries.map((child) => collectFilesFromEntry(child, nextPrefix))
    );
    return nested.flat();
  }

  return [];
}

export const FilePicker: React.FC<FilePickerProps> = ({ onFilesSelected, disabled = false }) => {
  const [isDragOver, setIsDragOver] = useState(false);
  const [folderSupported, setFolderSupported] = useState(true);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const input = document.createElement('input');
    setFolderSupported('webkitdirectory' in input || 'directory' in input);
  }, []);

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (!disabled) setIsDragOver(true);
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragOver(false);
  };

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragOver(false);
    if (disabled) return;

    const items = e.dataTransfer.items;
    if (items && items.length > 0 && typeof items[0]?.webkitGetAsEntry === 'function') {
      const entries: any[] = [];
      for (let i = 0; i < items.length; i++) {
        const entry = items[i]?.webkitGetAsEntry();
        if (entry) entries.push(entry);
      }
      if (entries.length > 0) {
        const collected = (
          await Promise.all(entries.map((entry) => collectFilesFromEntry(entry)))
        ).flat();
        if (collected.length > 0) {
          onFilesSelected(collected);
          return;
        }
      }
    }

    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      onFilesSelected(Array.from(e.dataTransfer.files));
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      onFilesSelected(Array.from(e.target.files));
      e.target.value = '';
    }
  };

  return (
    <div className="w-full">
      <div
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        className={`relative border-2 border-dashed rounded-3xl p-7 sm:p-10 text-center transition-all duration-200 ${
          isDragOver
            ? 'border-brand-500 bg-brand-50/70 dark:bg-brand-950/40 scale-[1.01] shadow-lg shadow-brand-500/10'
            : 'border-slate-200 dark:border-slate-700/80 bg-white/80 dark:bg-slate-900/70 hover:bg-white dark:hover:bg-slate-900 hover:border-brand-300 dark:hover:border-brand-700'
        } ${disabled ? 'opacity-60 cursor-not-allowed' : 'cursor-pointer'}`}
        onClick={() => !disabled && fileInputRef.current?.click()}
      >
        <input
          ref={fileInputRef}
          type="file"
          multiple
          className="hidden"
          onChange={handleFileChange}
          disabled={disabled}
        />

        <input
          ref={folderInputRef}
          type="file"
          // @ts-expect-error webkitdirectory is standard for folder picker in modern browsers
          webkitdirectory=""
          directory=""
          multiple
          className="hidden"
          onChange={handleFileChange}
          disabled={disabled}
        />

        <div className="flex flex-col items-center justify-center space-y-3.5">
          <div className={`w-16 h-16 rounded-2xl flex items-center justify-center transition-transform ${
            isDragOver
              ? 'bg-brand-600 text-white scale-110'
              : 'bg-gradient-to-br from-brand-50 to-sky-100 dark:from-brand-950 dark:to-sky-900/60 text-brand-600 dark:text-brand-400'
          }`}>
            <UploadCloud className="w-8 h-8" />
          </div>

          <div>
            <p className="text-base sm:text-lg font-bold text-slate-800 dark:text-slate-100">
              Drag & drop files or folders here, or{' '}
              <span className="text-brand-600 dark:text-brand-400 underline underline-offset-4">browse</span>
            </p>
            <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400 mt-1">
              Multi-GB ready • 4× parallel P2P streaming • Zero size limits
            </p>
          </div>

          <div
            className="flex flex-wrap items-center justify-center gap-3 pt-2"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              disabled={disabled}
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center space-x-2 px-4 py-2.5 text-xs sm:text-sm font-semibold rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 shadow-sm text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 hover:border-brand-300 dark:hover:border-brand-600 active:scale-95 transition"
            >
              <FilePlus className="w-4 h-4 text-brand-600 dark:text-brand-400" />
              <span>Select Files</span>
            </button>

            {folderSupported ? (
              <button
                type="button"
                disabled={disabled}
                onClick={() => folderInputRef.current?.click()}
                className="inline-flex items-center space-x-2 px-4 py-2.5 text-xs sm:text-sm font-semibold rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 shadow-sm text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 hover:border-amber-300 dark:hover:border-amber-600 active:scale-95 transition"
              >
                <FolderUp className="w-4 h-4 text-amber-600 dark:text-amber-400" />
                <span>Select Folder</span>
              </button>
            ) : (
              <span className="text-xs text-slate-400 flex items-center space-x-1">
                <AlertCircle className="w-3.5 h-3.5" />
                <span>Folder selection not supported on this browser</span>
              </span>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
