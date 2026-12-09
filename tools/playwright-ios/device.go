package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"os/exec"
	"strconv"
	"strings"
	"time"
)

func run(name string, args ...string) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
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
	if err == nil {
		// AXe returns before Safari has necessarily processed the key-up.
		time.Sleep(300 * time.Millisecond)
	}
	return err
}

func (d *device) typeText(text string) error {
	_, err := run(d.axe, "type", "--udid", d.udid, "--layout", "us", "--", text)
	if err == nil {
		// Safari drains the hardware keyboard queue after AXe returns.
		time.Sleep(500*time.Millisecond + time.Duration(len(text))*10*time.Millisecond)
	}
	return err
}
func (d *device) closeTab() error {
	_, err := run(d.axe, "key-combo", "--modifiers", "227", "--key", "26", "--udid", d.udid)
	return err
}

type calibration struct{ X, Y, Width, Height, DPR float64 }

// The seed tab measures screen points -> client coordinates at native scale.
// Keep its HTTP listener alive until webinspectord lists this exact URL.
func (d *device) openSeed() (string, calibration, func(), error) {
	var c calibration
	l, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		return "", c, nil, err
	}
	url := "http://" + l.Addr().String() + "/" + unique()
	ready := make(chan calibration, 1)
	mux := http.NewServeMux()
	mux.HandleFunc("GET /", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html")
		fmt.Fprint(w, `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><style>body{margin:0;background:white}</style><script>onpageshow=()=>fetch('/ready',{method:'POST',body:JSON.stringify({width:innerWidth,height:innerHeight,dpr:devicePixelRatio})})</script>`)
		for n, m := range marks {
			fmt.Fprintf(w, `<i style="position:fixed;left:%dpx;%s:%dpx;width:%dpx;height:%dpx;background:%s"></i>`, m.X, [2]string{"top", "bottom"}[n], m.Y, side, side, [2]string{"magenta", "cyan"}[n])
		}
	})
	mux.HandleFunc("POST /ready", func(w http.ResponseWriter, r *http.Request) {
		var p calibration
		if json.NewDecoder(io.LimitReader(r.Body, 512)).Decode(&p) == nil {
			select {
			case ready <- p:
			default:
			}
		}
	})
	s := http.Server{Handler: mux}
	go s.Serve(l)
	closeSeed := func() { s.Close() }
	if _, err = run("xcrun", "simctl", "openurl", d.udid, url); err == nil {
		select {
		case c = <-ready:
		case <-time.After(10 * time.Second):
			err = fmt.Errorf("seed pageshow timed out")
		}
	}
	if err == nil {
		c, err = d.calibrate(c)
	}
	if err != nil {
		closeSeed()
		return "", c, nil, err
	}
	return url, c, closeSeed, nil
}
