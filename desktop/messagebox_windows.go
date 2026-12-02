package main

import (
	"syscall"
	"unsafe"
)

var (
	user32          = syscall.NewLazyDLL("user32.dll")
	procMessageBoxW = user32.NewProc("MessageBoxW")
)

const mbIconError = 0x10

// fatalMessageBox affiche une boîte de dialogue Windows native et bloque
// jusqu'à sa fermeture — utilisé pour les erreurs qui surviennent avant que
// wails.Run (et donc toute fenêtre) n'existe, par ex. un port déjà occupé.
func fatalMessageBox(title, text string) {
	titlePtr, _ := syscall.UTF16PtrFromString(title)
	textPtr, _ := syscall.UTF16PtrFromString(text)
	_, _, _ = procMessageBoxW.Call(
		0,
		uintptr(unsafe.Pointer(textPtr)),
		uintptr(unsafe.Pointer(titlePtr)),
		mbIconError,
	)
}
