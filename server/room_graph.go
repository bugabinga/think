package main

import (
	"encoding/json/jsontext"
	json "encoding/json/v2"
	"regexp"
)

const (
	roomMaxNodes   = 10_000
	roomMaxLinks   = 40_000
	roomMaxIDs     = 100_000 // live and retired IDs, across both namespaces
	roomMaxClients = 4096
	roomMaxOps     = 256
	roomMaxNumber  = 1<<53 - 1 // exact in JavaScript
	roomFlags      = 2 | 4     // UserColor | Linked
)

var roomID = regexp.MustCompile(`^[0-9a-f]{32}$`)

type nodeData struct {
	Title string `json:"title"`
	Icon  string `json:"icon"`
	Note  string `json:"note"`
	Color int    `json:"color"`
	Flags int    `json:"flags"`
}

type linkData struct {
	A     string `json:"a"`
	B     string `json:"b"`
	Type  int    `json:"type"`
	Label string `json:"label"`
}

type roomState struct {
	Rev   uint64              `json:"rev"`
	Nodes map[string]nodeData `json:"nodes"`
	Links map[string]linkData `json:"links"`
}

type roomRecord struct {
	State        roomState           `json:"state"`
	Clients      map[string]uint64   `json:"clients"`
	RetiredNodes map[string]struct{} `json:"retiredNodes"`
	RetiredLinks map[string]struct{} `json:"retiredLinks"`

	AgentReceipts map[string]patchReceipt `json:"agentReceipts,omitempty"`
}

type roomPair [2]string

func (l linkData) pair() roomPair { return roomPair{min(l.A, l.B), max(l.A, l.B)} }

type roomObject map[string]jsontext.Value

func (o roomObject) get(key string, dst any) bool {
	v := o[key]
	return len(v) != 0 && v.Kind() != 'n' && json.Unmarshal(v, dst) == nil
}

// Limits match the canvas document, including JavaScript's UTF-16 text lengths.
func roomText(s string, maxLen int) bool {
	if len(s) <= maxLen {
		return true
	}
	for _, r := range s {
		maxLen--
		if r > 0xffff {
			maxLen--
		}
		if maxLen < 0 {
			return false
		}
	}
	return true
}

func parseRoomNode(raw jsontext.Value) (n nodeData, ok bool) {
	var o roomObject
	ok = json.Unmarshal(raw, &o) == nil && len(o) == 5 &&
		o.get("title", &n.Title) && roomText(n.Title, 200) &&
		o.get("icon", &n.Icon) && roomText(n.Icon, 80) &&
		o.get("note", &n.Note) && roomText(n.Note, 100_000) &&
		o.get("color", &n.Color) && 0 <= n.Color && n.Color < 8 &&
		o.get("flags", &n.Flags) && 0 <= n.Flags && n.Flags <= 255
	n.Flags &= roomFlags
	return n, ok
}

func parseRoomLink(raw jsontext.Value) (l linkData, ok bool) {
	var o roomObject
	ok = json.Unmarshal(raw, &o) == nil && len(o) == 4 &&
		o.get("a", &l.A) && roomID.MatchString(l.A) &&
		o.get("b", &l.B) && roomID.MatchString(l.B) && l.B != l.A &&
		o.get("type", &l.Type) && 0 <= l.Type && l.Type < 4 &&
		o.get("label", &l.Label) && roomText(l.Label, 200)
	return l, ok
}

func parseRoomCreate(body []byte) (*roomRecord, bool) {
	var top, nodes, links roomObject
	if json.Unmarshal(body, &top) != nil || len(top) != 2 || !top.get("nodes", &nodes) || !top.get("links", &links) ||
		len(nodes) > roomMaxNodes || len(links) > roomMaxLinks {
		return nil, false
	}
	r := &roomRecord{State: roomState{Nodes: make(map[string]nodeData, len(nodes)), Links: make(map[string]linkData, len(links))},
		Clients: map[string]uint64{}, RetiredNodes: map[string]struct{}{}, RetiredLinks: map[string]struct{}{}}
	for id, raw := range nodes {
		n, ok := parseRoomNode(raw)
		if !ok || !roomID.MatchString(id) {
			return nil, false
		}
		r.State.Nodes[id] = n
	}
	pairs := make(map[roomPair]struct{}, len(links))
	for id, raw := range links {
		l, ok := parseRoomLink(raw)
		if !ok || !roomID.MatchString(id) || !r.hasEndpoints(l) {
			return nil, false
		}
		if _, ok := pairs[l.pair()]; ok {
			return nil, false
		}
		pairs[l.pair()] = struct{}{}
		r.State.Links[id] = l
	}
	return r, true
}

type roomEdit struct {
	client string
	seq    uint64
	ops    []roomOp
}

type roomOp struct {
	kind, id, field, text string
	number                int
	node                  nodeData
	link                  linkData
}

func parseRoomEdit(body []byte) (e roomEdit, ok bool) {
	var top roomObject
	var ops []roomObject
	if json.Unmarshal(body, &top) != nil || len(top) != 3 || !top.get("client", &e.client) || !roomID.MatchString(e.client) ||
		!top.get("seq", &e.seq) || e.seq == 0 || e.seq > roomMaxNumber || !top.get("ops", &ops) || len(ops) > roomMaxOps {
		return e, false
	}
	e.ops = make([]roomOp, len(ops))
	for i, o := range ops {
		if !e.ops[i].parse(o) {
			return e, false
		}
	}
	return e, true
}

func (op *roomOp) parse(o roomObject) bool {
	if !o.get("kind", &op.kind) || !o.get("id", &op.id) || !roomID.MatchString(op.id) {
		return false
	}
	switch op.kind {
	case "node.del", "link.del":
		return len(o) == 2
	case "node.add":
		if len(o) == 4 {
			var near string
			if !o.get("near", &near) || !roomID.MatchString(near) {
				return false
			}
		} else if len(o) != 3 {
			return false
		}
		var ok bool
		op.node, ok = parseRoomNode(o["value"])
		return ok
	case "link.add":
		var ok bool
		op.link, ok = parseRoomLink(o["value"])
		return len(o) == 3 && ok
	case "node.set", "link.set":
		if len(o) != 4 || !o.get("field", &op.field) {
			return false
		}
		text := func(n int) bool { return o.get("value", &op.text) && roomText(op.text, n) }
		number := func(n int) bool { return o.get("value", &op.number) && op.number >= 0 && op.number <= n }
		switch op.kind + "." + op.field {
		case "node.set.title", "link.set.label":
			return text(200)
		case "node.set.icon":
			return text(80)
		case "node.set.note":
			return text(100_000)
		case "node.set.color":
			return number(7)
		case "node.set.flags":
			return number(255)
		case "link.set.type":
			return number(3)
		case "link.set.source":
			return o.get("value", &op.text) && roomID.MatchString(op.text)
		}
	}
	return false
}

func (r *roomRecord) hasEndpoints(l linkData) bool {
	_, a := r.State.Nodes[l.A]
	_, b := r.State.Nodes[l.B]
	return a && b
}

// The caller discards the entire record on a rejected batch.
func (r *roomRecord) apply(ops []roomOp) bool {
	s := &r.State
	var pairs map[roomPair]struct{} // only topology additions need a pair index
	for _, op := range ops {
		id := op.id
		switch op.kind {
		case "node.add":
			if _, retired := r.RetiredNodes[id]; !retired {
				if _, live := s.Nodes[id]; !live {
					s.Nodes[id] = op.node
				}
			}
		case "node.del":
			if _, live := s.Nodes[id]; live {
				delete(s.Nodes, id)
				r.RetiredNodes[id] = struct{}{}
				for lid, l := range s.Links {
					if l.A == id || l.B == id {
						delete(s.Links, lid)
						delete(pairs, l.pair())
						r.RetiredLinks[lid] = struct{}{}
					}
				}
			}
		case "node.set":
			if n, ok := s.Nodes[id]; ok {
				switch op.field {
				case "title":
					n.Title = op.text
				case "icon":
					n.Icon = op.text
				case "note":
					n.Note = op.text
				case "color":
					n.Color = op.number
				case "flags":
					n.Flags = op.number & roomFlags
				}
				s.Nodes[id] = n
			}
		case "link.add":
			if _, ok := s.Links[id]; ok {
				continue
			}
			if _, ok := r.RetiredLinks[id]; ok {
				continue
			}
			if pairs == nil {
				pairs = make(map[roomPair]struct{}, len(s.Links))
				for _, l := range s.Links {
					pairs[l.pair()] = struct{}{}
				}
			}
			p := op.link.pair()
			if _, exists := pairs[p]; exists || !r.hasEndpoints(op.link) {
				r.RetiredLinks[id] = struct{}{}
			} else {
				s.Links[id] = op.link
				pairs[p] = struct{}{}
			}
		case "link.del":
			if l, ok := s.Links[id]; ok {
				delete(s.Links, id)
				delete(pairs, l.pair())
				r.RetiredLinks[id] = struct{}{}
			}
		case "link.set":
			if l, ok := s.Links[id]; ok {
				switch op.field {
				case "label":
					l.Label = op.text
				case "type":
					l.Type = op.number
				case "source":
					if op.text == l.B {
						l.A, l.B = l.B, l.A
					} else if op.text != l.A {
						return false
					}
				}
				s.Links[id] = l
			}
		}
	}
	return len(s.Nodes) <= roomMaxNodes && len(s.Links) <= roomMaxLinks &&
		len(s.Nodes)+len(s.Links)+len(r.RetiredNodes)+len(r.RetiredLinks) <= roomMaxIDs
}
