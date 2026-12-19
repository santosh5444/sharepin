import React, { useState, useEffect } from 'react';
import { PinInput } from '../components/PinInput';
import { ConnectionStatus } from '../components/ConnectionStatus';
import { TransferProgress } from '../components/TransferProgress';
import { ErrorMessage } from '../components/ErrorMessage';
import { SessionState } from '../types/session';
import { TransferManifest, TransferProgress as TransferProgressType } from '../types/transfer';
import { CompletedFileItem } from '../hooks/useFileTransfer';
import { formatBytes, formatSpeed } from '../utils/formatBytes';
import { downloadFilesAsZip } from '../utils/zipArchive';
import {
  DirectSavePlan,
  getStorageEstimate,
  isDirectDiskSupported,
  requestDirectSavePlan,
} from '../utils/fileSink';
import { FilePreviewModal, PreviewableFile } from '../components/FilePreviewModal';
import { FileTransferService } from '../services/fileTransfer';
import {
  Download,
  Check,
  CheckCircle2,
  ShieldCheck,
  ArrowLeft,
  RotateCcw,
  Clock,
  FileBox,
  Archive,
  Eye,
  FileImage,
  FileText,
  FileVideo,
  FileAudio,
  File,
  HardDrive,
  FolderCheck,
} from 'lucide-react';

interface ReceiveProps {
  onBack: () => void;
  onJoinSession?: (pin: string) => Promise<void>;
  onAcceptTransfer?: (savePlan?: DirectSavePlan | null) => void;
  onDeclineTransfer?: () => void;
  onCancelTransfer?: () => void;
  onPauseTransfer?: () => void;
  onResumeTransfer?: () => void;
  sessionState?: SessionState;
  pin?: string;
  incomingManifest?: TransferManifest | null;
  receivedFiles?: CompletedFileItem[];
  transferProgress?: TransferProgressType;
  errorMessage?: string | null;
  onReset?: () => void;
  isDirectP2P?: boolean;
}

const RECEIVE_STEPS = ['Enter PIN', 'Pair', 'Review', 'Download'];

function getActiveStep(
  sessionState: SessionState,
  hasManifest: boolean,
  hasAccepted: boolean
): number {
  if (sessionState === 'IDLE' || sessionState === 'FAILED') return 0;
  if (sessionState === 'CONNECTING' && !hasManifest) return 1;
  if (sessionState === 'RECEIVER_JOINED' && !hasManifest) return 1;
  if (hasManifest && !hasAccepted && sessionState !== 'COMPLETED') return 2;
  return 3;
}

function getFileIcon(name: string, type: string) {
  const lower = name.toLowerCase();
  if (type.startsWith('image/') || ['png', 'jpg', 'jpeg', 'gif', 'svg', 'webp', 'heic', 'avif'].some(ext => lower.endsWith(ext))) {
    return <FileImage className="w-4 h-4 text-indigo-500" />;
  }
  if (type.startsWith('video/') || ['mp4', 'mkv', 'webm', 'mov', 'avi'].some(ext => lower.endsWith(ext))) {
    return <FileVideo className="w-4 h-4 text-rose-500" />;
  }
  if (type.startsWith('audio/') || ['mp3', 'wav', 'ogg', 'flac', 'm4a'].some(ext => lower.endsWith(ext))) {
    return <FileAudio className="w-4 h-4 text-amber-500" />;
  }
  if (type.startsWith('text/') || ['pdf', 'txt', 'md', 'csv'].some(ext => lower.endsWith(ext))) {
    return <FileText className="w-4 h-4 text-blue-500" />;
  }
  return <File className="w-4 h-4 text-slate-400" />;
}

export const Receive: React.FC<ReceiveProps> = ({
  onBack,
  onJoinSession,
  onAcceptTransfer,
  onDeclineTransfer,
  onCancelTransfer,
  onPauseTransfer,
  onResumeTransfer,
  sessionState = 'IDLE',
  pin: propPin = '',
  incomingManifest = null,
  receivedFiles = [],
  transferProgress,
  errorMessage = null,
  onReset,
  isDirectP2P,
}) => {
  const [pin, setPin] = useState(propPin);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [hasAccepted, setHasAccepted] = useState(false);
  const [previewFile, setPreviewFile] = useState<PreviewableFile | null>(null);
  const [isZipping, setIsZipping] = useState(false);
  const [zipProgressPct, setZipProgressPct] = useState(0);
  const [useDirectDisk, setUseDirectDisk] = useState(false);
  const [availableBytes, setAvailableBytes] = useState<number | null>(null);

  useEffect(() => {
    if (propPin) {
      setPin(propPin);
    }
  }, [propPin]);

  useEffect(() => {
    if (incomingManifest) {
      const supported = isDirectDiskSupported(incomingManifest.totalFiles);
      // Auto-select Direct-to-Disk for >= 100 MiB transfers on supported browsers
      setUseDirectDisk(supported && incomingManifest.totalBytes >= 100 * 1024 * 1024);
      getStorageEstimate().then((est) => {
        if (est) setAvailableBytes(est.availableBytes);
      });
    }
  }, [incomingManifest]);

  const handleJoinWithPin = async (enteredPin: string) => {
    if (enteredPin.length !== 5 || !onJoinSession || isSubmitting) return;
    if (sessionState === 'CONNECTING' || sessionState === 'RECEIVER_JOINED' || sessionState === 'CONNECTED' || sessionState === 'TRANSFERRING') return;
    try {
      setIsSubmitting(true);
      await onJoinSession(enteredPin);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handlePinChange = (newPin: string) => {
    setPin(newPin);
    if (newPin.length === 5) {
      handleJoinWithPin(newPin);
    }
  };

  const handleAccept = async () => {
    let plan: DirectSavePlan | null = null;
    if (useDirectDisk && incomingManifest) {
      plan = await requestDirectSavePlan(incomingManifest.files);
      if (!plan) {
        // User cancelled the OS folder/file picker; let them choose again or toggle off
        return;
      }
    }
    setHasAccepted(true);
    onAcceptTransfer?.(plan);
  };

  const handleJoin = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    handleJoinWithPin(pin);
  };

  const handleDownloadAllZip = async () => {
    if (receivedFiles.length === 0) return;
    try {
      setIsZipping(true);
      setZipProgressPct(0);
      await downloadFilesAsZip(
        receivedFiles,
        `sharepin_${pin || 'files'}.zip`,
        (done, total) => {
          if (total > 0) setZipProgressPct(Math.min(100, Math.round((done / total) * 100)));
        }
      );
    } finally {
      setIsZipping(false);
    }
  };

  const activeStep = getActiveStep(sessionState, Boolean(incomingManifest), hasAccepted);
  const directDiskSupported = incomingManifest
    ? isDirectDiskSupported(incomingManifest.totalFiles)
    : false;
  const allSavedDirectly = receivedFiles.length > 0 && receivedFiles.every((f) => f.savedDirectly);

  return (
    <div className="w-full max-w-2xl mx-auto px-4 py-6 sm:py-8">
      {/* Header Breadcrumb */}
      <div className="flex items-center justify-between mb-4">
        <button
          onClick={onBack}
          className="inline-flex items-center space-x-1.5 text-xs sm:text-sm font-medium text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white transition"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Back to Home</span>
        </button>

        <ConnectionStatus state={sessionState} role="receiver" />
      </div>

      {/* Stepper */}
      <div className="grid grid-cols-4 gap-2 mb-6">
        {RECEIVE_STEPS.map((label, idx) => {
          const isDone = idx < activeStep || sessionState === 'COMPLETED';
          const isCurrent = idx === activeStep && sessionState !== 'COMPLETED';
          return (
            <div key={label} className="flex flex-col items-center">
              <div
                className={`w-full h-1.5 rounded-full mb-1.5 transition-colors ${
                  isDone || isCurrent
                    ? 'bg-emerald-500'
                    : 'bg-slate-200 dark:bg-slate-800'
                }`}
              />
              <span
                className={`text-[11px] font-semibold truncate ${
                  isDone || isCurrent
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : 'text-slate-400 dark:text-slate-500'
                }`}
              >
                {label}
              </span>
            </div>
          );
        })}
      </div>

      {errorMessage && (
        <ErrorMessage
          message={errorMessage}
          onRetry={onReset}
          onHome={onBack}
        />
      )}

      {/* Step 1: PIN Input */}
      {(sessionState === 'IDLE' || sessionState === 'FAILED') && !incomingManifest && (
        <div className="bg-white/95 dark:bg-slate-900/95 border border-slate-200 dark:border-slate-800 rounded-3xl p-6 sm:p-10 shadow-lg backdrop-blur-md text-center">
          <div className="w-14 h-14 rounded-2xl bg-emerald-50 dark:bg-emerald-950/60 text-emerald-600 dark:text-emerald-400 flex items-center justify-center mx-auto mb-4">
            <Download className="w-7 h-7" />
          </div>

          <h2 className="text-2xl sm:text-3xl font-extrabold text-slate-900 dark:text-white">
            Enter 5-Digit PIN
          </h2>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-2 max-w-md mx-auto">
            Type the 5-digit PIN provided by the sender. Leading zeros are preserved.
          </p>

          <form onSubmit={handleJoin} className="mt-8">
            <PinInput
              value={pin}
              onChange={handlePinChange}
              disabled={isSubmitting}
              hasError={Boolean(errorMessage)}
            />

            <div className="mt-8">
              <button
                type="submit"
                disabled={pin.length !== 5 || isSubmitting}
                className={`w-full max-w-xs py-3.5 px-6 rounded-2xl font-bold text-sm sm:text-base shadow-md transition-all ${
                  pin.length === 5 && !isSubmitting
                    ? 'bg-emerald-600 hover:bg-emerald-500 text-white shadow-emerald-600/20 active:scale-95'
                    : 'bg-slate-100 dark:bg-slate-800 text-slate-400 dark:text-slate-500 cursor-not-allowed shadow-none'
                }`}
              >
                {isSubmitting ? 'Joining Session...' : 'Connect & Receive'}
              </button>
            </div>
          </form>

          <div className="mt-8 pt-6 border-t border-slate-100 dark:border-slate-800 flex items-center justify-center space-x-2 text-xs text-slate-400 dark:text-slate-500">
            <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
            <span>End-to-End Encrypted • Direct-to-disk streaming supported</span>
          </div>
        </div>
      )}

      {/* Step 1.5: Connecting In Progress */}
      {sessionState === 'CONNECTING' && !incomingManifest && (
        <div className="bg-white/95 dark:bg-slate-900/95 border border-slate-200 dark:border-slate-800 rounded-3xl p-8 sm:p-10 shadow-lg text-center animate-in fade-in duration-200">
          <div className="w-16 h-16 rounded-2xl bg-emerald-50 dark:bg-emerald-950/60 text-emerald-600 dark:text-emerald-400 flex items-center justify-center mx-auto mb-4 animate-pulse">
            <Clock className="w-8 h-8 animate-spin" />
          </div>

          {(pin || propPin) && (
            <div className="inline-flex items-center space-x-2 bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800/60 text-emerald-800 dark:text-emerald-300 text-xs font-bold px-3.5 py-1.5 rounded-full mb-3">
              <span>Connecting with PIN <strong className="font-mono tracking-wider">{pin || propPin}</strong></span>
            </div>
          )}

          <h3 className="text-xl sm:text-2xl font-black text-slate-900 dark:text-white">
            Connecting to Sender...
          </h3>
          <p className="text-sm text-slate-600 dark:text-slate-400 mt-2 max-w-md mx-auto leading-relaxed">
            Verifying 5-digit PIN and establishing real-time peer session.
          </p>
        </div>
      )}

      {/* Step 2: Waiting for Sender Approval */}
      {sessionState === 'RECEIVER_JOINED' && !incomingManifest && (
        <div className="bg-white/95 dark:bg-slate-900/95 border border-slate-200 dark:border-slate-800 rounded-3xl p-8 sm:p-10 shadow-lg text-center animate-in fade-in duration-200">
          <div className="w-16 h-16 rounded-2xl bg-emerald-50 dark:bg-emerald-950/60 text-emerald-600 dark:text-emerald-400 flex items-center justify-center mx-auto mb-4">
            <CheckCircle2 className="w-9 h-9 animate-in zoom-in-75 duration-200" />
          </div>

          {(pin || propPin) && (
            <div className="inline-flex items-center space-x-2 bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800/60 text-emerald-800 dark:text-emerald-300 text-xs font-bold px-3.5 py-1.5 rounded-full mb-3">
              <Check className="w-3.5 h-3.5" />
              <span>Paired with PIN <strong className="font-mono tracking-wider">{pin || propPin}</strong></span>
            </div>
          )}

          <h3 className="text-xl sm:text-2xl font-black text-slate-900 dark:text-white">
            Connected to Sender!
          </h3>
          <p className="text-sm text-slate-600 dark:text-slate-400 mt-2 max-w-md mx-auto leading-relaxed">
            Your device is paired. Tap <strong className="text-slate-900 dark:text-white font-bold">"Approve & Send"</strong> on the sender's device to begin.
          </p>
          <div className="mt-6 inline-flex items-center space-x-2 text-xs font-semibold text-brand-700 dark:text-brand-300 bg-brand-50 dark:bg-brand-950/60 px-4 py-2 rounded-full border border-brand-200 dark:border-brand-800/60">
            <span className="w-2 h-2 rounded-full bg-brand-600 dark:bg-brand-400 animate-ping" />
            <span>Waiting for sender approval</span>
          </div>
        </div>
      )}

      {/* Step 3: Incoming Manifest Preview */}
      {(sessionState === 'RECEIVER_JOINED' || sessionState === 'CONNECTING') && incomingManifest && !hasAccepted && (
        <div className="bg-white/95 dark:bg-slate-900/95 border-2 border-emerald-500 rounded-3xl p-6 sm:p-8 shadow-xl backdrop-blur-md">
          <div className="text-center mb-5">
            <div className="w-14 h-14 rounded-2xl bg-emerald-50 dark:bg-emerald-950/60 text-emerald-600 dark:text-emerald-400 flex items-center justify-center mx-auto mb-3">
              <FileBox className="w-7 h-7" />
            </div>
            <h3 className="text-xl font-extrabold text-slate-900 dark:text-white">
              Incoming Files
            </h3>
            <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
              Sender is offering {incomingManifest.totalFiles} {incomingManifest.totalFiles === 1 ? 'file' : 'files'} ({formatBytes(incomingManifest.totalBytes)}).
            </p>
            {availableBytes !== null && (
              <p className="text-[11px] text-slate-400 dark:text-slate-500 mt-1 font-mono">
                Estimated browser quota free: {formatBytes(availableBytes)}
              </p>
            )}
          </div>

          <div className="max-h-52 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-2xl p-2 bg-slate-50/70 dark:bg-slate-800/50 mb-5">
            {incomingManifest.files.map((file, idx) => (
              <div key={file.id || idx} className="py-2.5 px-3 flex items-center justify-between text-xs">
                <div className="flex items-center space-x-2.5 truncate max-w-xs">
                  {getFileIcon(file.name, file.type)}
                  <span className="font-medium text-slate-800 dark:text-slate-200 truncate" title={file.path || file.name}>
                    {file.path && file.path !== file.name ? file.path : file.name}
                  </span>
                </div>
                <span className="text-slate-500 dark:text-slate-400 font-mono font-medium">
                  {formatBytes(file.size)}
                </span>
              </div>
            ))}
          </div>

          {/* Direct-to-Disk Storage Selector */}
          {directDiskSupported && (
            <label className="flex items-start space-x-3 p-3.5 rounded-2xl bg-emerald-50/70 dark:bg-emerald-950/40 border border-emerald-200/80 dark:border-emerald-800/60 cursor-pointer mb-5">
              <input
                type="checkbox"
                checked={useDirectDisk}
                onChange={(e) => setUseDirectDisk(e.target.checked)}
                className="mt-0.5 rounded border-emerald-300 text-emerald-600 focus:ring-emerald-500"
              />
              <div className="text-left">
                <div className="flex items-center space-x-1.5 text-xs font-bold text-emerald-900 dark:text-emerald-200">
                  <HardDrive className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                  <span>Stream directly to disk {incomingManifest.totalFiles > 1 ? 'folder' : 'file'}</span>
                </div>
                <p className="text-[11px] text-emerald-700/80 dark:text-emerald-300/80 mt-0.5">
                  Skips temporary browser storage and writes multi-GB files directly to your chosen location with zero duplicate copy.
                </p>
              </div>
            </label>
          )}

          <div className="flex items-center justify-center space-x-3">
            <button
              type="button"
              onClick={handleAccept}
              className="px-6 py-3.5 rounded-2xl bg-emerald-600 hover:bg-emerald-500 active:scale-95 text-white font-bold text-sm shadow-lg shadow-emerald-600/25 transition flex items-center space-x-2"
            >
              {useDirectDisk ? <FolderCheck className="w-4 h-4" /> : <Download className="w-4 h-4" />}
              <span>{useDirectDisk ? 'Choose Location & Receive' : 'Accept & Download'}</span>
            </button>
            <button
              type="button"
              onClick={onDeclineTransfer}
              className="px-5 py-3.5 rounded-2xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 active:scale-95 text-slate-700 dark:text-slate-200 font-semibold text-sm transition"
            >
              Decline
            </button>
          </div>
        </div>
      )}

      {/* Step 4: Connecting / Transferring */}
      {(sessionState === 'CONNECTING' || sessionState === 'CONNECTED' || sessionState === 'TRANSFERRING') && incomingManifest && hasAccepted && (
        <div className="space-y-6">
          {transferProgress ? (
            <TransferProgress
              progress={transferProgress}
              onCancel={onCancelTransfer}
              onPause={onPauseTransfer}
              onResume={onResumeTransfer}
              role="receiver"
              isDirectP2P={isDirectP2P}
            />
          ) : (
            <div className="bg-white/95 dark:bg-slate-900/95 border-2 border-emerald-500 rounded-3xl p-8 text-center shadow-lg">
              <div className="w-14 h-14 rounded-2xl bg-emerald-50 dark:bg-emerald-950/60 text-emerald-600 dark:text-emerald-400 flex items-center justify-center mx-auto mb-4 animate-pulse">
                <Download className="w-7 h-7" />
              </div>
              <h3 className="text-xl font-bold text-slate-900 dark:text-white mb-2">
                Connecting & Receiving...
              </h3>
              <p className="text-sm text-slate-500 dark:text-slate-400 max-w-sm mx-auto">
                Opening parallel peer-to-peer data channels. Your download will start automatically.
              </p>
            </div>
          )}
        </div>
      )}

      {/* Step 5: Completed with Preview & Streaming ZIP */}
      {sessionState === 'COMPLETED' && (
        <div className="bg-white/95 dark:bg-slate-900/95 border border-slate-200 dark:border-slate-800 rounded-3xl p-6 sm:p-8 shadow-lg backdrop-blur-md">
          <div className="w-16 h-16 rounded-full bg-emerald-100 dark:bg-emerald-950/70 text-emerald-600 dark:text-emerald-400 flex items-center justify-center mx-auto mb-4">
            <Check className="w-8 h-8" />
          </div>
          <h3 className="text-2xl font-extrabold text-slate-900 dark:text-white text-center">
            Files Received!
          </h3>
          <p className="text-sm text-slate-600 dark:text-slate-400 mt-2 text-center">
            {allSavedDirectly
              ? 'Streamed directly to your chosen disk location'
              : 'Saved to your device'}
            {transferProgress?.averageSpeedBps
              ? ` at ${formatSpeed(transferProgress.averageSpeedBps)} avg`
              : ''}.
          </p>

          {receivedFiles.length > 0 && (
            <div className="mt-6 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden divide-y divide-slate-100 dark:divide-slate-800 bg-slate-50/50 dark:bg-slate-800/40">
              <div className="px-4 py-2.5 bg-slate-100/70 dark:bg-slate-800/80 text-xs font-semibold text-slate-600 dark:text-slate-300 flex items-center justify-between">
                <span>Received Files ({receivedFiles.length})</span>
                <span>Actions</span>
              </div>
              <div className="max-h-56 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
                {receivedFiles.map((file, idx) => (
                  <div key={`${file.name}-${idx}`} className="px-4 py-2.5 flex items-center justify-between text-xs hover:bg-white dark:hover:bg-slate-800/70 transition">
                    <div className="flex items-center space-x-2.5 truncate max-w-xs sm:max-w-sm">
                      {getFileIcon(file.name, file.type)}
                      <div className="truncate">
                        <p className="font-medium text-slate-800 dark:text-slate-100 truncate" title={file.name}>
                          {file.name}
                        </p>
                        <p className="text-[11px] text-slate-400 dark:text-slate-500 font-mono">
                          {formatBytes(file.size)}
                          {file.savedDirectly && ' • Saved to disk'}
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center space-x-1.5">
                      <button
                        type="button"
                        onClick={() => FileTransferService.triggerDownload(file.blob, file.name)}
                        className="p-1.5 rounded-lg text-slate-500 dark:text-slate-400 hover:text-emerald-600 dark:hover:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/50 transition"
                        title="Save copy"
                        aria-label={`Download ${file.name}`}
                      >
                        <Download className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setPreviewFile(file)}
                        className="p-1.5 rounded-lg text-slate-500 dark:text-slate-400 hover:text-brand-600 dark:hover:text-brand-400 hover:bg-brand-50 dark:hover:bg-brand-950/50 transition"
                        title="Preview file in browser"
                        aria-label={`Preview ${file.name}`}
                      >
                        <Eye className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="mt-6 flex flex-col sm:flex-row items-center justify-center gap-3">
            {receivedFiles.length > 1 && (
              <button
                type="button"
                onClick={handleDownloadAllZip}
                disabled={isZipping}
                className="w-full sm:w-auto inline-flex items-center justify-center space-x-2 px-5 py-3 rounded-xl bg-slate-800 dark:bg-slate-700 hover:bg-slate-700 dark:hover:bg-slate-600 active:scale-95 text-white font-semibold text-xs shadow transition"
              >
                <Archive className="w-4 h-4 text-brand-400" />
                <span>
                  {isZipping ? `Bundling ZIP (${zipProgressPct}%)...` : 'Download All as ZIP'}
                </span>
              </button>
            )}

            <button
              onClick={onReset}
              className="w-full sm:w-auto inline-flex items-center justify-center space-x-2 px-5 py-3 rounded-xl bg-brand-600 hover:bg-brand-500 text-white font-semibold text-xs shadow transition active:scale-95"
            >
              <RotateCcw className="w-4 h-4" />
              <span>Receive Another File</span>
            </button>
          </div>
        </div>
      )}

      <FilePreviewModal
        file={previewFile}
        onClose={() => setPreviewFile(null)}
      />
    </div>
  );
};
