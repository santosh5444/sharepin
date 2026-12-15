import React from 'react';
import {
  Upload,
  Download,
  ShieldCheck,
  HardDrive,
  KeyRound,
  ArrowRight,
  Zap,
  Sparkles,
} from 'lucide-react';

interface HomeProps {
  onSelectSend: () => void;
  onSelectReceive: () => void;
}

export const Home: React.FC<HomeProps> = ({ onSelectSend, onSelectReceive }) => {
  return (
    <div className="w-full max-w-5xl mx-auto px-4 py-8 sm:py-14">
      {/* Hero Header */}
      <div className="text-center max-w-2xl mx-auto mb-10 sm:mb-14">
        <div className="inline-flex items-center space-x-2 px-3.5 py-1.5 rounded-full bg-white/90 dark:bg-slate-900/90 border border-slate-200/80 dark:border-slate-800 shadow-sm text-slate-700 dark:text-slate-300 text-xs sm:text-sm font-medium mb-6 backdrop-blur-md">
          <Sparkles className="w-3.5 h-3.5 text-brand-500" />
          <span>4× Parallel WebRTC • Direct-to-Disk Streaming • 5-Digit PIN</span>
        </div>

        <h1 className="text-4xl sm:text-6xl font-extrabold text-slate-900 dark:text-white tracking-tight leading-[1.1]">
          Share files. <br className="hidden sm:inline" />
          <span className="text-transparent bg-clip-text bg-gradient-to-r from-brand-600 via-sky-500 to-emerald-500 dark:from-brand-400 dark:via-sky-400 dark:to-emerald-400">
            Not your storage.
          </span>
        </h1>

        <p className="mt-4 text-base sm:text-lg text-slate-600 dark:text-slate-400 leading-relaxed">
          Stream gigabytes of documents, videos, and entire folders directly browser-to-browser
          with zero cloud uploads and zero RAM bloat.
        </p>
      </div>

      {/* Main Action Cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6 max-w-3xl mx-auto mb-14">
        {/* Send Card */}
        <button
          type="button"
          onClick={onSelectSend}
          className="text-left group relative bg-white/90 dark:bg-slate-900/90 backdrop-blur-md border-2 border-slate-200/80 dark:border-slate-800 hover:border-brand-500 dark:hover:border-brand-400 rounded-3xl p-7 sm:p-9 shadow-sm hover:shadow-2xl hover:shadow-brand-500/10 hover:-translate-y-0.5 transition-all duration-300 cursor-pointer flex flex-col justify-between"
        >
          <div>
            <div className="flex items-center justify-between mb-6">
              <div className="w-14 h-14 rounded-2xl bg-gradient-to-br from-brand-50 to-sky-100 dark:from-brand-950 dark:to-sky-900/60 text-brand-600 dark:text-brand-400 group-hover:from-brand-600 group-hover:to-brand-500 group-hover:text-white transition-all flex items-center justify-center shadow-sm">
                <Upload className="w-7 h-7" />
              </div>
              <span className="text-[11px] font-bold uppercase tracking-wider px-2.5 py-1 rounded-full bg-brand-50 dark:bg-brand-950/60 text-brand-700 dark:text-brand-300 border border-brand-100 dark:border-brand-800/60">
                Sender
              </span>
            </div>

            <h2 className="text-2xl font-extrabold text-slate-900 dark:text-white group-hover:text-brand-600 dark:group-hover:text-brand-400 transition-colors">
              Send Files
            </h2>
            <p className="mt-2 text-sm text-slate-500 dark:text-slate-400 leading-relaxed">
              Drop files or entire folders to generate a temporary 5-digit PIN & QR code. Nothing leaves your device until you approve.
            </p>
          </div>

          <div className="mt-7 pt-5 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between text-sm font-semibold text-brand-600 dark:text-brand-400">
            <span>Choose files & create PIN</span>
            <ArrowRight className="w-4 h-4 group-hover:translate-x-1.5 transition-transform" />
          </div>
        </button>

        {/* Receive Card */}
        <button
          type="button"
          onClick={onSelectReceive}
          className="text-left group relative bg-white/90 dark:bg-slate-900/90 backdrop-blur-md border-2 border-slate-200/80 dark:border-slate-800 hover:border-emerald-500 dark:hover:border-emerald-400 rounded-3xl p-7 sm:p-9 shadow-sm hover:shadow-2xl hover:shadow-emerald-500/10 hover:-translate-y-0.5 transition-all duration-300 cursor-pointer flex flex-col justify-between"
        >
          <div>
            <div className="flex items-center justify-between mb-6">
              <div className="w-14 h-14 rounded-2xl bg-gradient-to-br from-emerald-50 to-teal-100 dark:from-emerald-950 dark:to-teal-900/60 text-emerald-600 dark:text-emerald-400 group-hover:from-emerald-600 group-hover:to-emerald-500 group-hover:text-white transition-all flex items-center justify-center shadow-sm">
                <Download className="w-7 h-7" />
              </div>
              <span className="text-[11px] font-bold uppercase tracking-wider px-2.5 py-1 rounded-full bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border border-emerald-100 dark:border-emerald-800/60">
                Receiver
              </span>
            </div>

            <h2 className="text-2xl font-extrabold text-slate-900 dark:text-white group-hover:text-emerald-600 dark:group-hover:text-emerald-400 transition-colors">
              Receive Files
            </h2>
            <p className="mt-2 text-sm text-slate-500 dark:text-slate-400 leading-relaxed">
              Got a 5-digit PIN or QR code? Connect directly and stream multi-GB files straight to your local disk storage.
            </p>
          </div>

          <div className="mt-7 pt-5 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between text-sm font-semibold text-emerald-600 dark:text-emerald-400">
            <span>Enter 5-digit PIN</span>
            <ArrowRight className="w-4 h-4 group-hover:translate-x-1.5 transition-transform" />
          </div>
        </button>
      </div>

      {/* Feature / Architecture Guarantees */}
      <div className="border-t border-slate-200/80 dark:border-slate-800/80 pt-10">
        <h3 className="text-xs font-bold uppercase tracking-wider text-slate-400 dark:text-slate-500 text-center mb-7">
          Engineered for multi-gigabit speed & large-file safety
        </h3>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="flex items-start space-x-3 p-4 rounded-2xl bg-white/75 dark:bg-slate-900/75 border border-slate-200/60 dark:border-slate-800/80 backdrop-blur-sm">
            <div className="p-2 rounded-xl bg-amber-50 dark:bg-amber-950/60 text-amber-600 dark:text-amber-400 flex-shrink-0">
              <Zap className="w-5 h-5" />
            </div>
            <div>
              <h4 className="text-sm font-bold text-slate-800 dark:text-slate-100">4× Parallel Lanes</h4>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 leading-relaxed">
                Striped WebRTC channels & 4-chunk read-ahead keep local Wi-Fi and 5G pipes saturated.
              </p>
            </div>
          </div>

          <div className="flex items-start space-x-3 p-4 rounded-2xl bg-white/75 dark:bg-slate-900/75 border border-slate-200/60 dark:border-slate-800/80 backdrop-blur-sm">
            <div className="p-2 rounded-xl bg-emerald-50 dark:bg-emerald-950/60 text-emerald-600 dark:text-emerald-400 flex-shrink-0">
              <HardDrive className="w-5 h-5" />
            </div>
            <div>
              <h4 className="text-sm font-bold text-slate-800 dark:text-slate-100">Direct-to-Disk</h4>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 leading-relaxed">
                Streams multi-GB files straight to disk or OPFS SyncWorker without eating browser RAM.
              </p>
            </div>
          </div>

          <div className="flex items-start space-x-3 p-4 rounded-2xl bg-white/75 dark:bg-slate-900/75 border border-slate-200/60 dark:border-slate-800/80 backdrop-blur-sm">
            <div className="p-2 rounded-xl bg-brand-50 dark:bg-brand-950/60 text-brand-600 dark:text-brand-400 flex-shrink-0">
              <KeyRound className="w-5 h-5" />
            </div>
            <div>
              <h4 className="text-sm font-bold text-slate-800 dark:text-slate-100">3-Minute PIN & QR</h4>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 leading-relaxed">
                Ephemeral 5-digit PINs expire automatically and pair one sender with one receiver.
              </p>
            </div>
          </div>

          <div className="flex items-start space-x-3 p-4 rounded-2xl bg-white/75 dark:bg-slate-900/75 border border-slate-200/60 dark:border-slate-800/80 backdrop-blur-sm">
            <div className="p-2 rounded-xl bg-indigo-50 dark:bg-indigo-950/60 text-indigo-600 dark:text-indigo-400 flex-shrink-0">
              <ShieldCheck className="w-5 h-5" />
            </div>
            <div>
              <h4 className="text-sm font-bold text-slate-800 dark:text-slate-100">Sender Approval</h4>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 leading-relaxed">
                Explicit sender & receiver confirmation plus streaming SHA-256 integrity checks.
              </p>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
