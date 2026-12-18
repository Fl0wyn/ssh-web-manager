package main

import (
	"embed"
	"io/fs"
	"log"
	"net/http"

	"github.com/wailsapp/wails/v2"
	"github.com/wailsapp/wails/v2/pkg/options"
	"github.com/wailsapp/wails/v2/pkg/options/assetserver"
	"github.com/wailsapp/wails/v2/pkg/options/windows"

	"sshwm/internal/httpapi"
	"sshwm/internal/wsbridge"
)

//go:embed all:out
var embeddedAssets embed.FS

func main() {
	wsListener, err := wsbridge.Listen()
	if err != nil {
		fatalMessageBox("SSH Web Manager", err.Error())
		return
	}
	go func() {
		if err := wsbridge.Serve(wsListener); err != nil {
			log.Printf("[ws-server] erreur fatale: %v", err)
		}
	}()

	assets, err := fs.Sub(embeddedAssets, "out")
	if err != nil {
		log.Fatalf("impossible de preparer les assets embarques: %v", err)
	}

	app := NewApp()

	notFound := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.NotFound(w, r)
	})

	err = wails.Run(&options.App{
		Title:  "SSH Web Manager",
		Width:  1280,
		Height: 800,
		AssetServer: &assetserver.Options{
			Assets:  assets,
			Handler: httpapi.NewHandler(notFound),
		},
		// Fond natif Mica de Windows 11 : la fenetre est translucide et la
		// webview transparente, le CSS (html.native-mica) laisse voir le
		// backdrop la ou il ne peint rien (volet lateral, bande d'onglets).
		BackgroundColour: &options.RGBA{R: 0, G: 0, B: 0, A: 0},
		Windows: &windows.Options{
			WebviewIsTransparent: true,
			WindowIsTranslucent:  true,
			BackdropType:         windows.Mica,
		},
		OnStartup: app.startup,
		Bind: []interface{}{
			app,
		},
	})

	if err != nil {
		log.Println("Error:", err.Error())
	}
}
