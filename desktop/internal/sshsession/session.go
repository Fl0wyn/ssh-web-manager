// Port de lib/ssh-session-manager.ts : shell interactif sur une connexion
// ssh2 authentifiée.
package sshsession

import (
	"io"
	"sync"

	"golang.org/x/crypto/ssh"
)

type Callbacks struct {
	OnReady  func()
	OnData   func(data string)
	OnError  func(message string, fatal bool)
	OnClosed func()
}

type Session struct {
	client  *ssh.Client
	session *ssh.Session
	stdin   io.WriteCloser
	mu      sync.Mutex
	closed  bool
}

// CreateSession ouvre un shell interactif sur alias (résolu via
// ~/.ssh/config) et câble les callbacks comme le ferait ssh-bridge.ts.
// Bloquant : à appeler depuis sa propre goroutine.
func CreateSession(alias string, cols, rows int, prompt Prompter, cb Callbacks) *Session {
	s := &Session{}

	client, _, err := ConnectAuthenticated(alias, prompt)
	if err != nil {
		cb.OnError(err.Error(), true)
		return s
	}
	s.client = client

	sshSession, err := client.NewSession()
	if err != nil {
		cb.OnError(err.Error(), true)
		client.Close()
		return s
	}
	s.session = sshSession

	modes := ssh.TerminalModes{}
	if err := sshSession.RequestPty("xterm-256color", rows, cols, modes); err != nil {
		cb.OnError(err.Error(), true)
		sshSession.Close()
		client.Close()
		return s
	}

	stdout, err := sshSession.StdoutPipe()
	if err != nil {
		cb.OnError(err.Error(), true)
		sshSession.Close()
		client.Close()
		return s
	}
	stderr, err := sshSession.StderrPipe()
	if err != nil {
		cb.OnError(err.Error(), true)
		sshSession.Close()
		client.Close()
		return s
	}
	stdin, err := sshSession.StdinPipe()
	if err != nil {
		cb.OnError(err.Error(), true)
		sshSession.Close()
		client.Close()
		return s
	}
	s.stdin = stdin

	if err := sshSession.Shell(); err != nil {
		cb.OnError(err.Error(), true)
		sshSession.Close()
		client.Close()
		return s
	}

	cb.OnReady()

	var closeOnce sync.Once
	finishClosed := func() {
		closeOnce.Do(func() {
			s.mu.Lock()
			s.closed = true
			s.mu.Unlock()
			cb.OnClosed()
		})
	}

	go streamToCallback(stdout, cb.OnData)
	go streamToCallback(stderr, cb.OnData)

	go func() {
		_ = sshSession.Wait()
		client.Close()
		finishClosed()
	}()

	return s
}

func streamToCallback(r io.Reader, onData func(string)) {
	buf := make([]byte, 32*1024)
	for {
		n, err := r.Read(buf)
		if n > 0 {
			onData(string(buf[:n]))
		}
		if err != nil {
			return
		}
	}
}

func (s *Session) Write(data string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed || s.stdin == nil {
		return
	}
	_, _ = s.stdin.Write([]byte(data))
}

func (s *Session) Resize(cols, rows int) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed || s.session == nil {
		return
	}
	_ = s.session.WindowChange(rows, cols)
}

func (s *Session) Close() {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.session != nil {
		_ = s.session.Close()
	}
	if s.client != nil {
		_ = s.client.Close()
	}
}
