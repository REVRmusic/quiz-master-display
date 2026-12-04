import { createClient, RealtimeChannel } from '@supabase/supabase-js';
import { QuizState, SessionSummary, SyncAction, WinnerHistoryItem } from '../types';
import {
  LEGACY_DEFAULT_SESSION_ID,
  inferDateFromSessionId,
  inferLocationFromSessionId,
  normalizeSessionState,
} from '../utils/session';

export const SUPABASE_URL = 'https://ncaahysqlobecigoaqna.supabase.co';
export const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_6hUUh-63_B0cHYjhSBF-pQ_NEBJaV8m';

export const SESSIONS_TABLE = 'sessions_quiz';
export const HISTORY_TABLE = 'history_quiz';
export const DEFAULT_SESSION_ID = LEGACY_DEFAULT_SESSION_ID;

export const supabase = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
  auth: {
    persistSession: false,
    autoRefreshToken: false,
  },
  realtime: {
    params: {
      eventsPerSecond: 10,
    },
  },
});

function isMissingColumnError(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  return (
    error.code === '42703' ||
    Boolean(error.message && /column .* does not exist/i.test(error.message))
  );
}

class SupabaseService {
  private channel: RealtimeChannel | null = null;
  private isConnected: boolean = false;
  private connectionListeners: ((connected: boolean) => void)[] = [];
  private hasSessionsMetaCols: boolean | null = null;
  private hasHistorySessionCols: boolean | null = null;

  constructor() {
    this.checkConnection();
  }

  public onConnectionChange(listener: (connected: boolean) => void): () => void {
    this.connectionListeners.push(listener);
    listener(this.isConnected);
    return () => {
      this.connectionListeners = this.connectionListeners.filter((l) => l !== listener);
    };
  }

  private setConnected(connected: boolean) {
    if (this.isConnected !== connected) {
      this.isConnected = connected;
      this.connectionListeners.forEach((l) => l(connected));
    }
  }

  public isSchemaMigrated(): boolean {
    return this.hasSessionsMetaCols === true && this.hasHistorySessionCols === true;
  }

  public async checkConnection(): Promise<boolean> {
    try {
      const { error } = await supabase
        .from(SESSIONS_TABLE)
        .select('id, updated_at')
        .limit(1);

      if (error) {
        this.setConnected(false);
        return false;
      }
      this.setConnected(true);
      // Reset cached capability flags on explicit recheck so newly run SQL is detected
      this.hasSessionsMetaCols = null;
      this.hasHistorySessionCols = null;
      await Promise.all([this.ensureSessionsMetaCols(), this.ensureHistorySessionCols()]);
      return true;
    } catch {
      this.setConnected(false);
      return false;
    }
  }

  private async ensureSessionsMetaCols(): Promise<boolean> {
    if (this.hasSessionsMetaCols !== null) return this.hasSessionsMetaCols;
    try {
      const { error } = await supabase
        .from(SESSIONS_TABLE)
        .select('session_date')
        .limit(1);
      if (!error) {
        this.hasSessionsMetaCols = true;
        return true;
      }
      if (isMissingColumnError(error)) {
        this.hasSessionsMetaCols = false;
        return false;
      }
    } catch {
      // Network error: keep null so future call retries
    }
    return false;
  }

  private async ensureHistorySessionCols(): Promise<boolean> {
    if (this.hasHistorySessionCols !== null) return this.hasHistorySessionCols;
    try {
      const { error } = await supabase
        .from(HISTORY_TABLE)
        .select('session_id')
        .limit(1);
      if (!error) {
        this.hasHistorySessionCols = true;
        return true;
      }
      if (isMissingColumnError(error)) {
        this.hasHistorySessionCols = false;
        return false;
      }
    } catch {
      // Network error: keep null so future call retries
    }
    return false;
  }

  /**
   * List all sessions stored in Supabase without downloading heavy base64 sponsor images.
   */
  public async listSessions(): Promise<SessionSummary[]> {
    try {
      const { data, error } = await supabase
        .from(SESSIONS_TABLE)
        .select(
          'id,updated_at,sessionDate:state->>sessionDate,sessionLocation:state->>sessionLocation,eventTitle:state->>eventTitle,eventSubtitle:state->>eventSubtitle,currentRound:state->>currentRound'
        )
        .order('updated_at', { ascending: false })
        .limit(200);

      if (error || !data) {
        if (error) this.setConnected(false);
        return [];
      }

      this.setConnected(true);
      return data.map((row: Record<string, unknown>) => {
        const id = String(row.id || DEFAULT_SESSION_ID);
        const updatedAt = String(row.updated_at || new Date().toISOString());
        const rawDate = typeof row.sessionDate === 'string' ? row.sessionDate.trim() : '';
        const rawLocation =
          typeof row.sessionLocation === 'string' ? row.sessionLocation.trim() : '';

        return {
          id,
          sessionDate: rawDate || inferDateFromSessionId(id, updatedAt),
          sessionLocation: rawLocation || inferLocationFromSessionId(id),
          eventTitle:
            (typeof row.eventTitle === 'string' && row.eventTitle.trim()) || 'QuizMaster Pro',
          eventSubtitle:
            typeof row.eventSubtitle === 'string' && row.eventSubtitle.trim()
              ? row.eventSubtitle
              : undefined,
          currentRound: Number(row.currentRound) || 1,
          updatedAt,
          isLocalOnly: false,
        };
      });
    } catch {
      this.setConnected(false);
      return [];
    }
  }

  /**
   * Save current quiz state and optional action for a specific session to Supabase.
   */
  public async saveSession(
    sessionId: string,
    state: QuizState,
    action?: SyncAction
  ): Promise<boolean> {
    try {
      const normalized = normalizeSessionState(state, sessionId);
      const hasMetaCols = await this.ensureSessionsMetaCols();

      const payload: Record<string, unknown> = {
        id: sessionId,
        state: normalized,
        updated_at: new Date().toISOString(),
      };

      if (hasMetaCols) {
        payload.session_date = normalized.sessionDate || null;
        payload.session_location = normalized.sessionLocation || null;
      }

      if (action) {
        payload.last_action = {
          ...action,
          _action_time: Date.now(),
        };
      }

      const { error } = await supabase
        .from(SESSIONS_TABLE)
        .upsert(payload, { onConflict: 'id' });

      if (error) {
        console.warn('[Supabase] Error saving session to', SESSIONS_TABLE, error.message);
        this.setConnected(false);
        return false;
      }

      this.setConnected(true);
      return true;
    } catch (err) {
      console.warn('[Supabase] Network exception saving session', err);
      this.setConnected(false);
      return false;
    }
  }

  /**
   * Save an ephemeral action to Supabase without overwriting the session state.
   */
  public async saveAction(sessionId: string, action: SyncAction): Promise<boolean> {
    try {
      const payload: Record<string, unknown> = {
        last_action: {
          ...action,
          _action_time: Date.now(),
        },
        updated_at: new Date().toISOString(),
      };

      const { error } = await supabase
        .from(SESSIONS_TABLE)
        .update(payload)
        .eq('id', sessionId);

      if (error) {
        console.warn('[Supabase] Error saving action to', SESSIONS_TABLE, error.message);
        return false;
      }

      return true;
    } catch (err) {
      console.warn('[Supabase] Network exception saving action', err);
      return false;
    }
  }

  /**
   * Fetch a specific session from Supabase.
   */
  public async loadSession(
    sessionId: string
  ): Promise<{ state: QuizState | null; lastAction: SyncAction | null }> {
    try {
      const { data, error } = await supabase
        .from(SESSIONS_TABLE)
        .select('state, last_action')
        .eq('id', sessionId)
        .maybeSingle();

      if (error || !data) {
        if (error) this.setConnected(false);
        return { state: null, lastAction: null };
      }

      this.setConnected(true);
      const rawState = (data.state as QuizState) || null;
      return {
        state: rawState ? normalizeSessionState(rawState, sessionId) : null,
        lastAction: (data.last_action as SyncAction) || null,
      };
    } catch {
      return { state: null, lastAction: null };
    }
  }

  /**
   * Delete a session and its associated winner history from Supabase.
   */
  public async deleteSession(sessionId: string): Promise<boolean> {
    try {
      await this.clearHistory(sessionId);
      const { error } = await supabase
        .from(SESSIONS_TABLE)
        .delete()
        .eq('id', sessionId);
      return !error;
    } catch {
      return false;
    }
  }

  /**
   * Realtime subscription for cross-device synchronization scoped to a specific session ID.
   */
  public subscribeToSession(
    sessionId: string,
    onRemoteUpdate: (state: QuizState, action?: SyncAction) => void
  ): () => void {
    try {
      if (this.channel) {
        this.channel.unsubscribe();
        this.channel = null;
      }

      const channelName = `room_${SESSIONS_TABLE}_${sessionId}`;
      this.channel = supabase
        .channel(channelName)
        .on(
          'postgres_changes',
          {
            event: '*',
            schema: 'public',
            table: SESSIONS_TABLE,
            filter: `id=eq.${sessionId}`,
          },
          (payload) => {
            const newRecord = payload.new as { state?: QuizState; last_action?: SyncAction };
            if (newRecord?.state) {
              onRemoteUpdate(
                normalizeSessionState(newRecord.state, sessionId),
                newRecord.last_action
              );
            }
          }
        )
        .subscribe((status) => {
          if (status === 'SUBSCRIBED') {
            this.setConnected(true);
          } else if (status === 'CLOSED' || status === 'CHANNEL_ERROR') {
            this.setConnected(false);
          }
        });
    } catch (e) {
      console.warn('[Supabase] Subscription error', e);
    }

    return () => {
      if (this.channel) {
        this.channel.unsubscribe();
        this.channel = null;
      }
    };
  }

  /**
   * History methods (isolated per sessionId, resilient before and after SQL migration).
   */
  private formatHistoryDbId(sessionId: string, rawId: string): string {
    if (rawId.includes('::')) return rawId;
    if (sessionId === DEFAULT_SESSION_ID) return rawId;
    return `${sessionId}::${rawId}`;
  }

  public async saveHistoryItem(sessionId: string, item: WinnerHistoryItem): Promise<boolean> {
    try {
      const hasCols = await this.ensureHistorySessionCols();
      const dbId = this.formatHistoryDbId(sessionId, item.id);

      const row: Record<string, unknown> = {
        id: dbId,
        timestamp: item.timestamp,
        formatted_time: item.formattedTime,
        round: item.round,
        winner_name: item.winnerName,
        winning_score: item.winningScore,
        event_title: item.eventTitle,
        players_summary: item.playersSummary,
      };

      if (hasCols) {
        row.session_id = sessionId;
        row.session_date = item.sessionDate || null;
        row.session_location = item.sessionLocation || null;
      }

      const { error } = await supabase
        .from(HISTORY_TABLE)
        .upsert(row, { onConflict: 'id' });
      return !error;
    } catch {
      return false;
    }
  }

  public async loadHistory(sessionId: string): Promise<WinnerHistoryItem[]> {
    try {
      const hasCols = await this.ensureHistorySessionCols();
      let query = supabase
        .from(HISTORY_TABLE)
        .select('*')
        .order('timestamp', { ascending: false });

      if (hasCols) {
        if (sessionId === DEFAULT_SESSION_ID) {
          query = query.or(`session_id.eq.${DEFAULT_SESSION_ID},session_id.is.null`);
        } else {
          query = query.eq('session_id', sessionId);
        }
      } else {
        if (sessionId === DEFAULT_SESSION_ID) {
          query = query.or(`id.like.win-%,id.like.${DEFAULT_SESSION_ID}::%`);
        } else {
          query = query.like('id', `${sessionId}::%`);
        }
      }

      const { data, error } = await query;

      if (error || !data) return [];

      return data.map((row: Record<string, any>) => ({
        id: String(row.id),
        sessionId: row.session_id || sessionId,
        sessionDate: row.session_date || undefined,
        sessionLocation: row.session_location || undefined,
        timestamp: row.timestamp,
        formattedTime: row.formatted_time,
        round: row.round,
        winnerName: row.winner_name,
        winningScore: row.winning_score,
        eventTitle: row.event_title,
        playersSummary: row.players_summary,
      }));
    } catch {
      return [];
    }
  }

  public async clearHistory(sessionId: string): Promise<boolean> {
    try {
      const hasCols = await this.ensureHistorySessionCols();
      let query = supabase.from(HISTORY_TABLE).delete();

      if (hasCols) {
        if (sessionId === DEFAULT_SESSION_ID) {
          query = query.or(`session_id.eq.${DEFAULT_SESSION_ID},session_id.is.null`);
        } else {
          query = query.eq('session_id', sessionId);
        }
      } else {
        if (sessionId === DEFAULT_SESSION_ID) {
          query = query.or(`id.like.win-%,id.like.${DEFAULT_SESSION_ID}::%`);
        } else {
          query = query.like('id', `${sessionId}::%`);
        }
      }

      const { error } = await query;
      return !error;
    } catch {
      return false;
    }
  }

  public subscribeToHistory(sessionId: string, onHistoryChange: () => void): () => void {
    let historyChannel: RealtimeChannel | null = null;
    try {
      historyChannel = supabase
        .channel(`room_${HISTORY_TABLE}_${sessionId}`)
        .on(
          'postgres_changes',
          {
            event: '*',
            schema: 'public',
            table: HISTORY_TABLE,
          },
          (payload) => {
            const hasNew = payload.new && Object.keys(payload.new).length > 0;
            const record = (hasNew ? payload.new : payload.old) as
              | Record<string, unknown>
              | undefined;
            if (record) {
              const recSessionId = typeof record.session_id === 'string' ? record.session_id : null;
              if (recSessionId && recSessionId !== sessionId) {
                return;
              }
              const recId = typeof record.id === 'string' ? record.id : '';
              if (recId.includes('::')) {
                const prefix = recId.split('::')[0];
                if (prefix !== sessionId) return;
              } else if (recId.startsWith('win-') && sessionId !== DEFAULT_SESSION_ID) {
                return;
              }
            }
            onHistoryChange();
          }
        )
        .subscribe();
    } catch (e) {
      console.warn('[Supabase] History subscription error', e);
    }

    return () => {
      if (historyChannel) {
        historyChannel.unsubscribe();
      }
    };
  }
}

export const supabaseService = new SupabaseService();
