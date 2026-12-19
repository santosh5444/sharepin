import React from 'react';
import { TransferProgress as TransferProgressType } from '../types/transfer';
import { formatBytes, formatSpeed, formatDuration } from '../utils/formatBytes';
import { ShieldCheck, XOctagon, Zap, HardDrive, Cloud, Pause, Play } from 'lucide-react';
import { SpeedGraph } from './SpeedGraph';

interface TransferProgressProps {
  progress: TransferProgressType;
  onCancel?: () => void;
  onPause?: () => void;
  onResume?: () => void;
  role: 'sender' | 'receiver';
  isDirectP2P?: boolean;
}

function getStorageBadge(storageMode?: TransferProgressType['storageMode']) {
  switch (storageMode) {
    case 'direct-disk':
      return {
        label: 'Direct-to-Disk',
        className: 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60',
      };
    case 'opfs-worker':
      return {
        label: 'OPFS SyncWorker',
        className: 'bg-sky-50 dark:bg-sky-950/60 text-sky-700 dark:text-sky-300 border-sky-200 dark:border-sky-800/60',
      };
    case 'opfs':
      return {
        label: 'OPFS Disk Stream',
        className: 'bg-sky-50 dark:bg-sky-950/60 text-sky-700 dark:text-sky-300 border-sky-200 dark:border-sky-800/60',
      };
    case 'memory':
      return {
        label: 'Fast RAM Buffer',
        className: 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700',
      };
    default:
      return null;
  }
}

export const TransferProgress: React.FC<TransferProgressProps> = ({
  progress,
  onCancel,
  onPause,
  onResume,
  role,
  isDirectP2P,
}) => {
  const [speedHistory, setSpeedHistory] = React.useState<number[]>([]);

  React.useEffect(() => {
    if (progress.status === 'TRANSFERRING' && progress.speedBps > 0) {
      setSpeedHistory((prev) => [...prev.slice(-28), progress.speedBps]);
    }
  }, [progress.speedBps, progress.status]);

  const percent = progress.totalBytes > 0
    ? Math.min(100, Math.round((progress.totalBytesTransferred / progress.totalBytes) * 100))
    : 0;

  const currentFilePercent = progress.currentFileSize > 0
    ? Math.min(100, Math.round((progress.currentFileBytesTransferred / progress.currentFileSize) * 100))
    : 0;

  const storageBadge = role === 'receiver' ? getStorageBadge(progress.storageMode) : null;
  const laneLabel = progress.activeLanes && progress.activeLanes > 1
    ? `Direct P2P • ${progress.activeLanes}× Lanes`
    : 'Direct P2P (Max Speed)';

  return (
    <div className="w-full bg-white/95 dark:bg-slate-900/95 rounded-3xl border border-slate-200 dark:border-slate-800 p-6 sm:p-7 shadow-lg backdrop-blur-md">
      <div className="flex items-start justify-between gap-4 mb-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2 mb-2">
            <span className="text-xs font-bold uppercase tracking-wider text-brand-600 dark:text-brand-400">
              {role === 'sender' ? 'Sending to Peer' : 'Receiving from Peer'}
            </span>
            {isDirectP2P !== undefined && (
              <span className={`inline-flex items-center space-x-1 text-[10px] font-bold px-2.5 py-0.5 rounded-full border ${
                isDirectP2P
                  ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60'
                  : 'bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 border-indigo-200 dark:border-indigo-800/60'
              }`}>
                {isDirectP2P ? <Zap className="w-3 h-3" /> : <Cloud className="w-3 h-3" />}
                <span>{isDirectP2P ? laneLabel : 'Cloudflare Edge Relay'}</span>
              </span>
            )}
            {storageBadge && (
              <span className={`inline-flex items-center space-x-1 text-[10px] font-bold px-2.5 py-0.5 rounded-full border ${storageBadge.className}`}>
                <HardDrive className="w-3 h-3" />
                <span>{storageBadge.label}</span>
              </span>
            )}
          </div>
          <h4 className="text-base sm:text-lg font-bold text-slate-900 dark:text-white truncate">
            {progress.currentFileName || 'Preparing transfer...'}
          </h4>
        </div>

        <div className="text-right flex-shrink-0">
          <span className="text-3xl font-black font-mono text-slate-900 dark:text-white">
            {percent}%
          </span>
        </div>
      </div>

      {/* Overall Progress bar */}
      <div className="relative w-full bg-slate-100 dark:bg-slate-800 rounded-full h-3.5 overflow-hidden mb-2">
        <div
          className="relative bg-gradient-to-r from-brand-600 via-sky-500 to-emerald-500 h-3.5 rounded-full transition-all duration-200 overflow-hidden"
          style={{ width: `${percent}%` }}
        >
          {progress.status === 'TRANSFERRING' && (
            <div className="absolute inset-0 bg-gradient-to-r from-transparent via-white/30 to-transparent animate-shimmer" />
          )}
        </div>
      </div>

      {/* Per-file sub-progress if transferring multiple files */}
      {progress.totalFiles > 1 && (
        <div className="mb-3 flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
          <span className="truncate max-w-[65%]">
            File {progress.currentFileIndex + 1}/{progress.totalFiles}: {currentFilePercent}%
          </span>
          <span className="font-mono">
            {formatBytes(progress.currentFileBytesTransferred)} / {formatBytes(progress.currentFileSize)}
          </span>
        </div>
      )}

      {/* Keep tab open guidance */}
      <div className="text-[11px] text-slate-500 dark:text-slate-400 bg-slate-50 dark:bg-slate-800/70 border border-slate-200/60 dark:border-slate-700/60 rounded-xl px-3.5 py-2 mb-4 flex items-center justify-between gap-2">
        <span>Keep this tab open until transfer finishes (screen wake lock active).</span>
        <span className="font-mono text-brand-600 dark:text-brand-400 font-semibold whitespace-nowrap">
          {formatBytes(progress.totalBytesTransferred)} / {formatBytes(progress.totalBytes)}
        </span>
      </div>

      {/* Metrics Row */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs text-slate-600 dark:text-slate-300 py-3 border-y border-slate-100 dark:border-slate-800 mb-3">
        <div>
          <span className="text-slate-400 dark:text-slate-500 block mb-0.5">Live Speed</span>
          <span className="font-bold text-slate-900 dark:text-white font-mono text-sm">
            {formatSpeed(progress.speedBps)}
          </span>
        </div>

        <div>
          <span className="text-slate-400 dark:text-slate-500 block mb-0.5">Time Left</span>
          <span className="font-bold text-slate-900 dark:text-white font-mono text-sm">
            {formatDuration(progress.etaSeconds)}
          </span>
        </div>

        <div>
          <span className="text-slate-400 dark:text-slate-500 block mb-0.5">Transferred</span>
          <span className="font-semibold text-slate-800 dark:text-slate-200 font-mono">
            {formatBytes(progress.totalBytesTransferred)}
          </span>
        </div>

        <div>
          <span className="text-slate-400 dark:text-slate-500 block mb-0.5">Files</span>
          <span className="font-semibold text-slate-800 dark:text-slate-200 font-mono">
            {progress.currentFileIndex + 1} of {progress.totalFiles}
          </span>
        </div>
      </div>

      {/* Realtime Speed Chart */}
      {progress.status === 'TRANSFERRING' && (
        <SpeedGraph
          speedHistory={speedHistory}
          currentSpeed={progress.speedBps}
          averageSpeed={progress.averageSpeedBps}
        />
      )}

      {/* Footer & Controls */}
      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
        {progress.status === 'VERIFYING_INTEGRITY' ? (
          <div className="flex items-center space-x-1.5 text-xs text-brand-600 dark:text-brand-400 font-medium">
            <ShieldCheck className="w-4 h-4 animate-pulse" />
            <span>Verifying SHA-256 integrity...</span>
          </div>
        ) : progress.status === 'PAUSED' ? (
          <div className="flex items-center space-x-1.5 text-xs text-amber-600 dark:text-amber-400 font-semibold">
            <Pause className="w-3.5 h-3.5" />
            <span>Transfer paused — ready to resume</span>
          </div>
        ) : (
          <div className="text-xs text-slate-500 dark:text-slate-400">
            End-to-end encrypted WebRTC DTLS
          </div>
        )}

        <div className="flex items-center space-x-2">
          {progress.status === 'TRANSFERRING' && onPause && (
            <button
              type="button"
              onClick={onPause}
              className="inline-flex items-center space-x-1.5 px-3.5 py-1.5 text-xs font-semibold text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/60 hover:bg-amber-100 dark:hover:bg-amber-900/60 rounded-xl transition"
            >
              <Pause className="w-3.5 h-3.5" />
              <span>Pause</span>
            </button>
          )}

          {progress.status === 'PAUSED' && onResume && (
            <button
              type="button"
              onClick={onResume}
              className="inline-flex items-center space-x-1.5 px-3.5 py-1.5 text-xs font-semibold text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/60 hover:bg-emerald-100 dark:hover:bg-emerald-900/60 rounded-xl transition"
            >
              <Play className="w-3.5 h-3.5" />
              <span>Resume</span>
            </button>
          )}

          {onCancel && progress.status !== 'COMPLETED' && progress.status !== 'FAILED' && (
            <button
              type="button"
              onClick={onCancel}
              className="inline-flex items-center space-x-1.5 px-3.5 py-1.5 text-xs font-semibold text-rose-600 dark:text-rose-400 hover:text-rose-700 bg-rose-50 dark:bg-rose-950/60 hover:bg-rose-100 dark:hover:bg-rose-900/60 rounded-xl transition"
            >
              <XOctagon className="w-3.5 h-3.5" />
              <span>Cancel</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
