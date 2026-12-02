// Port de ws-server/index.ts : sert /shell et /sftp sur 127.0.0.1:4101.
package wsbridge

import (
	"fmt"
	"log"
	"net"
	"net/http"
	"strings"

	"github.com/gorilla/websocket"
)

const Port = "4101"

// allowedOriginPrefixes couvre les origines possibles d'une page Wails
// embarquée (webview2 sert les assets locaux sous des schémas internes) ---
// jamais un simple `return true`, car ce socket pilote des sessions SSH avec
// les clés de l'utilisateur et lit/écrit des fichiers locaux.
var allowedOriginPrefixes = []string{
	"wails://",
	"http://wails.localhost",
	"https://wails.localhost",
	"http://localhost",
}

func checkOrigin(r *http.Request) bool {
	origin := r.Header.Get("Origin")
	if origin == "" {
		// Les apps natives (WebView2 embarqué) n'envoient pas toujours un
		// en-tête Origin.
		return true
	}
	for _, prefix := range allowedOriginPrefixes {
		if strings.HasPrefix(origin, prefix) {
			return true
		}
	}
	return false
}

var upgrader = websocket.Upgrader{
	CheckOrigin: checkOrigin,
}

// Listen lie le port de façon synchrone : à appeler depuis main() avant
// wails.Run, pour qu'un port déjà occupé (ex: un ancien ws-server Node
// encore vivant) échoue bruyamment au lieu d'être avalé silencieusement par
// une goroutine dont l'erreur ne finit que dans un log invisible en mode
// GUI.
func Listen() (net.Listener, error) {
	ln, err := net.Listen("tcp", "127.0.0.1:"+Port)
	if err != nil {
		return nil, fmt.Errorf("port %s deja utilise (une autre instance de l'app ou l'ancien ws-server Node tourne-t-elle encore ?) : %w", Port, err)
	}
	return ln, nil
}

func Serve(ln net.Listener) error {
	mux := http.NewServeMux()

	mux.HandleFunc("/shell", func(w http.ResponseWriter, r *http.Request) {
		conn, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			return
		}
		defer conn.Close()
		log.Println("[ws-server] client connected (/shell)")
		AttachShellBridge(conn)
		log.Println("[ws-server] client disconnected")
	})

	mux.HandleFunc("/sftp", func(w http.ResponseWriter, r *http.Request) {
		conn, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			return
		}
		defer conn.Close()
		log.Println("[ws-server] client connected (/sftp)")
		AttachSftpBridge(conn)
		log.Println("[ws-server] client disconnected")
	})

	log.Printf("[ws-server] listening on ws://127.0.0.1:%s", Port)
	return http.Serve(ln, mux)
}
