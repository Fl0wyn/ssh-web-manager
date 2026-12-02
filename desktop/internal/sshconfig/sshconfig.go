// Package sshconfig lit et écrit ~/.ssh/config, et résout les hosts.
// Port de lib/ssh-config.ts.
package sshconfig

import (
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"

	"github.com/kevinburke/ssh_config"
)

var excludedHosts = map[string]bool{
	"github":     true,
	"github.com": true,
}

type HostEntry struct {
	Name        string `json:"name"`
	Description string `json:"description"`
}

type ResolvedHost struct {
	Name          string   `json:"name"`
	Hostname      string   `json:"hostname"`
	User          string   `json:"user,omitempty"`
	Port          int      `json:"port"`
	IdentityFiles []string `json:"identityFiles"`
	ProxyJump     string   `json:"proxyJump,omitempty"`
}

func configPath() string {
	home, _ := os.UserHomeDir()
	return filepath.Join(home, ".ssh", "config")
}

func ReadConfigFile() (string, error) {
	path := configPath()
	data, err := os.ReadFile(path)
	if err != nil {
		if os.IsNotExist(err) {
			return "", nil
		}
		return "", err
	}
	return string(data), nil
}

func WriteConfigFile(content string) error {
	if _, err := ssh_config.Decode(strings.NewReader(content)); err != nil {
		return fmt.Errorf("configuration SSH invalide: %w", err)
	}
	path := configPath()
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	return os.WriteFile(path, []byte(content), 0o600)
}

func isWildcard(alias string) bool {
	return strings.ContainsAny(alias, "*?")
}

func parse() (*ssh_config.Config, error) {
	text, err := ReadConfigFile()
	if err != nil {
		return nil, err
	}
	if text == "" {
		return nil, nil
	}
	return ssh_config.Decode(strings.NewReader(text))
}

// descriptionOf lit le commentaire en tête du bloc Host (première ligne de
// la section si c'est un commentaire), à l'image de descriptionOf() en TS.
func descriptionOf(host *ssh_config.Host) string {
	if len(host.Nodes) == 0 {
		return ""
	}
	if empty, ok := host.Nodes[0].(*ssh_config.Empty); ok && empty.Comment != "" {
		return strings.TrimSpace(empty.Comment)
	}
	return ""
}

func ListHosts() ([]HostEntry, error) {
	cfg, err := parse()
	if err != nil {
		return nil, err
	}
	if cfg == nil {
		return []HostEntry{}, nil
	}

	entries := map[string]string{}
	order := []string{}

	for _, host := range cfg.Hosts {
		if host.Patterns == nil || len(host.Patterns) == 0 {
			continue
		}

		description := descriptionOf(host)

		for _, pattern := range host.Patterns {
			alias := pattern.String()
			if isWildcard(alias) {
				continue
			}
			if excludedHosts[strings.ToLower(alias)] {
				continue
			}
			if _, exists := entries[alias]; !exists {
				order = append(order, alias)
			}
			entries[alias] = description
		}
	}

	result := make([]HostEntry, 0, len(order))
	for _, name := range order {
		result = append(result, HostEntry{Name: name, Description: entries[name]})
	}

	sort.Slice(result, func(i, j int) bool {
		if result[i].Description != result[j].Description {
			return result[i].Description < result[j].Description
		}
		return result[i].Name < result[j].Name
	})

	return result, nil
}

func expandHome(p string) string {
	if strings.HasPrefix(p, "~") {
		home, _ := os.UserHomeDir()
		return filepath.Join(home, strings.TrimPrefix(p, "~"))
	}
	return p
}

func knownAliases(cfg *ssh_config.Config) map[string]bool {
	known := map[string]bool{}
	for _, host := range cfg.Hosts {
		for _, pattern := range host.Patterns {
			known[pattern.String()] = true
		}
	}
	return known
}

func ResolveHost(alias string) (*ResolvedHost, error) {
	cfg, err := parse()
	if err != nil {
		return nil, err
	}
	if cfg == nil {
		return nil, nil
	}

	if !knownAliases(cfg)[alias] {
		return nil, nil
	}

	hostname, err := cfg.Get(alias, "HostName")
	if err != nil {
		return nil, err
	}
	if hostname == "" {
		hostname = alias
	}
	user, err := cfg.Get(alias, "User")
	if err != nil {
		return nil, err
	}
	portStr, err := cfg.Get(alias, "Port")
	if err != nil {
		return nil, err
	}
	port := 22
	if portStr != "" {
		if p, convErr := strconv.Atoi(portStr); convErr == nil {
			port = p
		}
	}
	proxyJump, err := cfg.Get(alias, "ProxyJump")
	if err != nil {
		return nil, err
	}

	identityFilesRaw, err := cfg.GetAll(alias, "IdentityFile")
	if err != nil {
		return nil, err
	}
	identityFiles := []string{}
	for _, f := range identityFilesRaw {
		identityFiles = append(identityFiles, expandHome(f))
	}

	return &ResolvedHost{
		Name:          alias,
		Hostname:      hostname,
		User:          user,
		Port:          port,
		IdentityFiles: identityFiles,
		ProxyJump:     proxyJump,
	}, nil
}
