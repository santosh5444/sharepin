import React from 'react';
import { SessionState } from '../types/session';
import { CheckCircle2, AlertCircle, Loader2, Clock, XCircle, ArrowRightLeft } from 'lucide-react';

interface ConnectionStatusProps {
  state: SessionState;
  role?: 'sender' | 'receiver';
}

export const ConnectionStatus: React.FC<ConnectionStatusProps> = ({ state, role }) => {
  switch (state) {
    case 'WAITING_FOR_RECEIVER':
      return (
        <div className="flex items-center space-x-2 px-3 py-1.5 rounded-full bg-amber-50 dark:bg-amber-950/60 border border-amber-200 dark:border-amber-800/60 text-amber-800 dark:text-amber-300 text-xs font-medium">
          <Clock className="w-3.5 h-3.5 animate-spin" />
          <span>Waiting for recipient</span>
        </div>
      );

    case 'RECEIVER_JOINED':
      return (
        <div className="flex items-center space-x-2 px-3 py-1.5 rounded-full bg-blue-50 dark:bg-blue-950/60 border border-blue-200 dark:border-blue-800/60 text-blue-800 dark:text-blue-300 text-xs font-medium">
          <span className="w-2 h-2 rounded-full bg-blue-600 dark:bg-blue-400 animate-ping" />
          <span>Paired • Awaiting approval</span>
        </div>
      );

    case 'CONNECTING':
      return (
        <div className="flex items-center space-x-2 px-3 py-1.5 rounded-full bg-indigo-50 dark:bg-indigo-950/60 border border-indigo-200 dark:border-indigo-800/60 text-indigo-800 dark:text-indigo-300 text-xs font-medium">
          <Loader2 className="w-3.5 h-3.5 animate-spin text-indigo-600 dark:text-indigo-400" />
          <span>Establishing P2P link...</span>
        </div>
      );

    case 'CONNECTED':
      return (
        <div className="flex items-center space-x-2 px-3 py-1.5 rounded-full bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800/60 text-emerald-800 dark:text-emerald-300 text-xs font-medium">
          <span className="w-2 h-2 rounded-full bg-emerald-600 dark:bg-emerald-400" />
          <span>Direct P2P open</span>
        </div>
      );

    case 'TRANSFERRING':
      return (
        <div className="flex items-center space-x-2 px-3 py-1.5 rounded-full bg-brand-50 dark:bg-brand-950/60 border border-brand-200 dark:border-brand-800/60 text-brand-800 dark:text-brand-300 text-xs font-medium">
          <ArrowRightLeft className="w-3.5 h-3.5 animate-pulse text-brand-600 dark:text-brand-400" />
          <span>{role === 'sender' ? 'Streaming files...' : 'Receiving files...'}</span>
        </div>
      );

    case 'COMPLETED':
      return (
        <div className="flex items-center space-x-2 px-3 py-1.5 rounded-full bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800/60 text-emerald-800 dark:text-emerald-300 text-xs font-medium">
          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
          <span>Transfer completed</span>
        </div>
      );

    case 'EXPIRED':
      return (
        <div className="flex items-center space-x-2 px-3 py-1.5 rounded-full bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 text-xs font-medium">
          <Clock className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400" />
          <span>PIN expired</span>
        </div>
      );

    case 'CANCELLED':
      return (
        <div className="flex items-center space-x-2 px-3 py-1.5 rounded-full bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 text-xs font-medium">
          <XCircle className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400" />
          <span>Session cancelled</span>
        </div>
      );

    case 'FAILED':
      return (
        <div className="flex items-center space-x-2 px-3 py-1.5 rounded-full bg-rose-50 dark:bg-rose-950/60 border border-rose-200 dark:border-rose-800/60 text-rose-800 dark:text-rose-300 text-xs font-medium">
          <AlertCircle className="w-3.5 h-3.5 text-rose-600 dark:text-rose-400" />
          <span>Connection or transfer error</span>
        </div>
      );

    default:
      return null;
  }
};
