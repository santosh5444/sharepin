import React, { useState, useEffect, useRef, useCallback } from 'react';
import { Header } from './components/Header';
import { Home } from './pages/Home';
import { Send } from './pages/Send';
import { Receive } from './pages/Receive';
import { useSession } from './hooks/useSession';
import { usePeerConnection } from './hooks/usePeerConnection';
import { useFileTransfer } from './hooks/useFileTransfer';
import { TransferManifest } from './types/transfer';
import { DirectSavePlan } from './utils/fileSink';
import { createTextSnippetFile, extractFilesFromClipboardData } from './utils/clipboardHelpers';
import { consumePendingSharedFiles } from './utils/shareTargetStore';
import { playSuccessChime } from './utils/audioFeedback';

type View = 'home' | 'send' | 'receive';

export const App: React.FC = () => {
  const [currentView, setCurrentView] = useState<View>('home');
  const [isDark, setIsDark] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem('sharepin_theme');
      if (saved) return saved === 'dark';
      return window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
    } catch {
      return false;
    }
  });
  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  const [queuedInitialFiles, setQueuedInitialFiles] = useState<File[]>([]);
  const [activeTransport, setActiveTransport] = useState<RTCDataChannel[] | WebSocket | null>(null);
  const [maxMessageSize, setMaxMessageSize] = useState<number>(256 * 1024);
  const [incomingManifest, setIncomingManifest] = useState<TransferManifest | null>(null);
  const [receiverAccepted, setReceiverAccepted] = useState(false);
  const [directSavePlan, setDirectSavePlan] = useState<DirectSavePlan | null>(null);
  const [scannedPin, setScannedPin] = useState<string>('');
  const scannedPinProcessed = useRef(false);
  const extraChannelsRef = useRef<RTCDataChannel[]>([]);

  const {
    sessionState,
    setSessionState,
    sessionId,
    pin,
    expiresAt,
    role,
    errorMessage,
    setErrorMessage,
    signalingService,
    createSession,
    joinSession,
    reset: resetSession,
  } = useSession();

  const {
    initConnection,
    startOffer,
    handleOffer,
    handleAnswer,
    handleIceCandidate,
    getIceState,
    close: closePeerConnection,
  } = usePeerConnection({
    sessionId,
    role,
    signalingService,
    onDataChannelReady: (channel, allChannels, sctpMax) => {
      const openChannels = (allChannels && allChannels.length > 0 ? allChannels : [channel]).filter(
        (ch) => ch.readyState === 'open'
      );
      if (sctpMax) setMaxMessageSize(sctpMax);
      setActiveTransport(openChannels.length > 0 ? openChannels : [channel]);
    },
    onExtraDataChannelReady: (channel) => {
      if (!extraChannelsRef.current.includes(channel)) {
        extraChannelsRef.current.push(channel);
      }
      addLane(channel);
      setActiveTransport((prev) =>
        Array.isArray(prev) && !prev.includes(channel) ? [...prev, channel] : prev
      );
    },
    onError: (err) => {
      // If WebRTC fails (e.g. strict NAT/5G), fall back seamlessly to signaling WebSocket
      const ws = signalingService.getWebSocketTransport();
      if (ws) {
        console.warn('WebRTC failed, falling back to instant WebSocket relay:', err.message);
        signalingService.sendMessage('FALLBACK_TO_RELAY', null, role, sessionId);
        fallbackToRelayTransport();
      } else {
        setSessionState('FAILED');
        setErrorMessage(`Connection Error: ${err.message}`);
      }
    },
  });

  const {
    progress: transferProgress,
    receivedFiles,
    prepareManifest,
    addLane,
    startSending,
    startReceiving,
    pause: pauseTransfer,
    resume: resumeTransfer,
    cancel: cancelTransfer,
    clearReceived,
  } = useFileTransfer(activeTransport, { maxMessageSize });

  // Attach any extra lanes that opened before FileTransferService initialized
  useEffect(() => {
    if (Array.isArray(activeTransport)) {
      for (const ch of extraChannelsRef.current) {
        if (ch.readyState === 'open') {
          addLane(ch);
        }
      }
    }
  }, [activeTransport, addLane]);

  const isSendingRef = useRef(false);
  const isReceivingRef = useRef(false);

  const resetAll = () => {
    resetSession();
    closePeerConnection();
    setActiveTransport(null);
    extraChannelsRef.current = [];
    setIncomingManifest(null);
    setSelectedFiles([]);
    setQueuedInitialFiles([]);
    setReceiverAccepted(false);
    setDirectSavePlan(null);
    clearReceived();
    isSendingRef.current = false;
    isReceivingRef.current = false;
  };

  const handleNavigateHome = () => {
    resetAll();
    setCurrentView('home');
  };

  // Setup WebSocket Signaling listener
  const connectSignaling = (sId: string, tok: string, peerRole: 'sender' | 'receiver') => {
    signalingService.connectWebSocket(sId, tok, peerRole, {
      onOpen: () => {
        if (peerRole === 'receiver') {
          // Notify sender receiver has connected in case of race
          signalingService.sendMessage('RECIPIENT_READY', null, 'receiver', sId);
        }
      },
      onMessage: async (msg) => {
        switch (msg.type) {
          case 'PEER_CONNECTED':
          case 'RECIPIENT_READY' as any:
            setSessionState('RECEIVER_JOINED');
            if (peerRole === 'sender') {
              try { playSuccessChime(); } catch {}
              // Pre-warm WebRTC connection early in background while awaiting sender approval
              initConnection('sender', sId);
              startOffer().catch(() => {});
            } else {
              initConnection('receiver', sId);
            }
            break;

          case 'OFFER':
            if (peerRole === 'receiver') {
              initConnection('receiver', sId);
              await handleOffer(msg.payload);
            }
            break;

          case 'ANSWER':
            if (peerRole === 'sender') {
              await handleAnswer(msg.payload);
            }
            break;

          case 'ICE_CANDIDATE':
            await handleIceCandidate(msg.payload);
            break;

          case 'SENDER_APPROVAL_REQUEST':
            if (peerRole === 'receiver') {
              setIncomingManifest(msg.payload.manifest);
              setSessionState('RECEIVER_JOINED');
              initConnection('receiver', sId);
            }
            break;

          case 'SENDER_APPROVED':
            // Receiver accepted transfer
            if (peerRole === 'sender') {
              setReceiverAccepted(true);
            }
            break;

          case 'FALLBACK_TO_RELAY':
            console.log('Peer requested Cloudflare Edge Relay fallback');
            fallbackToRelayTransport();
            break;

          case 'SENDER_REJECTED':
            setSessionState('CANCELLED');
            setErrorMessage('Transfer was declined by the sender.');
            break;

          case 'SESSION_CANCELLED':
            setSessionState('CANCELLED');
            setErrorMessage('Session was cancelled by the other device.');
            break;

          case 'PEER_DISCONNECTED':
            if (sessionState !== 'COMPLETED') {
              setSessionState('FAILED');
              setErrorMessage('The other device disconnected.');
            }
            break;
        }
      },
      onError: () => {
        console.warn('Signaling WebSocket error or offline');
      },
    });
  };

  const fallbackToRelayTransport = useCallback(() => {
    const ws = signalingService.getWebSocketTransport();
    if (ws) {
      console.log('Engaging instant Cloudflare Edge WebSocket Relay transport');
      isSendingRef.current = false;
      isReceivingRef.current = false;
      setActiveTransport(ws);
    }
  }, [signalingService]);

  // 1. SENDER: Create session
  const handleCreateSession = async (files: File[]) => {
    try {
      setSelectedFiles(files);
      const data = await createSession();
      connectSignaling(data.sessionId, data.token, 'sender');
      return { pin: data.pin, expiresAt: data.expiresAt };
    } catch (err: any) {
      setErrorMessage(err.message || 'Could not create session');
      throw err;
    }
  };

  // 2. RECEIVER: Join session
  const handleJoinSession = async (enteredPin: string) => {
    try {
      const data = await joinSession(enteredPin);
      connectSignaling(data.sessionId, data.token, 'receiver');
    } catch (err: any) {
      setErrorMessage(err.message || 'Could not join session');
      throw err;
    }
  };

  // 3. SENDER: Approves recipient
  const handleApproveTransfer = async () => {
    try {
      setSessionState('CONNECTING');
      initConnection('sender', sessionId);

      // Send manifest preview to receiver via WebSocket and Durable Object backup
      const manifest = await prepareManifest(selectedFiles);
      signalingService.sendMessage(
        'SENDER_APPROVAL_REQUEST',
        { manifest },
        'sender',
        sessionId
      );
      signalingService.publishManifest(sessionId, manifest);

      // Initiate WebRTC Offer if not already established
      const isPrimaryOpen =
        Array.isArray(activeTransport) &&
        activeTransport[0] &&
        activeTransport[0].readyState === 'open';
      if (!isPrimaryOpen) {
        await startOffer(true);
      }
    } catch (err: any) {
      setSessionState('FAILED');
      setErrorMessage(`Failed to initiate connection: ${err.message}`);
    }
  };

  // 4. SENDER: Rejects recipient
  const handleRejectTransfer = () => {
    signalingService.sendMessage('SENDER_REJECTED', null, 'sender', sessionId);
    setSessionState('CANCELLED');
  };

  // 5. RECEIVER: Accepts transfer (optionally with Direct-to-Disk handle)
  const handleAcceptTransfer = (savePlan?: DirectSavePlan | null) => {
    setDirectSavePlan(savePlan ?? null);
    setReceiverAccepted(true);
    setSessionState('CONNECTING');
    signalingService.sendMessage('SENDER_APPROVED', null, 'receiver', sessionId);
    signalingService.publishAccept(sessionId);
  };

  // Dual-Homed Backup Sync: Sender polls session state while awaiting receiver
  useEffect(() => {
    if (sessionState === 'WAITING_FOR_RECEIVER' && sessionId) {
      const pollTimer = setInterval(async () => {
        const status = await signalingService.pollSessionStatus(sessionId);
        if (status.isClaimed && sessionState === 'WAITING_FOR_RECEIVER') {
          console.log('[Dual-Home Sync] Detected recipient joined session via Cloudflare DO poll!');
          setSessionState('RECEIVER_JOINED');
          try { playSuccessChime(); } catch {}
          initConnection('sender', sessionId);
          startOffer().catch(() => {});
        }
      }, 1000);
      return () => clearInterval(pollTimer);
    }
  }, [sessionState, sessionId, signalingService, initConnection, startOffer]);

  // Dual-Homed Backup Sync: Receiver polls for manifest approval
  useEffect(() => {
    if ((sessionState === 'RECEIVER_JOINED' || sessionState === 'CONNECTING') && sessionId && !incomingManifest) {
      const pollTimer = setInterval(async () => {
        const status = await signalingService.pollSessionStatus(sessionId);
        if (status.manifest && !incomingManifest) {
          console.log('[Dual-Home Sync] Detected incoming manifest via Cloudflare DO poll!');
          setIncomingManifest(status.manifest);
          setSessionState('RECEIVER_JOINED');
          initConnection('receiver', sessionId);
        }
      }, 1000);
      return () => clearInterval(pollTimer);
    }
  }, [sessionState, sessionId, incomingManifest, signalingService, initConnection]);

  // Dual-Homed Backup Sync: Sender polls for receiver acceptance
  useEffect(() => {
    if (sessionState === 'CONNECTING' && sessionId && !receiverAccepted && role === 'sender') {
      const pollTimer = setInterval(async () => {
        const status = await signalingService.pollSessionStatus(sessionId);
        if (status.receiverAccepted && !receiverAccepted) {
          console.log('[Dual-Home Sync] Detected recipient accepted transfer via Cloudflare DO poll!');
          setReceiverAccepted(true);
        }
      }, 1000);
      return () => clearInterval(pollTimer);
    }
  }, [sessionState, sessionId, receiverAccepted, role, signalingService]);

  // Synchronized NAT Traversal / 5G Fallback timer:
  // Gives direct P2P 3.5s (or 5s if ICE already connected) before falling back to Cloudflare edge WebSocket relay.
  useEffect(() => {
    const isP2POpen =
      Array.isArray(activeTransport) &&
      activeTransport[0]?.readyState === 'open';
    const isWs = activeTransport instanceof WebSocket;

    if (receiverAccepted && !isP2POpen && !isWs) {
      const iceState = getIceState();
      const timeoutMs = iceState === 'connected' || iceState === 'completed' ? 5000 : 3500;
      const timer = setTimeout(() => {
        const ws = signalingService.getWebSocketTransport();
        if (ws) {
          console.log('WebRTC connection not open in time (likely symmetric NAT). Engaging Cloudflare Edge Relay.');
          signalingService.sendMessage('FALLBACK_TO_RELAY', null, role, sessionId);
          fallbackToRelayTransport();
        }
      }, timeoutMs);
      return () => clearTimeout(timer);
    }
  }, [receiverAccepted, activeTransport, signalingService, role, sessionId, fallbackToRelayTransport, getIceState]);

  // 6. SENDER: Start file stream when transport is open AND receiver accepted
  useEffect(() => {
    if (
      role === 'sender' &&
      activeTransport &&
      receiverAccepted &&
      selectedFiles.length > 0 &&
      !isSendingRef.current
    ) {
      isSendingRef.current = true;
      setSessionState('TRANSFERRING');
      startSending(selectedFiles)
        .then(() => {
          setSessionState('COMPLETED');
        })
        .catch((err) => {
          const ws = signalingService.getWebSocketTransport();
          if (activeTransport !== ws && ws) {
            console.warn('WebRTC transfer attempt failed. Falling back to Cloudflare relay:', err.message);
            signalingService.sendMessage('FALLBACK_TO_RELAY', null, 'sender', sessionId);
            fallbackToRelayTransport();
          } else {
            setSessionState('FAILED');
            setErrorMessage(err.message || 'Transfer error');
          }
        });
    }
  }, [role, activeTransport, receiverAccepted, selectedFiles, startSending, setSessionState, setErrorMessage, signalingService, sessionId, fallbackToRelayTransport]);

  // 7. RECEIVER: Start receiving files when transport is open AND accepted
  useEffect(() => {
    if (
      role === 'receiver' &&
      activeTransport &&
      receiverAccepted &&
      incomingManifest &&
      !isReceivingRef.current
    ) {
      isReceivingRef.current = true;
      setSessionState('TRANSFERRING');
      startReceiving(incomingManifest, directSavePlan)
        .then(() => {
          setSessionState('COMPLETED');
        })
        .catch((err) => {
          const ws = signalingService.getWebSocketTransport();
          if (activeTransport !== ws && ws) {
            console.warn('WebRTC receive failed. Falling back to Cloudflare relay:', err.message);
            signalingService.sendMessage('FALLBACK_TO_RELAY', null, 'receiver', sessionId);
            fallbackToRelayTransport();
          } else {
            setSessionState('FAILED');
            setErrorMessage(err.message || 'Transfer failed');
          }
        });
    }
  }, [role, activeTransport, receiverAccepted, incomingManifest, directSavePlan, startReceiving, setSessionState, setErrorMessage, signalingService, sessionId, fallbackToRelayTransport]);

  // Audio Chime on Completion
  useEffect(() => {
    if (sessionState === 'COMPLETED') {
      playSuccessChime();
    }
  }, [sessionState]);

  // PWA Share Target: Detect ?shared=1 and load stashed files from IndexedDB
  useEffect(() => {
    const urlParams = new URLSearchParams(window.location.search);
    if (urlParams.get('shared') === '1') {
      try {
        window.history.replaceState({}, '', window.location.pathname);
      } catch {}
      consumePendingSharedFiles().then((files) => {
        if (files.length > 0) {
          setQueuedInitialFiles(files);
          setCurrentView('send');
        }
      });
    }
  }, []);

  // Global Ctrl+V on Home view switches straight into Send with pasted files/text
  useEffect(() => {
    if (currentView !== 'home') return;
    const handleHomePaste = (e: ClipboardEvent) => {
      const { files, text } = extractFilesFromClipboardData(e.clipboardData);
      if (files.length > 0) {
        e.preventDefault();
        resetAll();
        setQueuedInitialFiles(files);
        setCurrentView('send');
      } else if (text && text.trim()) {
        e.preventDefault();
        resetAll();
        setQueuedInitialFiles([createTextSnippetFile(text)]);
        setCurrentView('send');
      }
    };
    window.addEventListener('paste', handleHomePaste);
    return () => window.removeEventListener('paste', handleHomePaste);
  }, [currentView]);

  // Scan-to-Receive: Detect ?pin=XXXXX query parameter on load
  useEffect(() => {
    const urlParams = new URLSearchParams(window.location.search);
    const pinParam = urlParams.get('pin');
    if (pinParam && /^[0-9]{5}$/.test(pinParam) && !scannedPinProcessed.current) {
      scannedPinProcessed.current = true;
      setScannedPin(pinParam);
      setCurrentView('receive');
      handleJoinSession(pinParam);
      setTimeout(() => {
        try {
          window.history.replaceState({}, '', window.location.pathname);
        } catch {}
      }, 1500);
    }
  }, []);

  useEffect(() => {
    try {
      document.documentElement.classList.toggle('dark', isDark);
      localStorage.setItem('sharepin_theme', isDark ? 'dark' : 'light');
    } catch {}
  }, [isDark]);

  return (
    <div className="min-h-screen flex flex-col bg-mesh-light text-slate-900 dark:text-slate-100 transition-colors duration-200">
      <Header
        currentView={currentView}
        onNavigateHome={handleNavigateHome}
        isDark={isDark}
        onToggleTheme={() => setIsDark((d) => !d)}
      />

      <main className="flex-1 flex flex-col items-center justify-center">
        {currentView === 'home' && (
          <Home
            onSelectSend={() => {
              resetAll();
              setCurrentView('send');
            }}
            onSelectReceive={() => {
              resetAll();
              setCurrentView('receive');
            }}
          />
        )}

        {currentView === 'send' && (
          <Send
            onBack={handleNavigateHome}
            initialFiles={queuedInitialFiles}
            onCreateSession={handleCreateSession}
            onApproveTransfer={handleApproveTransfer}
            onRejectTransfer={handleRejectTransfer}
            onPauseTransfer={pauseTransfer}
            onResumeTransfer={resumeTransfer}
            onCancelTransfer={() => {
              cancelTransfer();
              resetAll();
            }}
            sessionState={sessionState}
            pin={pin}
            expiresAt={expiresAt}
            transferProgress={transferProgress}
            errorMessage={errorMessage}
            onReset={resetAll}
            isDirectP2P={Array.isArray(activeTransport)}
          />
        )}

        {currentView === 'receive' && (
          <Receive
            onBack={handleNavigateHome}
            onJoinSession={handleJoinSession}
            onAcceptTransfer={handleAcceptTransfer}
            onDeclineTransfer={() => {
              signalingService.sendMessage('SESSION_CANCELLED', null, 'receiver', sessionId);
              setSessionState('CANCELLED');
            }}
            onPauseTransfer={pauseTransfer}
            onResumeTransfer={resumeTransfer}
            onCancelTransfer={() => {
              cancelTransfer();
              resetAll();
            }}
            sessionState={sessionState}
            pin={pin || scannedPin}
            incomingManifest={incomingManifest}
            receivedFiles={receivedFiles}
            transferProgress={transferProgress}
            errorMessage={errorMessage}
            onReset={resetAll}
            isDirectP2P={Array.isArray(activeTransport)}
          />
        )}
      </main>

      <footer className="w-full border-t border-slate-200/80 dark:border-slate-800/80 py-6 text-center text-xs text-slate-500 dark:text-slate-400">
        <div className="max-w-5xl mx-auto px-4 flex flex-col sm:flex-row items-center justify-between gap-3">
          <div className="flex items-center space-x-2">
            <strong className="text-slate-800 dark:text-slate-200">SharePin</strong>
            <span className="text-slate-300 dark:text-slate-700">•</span>
            <span>Pure Peer-to-Peer File Transfer</span>
          </div>

          {/* Crafted with love credit */}
          <div className="inline-flex items-center space-x-1.5 px-3.5 py-1.5 rounded-full bg-white/80 dark:bg-slate-900/80 border border-slate-200/80 dark:border-slate-800 shadow-sm text-xs text-slate-600 dark:text-slate-300 transition hover:border-brand-200 dark:hover:border-brand-700">
            <span>Made with</span>
            <span className="text-rose-500 text-sm animate-pulse inline-block select-none leading-none">❤️</span>
            <span>by</span>
            <span className="font-extrabold tracking-wide bg-gradient-to-r from-brand-600 via-indigo-600 to-purple-600 dark:from-brand-400 dark:via-indigo-400 dark:to-purple-400 bg-clip-text text-transparent">
              Santosh
            </span>
          </div>

          <div className="text-slate-400 dark:text-slate-500">
            End-to-End Encrypted • Zero Storage • Direct Transfer
          </div>
        </div>
      </footer>
    </div>
  );
};
