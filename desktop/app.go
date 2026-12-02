package main

import "context"

// App ne porte aucun binding JS<->Go : toute la communication passe par les
// routes HTTP (internal/httpapi) et le bridge WebSocket (internal/wsbridge),
// exactement comme en mode web Next.js + ws-server.
type App struct {
	ctx context.Context
}

func NewApp() *App {
	return &App{}
}

func (a *App) startup(ctx context.Context) {
	a.ctx = ctx
}
