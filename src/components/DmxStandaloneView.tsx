import React, { useEffect, useState } from 'react';
import { DmxConfig, QuizState, SyncAction } from '../types';
import { syncService } from '../services/sync';
import { supabaseService } from '../services/supabase';
import { DmxPanel } from './DmxPanel';
import { SessionHubView } from './SessionHubView';
import {
  buildAppUrl,
  formatShortDateFr,
  inferLocationFromSessionId,
} from '../utils/session';
import { Lightbulb, ArrowLeft, Calendar, MapPin } from 'lucide-react';

interface DmxStandaloneViewProps {
  sessionId: string;
  onSelectSession: (sessionId: string) => void;
}

export const DmxStandaloneView: React.FC<DmxStandaloneViewProps> = ({
  sessionId,
  onSelectSession,
}) => {
  const [state, setState] = useState<QuizState>(() => syncService.loadState(sessionId));
  const [isCloudConnected, setIsCloudConnected] = useState(false);
  const [showSessionsModal, setShowSessionsModal] = useState(false);

  useEffect(() => {
    const unsubState = syncService.onState((newState) => {
      setState(newState);
    });
    const unsubCloud = supabaseService.onConnectionChange((connected) => {
      setIsCloudConnected(connected);
    });

    return () => {
      unsubState();
      unsubCloud();
    };
  }, [sessionId]);

  const handleUpdateDmxConfig = (dmxConfig: DmxConfig) => {
    setState((prev) => {
      const next = { ...prev, dmxConfig, lastUpdated: Date.now() };
      syncService.saveState(next);
      return next;
    });
  };

  const handleSendAction = (action: SyncAction) => {
    syncService.sendAction(action);
  };

  const sessionDateLabel = formatShortDateFr(state.sessionDate);
  const sessionLocationLabel = state.sessionLocation || inferLocationFromSessionId(sessionId);

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col">
      <header className="bg-slate-900 border-b border-slate-800 px-6 py-3.5 sticky top-0 z-40 shadow-xl">
        <div className="max-w-6xl mx-auto flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3 flex-wrap">
            <div className="w-10 h-10 rounded-2xl bg-gradient-to-tr from-amber-500 to-purple-600 flex items-center justify-center shadow-lg text-white">
              <Lightbulb size={20} />
            </div>
            <div>
              <h1 className="font-extrabold text-base sm:text-lg text-white">
                QuizMaster Pro — Moniteur Lumières DMX (Daslight 3)
              </h1>
              <p className="text-xs text-slate-400">
                Vue dédiée au PC Lumières • {state.eventTitle}
              </p>
            </div>

            <button
              type="button"
              onClick={() => setShowSessionsModal(true)}
              className="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-slate-950/70 border border-slate-800 hover:border-purple-500/60 text-xs font-bold transition-colors"
              title="Changer de session DMX"
            >
              <span className="inline-flex items-center gap-1 text-emerald-300">
                <Calendar size={13} />
                {sessionDateLabel}
              </span>
              <span className="text-slate-600">•</span>
              <span className="inline-flex items-center gap-1 text-pink-300">
                <MapPin size={13} />
                {sessionLocationLabel}
              </span>
              <span className="text-[10px] text-purple-300 underline ml-1">Changer</span>
            </button>
          </div>

          <a
            href={buildAppUrl({ view: 'control', sessionId })}
            className="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-bold text-slate-200 flex items-center gap-2 transition-colors"
          >
            <ArrowLeft size={14} />
            <span>Régie Animateur</span>
          </a>
        </div>
      </header>

      <main className="flex-1 max-w-6xl w-full mx-auto p-4 sm:p-6">
        <DmxPanel
          sessionId={sessionId}
          state={state}
          isCloudConnected={isCloudConnected}
          onUpdateDmxConfig={handleUpdateDmxConfig}
          onSendAction={handleSendAction}
          isStandalonePage={true}
        />
      </main>

      {showSessionsModal && (
        <SessionHubView
          mode="modal"
          targetView="dmx"
          activeSessionId={sessionId}
          onSelectSession={onSelectSession}
          onClose={() => setShowSessionsModal(false)}
        />
      )}
    </div>
  );
};
