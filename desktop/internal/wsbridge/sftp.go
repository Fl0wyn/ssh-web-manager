// Port de ws-server/sftp-bridge.ts : protocole JSON SftpClientMessage/
// SftpServerMessage (voir types/sftp.ts) au-dessus d'une connexion WebSocket.
package wsbridge

import (
	"encoding/json"
	"log"
	"sync"

	"github.com/gorilla/websocket"

	"sshwm/internal/localfs"
	"sshwm/internal/sftpsession"
	"sshwm/internal/sshsession"
)

type sftpCredentials struct {
	Host     string `json:"host"`
	Port     int    `json:"port"`
	User     string `json:"user"`
	Password string `json:"password"`
}

type sftpClientMessage struct {
	Type        string           `json:"type"`
	Host        string           `json:"host,omitempty"`
	Credentials *sftpCredentials `json:"credentials,omitempty"`
	RequestID   string           `json:"requestId,omitempty"`
	Path        string           `json:"path,omitempty"`
	TransferID  string           `json:"transferId,omitempty"`
	Direction   string           `json:"direction,omitempty"`
	LocalPath   string           `json:"localPath,omitempty"`
	RemotePath  string           `json:"remotePath,omitempty"`
	Responses   []string         `json:"responses,omitempty"`
}

type sftpServerMessage struct {
	Type          string                                  `json:"type"`
	HomePath      string                                  `json:"homePath,omitempty"`
	LocalHomePath string                                  `json:"localHomePath,omitempty"`
	RequestID     string                                  `json:"requestId,omitempty"`
	Entries       []sftpsession.Entry                     `json:"entries,omitempty"`
	TransferID    string                                  `json:"transferId,omitempty"`
	BytesWritten  int64                                   `json:"bytesWritten,omitempty"`
	BytesRead     int64                                   `json:"bytesRead,omitempty"`
	TotalSize     int64                                   `json:"totalSize,omitempty"`
	Name          string                                  `json:"name,omitempty"`
	Instructions  string                                  `json:"instructions,omitempty"`
	Prompts       []sshsession.KeyboardInteractivePrompt   `json:"prompts,omitempty"`
	Message       string                                  `json:"message,omitempty"`
	Fatal         bool                                    `json:"fatal,omitempty"`
}

// sftpServerMessageRaw sert à injecter "entries" avec le bon type JSON selon
// qu'il s'agit d'une liste distante (sftpsession.Entry) ou locale
// (localfs.Entry), tout en gardant un seul type Go source de vérité côté
// Entries ci-dessus serait trop rigide : on sérialise donc à la main pour
// local-list-result.
type localListResult struct {
	Type      string          `json:"type"`
	RequestID string          `json:"requestId"`
	Entries   []localfs.Entry `json:"entries"`
}

func AttachSftpBridge(conn *websocket.Conn) {
	w := &connWriterGeneric{conn: conn}
	var session *sftpsession.Session
	var sessionMu sync.Mutex
	transfers := map[string]*sftpsession.TransferHandle{}
	var transfersMu sync.Mutex

	promptCh := make(chan []string, 1)

	prompt := func(name, instructions string, prompts []sshsession.KeyboardInteractivePrompt) []string {
		w.send(sftpServerMessage{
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

		var msg sftpClientMessage
		if err := json.Unmarshal(raw, &msg); err != nil {
			continue
		}

		switch msg.Type {
		case "connect":
			sessionMu.Lock()
			already := session != nil
			sessionMu.Unlock()
			if already {
				continue
			}

			cb := sftpsession.Callbacks{
				OnReady: func(homePath string) {
					w.send(sftpServerMessage{
						Type:          "ready",
						HomePath:      homePath,
						LocalHomePath: localfs.DefaultLocalHome(),
					})
				},
				OnError: func(message string, fatal bool) {
					w.send(sftpServerMessage{Type: "error", Message: message, Fatal: fatal})
				},
				OnClosed: func() { w.send(sftpServerMessage{Type: "closed"}) },
			}

			if msg.Credentials != nil {
				creds := sshsession.PasswordCredentials{
					Host:     msg.Credentials.Host,
					Port:     msg.Credentials.Port,
					User:     msg.Credentials.User,
					Password: msg.Credentials.Password,
				}
				go func() {
					s := sftpsession.CreateSessionFromPassword(creds, cb)
					sessionMu.Lock()
					session = s
					sessionMu.Unlock()
				}()
			} else {
				go func(host string) {
					s := sftpsession.CreateSessionFromAlias(host, prompt, cb)
					sessionMu.Lock()
					session = s
					sessionMu.Unlock()
				}(msg.Host)
			}

		case "list":
			sessionMu.Lock()
			s := session
			sessionMu.Unlock()
			requestID := msg.RequestID
			go func() {
				if s == nil {
					w.send(sftpServerMessage{Type: "list-error", RequestID: requestID, Message: "Session SFTP non prete."})
					return
				}
				entries, err := s.List(msg.Path)
				if err != nil {
					w.send(sftpServerMessage{Type: "list-error", RequestID: requestID, Message: err.Error()})
					return
				}
				w.send(sftpServerMessage{Type: "list-result", RequestID: requestID, Entries: entries})
			}()

		case "local-list":
			requestID := msg.RequestID
			localPath := msg.Path
			go func() {
				entries, err := localfs.ListDir(localPath)
				if err != nil {
					w.send(sftpServerMessage{Type: "local-list-error", RequestID: requestID, Message: err.Error()})
					return
				}
				w.sendRaw(localListResult{Type: "local-list-result", RequestID: requestID, Entries: entries})
			}()

		case "transfer-start":
			sessionMu.Lock()
			s := session
			sessionMu.Unlock()
			if s == nil {
				continue
			}
			transferID := msg.TransferID
			var handle *sftpsession.TransferHandle
			if msg.Direction == "upload" {
				handle = s.PipeUpload(msg.LocalPath, msg.RemotePath,
					func(written, total int64) {
						w.send(sftpServerMessage{Type: "upload-progress", TransferID: transferID, BytesWritten: written, TotalSize: total})
					},
					func(errMsg string) {
						transfersMu.Lock()
						delete(transfers, transferID)
						transfersMu.Unlock()
						if errMsg != "" {
							w.send(sftpServerMessage{Type: "upload-error", TransferID: transferID, Message: errMsg})
						} else {
							w.send(sftpServerMessage{Type: "upload-complete", TransferID: transferID})
						}
					})
			} else {
				handle = s.PipeDownload(msg.RemotePath, msg.LocalPath,
					func(read, total int64) {
						w.send(sftpServerMessage{Type: "download-progress", TransferID: transferID, BytesRead: read, TotalSize: total})
					},
					func(errMsg string) {
						transfersMu.Lock()
						delete(transfers, transferID)
						transfersMu.Unlock()
						if errMsg != "" {
							w.send(sftpServerMessage{Type: "download-error", TransferID: transferID, Message: errMsg})
						} else {
							w.send(sftpServerMessage{Type: "download-complete", TransferID: transferID})
						}
					})
			}
			transfersMu.Lock()
			transfers[transferID] = handle
			transfersMu.Unlock()

		case "cancel-transfer":
			transfersMu.Lock()
			if h, ok := transfers[msg.TransferID]; ok {
				h.Cancel()
				delete(transfers, msg.TransferID)
			}
			transfersMu.Unlock()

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

// connWriterGeneric sérialise les écritures JSON concurrentes (mêmes
// raisons que connWriter dans shell.go).
type connWriterGeneric struct {
	mu   sync.Mutex
	conn *websocket.Conn
}

func (w *connWriterGeneric) send(msg sftpServerMessage) {
	w.mu.Lock()
	defer w.mu.Unlock()
	if err := w.conn.WriteJSON(msg); err != nil {
		log.Printf("[ws-sftp] write error: %v", err)
	}
}

func (w *connWriterGeneric) sendRaw(v interface{}) {
	w.mu.Lock()
	defer w.mu.Unlock()
	if err := w.conn.WriteJSON(v); err != nil {
		log.Printf("[ws-sftp] write error: %v", err)
	}
}
