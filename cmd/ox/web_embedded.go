//go:build !oxdev

package main

import (
	"embed"
	"io/fs"
	"net/http"
)

//go:embed web/dist
var dist embed.FS

func webUI() (http.Handler, error) {
	web, err := fs.Sub(dist, "web/dist")
	if err != nil {
		return nil, err
	}
	return http.FileServerFS(web), nil
}
