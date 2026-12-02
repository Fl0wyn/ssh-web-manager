// Port de lib/sftp-session-manager.ts.
package sftpsession

import (
	"fmt"
	"io"
	"os"
	"path"
	"sync"

	"github.com/pkg/sftp"
	"golang.org/x/crypto/ssh"

	"sshwm/internal/sshsession"
)

type Entry struct {
	Name        string `json:"name"`
	Path        string `json:"path"`
	Type        string `json:"type"` // "file" | "dir" | "symlink"
	Size        int64  `json:"size"`
	Mtime       int64  `json:"mtime"` // ms epoch
	Permissions string `json:"permissions"`
}

type Callbacks struct {
	OnReady  func(homePath string)
	OnError  func(message string, fatal bool)
	OnClosed func()
}

type TransferHandle struct {
	cancel func()
}

func (t *TransferHandle) Cancel() {
	if t.cancel != nil {
		t.cancel()
	}
}

type Session struct {
	client *ssh.Client
	sftp   *sftp.Client
	mu     sync.Mutex
	closed bool
}

// CreateSessionFromAlias ouvre une session SFTP sur un host de
// ~/.ssh/config. Bloquant : à appeler depuis sa propre goroutine.
func CreateSessionFromAlias(alias string, prompt sshsession.Prompter, cb Callbacks) *Session {
	client, _, err := sshsession.ConnectAuthenticated(alias, prompt)
	if err != nil {
		cb.OnError(err.Error(), true)
		return &Session{}
	}
	return createSession(client, cb)
}

// CreateSessionFromPassword ouvre une session SFTP par mot de passe direct.
func CreateSessionFromPassword(creds sshsession.PasswordCredentials, cb Callbacks) *Session {
	client, err := sshsession.ConnectWithPassword(creds)
	if err != nil {
		cb.OnError(err.Error(), true)
		return &Session{}
	}
	return createSession(client, cb)
}

func createSession(client *ssh.Client, cb Callbacks) *Session {
	s := &Session{client: client}

	sftpClient, err := sftp.NewClient(client)
	if err != nil {
		cb.OnError(err.Error(), true)
		client.Close()
		return s
	}
	s.sftp = sftpClient

	home, err := sftpClient.Getwd()
	if err != nil {
		home = "/"
	}
	cb.OnReady(home)

	go func() {
		// pkg/sftp n'expose pas d'évènement "close" direct : on détecte la
		// perte de connexion sous-jacente via le Wait() du client ssh.
		_ = client.Wait()
		s.mu.Lock()
		s.closed = true
		s.mu.Unlock()
		cb.OnClosed()
	}()

	return s
}

// permissionsFromMode reproduit exactement permissionsFromMode() en TS :
// toujours "-" en tête, suivi des 9 bits rwx issus du mode Unix.
func permissionsFromMode(mode os.FileMode) string {
	perm := uint32(mode.Perm())
	bits := []struct {
		mask uint32
		ch   byte
	}{
		{0o400, 'r'}, {0o200, 'w'}, {0o100, 'x'},
		{0o040, 'r'}, {0o020, 'w'}, {0o010, 'x'},
		{0o004, 'r'}, {0o002, 'w'}, {0o001, 'x'},
	}
	out := make([]byte, 0, 10)
	out = append(out, '-')
	for _, b := range bits {
		if perm&b.mask != 0 {
			out = append(out, b.ch)
		} else {
			out = append(out, '-')
		}
	}
	return string(out)
}

func entryType(info os.FileInfo) string {
	switch {
	case info.Mode()&os.ModeSymlink != 0:
		return "symlink"
	case info.IsDir():
		return "dir"
	default:
		return "file"
	}
}

func (s *Session) List(remotePath string) ([]Entry, error) {
	if s.sftp == nil {
		return nil, fmt.Errorf("Session SFTP non prete.")
	}
	infos, err := s.sftp.ReadDir(remotePath)
	if err != nil {
		return nil, err
	}
	entries := make([]Entry, 0, len(infos))
	for _, info := range infos {
		entries = append(entries, Entry{
			Name:        info.Name(),
			Path:        path.Join(remotePath, info.Name()),
			Type:        entryType(info),
			Size:        info.Size(),
			Mtime:       info.ModTime().UnixMilli(),
			Permissions: permissionsFromMode(info.Mode()),
		})
	}
	return entries, nil
}

func (s *Session) PipeUpload(localPath, remotePath string, onProgress func(written, total int64), onDone func(errMsg string)) *TransferHandle {
	if s.sftp == nil {
		onDone("Session SFTP non prete.")
		return &TransferHandle{}
	}

	cancelCh := make(chan struct{})
	var cancelOnce sync.Once
	handle := &TransferHandle{cancel: func() {
		cancelOnce.Do(func() { close(cancelCh) })
	}}

	go func() {
		stat, err := os.Stat(localPath)
		if err != nil {
			onDone(err.Error())
			return
		}
		total := stat.Size()

		src, err := os.Open(localPath)
		if err != nil {
			onDone(err.Error())
			return
		}
		defer src.Close()

		dst, err := s.sftp.Create(remotePath)
		if err != nil {
			onDone(err.Error())
			return
		}
		defer dst.Close()

		written, err := copyWithProgress(dst, src, cancelCh, func(n int64) {
			onProgress(n, total)
		})
		_ = written
		if err != nil {
			if err == errCancelled {
				return
			}
			onDone(err.Error())
			return
		}
		onDone("")
	}()

	return handle
}

func (s *Session) PipeDownload(remotePath, localPath string, onProgress func(read, total int64), onDone func(errMsg string)) *TransferHandle {
	if s.sftp == nil {
		onDone("Session SFTP non prete.")
		return &TransferHandle{}
	}

	cancelCh := make(chan struct{})
	var cancelOnce sync.Once
	handle := &TransferHandle{cancel: func() {
		cancelOnce.Do(func() { close(cancelCh) })
	}}

	go func() {
		stat, err := s.sftp.Stat(remotePath)
		if err != nil {
			onDone(err.Error())
			return
		}
		total := stat.Size()

		src, err := s.sftp.Open(remotePath)
		if err != nil {
			onDone(err.Error())
			return
		}
		defer src.Close()

		dst, err := os.Create(localPath)
		if err != nil {
			onDone(err.Error())
			return
		}
		defer dst.Close()

		_, err = copyWithProgress(dst, src, cancelCh, func(n int64) {
			onProgress(n, total)
		})
		if err != nil {
			if err == errCancelled {
				return
			}
			onDone(err.Error())
			return
		}
		onDone("")
	}()

	return handle
}

var errCancelled = fmt.Errorf("transfert annule")

func copyWithProgress(dst io.Writer, src io.Reader, cancelCh <-chan struct{}, onProgress func(n int64)) (int64, error) {
	buf := make([]byte, 32*1024)
	var total int64
	for {
		select {
		case <-cancelCh:
			return total, errCancelled
		default:
		}

		n, readErr := src.Read(buf)
		if n > 0 {
			if _, writeErr := dst.Write(buf[:n]); writeErr != nil {
				return total, writeErr
			}
			total += int64(n)
			onProgress(total)
		}
		if readErr != nil {
			if readErr == io.EOF {
				return total, nil
			}
			return total, readErr
		}
	}
}

func (s *Session) Close() {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.sftp != nil {
		_ = s.sftp.Close()
	}
	if s.client != nil {
		_ = s.client.Close()
	}
}
