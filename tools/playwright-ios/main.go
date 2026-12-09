// playwright-ios serves Playwright's private WebKit browser pipe on fd 3/4.
package main

import (
	"bufio"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"os"
	"regexp"
	"time"
)

var newPipeBuffer = bufio.NewReader

type bridge struct {
	dev     device
	i       *inspector
	out     *os.File
	context string
	tab     *tab
	timeout <-chan time.Time
	debug   bool
}
type tab struct {
	id, target, frame, marker string
	cal                       calibration
	closeSeed                 func()
	nav                       reply
	down                      obj
	keyDown                   string
	closing                   []reply
}

func (b *bridge) trace(format string, args ...any) {
	if b.debug {
		log.Printf(format, args...)
	}
}
func (b *bridge) send(m obj) {
	if _, err := b.out.Write(append([]byte(stringify(m)), 0)); err != nil {
		panic(err)
	}
}
func (b *bridge) emit(proxy, target string, m obj) {
	if target != "" {
		m = obj{"method": "Target.dispatchMessageFromTarget", "params": obj{"targetId": target, "message": stringify(m)}}
	}
	if proxy != "" {
		m["pageProxyId"] = proxy
	}
	b.send(m)
}
func event(name string, p obj) obj { return obj{"method": name, "params": p} }
func (b *bridge) handle(m message) {
	proxy := m.Proxy
	target := ""
	if m.Method == "Target.sendMessageToTarget" {
		b.emit(proxy, "", obj{"id": m.ID, "result": obj{}})
		target = m.Params["targetId"].(string)
		text := m.Params["message"].(string)
		m = message{}
		if err := json.Unmarshal([]byte(text), &m); err != nil {
			panic(err)
		}
	}
	b.trace("command %s", m.Method)
	done := func(r obj, err error) {
		out := obj{"id": m.ID}
		if err != nil {
			log.Printf("%s: %v", m.Method, err)
			out["error"] = obj{"message": fmt.Sprintf("%s: %v", m.Method, err)}
		} else {
			if r == nil {
				r = obj{}
			}
			out["result"] = r
		}
		b.emit(proxy, target, out)
	}
	if proxy != "" && (b.tab == nil || b.tab.id != proxy) {
		done(nil, errors.New("unknown page"))
		return
	}
	if target != "" {
		b.pageCommand(target, m.Method, m.Params, done)
	} else {
		b.command(m.Method, m.Params, done)
	}
}
func (b *bridge) createPage(done reply) error {
	if b.tab != nil {
		return errors.New("only one foreground tab supported")
	}
	url, closeSeed, err := b.dev.openSeed(b.trace)
	if err != nil {
		return err
	}
	t := &tab{id: unique(), marker: unique() + ":", closeSeed: closeSeed}
	b.tab = t
	b.timeout = time.After(25 * time.Second)
	b.i.attach(url, func(target string) {
		t.target = target
		b.i.eval(target, `[screen.width,devicePixelRatio,screen.orientation.type]`, func(r obj, err error) {
			if err == nil {
				g := r["result"].(obj)["value"].([]any)
				if g[2] != "portrait-primary" {
					err = errors.New("only primary portrait orientation supported")
				} else {
					t.cal, err = b.dev.calibrate(calibration{Width: g[0].(float64), DPR: g[1].(float64)})
				}
			}
			if err != nil {
				b.timeout = nil
				done(nil, err)
				return
			}
			b.trace("calibrated dx=%g dy=%g viewport=%gx%g", t.cal.X, t.cal.Y, t.cal.Width, t.cal.Height)
			b.i.request("", "Target.setPauseOnStart", obj{"pauseOnStart": true}, func(_ obj, err error) {
				b.timeout = nil
				if err != nil {
					done(nil, err)
					return
				}
				b.emit("", "", event("Playwright.pageProxyCreated", obj{"pageProxyId": t.id, "browserContextId": b.context}))
				b.emit(t.id, "", event("Target.targetCreated", obj{"targetInfo": obj{"type": "page", "targetId": target}}))
				done(obj{"pageProxyId": t.id}, nil)
			})
		})
	})
	return nil
}
func (b *bridge) closePage(done reply) {
	t := b.tab
	if t == nil {
		done(nil, nil)
		return
	}
	t.closing = append(t.closing, done)
	if len(t.closing) > 1 {
		return
	}
	id := b.i.keys["WIRPageIdentifierKey"]
	finish := func(err error) {
		b.timeout = nil
		b.i.onListing = nil
		if err == nil {
			t.closeSeed()
			b.tab = nil
			b.emit("", "", event("Playwright.pageProxyDestroyed", obj{"pageProxyId": t.id}))
		}
		waiters := t.closing
		t.closing = nil
		for _, cb := range waiters {
			cb(nil, err)
		}
	}
	b.timeout = time.After(10 * time.Second)
	b.i.eval(t.target, `Object.getOwnPropertyDescriptor(Document.prototype,'visibilityState').get.call(document)`, func(r obj, err error) {
		if err != nil {
			finish(err)
			return
		}
		if r["result"].(obj)["value"] != "visible" {
			finish(errors.New("refusing Command-W: owned Safari tab is not visible"))
			return
		}
		b.trace("closing Safari page %v", id)
		b.i.detach()
		b.i.onListing = func(list obj) {
			for _, v := range list {
				if v.(obj)["WIRPageIdentifierKey"] == id {
					return
				}
			}
			b.trace("Safari page %v no longer listed", id)
			finish(nil)
		}
		if err := b.dev.closeTab(); err != nil {
			finish(err)
			return
		}
		b.i.send("forwardGetListing", nil)
	})
}
func (b *bridge) command(m string, p obj, done reply) {
	var err error
	switch m {
	case "Playwright.enable", "Dialog.enable":
	case "Playwright.createContext":
		if b.context != "" || len(p) > 0 {
			err = errors.New("only one default logical context supported")
			break
		}
		b.context = unique()
		done(obj{"browserContextId": b.context}, nil)
		return
	case "Playwright.createPage":
		if p["browserContextId"] != b.context {
			err = errors.New("unknown context")
			break
		}
		if err = b.createPage(done); err == nil {
			return
		}
	case "Playwright.closePage", "Playwright.deleteContext":
		b.closePage(func(_ obj, err error) {
			if err == nil && m == "Playwright.deleteContext" {
				b.context = ""
			}
			done(nil, err)
		})
		return
	case "Playwright.setDownloadBehavior":
		if p["behavior"] != "allow" {
			err = errors.New("download policy unsupported")
		}
	case "Playwright.setLanguages":
		if stringify(p["languages"]) != `["en-US"]` {
			err = errors.New("locale override unsupported")
		}
	case "Emulation.setActiveAndFocused":
		if p["active"] != true {
			err = errors.New("background input unsupported")
		}
	case "Emulation.setAuthCredentials":
		if stringify(p["credentials"]) != "[]" {
			err = errors.New("HTTP credentials unsupported")
		}
	case "Playwright.navigate":
		t := b.tab
		if t == nil || t.nav != nil || p["frameId"] != t.frame {
			err = errors.New("requires idle main frame")
			break
		}
		t.nav = done
		b.i.eval(t.target, "location.assign("+stringify(p["url"])+")", func(_ obj, e error) {
			if e != nil && t.nav != nil {
				t.nav = nil
				done(nil, e)
			}
		})
		return
	case "Target.resume":
		b.i.request("", m, p, done)
		return
	case "Input.dispatchTapEvent":
		if p["modifiers"] != 0.0 {
			err = errors.New("modified taps unsupported")
			break
		}
		b.contact(p, false, done)
		return
	case "Input.dispatchMouseEvent":
		b.mouse(p, done)
		return
	case "Input.dispatchKeyEvent":
		b.keyboard(p, done)
		return
	default:
		err = errors.New("unsupported browser command (use viewport: null; no device emulation)")
	}
	done(nil, err)
}

func serve() error {
	b := &bridge{dev: device{udid: os.Getenv("PLAYWRIGHT_IOS_UDID"), axe: os.Getenv("PLAYWRIGHT_IOS_AXE")}, out: os.NewFile(4, "playwright-out"), debug: os.Getenv("PLAYWRIGHT_IOS_DEBUG") == "1"}
	if ok, _ := regexp.MatchString(`(?i)^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$`, b.dev.udid); !ok || b.dev.axe == "" {
		return errors.New("set PLAYWRIGHT_IOS_UDID to a disposable Simulator UUID and PLAYWRIGHT_IOS_AXE to AXe's path")
	}
	for k, v := range map[string]string{"SIMULATOR_MODEL_IDENTIFIER": "iPhone18,1", "SIMULATOR_RUNTIME_VERSION": "27.2"} {
		got, err := run("xcrun", "simctl", "getenv", b.dev.udid, k)
		if err != nil {
			return err
		}
		if got != v {
			return fmt.Errorf("%s=%s; require %s", k, got, v)
		}
	}
	socket, err := run("xcrun", "simctl", "getenv", b.dev.udid, "RWI_LISTEN_SOCKET")
	if err != nil {
		return err
	}
	c, err := net.Dial("unix", socket)
	if err != nil {
		return err
	}
	defer c.Close()
	b.i = &inspector{Conn: c, keys: obj{"WIRConnectionIdentifierKey": unique()}, pending: map[int]reply{}, event: b.inspectorEvent}
	packets := make(chan packet)
	commands := make(chan message)
	fail := make(chan error, 2)
	closed := make(chan error, 1)
	go func() { fail <- readPackets(c, packets) }()
	go func() { fail <- pipeRead(os.NewFile(3, "playwright-in"), commands) }()
	for {
		select {
		case p := <-packets:
			if err := b.i.receive(p); err != nil {
				return err
			}
		case m := <-commands:
			if m.Method == "Playwright.close" {
				b.closePage(func(_ obj, err error) { closed <- err })
				continue
			}
			b.handle(m)
		case err := <-closed:
			return err
		case <-b.timeout:
			if b.tab != nil && len(b.tab.closing) > 0 {
				return errors.New("Safari did not confirm closure of the owned tab")
			}
			return errors.New("Safari RWI attach timed out on seed URL " + b.i.url)
		case err := <-fail:
			if errors.Is(err, io.EOF) {
				return nil
			}
			return err
		}
	}
}
func main() {
	log.SetPrefix("playwright-ios: ")
	log.SetFlags(log.LstdFlags | log.Lmicroseconds)
	if err := serve(); err != nil {
		log.Fatal(err)
	}
}
