package main

import (
	"context"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"time"
)

func run(name string, args ...string) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	if name == os.Getenv("PLAYWRIGHT_IOS_AXE") && os.Getenv("PLAYWRIGHT_IOS_DEBUG") == "1" {
		// Do not log text entered into fields.
		logged := args
		if args[0] == "type" {
			logged = []string{"type", "[redacted]"}
		}
		log.Printf("%d AXe %v", time.Now().UnixMilli(), logged)
		defer func() { log.Printf("%d AXe returned", time.Now().UnixMilli()) }()
	}
	data, err := exec.CommandContext(ctx, name, args...).CombinedOutput()
	if err != nil {
		return "", fmt.Errorf("%s %v: %w: %s", name, args, err, data)
	}
	return strings.TrimSpace(string(data)), nil
}

type device struct {
	udid, axe string
	nextTap   time.Time
}

func (d *device) contact(x, y float64, long bool) error {
	// iOS 27.2's UITapGestureRecognizer.maximumIntervalBetweenSuccessiveTaps.
	time.Sleep(time.Until(d.nextTap))
	point := []string{"--udid", d.udid, "-x", strconv.FormatFloat(x, 'f', -1, 64), "-y", strconv.FormatFloat(y, 'f', -1, 64)}
	args := append([]string{"tap"}, point...)
	args = append(args, "--tap-style", "physical")
	if long {
		args = append([]string{"touch"}, point...)
		args = append(args, "--down", "--up", "--delay", "0.8")
	}
	_, err := run(d.axe, args...)
	d.nextTap = time.Now().Add(350 * time.Millisecond)
	return err
}

func (d *device) key(hid int) error {
	_, err := run(d.axe, "key", strconv.Itoa(hid), "--udid", d.udid)
	return err
}

func (d *device) typeText(text string) error {
	_, err := run(d.axe, "type", "--udid", d.udid, "--layout", "us", "--", text)
	return err
}
func (d *device) closeTab() error {
	_, err := run(d.axe, "key-combo", "--modifiers", "227", "--key", "26", "--udid", d.udid)
	return err
}

type calibration struct{ X, Y, Width, Height, DPR float64 }

// The seed tab measures screen points -> client coordinates at native scale.
// Keep its HTTP listener alive until webinspectord lists this exact URL.
func (d *device) openSeed(trace func(string, ...any)) (string, func(), error) {
	l, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		return "", nil, err
	}
	path := "/" + unique()
	url := "http://" + l.Addr().String() + path
	requested := make(chan struct{}, 1)
	mux := http.NewServeMux()
	mux.HandleFunc("GET "+path, func(w http.ResponseWriter, r *http.Request) {
		select {
		case requested <- struct{}{}:
		default:
		}
		trace("seed GET %s%s", r.Host, r.URL.Path)
		w.Header().Set("Content-Type", "text/html")
		fmt.Fprint(w, `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><style>body{margin:0;background:white}</style>`)
		for n, m := range marks {
			fmt.Fprintf(w, `<i style="position:fixed;left:%dpx;%s:%dpx;width:%dpx;height:%dpx;background:%s"></i>`, m.X, [2]string{"top", "bottom"}[n], m.Y, side, side, [2]string{"magenta", "cyan"}[n])
		}
	})
	s := http.Server{Handler: mux}
	go s.Serve(l)
	closeSeed := func() { s.Close() }
	trace("simctl openurl %s", url)
	_, err = run("xcrun", "simctl", "openurl", d.udid, url)
	trace("simctl openurl returned: %v", err)
	if err == nil {
		select {
		case <-requested:
		case <-time.After(25 * time.Second):
			err = fmt.Errorf("Safari did not request seed %s", url)
		}
	}
	if err != nil {
		closeSeed()
		return "", nil, err
	}
	return url, closeSeed, nil
}
