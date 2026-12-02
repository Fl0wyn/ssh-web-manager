// Port des routes app/api/** : servies par Go via AssetServer.Handler, en
// parallèle des fichiers statiques Next.js exportés.
package httpapi

import (
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"

	"sshwm/internal/sftpstore"
	"sshwm/internal/sshconfig"
)

func writeJSON(w http.ResponseWriter, status int, v interface{}) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeError(w http.ResponseWriter, status int, message string) {
	writeJSON(w, status, map[string]string{"error": message})
}

func sshDir() (string, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(home, ".ssh"), nil
}

// NewHandler construit le routeur HTTP /api/* branché sur AssetServer.Handler.
// Les chemins non préfixés par /api sont délégués à next, qui sert les
// fichiers statiques exportés (voir cmd principal).
func NewHandler(next http.Handler) http.Handler {
	mux := http.NewServeMux()

	mux.HandleFunc("GET /api/ssh/hosts", handleListHosts)
	mux.HandleFunc("GET /api/ssh/hosts/{name}", handleResolveHost)
	mux.HandleFunc("GET /api/ssh/config", handleGetConfig)
	mux.HandleFunc("PUT /api/ssh/config", handlePutConfig)
	mux.HandleFunc("GET /api/ssh/keys", handleListKeys)
	mux.HandleFunc("GET /api/ssh/keys/{name}", handleGetKey)
	mux.HandleFunc("POST /api/ssh/open-terminal", handleOpenTerminal)
	mux.HandleFunc("GET /api/sftp/connections", handleListSftpConnections)
	mux.HandleFunc("POST /api/sftp/connections", handleAddSftpConnection)
	mux.HandleFunc("DELETE /api/sftp/connections/{id}", handleDeleteSftpConnection)

	mux.Handle("/", next)
	return mux
}

func handleListHosts(w http.ResponseWriter, r *http.Request) {
	hosts, err := sshconfig.ListHosts()
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, hosts)
}

func handleResolveHost(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("name")
	host, err := sshconfig.ResolveHost(name)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if host == nil {
		writeError(w, http.StatusNotFound, fmt.Sprintf("Aucun host %q trouve dans ~/.ssh/config.", name))
		return
	}
	writeJSON(w, http.StatusOK, host)
}

func handleGetConfig(w http.ResponseWriter, r *http.Request) {
	content, err := sshconfig.ReadConfigFile()
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"content": content})
}

func handlePutConfig(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Content *string `json:"content"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil || body.Content == nil {
		writeError(w, http.StatusBadRequest, "Le champ 'content' est requis.")
		return
	}
	if err := sshconfig.WriteConfigFile(*body.Content); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func handleListKeys(w http.ResponseWriter, r *http.Request) {
	dir, err := sshDir()
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		if os.IsNotExist(err) {
			writeJSON(w, http.StatusOK, map[string]interface{}{"entries": []interface{}{}})
			return
		}
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}

	type keyEntry struct {
		Name string `json:"name"`
	}
	names := []keyEntry{}
	for _, e := range entries {
		if e.IsDir() || e.Name() == "config" || e.Name() == "known_hosts" {
			continue
		}
		names = append(names, keyEntry{Name: e.Name()})
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{"entries": names})
}

func handleGetKey(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("name")
	if strings.ContainsAny(name, "/\\") || strings.Contains(name, "..") {
		writeError(w, http.StatusBadRequest, "Nom de fichier invalide.")
		return
	}
	dir, err := sshDir()
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	filePath := filepath.Join(dir, name)
	info, err := os.Stat(filePath)
	if err != nil || info.IsDir() {
		writeError(w, http.StatusNotFound, "Fichier introuvable.")
		return
	}
	content, err := os.ReadFile(filePath)
	if err != nil {
		writeError(w, http.StatusNotFound, "Fichier introuvable.")
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"content": string(content)})
}

func handleOpenTerminal(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Host string `json:"host"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil || body.Host == "" {
		writeError(w, http.StatusBadRequest, "Host requis.")
		return
	}

	host, err := sshconfig.ResolveHost(body.Host)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if host == nil {
		writeError(w, http.StatusNotFound, fmt.Sprintf("Aucun host %q trouve dans ~/.ssh/config.", body.Host))
		return
	}

	cmd := exec.Command("wt.exe", "ssh", body.Host)
	if err := cmd.Start(); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	go cmd.Wait()

	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func handleListSftpConnections(w http.ResponseWriter, r *http.Request) {
	conns, err := sftpstore.List()
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, conns)
}

func handleAddSftpConnection(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Name     string      `json:"name"`
		Host     string      `json:"host"`
		Port     json.Number `json:"port"`
		User     string      `json:"user"`
		Password *string     `json:"password"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "Corps de requete invalide.")
		return
	}
	if strings.TrimSpace(body.Name) == "" {
		writeError(w, http.StatusBadRequest, "Le champ 'name' est requis.")
		return
	}
	if strings.TrimSpace(body.Host) == "" {
		writeError(w, http.StatusBadRequest, "Le champ 'host' est requis.")
		return
	}
	if strings.TrimSpace(body.User) == "" {
		writeError(w, http.StatusBadRequest, "Le champ 'user' est requis.")
		return
	}
	if body.Password == nil {
		writeError(w, http.StatusBadRequest, "Le champ 'password' est requis.")
		return
	}

	port := 22
	if body.Port != "" {
		if p, err := body.Port.Int64(); err == nil && p > 0 {
			port = int(p)
		}
	}

	conn, err := sftpstore.Add(sftpstore.Input{
		Name:     strings.TrimSpace(body.Name),
		Host:     strings.TrimSpace(body.Host),
		Port:     port,
		User:     strings.TrimSpace(body.User),
		Password: *body.Password,
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, conn)
}

func handleDeleteSftpConnection(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if err := sftpstore.Delete(id); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}
