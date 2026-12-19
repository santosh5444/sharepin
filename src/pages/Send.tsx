import React, { useState, useEffect } from 'react';
import QRCode from 'qrcode';
import { FilePicker } from '../components/FilePicker';
import { FileList } from '../components/FileList';
import { ConnectionStatus } from '../components/ConnectionStatus';
import { TransferProgress } from '../components/TransferProgress';
import { ErrorMessage } from '../components/ErrorMessage';
import { SessionState } from '../types/session';
import { TransferProgress as TransferProgressType } from '../types/transfer';
import { formatBytes, formatSpeed } from '../utils/formatBytes';
import {
  createTextSnippetFile,
  extractFilesFromClipboardData,
  readClipboardAsFiles,
} from '../utils/clipboardHelpers';
import {
  Copy,
  Check,
  Clock,
  UserCheck,
  ArrowLeft,
  RotateCcw,
  QrCode,
  Link2,
  Sparkles,
  ClipboardPaste,
  FileText,
  Plus,
} from 'lucide-react';
import { QRCodeModal } from '../components/QRCodeModal';

interface SendProps {
  onBack: () => void;
  initialFiles?: File[];
  onCreateSession?: (files: File[]) => Promise<{ pin: string; expiresAt: number }>;
  onApproveTransfer?: () => void;
  onRejectTransfer?: () => void;
  onCancelTransfer?: () => void;
  onPauseTransfer?: () => void;
  onResumeTransfer?: () => void;
  sessionState?: SessionState;
  pin?: string;
  expiresAt?: number;
  transferProgress?: TransferProgressType;
  errorMessage?: string | null;
  onReset?: () => void;
  isDirectP2P?: boolean;
}

const SEND_STEPS = ['Select Files', 'Share PIN', 'Approve', 'Transfer'];

function getActiveStep(sessionState: SessionState): number {
  switch (sessionState) {
    case 'IDLE':
      return 0;
    case 'CREATING':
    case 'WAITING_FOR_RECEIVER':
      return 1;
    case 'RECEIVER_JOINED':
      return 2;
    default:
      return 3;
  }
}

export const Send: React.FC<SendProps> = ({
  onBack,
  initialFiles,
  onCreateSession,
  onApproveTransfer,
  onRejectTransfer,
  onCancelTransfer,
  onPauseTransfer,
  onResumeTransfer,
  sessionState = 'IDLE',
  pin = '',
  expiresAt = 0,
  transferProgress,
  errorMessage = null,
  onReset,
  isDirectP2P,
}) => {
  const [selectedFiles, setSelectedFiles] = useState<File[]>(() => initialFiles || []);
  const [copiedPin, setCopiedPin] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [showQrModal, setShowQrModal] = useState(false);
  const [inlineQrUrl, setInlineQrUrl] = useState<string>('');
  const [timeLeftSeconds, setTimeLeftSeconds] = useState<number>(180);
  const [showTextComposer, setShowTextComposer] = useState(false);
  const [snippetText, setSnippetText] = useState('');
  const [pasteNotice, setPasteNotice] = useState<string | null>(null);

  useEffect(() => {
    if (initialFiles && initialFiles.length > 0) {
      setSelectedFiles((prev) => (prev.length === 0 ? initialFiles : prev));
    }
  }, [initialFiles]);

  // Ctrl+V / Cmd+V clipboard paste support on Send screen
  useEffect(() => {
    if (sessionState !== 'IDLE') return;

    const handleWindowPaste = (e: ClipboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isTextField =
        target &&
        (target.tagName === 'TEXTAREA' ||
          target.tagName === 'INPUT' ||
          target.isContentEditable);

      const { files, text } = extractFilesFromClipboardData(e.clipboardData);

      if (files.length > 0) {
        e.preventDefault();
        setSelectedFiles((prev) => [...prev, ...files]);
        setPasteNotice(`Added ${files.length} pasted ${files.length === 1 ? 'file' : 'files'}`);
        setTimeout(() => setPasteNotice(null), 2500);
        return;
      }

      if (!isTextField && text && text.trim()) {
        e.preventDefault();
        const snippetFile = createTextSnippetFile(text);
        setSelectedFiles((prev) => [...prev, snippetFile]);
        setPasteNotice(`Added clipboard text (${snippetFile.name})`);
        setTimeout(() => setPasteNotice(null), 2500);
      }
    };

    window.addEventListener('paste', handleWindowPaste);
    return () => window.removeEventListener('paste', handleWindowPaste);
  }, [sessionState]);

  useEffect(() => {
    if (!expiresAt || sessionState === 'IDLE' || sessionState === 'EXPIRED' || sessionState === 'COMPLETED') {
      return;
    }

    const interval = setInterval(() => {
      const remainingMs = expiresAt - Date.now();
      const remainingSec = Math.max(0, Math.floor(remainingMs / 1000));
      setTimeLeftSeconds(remainingSec);
    }, 500);

    return () => clearInterval(interval);
  }, [expiresAt, sessionState]);

  useEffect(() => {
    if (pin && (sessionState === 'WAITING_FOR_RECEIVER' || sessionState === 'CREATING')) {
      const shareUrl = `${window.location.origin}/?pin=${encodeURIComponent(pin)}`;
      QRCode.toDataURL(shareUrl, {
        width: 180,
        margin: 1,
        color: { dark: '#0f172a', light: '#ffffff' },
      })
        .then(setInlineQrUrl)
        .catch(() => {});
    }
  }, [pin, sessionState]);

  useEffect(() => {
    if (sessionState === 'RECEIVER_JOINED' || sessionState === 'TRANSFERRING' || sessionState === 'CONNECTING') {
      setShowQrModal(false);
    }
  }, [sessionState]);

  const handleFilesSelected = (newFiles: File[]) => {
    setSelectedFiles((prev) => [...prev, ...newFiles]);
  };

  const handleRemoveFile = (index: number) => {
    setSelectedFiles((prev) => prev.filter((_, i) => i !== index));
  };

  const handleClearAll = () => {
    setSelectedFiles([]);
  };

  const handleClipboardButton = async () => {
    const pasted = await readClipboardAsFiles();
    if (pasted.length > 0) {
      setSelectedFiles((prev) => [...prev, ...pasted]);
      setPasteNotice(`Added ${pasted.length} item${pasted.length > 1 ? 's' : ''} from clipboard`);
      setTimeout(() => setPasteNotice(null), 2500);
    } else {
      setShowTextComposer(true);
    }
  };

  const handleAddSnippet = () => {
    if (!snippetText.trim()) return;
    const file = createTextSnippetFile(snippetText);
    setSelectedFiles((prev) => [...prev, file]);
    setSnippetText('');
    setShowTextComposer(false);
    setPasteNotice(`Added ${file.name}`);
    setTimeout(() => setPasteNotice(null), 2500);
  };

  const handleCopyPin = async () => {
    if (!pin) return;
    try {
      await navigator.clipboard.writeText(pin);
    } catch {}
    setCopiedPin(true);
    setTimeout(() => setCopiedPin(false), 2000);
  };

  const handleCopyLink = async () => {
    if (!pin) return;
    const url = `${window.location.origin}/?pin=${encodeURIComponent(pin)}`;
    try {
      await navigator.clipboard.writeText(url);
    } catch {}
    setCopiedLink(true);
    setTimeout(() => setCopiedLink(false), 2000);
  };

  const handleStartSession = async () => {
    if (selectedFiles.length === 0 || !onCreateSession) return;
    await onCreateSession(selectedFiles);
  };

  const totalBytes = selectedFiles.reduce((acc, f) => acc + f.size, 0);
  const activeStep = getActiveStep(sessionState);
  const countdownPct = Math.min(100, Math.max(0, (timeLeftSeconds / 180) * 100));

  const formatCountdown = (seconds: number) => {
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    return `${mins}:${secs.toString().padStart(2, '0')}`;
  };

  return (
    <div className="w-full max-w-2xl mx-auto px-4 py-6 sm:py-8">
      {/* Top Header / Breadcrumb */}
      <div className="flex items-center justify-between mb-4">
        <button
          onClick={onBack}
          className="inline-flex items-center space-x-1.5 text-xs sm:text-sm font-medium text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white transition"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Back to Home</span>
        </button>

        <ConnectionStatus state={sessionState} role="sender" />
      </div>

      {/* Stepper */}
      <div className="grid grid-cols-4 gap-2 mb-6">
        {SEND_STEPS.map((label, idx) => {
          const isDone = idx < activeStep || sessionState === 'COMPLETED';
          const isCurrent = idx === activeStep && sessionState !== 'COMPLETED';
          return (
            <div key={label} className="flex flex-col items-center">
              <div
                className={`w-full h-1.5 rounded-full mb-1.5 transition-colors ${
                  isDone
                    ? 'bg-emerald-500'
                    : isCurrent
                    ? 'bg-brand-600 dark:bg-brand-400'
                    : 'bg-slate-200 dark:bg-slate-800'
                }`}
              />
              <span
                className={`text-[11px] font-semibold truncate ${
                  isDone
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : isCurrent
                    ? 'text-brand-600 dark:text-brand-400'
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

      {/* Step 1: File Selection */}
      {sessionState === 'IDLE' && (
        <div className="space-y-5">
          <div className="text-center mb-4">
            <h2 className="text-2xl sm:text-3xl font-extrabold text-slate-900 dark:text-white">
              Select files to send
            </h2>
            <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
              Drop files or entire folders. Streamed directly peer-to-peer with zero size cap.
            </p>
          </div>

          <FilePicker onFilesSelected={handleFilesSelected} />

          {/* Quick Clipboard Paste & Text/Link Drop */}
          <div className="flex flex-wrap items-center justify-between gap-2 px-1">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleClipboardButton}
                className="inline-flex items-center space-x-1.5 px-3 py-1.5 rounded-xl bg-white/90 dark:bg-slate-900/90 border border-slate-200 dark:border-slate-700 hover:border-brand-300 dark:hover:border-brand-700 text-xs font-semibold text-slate-700 dark:text-slate-200 shadow-sm transition active:scale-95"
              >
                <ClipboardPaste className="w-3.5 h-3.5 text-brand-600 dark:text-brand-400" />
                <span>Paste Clipboard (Ctrl+V)</span>
              </button>

              <button
                type="button"
                onClick={() => setShowTextComposer((v) => !v)}
                className="inline-flex items-center space-x-1.5 px-3 py-1.5 rounded-xl bg-white/90 dark:bg-slate-900/90 border border-slate-200 dark:border-slate-700 hover:border-emerald-300 dark:hover:border-emerald-700 text-xs font-semibold text-slate-700 dark:text-slate-200 shadow-sm transition active:scale-95"
              >
                <FileText className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                <span>{showTextComposer ? 'Hide Text Drop' : 'Send Text / Link'}</span>
              </button>
            </div>

            {pasteNotice && (
              <span className="text-xs font-semibold text-emerald-600 dark:text-emerald-400 animate-in fade-in duration-150">
                {pasteNotice}
              </span>
            )}
          </div>

          {showTextComposer && (
            <div className="bg-white/95 dark:bg-slate-900/95 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 shadow-sm space-y-3">
              <textarea
                rows={3}
                value={snippetText}
                onChange={(e) => setSnippetText(e.target.value)}
                placeholder="Paste links, code snippets, or quick notes to send..."
                className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 p-3 text-xs sm:text-sm text-slate-800 dark:text-slate-100 placeholder-slate-400 outline-none focus:border-brand-500 font-mono"
              />
              <div className="flex items-center justify-end space-x-2">
                <button
                  type="button"
                  onClick={() => setShowTextComposer(false)}
                  className="px-3 py-1.5 text-xs font-semibold text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleAddSnippet}
                  disabled={!snippetText.trim()}
                  className="inline-flex items-center space-x-1 px-4 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white text-xs font-semibold transition"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Add Snippet</span>
                </button>
              </div>
            </div>
          )}

          <FileList
            files={selectedFiles}
            onRemoveFile={handleRemoveFile}
            onClearAll={handleClearAll}
          />

          {selectedFiles.length > 0 && (
            <div className="pt-2">
              <button
                type="button"
                onClick={handleStartSession}
                className="w-full py-4 px-6 rounded-2xl bg-gradient-to-r from-brand-600 to-brand-500 hover:from-brand-500 hover:to-brand-400 active:scale-[0.99] text-white font-bold text-base sm:text-lg shadow-lg shadow-brand-600/25 transition-all flex flex-wrap items-center justify-center gap-2.5"
              >
                <Sparkles className="w-5 h-5" />
                <span>Generate 5-Digit PIN</span>
                <span className="text-xs px-2.5 py-0.5 rounded-full bg-white/20 font-mono">
                  {selectedFiles.length} {selectedFiles.length === 1 ? 'file' : 'files'} • {formatBytes(totalBytes)}
                </span>
              </button>
            </div>
          )}
        </div>
      )}

      {/* Step 2: PIN Generated - Waiting for Receiver */}
      {(sessionState === 'WAITING_FOR_RECEIVER' || sessionState === 'CREATING') && (
        <div className="bg-white/95 dark:bg-slate-900/95 border border-slate-200 dark:border-slate-800 rounded-3xl p-6 sm:p-9 shadow-lg backdrop-blur-md text-center">
          <span className="text-xs font-bold uppercase tracking-wider text-slate-400 dark:text-slate-500 block mb-3">
            Share this temporary PIN or scan QR
          </span>

          {/* Digit tiles */}
          <div className="flex items-center justify-center gap-2 sm:gap-3 my-4">
            {(pin || '-----').split('').map((char, idx) => (
              <div
                key={idx}
                className="w-12 h-14 sm:w-14 sm:h-16 rounded-2xl bg-slate-50 dark:bg-slate-800 border-2 border-brand-200 dark:border-brand-800 flex items-center justify-center font-mono text-3xl sm:text-4xl font-black text-brand-700 dark:text-brand-300 shadow-inner select-all"
              >
                {char}
              </div>
            ))}
          </div>

          {/* Quick Copy & QR Actions */}
          <div className="flex flex-wrap items-center justify-center gap-2.5 mt-4 mb-6">
            <button
              type="button"
              onClick={handleCopyPin}
              className="inline-flex items-center space-x-1.5 px-4 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-semibold transition active:scale-95"
            >
              {copiedPin ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copiedPin ? 'PIN Copied!' : 'Copy PIN'}</span>
            </button>
            <button
              type="button"
              onClick={handleCopyLink}
              className="inline-flex items-center space-x-1.5 px-4 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-semibold transition active:scale-95"
            >
              {copiedLink ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Link2 className="w-3.5 h-3.5" />}
              <span>{copiedLink ? 'Link Copied!' : 'Copy Direct Link'}</span>
            </button>
            <button
              type="button"
              onClick={() => setShowQrModal(true)}
              className="inline-flex items-center space-x-1.5 px-4 py-2 rounded-xl bg-brand-50 dark:bg-brand-950/60 hover:bg-brand-100 dark:hover:bg-brand-900/60 text-brand-700 dark:text-brand-300 border border-brand-200/70 dark:border-brand-800/70 text-xs font-semibold transition active:scale-95"
            >
              <QrCode className="w-3.5 h-3.5" />
              <span>Enlarge QR</span>
            </button>
          </div>

          {/* Inline QR preview + countdown */}
          {inlineQrUrl && (
            <div className="inline-block p-3 bg-white rounded-2xl border border-slate-200 shadow-sm mb-5">
              <img src={inlineQrUrl} alt={`QR Code for PIN ${pin}`} className="w-36 h-36 rounded-lg" />
            </div>
          )}

          <QRCodeModal
            pin={pin}
            isOpen={showQrModal}
            onClose={() => setShowQrModal(false)}
          />

          {/* Expiry Countdown Bar */}
          <div className="max-w-xs mx-auto mb-5">
            <div className="flex items-center justify-between text-xs text-slate-600 dark:text-slate-400 mb-1.5">
              <span className="inline-flex items-center space-x-1">
                <Clock className="w-3.5 h-3.5 text-amber-500" />
                <span>Expires in</span>
              </span>
              <span className="font-mono font-bold text-amber-700 dark:text-amber-300">
                {formatCountdown(timeLeftSeconds)}
              </span>
            </div>
            <div className="w-full h-1.5 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
              <div
                className="h-1.5 rounded-full bg-amber-500 transition-all duration-500"
                style={{ width: `${countdownPct}%` }}
              />
            </div>
          </div>

          <div className="max-w-md mx-auto p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200/80 dark:border-slate-700/60 text-xs text-slate-500 dark:text-slate-400 leading-relaxed mb-5">
            Open <strong className="text-slate-700 dark:text-slate-200">SharePin</strong> on the receiving device and enter this PIN or scan the QR code.
          </div>

          <button
            type="button"
            onClick={onReset}
            className="text-xs font-semibold text-slate-500 dark:text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 transition"
          >
            Cancel session
          </button>
        </div>
      )}

      {/* Step 3: Receiver Joined - Sender Approval Step */}
      {sessionState === 'RECEIVER_JOINED' && (
        <div className="bg-white/95 dark:bg-slate-900/95 border-2 border-brand-500 rounded-3xl p-6 sm:p-9 shadow-xl text-center animate-in zoom-in-95 duration-200">
          <div className="w-16 h-16 rounded-2xl bg-brand-50 dark:bg-brand-950/60 text-brand-600 dark:text-brand-400 flex items-center justify-center mx-auto mb-4">
            <UserCheck className="w-8 h-8 animate-bounce" />
          </div>

          <h3 className="text-2xl font-black text-slate-900 dark:text-white">
            Recipient is ready!
          </h3>
          <p className="text-sm text-slate-600 dark:text-slate-400 mt-2 max-w-md mx-auto">
            Device paired with PIN{' '}
            <span className="font-mono font-bold text-brand-700 dark:text-brand-300 bg-brand-50 dark:bg-brand-950/60 px-2 py-0.5 rounded border border-brand-200 dark:border-brand-800">
              {pin}
            </span>{' '}
            and requested:
          </p>

          <div className="my-5 p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 text-sm font-semibold text-slate-800 dark:text-slate-100 max-w-sm mx-auto">
            {selectedFiles.length} {selectedFiles.length === 1 ? 'file' : 'files'} • {formatBytes(totalBytes)}
          </div>

          <div className="flex items-center justify-center space-x-3">
            <button
              type="button"
              onClick={onApproveTransfer}
              className="px-8 py-3.5 rounded-2xl bg-brand-600 hover:bg-brand-500 active:scale-95 text-white font-extrabold text-base shadow-lg shadow-brand-600/30 transition"
            >
              Approve & Send
            </button>
            <button
              type="button"
              onClick={onRejectTransfer}
              className="px-5 py-3.5 rounded-2xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 active:scale-95 text-slate-700 dark:text-slate-200 font-semibold text-sm transition"
            >
              Decline
            </button>
          </div>
        </div>
      )}

      {/* Step 4: Transferring or Connected */}
      {(sessionState === 'CONNECTING' || sessionState === 'CONNECTED' || sessionState === 'TRANSFERRING') && (
        <div className="space-y-6">
          {transferProgress ? (
            <TransferProgress
              progress={transferProgress}
              onCancel={onCancelTransfer}
              onPause={onPauseTransfer}
              onResume={onResumeTransfer}
              role="sender"
              isDirectP2P={isDirectP2P}
            />
          ) : (
            <div className="bg-white/95 dark:bg-slate-900/95 border-2 border-brand-500 rounded-3xl p-8 text-center shadow-lg">
              <div className="w-14 h-14 rounded-2xl bg-brand-50 dark:bg-brand-950/60 text-brand-600 dark:text-brand-400 flex items-center justify-center mx-auto mb-4 animate-pulse">
                <Clock className="w-7 h-7 animate-spin" />
              </div>
              <h3 className="text-xl font-bold text-slate-900 dark:text-white mb-2">
                Connecting & Preparing Transfer...
              </h3>
              <p className="text-sm text-slate-500 dark:text-slate-400 max-w-sm mx-auto">
                Waiting for recipient to confirm download. Streaming will begin at full speed immediately.
              </p>
            </div>
          )}
        </div>
      )}

      {/* Step 5: Completed */}
      {sessionState === 'COMPLETED' && (
        <div className="bg-white/95 dark:bg-slate-900/95 border border-slate-200 dark:border-slate-800 rounded-3xl p-8 text-center shadow-lg">
          <div className="w-16 h-16 rounded-full bg-emerald-100 dark:bg-emerald-950/70 text-emerald-600 dark:text-emerald-400 flex items-center justify-center mx-auto mb-4">
            <Check className="w-8 h-8" />
          </div>
          <h3 className="text-2xl font-extrabold text-slate-900 dark:text-white">
            Transfer Completed!
          </h3>
          <p className="text-sm text-slate-600 dark:text-slate-400 mt-2">
            Sent {selectedFiles.length} {selectedFiles.length === 1 ? 'file' : 'files'} ({formatBytes(totalBytes)}) directly to recipient
            {transferProgress?.averageSpeedBps ? ` at ${formatSpeed(transferProgress.averageSpeedBps)} avg` : ''}.
          </p>

          <div className="mt-8 flex items-center justify-center">
            <button
              onClick={onReset}
              className="inline-flex items-center space-x-2 px-6 py-3 rounded-xl bg-brand-600 text-white font-semibold text-sm shadow hover:bg-brand-500 transition active:scale-95"
            >
              <RotateCcw className="w-4 h-4" />
              <span>Send More Files</span>
            </button>
          </div>
        </div>
      )}

      {/* Step 6: Expired */}
      {sessionState === 'EXPIRED' && (
        <div className="bg-white/95 dark:bg-slate-900/95 border border-amber-200 dark:border-amber-800/60 rounded-3xl p-8 text-center shadow-lg">
          <div className="w-16 h-16 rounded-full bg-amber-100 dark:bg-amber-950/70 text-amber-600 dark:text-amber-400 flex items-center justify-center mx-auto mb-4">
            <Clock className="w-8 h-8" />
          </div>
          <h3 className="text-xl font-bold text-slate-900 dark:text-white">PIN Expired</h3>
          <p className="text-sm text-slate-600 dark:text-slate-400 mt-2 max-w-md mx-auto">
            The 3-minute joining window for PIN <span className="font-mono font-bold">{pin}</span> has elapsed.
          </p>

          <div className="mt-6">
            <button
              onClick={onReset}
              className="inline-flex items-center space-x-2 px-5 py-2.5 rounded-xl bg-brand-600 text-white font-semibold text-sm shadow hover:bg-brand-500 transition"
            >
              <RotateCcw className="w-4 h-4" />
              <span>Create New PIN</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
