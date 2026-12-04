package main

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/gorilla/websocket"
)

const (
	SupabaseHost       = "ncaahysqlobecigoaqna.supabase.co"
	SupabasePublishKey = "sb_publishable_6hUUh-63_B0cHYjhSBF-pQ_NEBJaV8m"
	SessionsTable      = "sessions_quiz"
	DefaultSessionID   = "default"
)

type sessionRow struct {
	ID         string          `json:"id"`
	State      json.RawMessage `json:"state"`
	LastAction json.RawMessage `json:"last_action"`
	UpdatedAt  string          `json:"updated_at"`
}

func decodeRawState(raw json.RawMessage) *QuizState {
	if len(raw) == 0 || string(raw) == "null" {
		return nil
	}
	var st QuizState
	if err := json.Unmarshal(raw, &st); err == nil && len(st.Players) > 0 {
		return &st
	}
	// Handle string-encoded JSON if ever serialized as string
	var str string
	if err := json.Unmarshal(raw, &str); err == nil && str != "" {
		if err := json.Unmarshal([]byte(str), &st); err == nil {
			return &st
		}
	}
	return nil
}

func decodeRawAction(raw json.RawMessage) *SyncAction {
	if len(raw) == 0 || string(raw) == "null" {
		return nil
	}
	var act SyncAction
	if err := json.Unmarshal(raw, &act); err == nil && act.Type != "" {
		return &act
	}
	var str string
	if err := json.Unmarshal(raw, &str); err == nil && str != "" {
		if err := json.Unmarshal([]byte(str), &act); err == nil && act.Type != "" {
			return &act
		}
	}
	return nil
}

// FetchAvailableSessions lists sessions stored in Supabase, placing today's sessions first.
func FetchAvailableSessions() ([]SessionSummary, error) {
	reqURL := fmt.Sprintf(
		"https://%s/rest/v1/%s?select=id,updated_at,sessionDate:state-%%3E%%3EsessionDate,sessionLocation:state-%%3E%%3EsessionLocation,eventTitle:state-%%3E%%3EeventTitle&order=updated_at.desc&limit=100",
		SupabaseHost, SessionsTable,
	)

	client := &http.Client{Timeout: 8 * time.Second}
	req, err := http.NewRequest("GET", reqURL, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("apikey", SupabasePublishKey)
	req.Header.Set("Authorization", "Bearer "+SupabasePublishKey)

	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()

	if resp.StatusCode != 200 {
		body, _ := io.ReadAll(resp.Body)
		return nil, fmt.Errorf("HTTP %d: %s", resp.StatusCode, string(body))
	}

	var rows []SessionSummary
	if err := json.NewDecoder(resp.Body).Decode(&rows); err != nil {
		return nil, err
	}

	today := time.Now().Format("2006-01-02")
	for i := range rows {
		if strings.TrimSpace(rows[i].SessionLocation) == "" {
			if rows[i].ID == DefaultSessionID {
				rows[i].SessionLocation = "Session principale"
			} else {
				rows[i].SessionLocation = rows[i].ID
			}
		}
		if strings.TrimSpace(rows[i].EventTitle) == "" {
			rows[i].EventTitle = "QuizMaster Pro"
		}
	}

	sort.SliceStable(rows, func(i, j int) bool {
		iToday := rows[i].SessionDate == today
		jToday := rows[j].SessionDate == today
		if iToday != jToday {
			return iToday
		}
		return rows[i].UpdatedAt > rows[j].UpdatedAt
	})

	return rows, nil
}

func FetchCurrentSession(engine *DmxEngine, sessionID string) error {
	if strings.TrimSpace(sessionID) == "" {
		return nil
	}

	reqURL := fmt.Sprintf(
		"https://%s/rest/v1/%s?id=eq.%s&select=id,state,last_action,updated_at",
		SupabaseHost, SessionsTable, url.QueryEscape(sessionID),
	)

	client := &http.Client{Timeout: 8 * time.Second}
	req, err := http.NewRequest("GET", reqURL, nil)
	if err != nil {
		return err
	}
	req.Header.Set("apikey", SupabasePublishKey)
	req.Header.Set("Authorization", "Bearer "+SupabasePublishKey)

	resp, err := client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()

	if resp.StatusCode != 200 {
		body, _ := io.ReadAll(resp.Body)
		return fmt.Errorf("HTTP %d: %s", resp.StatusCode, string(body))
	}

	var rows []sessionRow
	if err := json.NewDecoder(resp.Body).Decode(&rows); err != nil {
		return err
	}

	if len(rows) > 0 && engine.GetSessionID() == sessionID {
		st := decodeRawState(rows[0].State)
		act := decodeRawAction(rows[0].LastAction)
		if st != nil {
			engine.ProcessRemoteUpdate(st, act)
		}
	}
	return nil
}

type phoenixMsg struct {
	Topic   string          `json:"topic"`
	Event   string          `json:"event"`
	Payload json.RawMessage `json:"payload"`
	Ref     *string         `json:"ref"`
}

func StartSupabaseRealtimeLoop(engine *DmxEngine, sessionChanged <-chan struct{}, stopCh <-chan struct{}) {
	wsURL := fmt.Sprintf(
		"wss://%s/realtime/v1/websocket?apikey=%s&vsn=1.0.0",
		SupabaseHost, SupabasePublishKey,
	)

	for {
		select {
		case <-stopCh:
			return
		default:
		}

		sid := engine.GetSessionID()
		if sid == "" {
			// Wait until a session is chosen via console or WebSocket SET_SESSION
			select {
			case <-stopCh:
				return
			case <-sessionChanged:
				continue
			}
		}

		// Initial REST fetch for the active session
		if err := FetchCurrentSession(engine, sid); err != nil {
			engine.Log("warn", fmt.Sprintf("Lecture initiale REST échouée (%s) : %v", sid, err))
		}

		switched, err := runSingleWsSession(wsURL, engine, sid, sessionChanged, stopCh)
		engine.SetSupabaseConnected(false)
		if switched {
			// Session changed: immediately reconnect to the new session without delay
			continue
		}
		if err != nil {
			engine.Log("warn", fmt.Sprintf("WebSocket Supabase déconnecté (%v), nouvelle tentative dans 3s...", err))
		}

		// Fallback REST fetch while reconnecting (interruptible by session switch)
		select {
		case <-stopCh:
			return
		case <-sessionChanged:
			continue
		case <-time.After(3 * time.Second):
			if curSid := engine.GetSessionID(); curSid != "" {
				_ = FetchCurrentSession(engine, curSid)
			}
		}
	}
}

func runSingleWsSession(
	wsURL string,
	engine *DmxEngine,
	sessionID string,
	sessionChanged <-chan struct{},
	stopCh <-chan struct{},
) (bool, error) {
	dialer := websocket.Dialer{
		HandshakeTimeout: 10 * time.Second,
	}

	conn, _, err := dialer.Dial(wsURL, nil)
	if err != nil {
		return false, err
	}
	defer conn.Close()

	var writeMu sync.Mutex
	sendJSON := func(v interface{}) error {
		writeMu.Lock()
		defer writeMu.Unlock()
		return conn.WriteJSON(v)
	}

	joinPayload := map[string]interface{}{
		"topic": fmt.Sprintf("realtime:public:%s", SessionsTable),
		"event": "phx_join",
		"payload": map[string]interface{}{
			"config": map[string]interface{}{
				"postgres_changes": []map[string]interface{}{
					{
						"event":  "*",
						"schema": "public",
						"table":  SessionsTable,
						"filter": fmt.Sprintf("id=eq.%s", sessionID),
					},
				},
			},
		},
		"ref": "1",
	}

	if err := sendJSON(joinPayload); err != nil {
		return false, err
	}

	done := make(chan struct{})
	defer close(done)

	var switchMu sync.Mutex
	switched := false

	// Heartbeat goroutine (every 25 seconds)
	go func() {
		ticker := time.NewTicker(25 * time.Second)
		defer ticker.Stop()
		hbCounter := 1
		for {
			select {
			case <-done:
				return
			case <-stopCh:
				return
			case <-ticker.C:
				hbCounter++
				hb := map[string]interface{}{
					"topic":   "phoenix",
					"event":   "heartbeat",
					"payload": map[string]interface{}{},
					"ref":     fmt.Sprintf("hb-%d", hbCounter),
				}
				if err := sendJSON(hb); err != nil {
					return
				}
			}
		}
	}()

	// Watch stopCh & sessionChanged to close connection cleanly
	go func() {
		select {
		case <-stopCh:
			_ = conn.Close()
		case <-sessionChanged:
			switchMu.Lock()
			switched = true
			switchMu.Unlock()
			_ = conn.Close()
		case <-done:
		}
	}()

	for {
		_, msgBytes, err := conn.ReadMessage()
		if err != nil {
			switchMu.Lock()
			wasSwitched := switched
			switchMu.Unlock()
			return wasSwitched, err
		}

		var msg phoenixMsg
		if err := json.Unmarshal(msgBytes, &msg); err != nil {
			continue
		}

		switch msg.Event {
		case "system":
			var sysPayload struct {
				Status string `json:"status"`
			}
			if err := json.Unmarshal(msg.Payload, &sysPayload); err == nil && sysPayload.Status == "ok" {
				engine.SetSupabaseConnected(true)
			}
		case "postgres_changes":
			var pgPayload struct {
				Data struct {
					Type   string     `json:"type"`
					Record sessionRow `json:"record"`
				} `json:"data"`
			}
			if err := json.Unmarshal(msg.Payload, &pgPayload); err == nil {
				if engine.GetSessionID() != sessionID {
					continue
				}
				st := decodeRawState(pgPayload.Data.Record.State)
				act := decodeRawAction(pgPayload.Data.Record.LastAction)
				if st != nil {
					engine.ProcessRemoteUpdate(st, act)
				}
			}
		}
	}
}
