//go:build oxdev

package main

import (
	"errors"
	"flag"
	"net/http"
	"net/http/httputil"
	"net/url"
	"strconv"
)

var vitePort = flag.Uint("vite-port", 0, "port of this checkout's loopback Vite server")

func webUI() (http.Handler, error) {
	if *vitePort == 0 || *vitePort > 65535 {
		return nil, errors.New("vite-port must be between 1 and 65535")
	}
	target := &url.URL{Scheme: "http", Host: "127.0.0.1:" + strconv.FormatUint(uint64(*vitePort), 10)}
	return &httputil.ReverseProxy{Rewrite: func(r *httputil.ProxyRequest) { r.SetURL(target) }}, nil
}
