// Port de lib/sftp-connections.ts. process.cwd() n'a pas de sens pour un
// .exe autonome : on utilise os.UserConfigDir() à la place.
package sftpstore

import (
	"encoding/json"
	"os"
	"path/filepath"
	"sort"
	"sync"

	"github.com/google/uuid"
)

type Connection struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	Host     string `json:"host"`
	Port     int    `json:"port"`
	User     string `json:"user"`
	Password string `json:"password"`
}

type Input struct {
	Name     string
	Host     string
	Port     int
	User     string
	Password string
}

var mu sync.Mutex

func dataPath() (string, error) {
	configDir, err := os.UserConfigDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(configDir, "ssh-web-manager", "sftp.json"), nil
}

func readAll() ([]Connection, error) {
	path, err := dataPath()
	if err != nil {
		return nil, err
	}
	data, err := os.ReadFile(path)
	if err != nil {
		if os.IsNotExist(err) {
			return []Connection{}, nil
		}
		return nil, err
	}
	var conns []Connection
	if err := json.Unmarshal(data, &conns); err != nil {
		return []Connection{}, nil
	}
	return conns, nil
}

func writeAll(conns []Connection) error {
	path, err := dataPath()
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	data, err := json.MarshalIndent(conns, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(path, data, 0o600)
}

func List() ([]Connection, error) {
	mu.Lock()
	defer mu.Unlock()
	conns, err := readAll()
	if err != nil {
		return nil, err
	}
	sort.Slice(conns, func(i, j int) bool { return conns[i].Name < conns[j].Name })
	return conns, nil
}

func Add(input Input) (*Connection, error) {
	mu.Lock()
	defer mu.Unlock()
	conns, err := readAll()
	if err != nil {
		return nil, err
	}
	conn := Connection{
		ID:       uuid.NewString(),
		Name:     input.Name,
		Host:     input.Host,
		Port:     input.Port,
		User:     input.User,
		Password: input.Password,
	}
	conns = append(conns, conn)
	if err := writeAll(conns); err != nil {
		return nil, err
	}
	return &conn, nil
}

func Delete(id string) error {
	mu.Lock()
	defer mu.Unlock()
	conns, err := readAll()
	if err != nil {
		return err
	}
	filtered := conns[:0]
	for _, c := range conns {
		if c.ID != id {
			filtered = append(filtered, c)
		}
	}
	return writeAll(filtered)
}
