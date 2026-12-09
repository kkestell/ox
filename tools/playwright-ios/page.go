package main

import (
	"encoding/base64"
	"errors"
	"fmt"
	"strings"
)

const utility = "__playwright_utility_world__"
const pwDefaultUA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.2 Safari/605.1.15"

var passthrough = names(`Page.enable Page.reload Page.setEmulatedMedia Page.overrideUserPreference Page.snapshotRect Runtime.enable Runtime.callFunctionOn Runtime.releaseObject Runtime.awaitPromise Console.enable Worker.enable Network.enable Network.setExtraHTTPHeaders Network.setInterceptionEnabled Network.setResourceCachingDisabled Network.addInterception Network.interceptWithRequest Network.interceptRequestWithResponse Network.interceptRequestWithError`)

// With viewport:null Playwright refuses isMobile:true and sends desktop port defaults.
var portDefaults = map[string]bool{"FullScreenEnabled": true, "NotificationsEnabled": true, "PointerLockEnabled": true, "InputTypeMonthEnabled": false, "InputTypeWeekEnabled": false, "FixedBackgroundsPaintRelativeToDocument": false, "PushAPIEnabled": true}

func (b *bridge) pageCommand(target, m string, p obj, done reply) {
	i, t := b.i, b.tab
	native := func(name string, params obj, cb reply) { i.request(target, name, params, cb) }
	if passthrough[m] {
		native(m, p, done)
		return
	}
	switch m {
	case "Page.insertText":
		if text, ok := p["text"].(string); ok && text != "" {
			done(nil, b.dev.typeText(text))
			return
		}
	case "Page.getResourceTree":
		native(m, p, func(r obj, err error) {
			if err == nil {
				t.frame = r["frameTree"].(obj)["frame"].(obj)["id"].(string)
			}
			done(r, err)
		})
		return
	case "Page.createUserWorld":
		if p["name"] == utility {
			done(nil, nil)
			return
		}
	case "Runtime.evaluate":
		if id, _ := p["contextId"].(float64); id < 0 {
			p["contextId"] = -id
		}
		native(m, p, done)
		return
	case "Page.setBootstrapScript":
		src, _ := p["source"].(string)
		p["source"] = `navigation.addEventListener('currententrychange',()=>console.debug(` + stringify(t.marker) + `+location.href));` + "\n" + src
		native(m, p, done)
		return
	case "Page.goBack", "Page.goForward":
		op := "back"
		if m == "Page.goForward" {
			op = "forward"
		}
		i.eval(target, "history."+op+"()", func(_ obj, err error) { done(nil, err) })
		return
	case "DOM.resolveNode", "DOM.scrollIntoViewIfNeeded", "DOM.getContentQuads":
		id, ok := p["objectId"].(string)
		if !ok || p["rect"] != nil {
			break
		}
		fn := "return this"
		if m == "DOM.scrollIntoViewIfNeeded" {
			fn = `this.scrollIntoView({block:'nearest',inline:'nearest'})`
		}
		if m == "DOM.getContentQuads" {
			fn = `return Array.from(this.getClientRects(),r=>[r.left,r.top,r.right,r.top,r.right,r.bottom,r.left,r.bottom])`
		}
		native("Runtime.callFunctionOn", obj{"objectId": id, "functionDeclaration": "function(){" + fn + "}", "returnByValue": m != "DOM.resolveNode"}, func(r obj, err error) {
			if err == nil && r["wasThrown"] == true {
				err = fmt.Errorf("DOM operation: %v", r["result"])
			}
			if err != nil {
				done(nil, err)
				return
			}
			res := r["result"].(obj)
			switch m {
			case "DOM.resolveNode":
				done(obj{"object": res}, nil)
			case "DOM.getContentQuads":
				done(obj{"quads": res["value"]}, nil)
			default:
				done(nil, nil)
			}
		})
		return
	case "Page.setTouchEmulationEnabled":
		if p["enabled"] == true {
			done(nil, nil)
			return
		}
	case "Network.setEmulateOfflineState":
		if p["offline"] == false {
			done(nil, nil)
			return
		}
	case "Page.overrideUserAgent":
		if p["value"] == pwDefaultUA {
			done(nil, nil)
			return
		}
	case "Page.overrideSetting":
		key, _ := p["setting"].(string)
		if want, ok := portDefaults[key]; ok && (p["value"] == want || !want && p["value"] == nil) {
			done(nil, nil)
			return
		}
	case "Page.setForcedColors":
		if p["forcedColors"] == "None" {
			done(nil, nil)
			return
		}
	}
	done(nil, errors.New("unsupported command or non-default option; use viewport: null, hasTouch: true, no custom device settings"))
}
func (b *bridge) inspectorEvent(target string, m message) {
	t := b.tab
	if t == nil {
		return
	}
	p := m.Params
	emit := func() { b.emit(t.id, target, event(m.Method, p)) }
	var nav obj
	switch m.Method {
	case "Page.frameNavigated":
		f := p["frame"].(obj)
		if f["parentId"] == nil {
			t.frame = f["id"].(string)
			nav = obj{"loaderId": f["loaderId"]}
		}
	case "Page.loadEventFired", "Page.domContentEventFired":
		p["frameId"] = t.frame
	case "Console.messageAdded":
		text, _ := p["message"].(obj)["text"].(string)
		if url, ok := strings.CutPrefix(text, t.marker); ok {
			m.Method = "Page.navigatedWithinDocument"
			p = obj{"frameId": t.frame, "url": url}
			nav = obj{}
		}
	case "Network.requestWillBeSent", "Network.requestIntercepted":
		r := p["request"].(obj)
		if data, ok := r["postData"].(string); ok {
			r["postData"] = base64.StdEncoding.EncodeToString([]byte(data))
		}
	case "Runtime.executionContextCreated":
		ctx := p["context"].(obj)
		if ctx["type"] == "normal" {
			emit()
			ctx["type"] = "user"
			ctx["name"] = utility
			ctx["id"] = -ctx["id"].(float64)
		}
	case "Target.didCommitProvisionalTarget":
		t.target = p["newTargetId"].(string)
	}
	emit()
	if nav != nil && t.nav != nil {
		done := t.nav
		t.nav = nil
		done(nav, nil)
	}
}

func (b *bridge) mouse(p obj, done reply) {
	t := b.tab
	switch p["type"] {
	case "move":
		if t.down == nil && p["buttons"] == 0.0 && p["modifiers"] == 0.0 {
			done(nil, nil)
			return
		}
	case "down":
		if t.down == nil && (p["button"] == "left" || p["button"] == "right") && p["clickCount"] == 1.0 && p["modifiers"] == 0.0 {
			t.down = p
			done(nil, nil)
			return
		}
	case "up":
		d := t.down
		t.down = nil
		if d == nil || p["button"] != d["button"] || p["clickCount"] != 1.0 || p["modifiers"] != 0.0 || d["x"] != p["x"] || d["y"] != p["y"] {
			break
		}
		x, y := p["x"].(float64), p["y"].(float64)
		c := t.cal
		b.i.eval(t.target, `[innerWidth,innerHeight,visualViewport.scale,visualViewport.offsetLeft,visualViewport.offsetTop]`, func(r obj, err error) {
			if err == nil {
				g := r["result"].(obj)["value"].([]any)
				if g[0] != c.Width || g[1] != c.Height || g[2] != 1.0 || g[3] != 0.0 || g[4] != 0.0 || x < 0 || y < 0 || x >= c.Width || y >= c.Height {
					err = fmt.Errorf("page geometry %v or point (%g,%g) outside calibration %+v", g, x, y, c)
				} else {
					b.trace("%s click css=(%g,%g) screen=(%g,%g)", p["button"], x, y, x+c.X, y+c.Y)
					err = b.dev.contact(x+c.X, y+c.Y, p["button"] == "right")
				}
			}
			done(nil, err)
		})
		return
	}
	done(nil, errors.New("only independent, unmodified, stationary left or right clicks supported"))
}

// Playwright uses Delete to clear a selected text field during fill("").
var hidKeys = map[string]int{
	"Enter": 40, "Escape": 41, "Tab": 43, "Space": 44,
	"ArrowUp": 82, "ArrowDown": 81, "ArrowLeft": 80, "ArrowRight": 79,
	"Home": 74, "End": 77, "Delete": 76,
}

func (b *bridge) keyboard(p obj, done reply) {
	t := b.tab
	code, _ := p["code"].(string)
	hid, ok := hidKeys[code]
	if ok && p["modifiers"] == 0.0 && p["isKeypad"] == false {
		switch p["type"] {
		case "keyDown":
			if t.keyDown == "" && p["autoRepeat"] == false {
				t.keyDown = code
				done(nil, nil)
				return
			}
		case "keyUp":
			if t.keyDown == code {
				t.keyDown = ""
				done(nil, b.dev.key(hid))
				return
			}
		}
	}
	t.keyDown = ""
	done(nil, errors.New("only independent, unmodified supported key presses"))
}
