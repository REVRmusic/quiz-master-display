import { QuizState, SessionSummary, SyncAction, WinnerHistoryItem } from '../types';
import { INITIAL_QUIZ_STATE, createInitialSessionState } from '../constants/defaultData';
import { supabaseService, DEFAULT_SESSION_ID } from './supabase';
import { resolveDmxConfig } from '../utils/dmx';
import {
  buildSessionId,
  buildSummaryFromState,
  getUrlSessionId,
  normalizeSessionState,
} from '../utils/session';

const CHANNEL_PREFIX = 'quiz_master_sync_channel_v1';
const LEGACY_STORAGE_KEY = 'quiz_master_state_v1';
const LEGACY_HISTORY_KEY = 'quiz_master_history_v1';
const SESSIONS_INDEX_KEY = 'quiz_master_sessions_index_v1';

class SyncService {
  private activeSessionId: string | null = null;
  private sessionEpoch: number = 0;
  private channel: BroadcastChannel | null = null;
  private unsubSupabaseSession: (() => void) | null = null;
  private unsubSupabaseHistory: (() => void) | null = null;

  private actionListeners: ((action: SyncAction) => void)[] = [];
  private stateListeners: ((state: QuizState) => void)[] = [];
  private historyListeners: ((history: WinnerHistoryItem[]) => void)[] = [];
  private isDisplayConnected: boolean = false;
  private displayConnectionListeners: ((connected: boolean) => void)[] = [];
  private heartbeatInterval: number | null = null;
  private lastPongReceived: number = 0;
  private lastProcessedActionTime: number = 0;
  private lastLocalSavedAt: number = 0;
  private saveDebounceTimer: number | null = null;
  private pendingSave: { sessionId: string; state: QuizState; action?: SyncAction } | null = null;

  constructor() {
    if (typeof window !== 'undefined') {
      window.addEventListener('storage', (event) => {
        if (!this.activeSessionId) return;
        const currentKey = this.getStorageKey(this.activeSessionId);
        if (event.key === currentKey && event.newValue) {
          try {
            const parsed = JSON.parse(event.newValue) as QuizState;
            const normalized = normalizeSessionState(
              { ...INITIAL_QUIZ_STATE, ...parsed },
              this.activeSessionId
            );
            normalized.dmxConfig = resolveDmxConfig(normalized.dmxConfig);
            this.notifyStateListeners(normalized);
          } catch (e) {
            console.error('Error parsing storage state', e);
          }
        }
      });

      const initialSessionId = getUrlSessionId();
      if (initialSessionId) {
        this.setSession(initialSessionId);
      }
    }
  }

  private getStorageKey(sessionId: string): string {
    return sessionId === DEFAULT_SESSION_ID
      ? LEGACY_STORAGE_KEY
      : `${LEGACY_STORAGE_KEY}__${sessionId}`;
  }

  private getHistoryKey(sessionId: string): string {
    return sessionId === DEFAULT_SESSION_ID
      ? LEGACY_HISTORY_KEY
      : `${LEGACY_HISTORY_KEY}__${sessionId}`;
  }

  private getChannelName(sessionId: string): string {
    return `${CHANNEL_PREFIX}__${sessionId}`;
  }

  public getActiveSessionId(): string | null {
    return this.activeSessionId;
  }

  /**
   * Flush any pending debounced Supabase save immediately (e.g. before switching sessions).
   */
  public flushPendingSave() {
    if (this.saveDebounceTimer) {
      clearTimeout(this.saveDebounceTimer);
      this.saveDebounceTimer = null;
    }
    if (this.pendingSave) {
      const { sessionId, state, action } = this.pendingSave;
      this.pendingSave = null;
      void supabaseService.saveSession(sessionId, state, action);
    }
  }

  /**
   * Bind SyncService to a specific session ID (isolates BroadcastChannel, localStorage, and Supabase).
   */
  public setSession(sessionId: string) {
    if (typeof window === 'undefined') return;
    if (this.activeSessionId === sessionId) return;

    this.flushPendingSave();
    this.teardownActiveConnections();

    this.sessionEpoch += 1;
    const epoch = this.sessionEpoch;
    this.activeSessionId = sessionId;
    this.lastProcessedActionTime = 0;
    this.lastPongReceived = 0;
    this.setConnected(false);

    try {
      this.channel = new BroadcastChannel(this.getChannelName(sessionId));
      this.channel.onmessage = (event: MessageEvent<SyncAction>) => {
        if (this.sessionEpoch === epoch) {
          this.handleIncomingAction(event.data);
        }
      };
    } catch (err) {
      console.warn('BroadcastChannel not supported, relying on storage/cloud events', err);
    }

    const initialLocal = this.loadState(sessionId);
    this.lastLocalSavedAt = initialLocal?.lastUpdated || 0;
    void this.initSupabaseSync(sessionId, epoch);
  }

  /**
   * Detach from the current session (e.g. when returning to the Session Hub).
   */
  public clearSession() {
    this.flushPendingSave();
    this.teardownActiveConnections();
    this.sessionEpoch += 1;
    this.activeSessionId = null;
    this.lastLocalSavedAt = 0;
    this.lastProcessedActionTime = 0;
    this.setConnected(false);
  }

  private teardownActiveConnections() {
    if (this.channel) {
      try {
        this.channel.close();
      } catch {
        // ignore
      }
      this.channel = null;
    }
    if (this.unsubSupabaseSession) {
      this.unsubSupabaseSession();
      this.unsubSupabaseSession = null;
    }
    if (this.unsubSupabaseHistory) {
      this.unsubSupabaseHistory();
      this.unsubSupabaseHistory = null;
    }
  }

  private async initSupabaseSync(sessionId: string, epoch: number) {
    const storageKey = this.getStorageKey(sessionId);
    const historyKey = this.getHistoryKey(sessionId);
    const localState = this.loadState(sessionId);
    this.lastLocalSavedAt = Math.max(this.lastLocalSavedAt, localState?.lastUpdated || 0);

    // Attempt initial pull from Supabase for this session
    const { state: cloudState, lastAction: cloudAction } =
      await supabaseService.loadSession(sessionId);

    if (this.sessionEpoch !== epoch || this.activeSessionId !== sessionId) return;

    if (cloudAction) {
      this.lastProcessedActionTime = (cloudAction as any)._action_time || Date.now();
    }

    const hasLocalState = Boolean(localStorage.getItem(storageKey));
    if (
      cloudState &&
      (!hasLocalState || cloudState.lastUpdated > (localState?.lastUpdated || 0))
    ) {
      this.lastLocalSavedAt = cloudState.lastUpdated;
      const merged = normalizeSessionState({ ...INITIAL_QUIZ_STATE, ...cloudState }, sessionId);
      merged.dmxConfig = resolveDmxConfig(merged.dmxConfig);
      this.saveLocalState(sessionId, merged);
      this.notifyStateListeners(merged);
    }

    // Subscribe to remote updates via Supabase WebSockets scoped to this sessionId
    this.unsubSupabaseSession = supabaseService.subscribeToSession(
      sessionId,
      (remoteState, remoteAction) => {
        if (this.sessionEpoch !== epoch || this.activeSessionId !== sessionId) return;

        if (remoteState && remoteState.lastUpdated > this.lastLocalSavedAt) {
          this.lastLocalSavedAt = remoteState.lastUpdated;
          const merged = normalizeSessionState(
            { ...INITIAL_QUIZ_STATE, ...remoteState },
            sessionId
          );
          merged.dmxConfig = resolveDmxConfig(merged.dmxConfig);
          this.saveLocalState(sessionId, merged);
          this.notifyStateListeners(merged);
        }

        if (remoteAction) {
          const actionTime = (remoteAction as any)._action_time || 0;
          if (actionTime > this.lastProcessedActionTime) {
            this.lastProcessedActionTime = actionTime;
            this.actionListeners.forEach((l) => l(remoteAction));
          }
        }
      }
    );

    // Pull & subscribe to cloud history for this sessionId
    const refreshCloudHistory = async () => {
      const cloudHistory = await supabaseService.loadHistory(sessionId);
      if (this.sessionEpoch !== epoch || this.activeSessionId !== sessionId) return;

      if (cloudHistory.length > 0 || !localStorage.getItem(historyKey)) {
        try {
          localStorage.setItem(historyKey, JSON.stringify(cloudHistory));
        } catch (e) {
          console.error('Error writing history to localStorage', e);
        }
        this.notifyHistoryListeners(cloudHistory);
      }
    };

    await refreshCloudHistory();
    if (this.sessionEpoch !== epoch || this.activeSessionId !== sessionId) return;

    this.unsubSupabaseHistory = supabaseService.subscribeToHistory(sessionId, () => {
      if (this.sessionEpoch === epoch && this.activeSessionId === sessionId) {
        void refreshCloudHistory();
      }
    });
  }

  private handleIncomingAction(action: SyncAction) {
    if (action.type === 'STATE_UPDATE') {
      const incomingTime = action.payload.lastUpdated || 0;
      if (incomingTime >= this.lastLocalSavedAt && this.activeSessionId) {
        this.lastLocalSavedAt = incomingTime;
        const normalized = normalizeSessionState(action.payload, this.activeSessionId);
        this.saveLocalState(this.activeSessionId, normalized);
        this.notifyStateListeners(normalized);
      }
    } else if (action.type === 'PING') {
      this.sendRawAction({ type: 'PONG' });
    } else if (action.type === 'PONG') {
      this.lastPongReceived = Date.now();
      this.setConnected(true);
    }

    this.actionListeners.forEach((listener) => listener(action));
  }

  private setConnected(connected: boolean) {
    if (this.isDisplayConnected !== connected) {
      this.isDisplayConnected = connected;
      this.displayConnectionListeners.forEach((l) => l(connected));
    }
  }

  public startHeartbeat() {
    if (this.heartbeatInterval) return;
    this.sendRawAction({ type: 'PING' });
    this.heartbeatInterval = window.setInterval(() => {
      this.sendRawAction({ type: 'PING' });
      if (Date.now() - this.lastPongReceived > 3500) {
        this.setConnected(false);
      }
    }, 2000);
  }

  public stopHeartbeat() {
    if (this.heartbeatInterval) {
      clearInterval(this.heartbeatInterval);
      this.heartbeatInterval = null;
    }
  }

  public onDisplayConnectionChange(callback: (connected: boolean) => void): () => void {
    this.displayConnectionListeners.push(callback);
    callback(this.isDisplayConnected);
    return () => {
      this.displayConnectionListeners = this.displayConnectionListeners.filter(
        (l) => l !== callback
      );
    };
  }

  public onAction(callback: (action: SyncAction) => void): () => void {
    this.actionListeners.push(callback);
    return () => {
      this.actionListeners = this.actionListeners.filter((l) => l !== callback);
    };
  }

  public onState(callback: (state: QuizState) => void): () => void {
    this.stateListeners.push(callback);
    return () => {
      this.stateListeners = this.stateListeners.filter((l) => l !== callback);
    };
  }

  public onHistory(callback: (history: WinnerHistoryItem[]) => void): () => void {
    this.historyListeners.push(callback);
    return () => {
      this.historyListeners = this.historyListeners.filter((l) => l !== callback);
    };
  }

  private notifyStateListeners(state: QuizState) {
    this.stateListeners.forEach((l) => l(state));
  }

  private notifyHistoryListeners(history: WinnerHistoryItem[]) {
    this.historyListeners.forEach((l) => l(history));
  }

  public loadState(sessionId: string | null = this.activeSessionId): QuizState {
    const targetId = sessionId || DEFAULT_SESSION_ID;
    if (typeof window === 'undefined') {
      return normalizeSessionState(INITIAL_QUIZ_STATE, targetId);
    }
    try {
      const stored = localStorage.getItem(this.getStorageKey(targetId));
      if (stored) {
        const parsed = JSON.parse(stored);
        const merged = normalizeSessionState({ ...INITIAL_QUIZ_STATE, ...parsed }, targetId);
        merged.dmxConfig = resolveDmxConfig(merged.dmxConfig);
        return merged;
      }
    } catch (e) {
      console.error('Error loading state from localStorage', e);
    }
    return normalizeSessionState({ ...INITIAL_QUIZ_STATE }, targetId);
  }

  private saveLocalState(sessionId: string, state: QuizState) {
    if (typeof window === 'undefined') return;
    try {
      const normalized = normalizeSessionState(state, sessionId);
      localStorage.setItem(this.getStorageKey(sessionId), JSON.stringify(normalized));
      this.upsertLocalSessionsIndex(buildSummaryFromState(sessionId, normalized, true));
    } catch (e) {
      console.error('Error writing state to localStorage', e);
    }
  }

  public saveState(state: QuizState, action?: SyncAction) {
    if (typeof window === 'undefined') return;
    const targetSessionId = state.sessionId || this.activeSessionId;
    if (!targetSessionId) return;

    const now = Math.max(Date.now(), this.lastLocalSavedAt + 1);
    this.lastLocalSavedAt = now;
    const enriched = normalizeSessionState({ ...state, lastUpdated: now }, targetSessionId);
    this.saveLocalState(targetSessionId, enriched);
    this.sendRawAction({ type: 'STATE_UPDATE', payload: enriched });
    if (action) {
      this.sendRawAction(action);
    }

    // Sync to Supabase cloud in background with small debounce
    this.pendingSave = { sessionId: targetSessionId, state: enriched, action };
    if (this.saveDebounceTimer) {
      clearTimeout(this.saveDebounceTimer);
    }
    this.saveDebounceTimer = window.setTimeout(() => {
      this.saveDebounceTimer = null;
      const pending = this.pendingSave;
      this.pendingSave = null;
      if (pending) {
        void supabaseService.saveSession(pending.sessionId, pending.state, pending.action);
      }
    }, 150);
  }

  public sendAction(action: SyncAction) {
    this.sendRawAction(action);
    if (this.activeSessionId) {
      void supabaseService.saveAction(this.activeSessionId, action);
    }
  }

  public sendRawAction(action: SyncAction) {
    if (this.channel) {
      try {
        this.channel.postMessage(action);
      } catch (err) {
        console.warn('Error posting message to channel', err);
      }
    }
  }

  // History storage (local + cloud, scoped per active session)
  public loadHistory(sessionId: string | null = this.activeSessionId): WinnerHistoryItem[] {
    const targetId = sessionId || DEFAULT_SESSION_ID;
    if (typeof window === 'undefined') return [];
    try {
      const stored = localStorage.getItem(this.getHistoryKey(targetId));
      return stored ? JSON.parse(stored) : [];
    } catch {
      return [];
    }
  }

  public saveHistory(history: WinnerHistoryItem[]) {
    if (typeof window === 'undefined') return;
    const targetId = this.activeSessionId;
    if (!targetId) return;

    try {
      localStorage.setItem(this.getHistoryKey(targetId), JSON.stringify(history));
    } catch (e) {
      console.error('Error writing history to localStorage', e);
    }

    if (history.length > 0) {
      void supabaseService.saveHistoryItem(targetId, history[0]);
    } else {
      void supabaseService.clearHistory(targetId);
    }
  }

  // Local Sessions Index & Multi-Session Management
  private loadLocalSessionsIndex(): SessionSummary[] {
    if (typeof window === 'undefined') return [];
    try {
      const raw = localStorage.getItem(SESSIONS_INDEX_KEY);
      const list: SessionSummary[] = raw ? JSON.parse(raw) : [];

      // Also auto-discover legacy default session if cached locally
      const hasDefaultInList = list.some((s) => s.id === DEFAULT_SESSION_ID);
      const legacyRaw = localStorage.getItem(LEGACY_STORAGE_KEY);
      if (!hasDefaultInList && legacyRaw) {
        try {
          const parsed = JSON.parse(legacyRaw) as QuizState;
          list.push(buildSummaryFromState(DEFAULT_SESSION_ID, parsed, true));
        } catch {
          // ignore corrupted legacy state
        }
      }
      return list;
    } catch {
      return [];
    }
  }

  private saveLocalSessionsIndex(list: SessionSummary[]) {
    if (typeof window === 'undefined') return;
    try {
      localStorage.setItem(SESSIONS_INDEX_KEY, JSON.stringify(list));
    } catch (e) {
      console.error('Error saving sessions index', e);
    }
  }

  private upsertLocalSessionsIndex(summary: SessionSummary) {
    const existing = this.loadLocalSessionsIndex();
    const idx = existing.findIndex((s) => s.id === summary.id);
    if (idx >= 0) {
      existing[idx] = { ...existing[idx], ...summary };
    } else {
      existing.unshift(summary);
    }
    this.saveLocalSessionsIndex(existing);
  }

  /**
   * Merge cloud & local sessions sorted by date descending, then last update descending.
   */
  public async listAllSessions(): Promise<SessionSummary[]> {
    const localList = this.loadLocalSessionsIndex();
    const cloudList = await supabaseService.listSessions();

    const byId = new Map<string, SessionSummary>();
    for (const local of localList) {
      byId.set(local.id, local);
    }
    for (const cloud of cloudList) {
      const prev = byId.get(cloud.id);
      if (!prev) {
        byId.set(cloud.id, { ...cloud, isLocalOnly: false });
      } else {
        const cloudMs = Date.parse(cloud.updatedAt) || 0;
        const localMs = Date.parse(prev.updatedAt) || 0;
        const chosen = cloudMs >= localMs ? cloud : prev;
        byId.set(cloud.id, { ...chosen, isLocalOnly: false });
      }
    }

    const merged = Array.from(byId.values());
    merged.sort((a, b) => {
      const dateCmp = (b.sessionDate || '').localeCompare(a.sessionDate || '');
      if (dateCmp !== 0) return dateCmp;
      return (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0);
    });
    return merged;
  }

  /**
   * Fetch the full state snapshot for a session (used when cloning sponsors/settings to a new session).
   */
  public async loadSessionStateSnapshot(sessionId: string): Promise<QuizState | null> {
    const hasLocal =
      typeof window !== 'undefined' && Boolean(localStorage.getItem(this.getStorageKey(sessionId)));
    const localState = hasLocal ? this.loadState(sessionId) : null;
    const { state: cloudState } = await supabaseService.loadSession(sessionId);

    if (cloudState && (!localState || cloudState.lastUpdated >= localState.lastUpdated)) {
      const merged = normalizeSessionState({ ...INITIAL_QUIZ_STATE, ...cloudState }, sessionId);
      merged.dmxConfig = resolveDmxConfig(merged.dmxConfig);
      return merged;
    }
    return localState;
  }

  /**
   * Create a brand-new dated & located session, optionally cloning sponsors/settings from an existing one.
   */
  public async createSession(params: {
    sessionDate: string;
    sessionLocation: string;
    eventTitle?: string;
    templateSessionId?: string | null;
  }): Promise<QuizState> {
    const allExisting = await this.listAllSessions();
    const sessionId = buildSessionId(
      params.sessionDate,
      params.sessionLocation,
      allExisting.map((s) => s.id)
    );

    let templateState: QuizState | null = null;
    if (params.templateSessionId) {
      templateState = await this.loadSessionStateSnapshot(params.templateSessionId);
    }

    const initialState = createInitialSessionState({
      sessionId,
      sessionDate: params.sessionDate,
      sessionLocation: params.sessionLocation,
      eventTitle: params.eventTitle,
      templateState,
    });
    initialState.dmxConfig = resolveDmxConfig(initialState.dmxConfig);

    this.saveLocalState(sessionId, initialState);
    await supabaseService.saveSession(sessionId, initialState);

    return initialState;
  }

  /**
   * Delete a session from local storage and Supabase.
   */
  public async deleteSession(sessionId: string): Promise<boolean> {
    if (this.activeSessionId === sessionId) {
      this.clearSession();
    }

    if (typeof window !== 'undefined') {
      localStorage.removeItem(this.getStorageKey(sessionId));
      localStorage.removeItem(this.getHistoryKey(sessionId));
      const updated = this.loadLocalSessionsIndex().filter((s) => s.id !== sessionId);
      this.saveLocalSessionsIndex(updated);
    }

    return supabaseService.deleteSession(sessionId);
  }
}

export const syncService = new SyncService();
