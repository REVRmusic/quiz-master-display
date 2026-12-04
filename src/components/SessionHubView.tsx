import React, { useEffect, useMemo, useState } from 'react';
import { SessionSummary } from '../types';
import { syncService } from '../services/sync';
import { supabaseService } from '../services/supabase';
import {
  LEGACY_DEFAULT_SESSION_ID,
  buildAppUrl,
  formatSessionDateFr,
  formatShortDateFr,
  getTodayDateString,
} from '../utils/session';
import {
  Calendar,
  MapPin,
  Plus,
  Play,
  ExternalLink,
  Lightbulb,
  Copy,
  Check,
  Trash2,
  RefreshCw,
  Database,
  Search,
  Sparkles,
  X,
  Monitor,
} from 'lucide-react';

interface SessionHubViewProps {
  mode?: 'page' | 'modal' | 'picker';
  targetView?: 'control' | 'display' | 'dmx';
  activeSessionId?: string | null;
  onSelectSession: (sessionId: string) => void;
  onClose?: () => void;
}

export const SessionHubView: React.FC<SessionHubViewProps> = ({
  mode = 'page',
  targetView = 'control',
  activeSessionId = null,
  onSelectSession,
  onClose,
}) => {
  const today = getTodayDateString();
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isCloudConnected, setIsCloudConnected] = useState(false);

  // Filter state
  const [dateFilterMode, setDateFilterMode] = useState<'today' | 'date' | 'all'>('all');
  const [selectedFilterDate, setSelectedFilterDate] = useState<string>(today);
  const [searchQuery, setSearchQuery] = useState('');
  const [hasInitializedFilter, setHasInitializedFilter] = useState(false);

  // New session form state
  const [newDate, setNewDate] = useState<string>(today);
  const [newLocation, setNewLocation] = useState<string>('');
  const [newTitle, setNewTitle] = useState<string>('');
  const [templateId, setTemplateId] = useState<string>('');
  const [formError, setFormError] = useState<string | null>(null);
  const [isCreating, setIsCreating] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const loadSessions = async () => {
    setIsLoading(true);
    try {
      const list = await syncService.listAllSessions();
      setSessions(list);

      // Default template to 'default' or most recent existing session if not picked yet
      if (!templateId && list.length > 0) {
        const legacy = list.find((s) => s.id === LEGACY_DEFAULT_SESSION_ID);
        setTemplateId(legacy ? legacy.id : list[0].id);
      }

      // On first load, focus on today's sessions if any exist for today, else show all
      if (!hasInitializedFilter) {
        const hasToday = list.some((s) => s.sessionDate === today);
        setDateFilterMode(hasToday ? 'today' : 'all');
        setHasInitializedFilter(true);
      }
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    void loadSessions();
    const unsubCloud = supabaseService.onConnectionChange((connected) => {
      setIsCloudConnected(connected);
    });
    return () => {
      unsubCloud();
    };
  }, []);

  const todayCount = useMemo(
    () => sessions.filter((s) => s.sessionDate === today).length,
    [sessions, today]
  );

  const filteredSessions = useMemo(() => {
    return sessions.filter((s) => {
      if (dateFilterMode === 'today' && s.sessionDate !== today) return false;
      if (dateFilterMode === 'date' && selectedFilterDate && s.sessionDate !== selectedFilterDate) {
        return false;
      }
      if (searchQuery.trim()) {
        const q = searchQuery.trim().toLowerCase();
        const hay = `${s.sessionLocation} ${s.eventTitle} ${s.sessionDate} ${s.id}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [sessions, dateFilterMode, selectedFilterDate, searchQuery, today]);

  const handleCreateSession = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newLocation.trim()) {
      setFormError('Veuillez indiquer le lieu de la prestation (ex: Galerie Balaruc).');
      return;
    }

    setFormError(null);
    setIsCreating(true);
    try {
      const created = await syncService.createSession({
        sessionDate: newDate || today,
        sessionLocation: newLocation.trim(),
        eventTitle: newTitle.trim() || undefined,
        templateSessionId: templateId || null,
      });
      if (created.sessionId) {
        onSelectSession(created.sessionId);
        onClose?.();
      }
    } catch (err) {
      console.error('Failed to create session', err);
      setFormError('Impossible de créer la session. Réessayez.');
    } finally {
      setIsCreating(false);
    }
  };

  const handleDelete = async (session: SessionSummary) => {
    const label = `${formatShortDateFr(session.sessionDate)} — ${session.sessionLocation}`;
    if (!confirm(`Supprimer définitivement la session « ${label} » et son palmarès ?`)) {
      return;
    }
    await syncService.deleteSession(session.id);
    await loadSessions();
  };

  const handleCopyUrl = (sessionId: string, view: 'control' | 'display' | 'dmx' = 'control') => {
    const url = buildAppUrl({ view, sessionId });
    navigator.clipboard.writeText(url);
    setCopiedId(`${sessionId}:${view}`);
    setTimeout(() => setCopiedId(null), 2000);
  };

  const formatUpdatedAt = (iso: string) => {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleString('fr-FR', {
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  };

  const isModal = mode === 'modal';
  const isPicker = mode === 'picker';

  const content = (
    <div
      className={
        isModal
          ? 'bg-slate-900 border border-slate-800 rounded-3xl w-full max-w-5xl max-h-[92vh] flex flex-col shadow-2xl overflow-hidden text-slate-100'
          : 'min-h-screen bg-slate-950 text-slate-100 flex flex-col font-sans'
      }
    >
      {/* HEADER */}
      <header
        className={`bg-slate-900 border-b border-slate-800 px-5 sm:px-6 py-4 flex flex-wrap items-center justify-between gap-4 ${
          isModal ? '' : 'sticky top-0 z-40 shadow-xl'
        }`}
      >
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-2xl bg-gradient-to-tr from-purple-600 to-pink-500 flex items-center justify-center shadow-lg shadow-purple-500/20 text-white font-black text-xl">
            Q
          </div>
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h1 className="font-extrabold text-base sm:text-lg text-white tracking-tight">
                {isPicker
                  ? targetView === 'display'
                    ? 'Écran Public — Choisir la Session'
                    : 'Moniteur DMX — Choisir la Session'
                  : 'QuizMaster Pro — Sessions par Date & Lieu'}
              </h1>
              <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-purple-900/60 text-purple-300 border border-purple-700/50 uppercase tracking-wider">
                Multi-Lieux Simultanés
              </span>
            </div>
            <p className="text-xs text-slate-400">
              {isPicker
                ? 'Sélectionnez la date et le lieu à synchroniser sur cet écran.'
                : 'Chaque session (Date + Lieu) isole ses scores, son écran public, son DMX et son palmarès.'}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2.5">
          <div
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl border text-xs font-semibold ${
              isCloudConnected
                ? 'bg-emerald-950/40 border-emerald-700/60 text-emerald-300'
                : 'bg-amber-950/40 border-amber-700/60 text-amber-300'
            }`}
          >
            <Database size={14} className={isCloudConnected ? 'text-emerald-400' : 'text-amber-400'} />
            <span>{isCloudConnected ? 'Cloud Connecté' : 'Mode Local'}</span>
          </div>

          <button
            type="button"
            onClick={() => void loadSessions()}
            className="p-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-300 transition-colors"
            title="Actualiser la liste des sessions"
          >
            <RefreshCw size={16} className={isLoading ? 'animate-spin' : ''} />
          </button>

          {isModal && onClose && (
            <button
              type="button"
              onClick={onClose}
              className="p-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-300 hover:text-white transition-colors"
              title="Fermer"
            >
              <X size={18} />
            </button>
          )}
        </div>
      </header>

      {/* BODY */}
      <div
        className={`flex-1 overflow-y-auto p-4 sm:p-6 ${
          isModal ? '' : 'max-w-7xl w-full mx-auto'
        } space-y-6`}
      >
        <div className={`grid gap-6 ${isPicker ? 'grid-cols-1' : 'grid-cols-1 lg:grid-cols-12'}`}>
          {/* CREATION FORM (Control page & modal only) */}
          {!isPicker && (
            <form
              onSubmit={handleCreateSession}
              className="lg:col-span-4 bg-slate-900/90 border border-slate-800 rounded-2xl p-5 shadow-xl space-y-4 h-fit"
            >
              <div className="flex items-center gap-2.5 pb-3 border-b border-slate-800">
                <div className="p-2 rounded-xl bg-purple-600/20 text-purple-400">
                  <Plus size={18} />
                </div>
                <div>
                  <h2 className="font-bold text-sm text-white">Nouvelle Session</h2>
                  <p className="text-[11px] text-slate-400">
                    Associer une date et un lieu distinct
                  </p>
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1.5 flex items-center justify-between">
                  <span className="flex items-center gap-1.5">
                    <Calendar size={13} className="text-purple-400" /> Date de la session
                  </span>
                  {newDate !== today && (
                    <button
                      type="button"
                      onClick={() => setNewDate(today)}
                      className="text-[11px] text-purple-400 hover:text-purple-300 font-bold"
                    >
                      Aujourd&apos;hui
                    </button>
                  )}
                </label>
                <input
                  type="date"
                  value={newDate}
                  onChange={(e) => setNewDate(e.target.value)}
                  required
                  className="w-full px-3.5 py-2.5 rounded-xl bg-slate-800 border border-slate-700 text-white text-sm font-semibold focus:outline-none focus:ring-2 focus:ring-purple-500"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1.5 flex items-center gap-1.5">
                  <MapPin size={13} className="text-pink-400" /> Lieu / Endroit <span className="text-rose-400">*</span>
                </label>
                <input
                  type="text"
                  value={newLocation}
                  onChange={(e) => {
                    setNewLocation(e.target.value);
                    if (formError) setFormError(null);
                  }}
                  placeholder="Ex: Galerie Balaruc, Leclerc Lattes..."
                  className="w-full px-3.5 py-2.5 rounded-xl bg-slate-800 border border-slate-700 text-white placeholder-slate-500 text-sm font-semibold focus:outline-none focus:ring-2 focus:ring-purple-500"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1.5 flex items-center gap-1.5">
                  <Sparkles size={13} className="text-amber-400" /> Titre de l&apos;animation (optionnel)
                </label>
                <input
                  type="text"
                  value={newTitle}
                  onChange={(e) => setNewTitle(e.target.value)}
                  placeholder="Reprend le titre du modèle si vide"
                  className="w-full px-3.5 py-2.5 rounded-xl bg-slate-800 border border-slate-700 text-white placeholder-slate-500 text-sm focus:outline-none focus:ring-2 focus:ring-purple-500"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                  Reprendre logos sponsors, thème & DMX de :
                </label>
                <select
                  value={templateId}
                  onChange={(e) => setTemplateId(e.target.value)}
                  className="w-full px-3 py-2.5 rounded-xl bg-slate-800 border border-slate-700 text-white text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-purple-500"
                >
                  <option value="">Configuration vierge par défaut</option>
                  {sessions.map((s) => (
                    <option key={s.id} value={s.id}>
                      {formatShortDateFr(s.sessionDate)} — {s.sessionLocation} ({s.eventTitle})
                    </option>
                  ))}
                </select>
              </div>

              {formError && (
                <p className="text-xs text-rose-400 bg-rose-950/40 border border-rose-800/60 rounded-xl px-3 py-2">
                  {formError}
                </p>
              )}

              <button
                type="submit"
                disabled={isCreating}
                className="w-full py-3 px-4 rounded-xl bg-gradient-to-r from-purple-600 to-indigo-600 hover:from-purple-500 hover:to-indigo-500 disabled:opacity-50 text-white font-bold text-sm shadow-lg shadow-purple-600/25 flex items-center justify-center gap-2 transition-all"
              >
                <Play size={16} />
                <span>{isCreating ? 'Création en cours...' : 'Créer et Ouvrir la Régie'}</span>
              </button>
            </form>
          )}

          {/* SESSIONS LIST & DATE FILTERS */}
          <div className={`${isPicker ? '' : 'lg:col-span-8'} space-y-4`}>
            {/* Filter Bar */}
            <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setDateFilterMode('today')}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition-all flex items-center gap-1.5 ${
                    dateFilterMode === 'today'
                      ? 'bg-purple-600 border-purple-500 text-white shadow'
                      : 'bg-slate-800 border-slate-700 text-slate-300 hover:bg-slate-700'
                  }`}
                >
                  <Calendar size={13} />
                  <span>Aujourd&apos;hui ({todayCount})</span>
                </button>

                <button
                  type="button"
                  onClick={() => setDateFilterMode('all')}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition-all ${
                    dateFilterMode === 'all'
                      ? 'bg-purple-600 border-purple-500 text-white shadow'
                      : 'bg-slate-800 border-slate-700 text-slate-300 hover:bg-slate-700'
                  }`}
                >
                  Toutes les dates ({sessions.length})
                </button>

                <div className="flex items-center gap-1.5">
                  <input
                    type="date"
                    value={selectedFilterDate}
                    onChange={(e) => {
                      setSelectedFilterDate(e.target.value);
                      setDateFilterMode('date');
                    }}
                    className={`px-2.5 py-1.5 rounded-xl text-xs font-semibold border bg-slate-800 text-white focus:outline-none focus:ring-2 focus:ring-purple-500 ${
                      dateFilterMode === 'date'
                        ? 'border-purple-500 ring-1 ring-purple-500/40'
                        : 'border-slate-700'
                    }`}
                    title="Filtrer par une date précise"
                  />
                </div>
              </div>

              <div className="relative flex-1 min-w-[180px] max-w-xs">
                <Search
                  size={14}
                  className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500"
                />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Rechercher un lieu ou titre..."
                  className="w-full pl-8 pr-3 py-1.5 rounded-xl bg-slate-800 border border-slate-700 text-xs text-white placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-purple-500"
                />
              </div>
            </div>

            {/* Session Cards */}
            {isLoading && sessions.length === 0 ? (
              <div className="bg-slate-900/60 border border-slate-800 rounded-2xl p-10 text-center text-sm text-slate-400">
                Chargement des sessions...
              </div>
            ) : filteredSessions.length === 0 ? (
              <div className="bg-slate-900/60 border border-slate-800 rounded-2xl p-10 text-center space-y-2">
                <Calendar size={32} className="mx-auto text-slate-600" />
                <p className="text-sm font-bold text-slate-300">
                  {dateFilterMode === 'today'
                    ? `Aucune session enregistrée pour aujourd'hui (${formatShortDateFr(today)}).`
                    : 'Aucune session trouvée pour ce filtre.'}
                </p>
                <p className="text-xs text-slate-500">
                  {isPicker
                    ? 'Créez d\'abord une session depuis la Régie Animateur ou affichez toutes les dates.'
                    : 'Utilisez le formulaire « Nouvelle Session » pour créer une animation liée à cette date et à son lieu.'}
                </p>
                {dateFilterMode !== 'all' && sessions.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setDateFilterMode('all')}
                    className="mt-2 px-4 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-bold text-purple-300 border border-slate-700"
                  >
                    Voir toutes les sessions ({sessions.length})
                  </button>
                )}
              </div>
            ) : (
              <div className="space-y-3">
                {filteredSessions.map((session) => {
                  const isToday = session.sessionDate === today;
                  const isActive = activeSessionId === session.id;
                  const isLegacy = session.id === LEGACY_DEFAULT_SESSION_ID;

                  return (
                    <div
                      key={session.id}
                      className={`rounded-2xl p-4 border transition-all shadow-lg flex flex-col sm:flex-row sm:items-center justify-between gap-4 ${
                        isActive
                          ? 'bg-purple-950/30 border-purple-500 ring-1 ring-purple-500/40'
                          : 'bg-slate-900/85 border-slate-800 hover:border-slate-700'
                      }`}
                    >
                      <div className="space-y-1.5 min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span
                            className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold border ${
                              isToday
                                ? 'bg-emerald-950/70 border-emerald-600/60 text-emerald-300'
                                : 'bg-slate-800 border-slate-700 text-slate-300'
                            }`}
                          >
                            <Calendar size={11} />
                            {formatSessionDateFr(session.sessionDate)}
                            {isToday && ' • Aujourd\'hui'}
                          </span>

                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-pink-950/60 border border-pink-700/50 text-pink-200">
                            <MapPin size={11} />
                            {session.sessionLocation}
                          </span>

                          {isActive && (
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-black uppercase bg-purple-600 text-white">
                              Session active
                            </span>
                          )}

                          {session.isLocalOnly && (
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-950/60 border border-amber-700/50 text-amber-300">
                              Local
                            </span>
                          )}
                        </div>

                        <h3 className="font-extrabold text-base text-white truncate">
                          {session.eventTitle}
                        </h3>

                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-400">
                          <span>Manche #{session.currentRound}</span>
                          {session.updatedAt && (
                            <span>• Dernière activité : {formatUpdatedAt(session.updatedAt)}</span>
                          )}
                          <span className="font-mono text-slate-500">• ID : {session.id}</span>
                        </div>
                      </div>

                      {/* Actions */}
                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => {
                            onSelectSession(session.id);
                            onClose?.();
                          }}
                          className="px-4 py-2 rounded-xl bg-purple-600 hover:bg-purple-500 text-white font-bold text-xs shadow-lg shadow-purple-600/20 flex items-center gap-1.5 transition-all"
                        >
                          {targetView === 'display' ? (
                            <>
                              <Monitor size={14} /> Afficher cet Écran
                            </>
                          ) : targetView === 'dmx' ? (
                            <>
                              <Lightbulb size={14} /> Piloter DMX ici
                            </>
                          ) : (
                            <>
                              <Play size={14} /> {isActive ? 'Reprendre' : 'Ouvrir Régie'}
                            </>
                          )}
                        </button>

                        {!isPicker && (
                          <>
                            <a
                              href={buildAppUrl({ view: 'display', sessionId: session.id })}
                              target="_blank"
                              rel="noreferrer"
                              className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-xs font-semibold flex items-center gap-1.5 transition-colors"
                              title="Ouvrir l'Écran Public pour cette session"
                            >
                              <ExternalLink size={13} className="text-indigo-400" />
                              <span className="hidden sm:inline">Écran Public</span>
                            </a>

                            <a
                              href={buildAppUrl({ view: 'dmx', sessionId: session.id })}
                              target="_blank"
                              rel="noreferrer"
                              className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-xs font-semibold flex items-center gap-1.5 transition-colors"
                              title="Ouvrir le moniteur DMX pour cette session"
                            >
                              <Lightbulb size={13} className="text-amber-400" />
                              <span className="hidden sm:inline">DMX</span>
                            </a>

                            <button
                              type="button"
                              onClick={() => handleCopyUrl(session.id, 'control')}
                              className="p-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-300 transition-colors"
                              title="Copier le lien Régie de cette session (pour tablette / autre PC)"
                            >
                              {copiedId === `${session.id}:control` ? (
                                <Check size={15} className="text-emerald-400" />
                              ) : (
                                <Copy size={15} />
                              )}
                            </button>

                            {!isLegacy && (
                              <button
                                type="button"
                                onClick={() => void handleDelete(session)}
                                className="p-2 rounded-xl bg-slate-800 hover:bg-rose-950/60 border border-slate-700 hover:border-rose-700/60 text-slate-400 hover:text-rose-400 transition-colors"
                                title="Supprimer cette session"
                              >
                                <Trash2 size={15} />
                              </button>
                            )}
                          </>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );

  if (isModal) {
    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm animate-scale-up">
        {content}
      </div>
    );
  }

  return content;
};
