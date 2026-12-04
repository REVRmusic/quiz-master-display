package main

import (
	"bufio"
	"flag"
	"fmt"
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
)

const LocalBridgePort = 8765
const SessionConfigFile = "quizmaster-session.txt"

func readSessionFile(path string) string {
	data, err := os.ReadFile(path)
	if err != nil {
		return ""
	}
	for _, line := range strings.Split(string(data), "\n") {
		trimmed := strings.TrimSpace(line)
		if trimmed != "" && !strings.HasPrefix(trimmed, "#") {
			return trimmed
		}
	}
	return ""
}

func resolveConfiguredSession(cliSession string) (string, string) {
	if s := strings.TrimSpace(cliSession); s != "" {
		return s, "option --session"
	}
	if s := strings.TrimSpace(os.Getenv("QUIZMASTER_SESSION")); s != "" {
		return s, "variable QUIZMASTER_SESSION"
	}
	if s := readSessionFile(SessionConfigFile); s != "" {
		return s, SessionConfigFile
	}
	if exePath, err := os.Executable(); err == nil {
		exeDirFile := filepath.Join(filepath.Dir(exePath), SessionConfigFile)
		if s := readSessionFile(exeDirFile); s != "" {
			return s, SessionConfigFile
		}
	}
	return "", ""
}

func printSessionMenu(sessions []SessionSummary) {
	today := time.Now().Format("2006-01-02")
	fmt.Println("\n\033[1;36m--- Sessions disponibles (Date • Lieu) ---\033[0m")
	for i, s := range sessions {
		dateTag := s.SessionDate
		if dateTag == "" {
			dateTag = "Sans date"
		}
		todayMark := ""
		if s.SessionDate == today {
			todayMark = " \033[32m[AUJOURD'HUI]\033[0m"
		}
		fmt.Printf("  [\033[1;33m%d\033[0m] %s | %s — %s (ID: %s)%s\n",
			i+1, dateTag, s.SessionLocation, s.EventTitle, s.ID, todayMark)
	}
	fmt.Println("  Tapez le numéro puis Entrée (ou ouvrez ?view=dmx&session=... dans le navigateur) :")
}

func main() {
	sessionFlag := flag.String("session", "", "ID de session à synchroniser (ex: 2026-12-04-galerie-balaruc)")
	flag.Parse()

	EnableAnsiConsole()

	fmt.Println("\033[35m==============================================================\033[0m")
	fmt.Println("\033[1;37m   QuizMaster Pro — Companion DMX Daslight 3 (Windows) v" + AppVersion + "\033[0m")
	fmt.Println("\033[35m==============================================================\033[0m")
	fmt.Println("  * Pont temps réel : Supabase Realtime + WebSocket local :8765")
	fmt.Println("  * Multi-Lieux     : Liaison par session (--session, quizmaster-session.txt, ou ?view=dmx)")
	fmt.Println("  * Règles PAR LED  : VERT (Attente) | BLEU (Buzz) | JAUNE (3 pts) | ROUGE (Éliminé)")
	fmt.Println("  * Conseil scène   : Laissez ce programme ouvert et cliquez sur")
	fmt.Println("                      la fenêtre Daslight Virtual Controller 3 pour lui donner le focus.")
	fmt.Println("--------------------------------------------------------------")
	fmt.Println("  Commandes : [R] Resynchroniser  [S] Changer de session  [Q] Quitter")
	fmt.Println("==============================================================")
	fmt.Println()

	var hub *LocalHub
	engine := NewDmxEngine(func(snap StatusSnapshot) {
		if hub != nil {
			hub.BroadcastStatus(snap)
		}
	})

	sessionChanged := make(chan struct{}, 8)
	selectSession := func(sessionID string, source string) {
		if engine.SetSessionID(sessionID, source) {
			select {
			case sessionChanged <- struct{}{}:
			default:
			}
		}
	}

	hub = NewLocalHub(engine, selectSession)
	hub.Start(LocalBridgePort)

	_, daslightTitle := FindDaslightWindow()
	if daslightTitle != "" {
		engine.Log("info", fmt.Sprintf("Fenêtre Daslight détectée : %q", daslightTitle))
	} else {
		engine.Log("warn", "Daslight non détecté pour l'instant (lancez Daslight Virtual Controller 3).")
	}

	stopCh := make(chan struct{})
	go StartSupabaseRealtimeLoop(engine, sessionChanged, stopCh)

	var menuMu sync.Mutex
	var menuSessions []SessionSummary

	if cfgSession, cfgSource := resolveConfiguredSession(*sessionFlag); cfgSession != "" {
		selectSession(cfgSession, cfgSource)
	} else {
		sessions, err := FetchAvailableSessions()
		if err != nil {
			engine.Log("warn", fmt.Sprintf("Impossible de lister les sessions (%v), utilisation de 'default'", err))
			selectSession(DefaultSessionID, "repli")
		} else if len(sessions) == 0 {
			selectSession(DefaultSessionID, "aucune session")
		} else if len(sessions) == 1 {
			selectSession(sessions[0].ID, "session unique")
		} else {
			menuMu.Lock()
			menuSessions = sessions
			menuMu.Unlock()
			engine.Log("warn", fmt.Sprintf("%d sessions détectées : choisissez un numéro ci-dessous ou ouvrez ?view=dmx&session=...", len(sessions)))
			printSessionMenu(sessions)
		}
	}

	// Periodic window & status refresh every 4 seconds for browser UI
	go func() {
		ticker := time.NewTicker(4 * time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-stopCh:
				return
			case <-ticker.C:
				hub.BroadcastStatus(engine.GetSnapshot())
			}
		}
	}()

	// Interactive stdin loop
	go func() {
		scanner := bufio.NewScanner(os.Stdin)
		for scanner.Scan() {
			raw := strings.TrimSpace(scanner.Text())
			cmd := strings.ToLower(raw)

			if num, err := strconv.Atoi(raw); err == nil && num >= 1 {
				menuMu.Lock()
				list := menuSessions
				menuMu.Unlock()
				if num <= len(list) {
					chosen := list[num-1]
					selectSession(chosen.ID, fmt.Sprintf("%s • %s", chosen.SessionDate, chosen.SessionLocation))
					continue
				}
			}

			switch cmd {
			case "r", "resync":
				engine.Log("info", "Resynchronisation manuelle de toutes les lumières...")
				engine.ResyncAll()
			case "s", "session", "sessions", "list":
				sessions, err := FetchAvailableSessions()
				if err != nil {
					engine.Log("error", fmt.Sprintf("Erreur récupération des sessions : %v", err))
				} else if len(sessions) == 0 {
					engine.Log("warn", "Aucune session trouvée dans Supabase.")
				} else {
					menuMu.Lock()
					menuSessions = sessions
					menuMu.Unlock()
					printSessionMenu(sessions)
				}
			case "q", "quit", "exit":
				close(stopCh)
				os.Exit(0)
			}
		}
	}()

	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, os.Interrupt, syscall.SIGTERM)
	<-sigCh

	fmt.Println("\nFermeture de QuizMaster DMX Companion...")
	close(stopCh)
}
