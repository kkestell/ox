package main

import (
	"crypto/rand"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"strings"

	"howett.net/plist"
)

type obj = map[string]any

func unique() string {
	var v [16]byte
	rand.Read(v[:])
	return fmt.Sprintf("%X-%X-%X-%X-%X", v[:4], v[4:6], v[6:8], v[8:10], v[10:])
}
func stringify(v any) string {
	s, e := json.Marshal(v)
	if e != nil {
		panic(e)
	}
	return string(s)
}

type packet struct {
	Selector string `plist:"__selector"`
	Args     obj    `plist:"__argument"`
}
type message struct {
	ID     int    `json:"id,omitempty"`
	Method string `json:"method,omitempty"`
	Params obj    `json:"params,omitempty"`
	Result obj    `json:"result,omitempty"`
	Error  obj    `json:"error,omitempty"`
	Proxy  string `json:"pageProxyId,omitempty"`
}
type reply func(obj, error)
type inspector struct {
	net.Conn
	keys      obj
	seq       int
	pending   map[int]reply
	url       string
	attached  func(string)
	onListing func(obj)
	event     func(string, message)
}

func readPackets(conn net.Conn, packets chan<- packet) error {
	for {
		var size uint32
		if err := binary.Read(conn, binary.BigEndian, &size); err != nil {
			return err
		}
		if size > 64<<20 {
			return fmt.Errorf("oversized RWI packet: %d", size)
		}
		buf := make([]byte, size)
		if _, err := io.ReadFull(conn, buf); err != nil {
			return err
		}
		var p packet
		if _, err := plist.Unmarshal(buf, &p); err != nil {
			return err
		}
		packets <- p
	}
}
func (i *inspector) send(selector string, extra obj) {
	a := obj{}
	for k, v := range i.keys {
		a[k] = v
	}
	for k, v := range extra {
		a[k] = v
	}
	buf, err := plist.Marshal(packet{"_rpc_" + selector + ":", a}, plist.BinaryFormat)
	if err != nil {
		panic(err)
	}
	frame := binary.BigEndian.AppendUint32(nil, uint32(len(buf)))
	if _, err = i.Write(append(frame, buf...)); err != nil {
		panic(err)
	}
}
func (i *inspector) listApp(id string, info obj) {
	if info["WIRApplicationBundleIdentifierKey"] == "com.apple.mobilesafari" && i.keys["WIRApplicationIdentifierKey"] != id {
		i.keys["WIRApplicationIdentifierKey"] = id
		i.send("forwardGetListing", nil)
	}
}
func (i *inspector) receive(p packet) error {
	a := p.Args
	switch p.Selector {
	case "_rpc_reportConnectedApplicationList:":
		for id, value := range a["WIRApplicationDictionaryKey"].(obj) {
			i.listApp(id, value.(obj))
		}
	case "_rpc_applicationConnected:":
		i.listApp(a["WIRApplicationIdentifierKey"].(string), a)
	case "_rpc_applicationSentListing:":
		if i.keys["WIRApplicationIdentifierKey"] != a["WIRApplicationIdentifierKey"] {
			break
		}
		listing := a["WIRListingKey"].(obj)
		if i.onListing != nil {
			i.onListing(listing)
		}
		if i.url == "" || i.keys["WIRPageIdentifierKey"] != nil {
			break
		}
		for _, value := range listing {
			page := value.(obj)
			if page["WIRURLKey"] == i.url {
				i.keys["WIRPageIdentifierKey"] = page["WIRPageIdentifierKey"]
				i.keys["WIRSenderKey"] = unique()
				i.send("forwardSocketSetup", obj{"WIRMessageDataTypeChunkSupportedKey": 0})
				break
			}
		}
	case "_rpc_applicationSentData:":
		if a["WIRDestinationKey"] != i.keys["WIRSenderKey"] {
			break
		}
		var m message
		if err := json.Unmarshal(a["WIRMessageDataKey"].([]byte), &m); err != nil {
			return err
		}
		target := ""
		if m.Method == "Target.dispatchMessageFromTarget" {
			target = m.Params["targetId"].(string)
			inner := m.Params["message"].(string)
			m = message{}
			if err := json.Unmarshal([]byte(inner), &m); err != nil {
				return err
			}
		}
		if m.ID != 0 {
			cb, ok := i.pending[m.ID]
			if !ok {
				break
			}
			delete(i.pending, m.ID)
			var err error
			if m.Error != nil {
				err = fmt.Errorf("%v", m.Error["message"])
			}
			cb(m.Result, err)
		} else if m.Method == "Target.targetCreated" && i.attached != nil {
			on := i.attached
			i.attached = nil
			on(m.Params["targetInfo"].(obj)["targetId"].(string))
		} else {
			i.event(target, m)
		}
	}
	return nil
}
func (i *inspector) request(target, method string, params obj, cb reply) {
	i.seq++
	n := i.seq
	i.pending[n] = cb
	m := message{ID: n, Method: method, Params: params}
	if target != "" {
		i.request("", "Target.sendMessageToTarget", obj{"targetId": target, "message": stringify(m)}, func(_ obj, err error) {
			if err != nil {
				if done, ok := i.pending[n]; ok {
					delete(i.pending, n)
					done(nil, err)
				}
			}
		})
		return
	}
	i.send("forwardSocketData", obj{"WIRSocketDataKey": []byte(stringify(m))})
}
func (i *inspector) detach() {
	if i.keys["WIRPageIdentifierKey"] != nil {
		i.send("forwardDidClose", nil)
	}
	delete(i.keys, "WIRPageIdentifierKey")
	delete(i.keys, "WIRSenderKey")
	i.url = ""
	i.attached = nil
	clear(i.pending)
}
func (i *inspector) attach(url string, cb func(string)) {
	i.url = url
	i.attached = cb
	if i.keys["WIRApplicationIdentifierKey"] != nil {
		i.send("forwardGetListing", nil)
	} else {
		i.send("reportIdentifier", nil)
	}
}
func (i *inspector) eval(target, expr string, cb reply) {
	i.request(target, "Runtime.evaluate", obj{"expression": expr, "returnByValue": true}, func(r obj, err error) {
		if err == nil && r["wasThrown"] == true {
			err = fmt.Errorf("evaluation: %v", r["result"])
		}
		cb(r, err)
	})
}
func pipeRead(f io.Reader, msgs chan<- message) error {
	r := newPipeBuffer(f)
	for {
		line, err := r.ReadBytes(0)
		if err != nil {
			return err
		}
		var m message
		if err = json.Unmarshal(line[:len(line)-1], &m); err != nil {
			return err
		}
		msgs <- m
	}
}
func names(s string) map[string]bool {
	out := map[string]bool{}
	for _, n := range strings.Fields(s) {
		out[n] = true
	}
	return out
}
