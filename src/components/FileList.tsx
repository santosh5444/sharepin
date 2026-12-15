import React, { useState, useMemo } from 'react';
import {
  FileText,
  FileCode,
  FileImage,
  FileVideo,
  FileAudio,
  FileArchive,
  File,
  X,
  Trash2,
  Search,
} from 'lucide-react';
import { formatBytes } from '../utils/formatBytes';

interface FileListProps {
  files: File[];
  onRemoveFile: (index: number) => void;
  onClearAll: () => void;
  disabled?: boolean;
}

function getFileIcon(fileName: string, mimeType: string) {
  const ext = fileName.split('.').pop()?.toLowerCase() || '';

  if (mimeType.startsWith('image/') || ['png', 'jpg', 'jpeg', 'gif', 'svg', 'webp', 'heic', 'avif'].includes(ext)) {
    return <FileImage className="w-5 h-5 text-indigo-500" />;
  }
  if (mimeType.startsWith('video/') || ['mp4', 'mkv', 'avi', 'mov', 'webm', 'm4v'].includes(ext)) {
    return <FileVideo className="w-5 h-5 text-rose-500" />;
  }
  if (mimeType.startsWith('audio/') || ['mp3', 'wav', 'ogg', 'flac', 'aac', 'm4a'].includes(ext)) {
    return <FileAudio className="w-5 h-5 text-amber-500" />;
  }
  if (['zip', 'tar', 'gz', 'rar', '7z', 'iso', 'dmg'].includes(ext)) {
    return <FileArchive className="w-5 h-5 text-emerald-500" />;
  }
  if (['ts', 'js', 'tsx', 'jsx', 'json', 'py', 'rs', 'go', 'html', 'css', 'sql'].includes(ext)) {
    return <FileCode className="w-5 h-5 text-sky-500" />;
  }
  if (['pdf', 'doc', 'docx', 'txt', 'md', 'csv'].includes(ext)) {
    return <FileText className="w-5 h-5 text-blue-500" />;
  }
  return <File className="w-5 h-5 text-slate-400" />;
}

export const FileList: React.FC<FileListProps> = ({
  files,
  onRemoveFile,
  onClearAll,
  disabled = false,
}) => {
  const [query, setQuery] = useState('');

  const totalBytes = useMemo(() => files.reduce((acc, f) => acc + f.size, 0), [files]);

  const indexedFiles = useMemo(() => {
    const trimmed = query.trim().toLowerCase();
    return files
      .map((file, idx) => ({ file, idx }))
      .filter(({ file }) => {
        if (!trimmed) return true;
        const rel = ((file as any).webkitRelativePath || file.name).toLowerCase();
        return rel.includes(trimmed);
      });
  }, [files, query]);

  if (files.length === 0) return null;

  return (
    <div className="w-full bg-white/95 dark:bg-slate-900/95 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden mt-4 backdrop-blur-sm">
      <div className="px-4 py-3 bg-slate-50/80 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center space-x-2">
          <span className="text-sm font-bold text-slate-700 dark:text-slate-200">
            Selected ({files.length})
          </span>
          <span className="text-xs px-2.5 py-0.5 rounded-full bg-brand-50 dark:bg-brand-950/60 text-brand-700 dark:text-brand-300 border border-brand-200/60 dark:border-brand-800/60 font-mono font-semibold">
            {formatBytes(totalBytes)}
          </span>
        </div>

        {!disabled && (
          <button
            type="button"
            onClick={onClearAll}
            className="text-xs text-slate-500 dark:text-slate-400 hover:text-red-600 dark:hover:text-red-400 flex items-center space-x-1 font-medium transition"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>Clear all</span>
          </button>
        )}
      </div>

      {files.length > 6 && (
        <div className="px-3 py-2 border-b border-slate-100 dark:border-slate-800 bg-slate-50/40 dark:bg-slate-900/40">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter files..."
              className="w-full pl-8 pr-3 py-1.5 text-xs rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 placeholder-slate-400 outline-none focus:border-brand-400"
            />
          </div>
        </div>
      )}

      <div className="max-h-64 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800/80">
        {indexedFiles.map(({ file, idx }) => {
          const relativePath = (file as any).webkitRelativePath || file.name;

          return (
            <div
              key={`${relativePath}-${file.size}-${idx}`}
              className="px-4 py-2.5 flex items-center justify-between hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition group"
            >
              <div className="flex items-center space-x-3 min-w-0 pr-3">
                <div className="flex-shrink-0 p-1.5 rounded-lg bg-slate-50 dark:bg-slate-800">
                  {getFileIcon(file.name, file.type)}
                </div>
                <div className="min-w-0">
                  <p className="text-sm font-medium text-slate-800 dark:text-slate-100 truncate" title={relativePath}>
                    {file.name}
                  </p>
                  <p className="text-xs text-slate-400 dark:text-slate-500 truncate font-mono">
                    {formatBytes(file.size)}
                    {relativePath !== file.name && ` • ${relativePath}`}
                  </p>
                </div>
              </div>

              {!disabled && (
                <button
                  type="button"
                  onClick={() => onRemoveFile(idx)}
                  className="flex-shrink-0 p-1.5 text-slate-400 hover:text-red-500 rounded-lg hover:bg-red-50 dark:hover:bg-red-950/40 transition"
                  title="Remove file"
                  aria-label={`Remove ${file.name}`}
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};
