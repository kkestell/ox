package main

import (
	_ "embed"
	"errors"
	"fmt"
	"strings"
)

//go:embed input.js
var observeInput string

func (b *bridge) enter(text, key string, dispatch func() error, done reply) {
	if strings.IndexFunc(text, func(r rune) bool { return r < ' ' || r > '~' }) >= 0 {
		done(nil, errors.New("only printable US ASCII text supported"))
		return
	}
	b.physical(obj{"kind": "key", "text": text, "key": key}, dispatch, done)
}

func (b *bridge) contact(p obj, long bool, done reply) {
	x, y := p["x"].(float64), p["y"].(float64)
	c := b.tab.cal
	kind := "tap"
	if long {
		kind = "hold"
	}
	// Safari client rectangles are in visual viewport coordinates even when
	// the keyboard moves the layout viewport. Do not subtract offsetTop.
	b.physical(obj{"kind": kind, "width": c.Width, "x": x, "y": y}, func() error { return b.dev.contact(c.X+x, c.Y+y, long) }, done)
}

func (b *bridge) physical(input obj, dispatch func() error, done reply) {
	target := b.tab.target
	b.i.request(target, "Runtime.evaluate", obj{"expression": observeInput + "(" + stringify(input) + ")"}, func(r obj, err error) {
		if err == nil && r["wasThrown"] == true {
			err = fmt.Errorf("%v", r["result"].(obj)["description"])
		}
		if err != nil {
			done(nil, err)
			return
		}
		id := r["result"].(obj)["objectId"]
		finish := func(err error) {
			if done == nil {
				return
			}
			b.i.request(target, "Runtime.releaseObject", obj{"objectId": id}, func(obj, error) {})
			done(nil, err)
			done = nil
		}
		// Start waiting while this is still the original document. An actual
		// click may navigate before AXe's process exits. RWI replies are consumed
		// by the same event loop after dispatch returns.
		b.i.request(target, "Runtime.awaitPromise", obj{"promiseObjectId": id, "returnByValue": true}, func(r obj, err error) {
			if err == nil {
				msg, ok := r["result"].(obj)["value"].(string)
				if !ok || msg != "" {
					err = fmt.Errorf("physical input: %v", r["result"])
				}
			}
			if err == nil {
				b.trace("acknowledged trusted %s", input["kind"])
			}
			finish(err)
		})
		if err := dispatch(); err != nil {
			finish(err)
		}
	})
}
