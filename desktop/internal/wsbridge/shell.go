// Port de ws-server/ssh-bridge.ts : protocole JSON ClientMessage/ServerMessage
// (voir types/ssh.ts) au-dessus d'une connexion WebSocket.
package wsbridge

import (
	"encoding/json"
	"log"
	"sync"

	"github.com/gorilla/websocket"

	"sshwm/internal/sshsession"
)

type shellClientMessage struct {
	Type      string   `json:"type"`
	Host      string   `json:"host,omitempty"`
	Cols      int      `json:"cols,omitempty"`
	Rows      int      `json:"rows,omitempty"`
	Data      string   `json:"data,omitempty"`
	Responses []string `json:"responses,omitempty"`
}

type shellServerMessage struct {
	Type         string                                `json:"type"`
	Data         string                                `json:"data,omitempty"`
	Name         string                                `json:"name,omitempty"`
	Instructions string                                `json:"instructions,omitempty"`
	Prompts      []sshsession.KeyboardInteractivePrompt `json:"prompts,omitempty"`
	Message      string                                `json:"message,omitempty"`
	Fatal        bool                                   `json:"fatal,omitempty"`
}

// connWriter sérialise les écritures concurrentes sur la connexion
// WebSocket : gorilla panique si deux goroutines écrivent en même temps, et
// stdout/stderr/erreurs peuvent arriver en parallèle.
type connWriter struct {
	mu   sync.Mutex
	conn *websocket.Conn
}

func (w *connWriter) send(msg shellServerMessage) {
	w.mu.Lock()
	defer w.mu.Unlock()
	if err := w.conn.WriteJSON(msg); err != nil {
		log.Printf("[ws-shell] write error: %v", err)
	}
}

func AttachShellBridge(conn *websocket.Conn) {
	w := &connWriter{conn: conn}
	var session *sshsession.Session
	var sessionMu sync.Mutex

	promptCh := make(chan []string, 1)

	prompt := func(name, instructions string, prompts []sshsession.KeyboardInteractivePrompt) []string {
		w.send(shellServerMessage{
			Type:         "keyboard-interactive-prompt",
			Name:         name,
			Instructions: instructions,
			Prompts:      prompts,
		})
		responses, ok := <-promptCh
		if !ok {
			return nil
		}
		return responses
	}

	defer func() {
		sessionMu.Lock()
		if session != nil {
			session.Close()
		}
		sessionMu.Unlock()
		close(promptCh)
	}()

	for {
		_, raw, err := conn.ReadMessage()
		if err != nil {
			return
		}

		var msg shellClientMessage
		if err := json.Unmarshal(raw, &msg); err != nil {
			continue
		}

		switch msg.Type {
		case "connect":
			sessionMu.Lock()
			alreadyConnected := session != nil
			sessionMu.Unlock()
			if alreadyConnected {
				continue
			}

			go func(host string, cols, rows int) {
				s := sshsession.CreateSession(host, cols, rows, prompt, sshsession.Callbacks{
					OnReady: func() { w.send(shellServerMessage{Type: "ready"}) },
					OnData:  func(data string) { w.send(shellServerMessage{Type: "data", Data: data}) },
					OnError: func(message string, fatal bool) {
						w.send(shellServerMessage{Type: "error", Message: message, Fatal: fatal})
					},
					OnClosed: func() { w.send(shellServerMessage{Type: "closed"}) },
				})
				sessionMu.Lock()
				session = s
				sessionMu.Unlock()
			}(msg.Host, msg.Cols, msg.Rows)

		case "data":
			sessionMu.Lock()
			s := session
			sessionMu.Unlock()
			if s != nil {
				s.Write(msg.Data)
			}

		case "resize":
			sessionMu.Lock()
			s := session
			sessionMu.Unlock()
			if s != nil {
				s.Resize(msg.Cols, msg.Rows)
			}

		case "keyboard-interactive-response":
			promptCh <- msg.Responses

		case "disconnect":
			sessionMu.Lock()
			if session != nil {
				session.Close()
				session = nil
			}
			sessionMu.Unlock()
		}
	}
}
