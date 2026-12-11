package main

import (
	"encoding/json"
	jsonv2 "encoding/json/v2"
	"errors"
	"maps"
	"net/http"
	"os"
	"slices"
	"strings"
	"unicode/utf8"
)

const (
	agentReadDepends      = 1
	agentReadDefaultLimit = 24
	agentReadMaxLimit     = 64
	agentReadQueryLimit   = 200
	agentReadNoteExcerpt  = 320
	agentReadNotePage     = 4096
	agentReadMaxOffset    = 100_000
)

var agentReadKinds = [...]string{"group", "depends", "loose", "opposes"}
var agentReadDirections = [...]string{"both", "in", "out"}

type agentReadNode struct {
	ID             string `json:"id"`
	Title          string `json:"title"`
	Icon           string `json:"icon"`
	Color          int    `json:"color"`
	Flags          int    `json:"flags"`
	Depth          *int   `json:"depth,omitempty"`
	Note           string `json:"note"`
	NoteOffset     int    `json:"noteOffset"`
	NextNoteOffset *int   `json:"nextNoteOffset,omitempty"`
}

type agentReadLink struct {
	ID    string `json:"id"`
	A     string `json:"a"`
	B     string `json:"b"`
	Kind  string `json:"kind"`
	Label string `json:"label"`
}

type agentReadResult struct {
	Rev       uint64          `json:"rev"`
	NodeID    string          `json:"nodeId,omitempty"`
	Nodes     []agentReadNode `json:"nodes"`
	Links     []agentReadLink `json:"links"`
	Truncated bool            `json:"truncated"`
}

func readSchema(action string) map[string]any {
	properties := map[string]any{
		"limit": map[string]any{"type": "integer", "minimum": 1, "maximum": agentReadMaxLimit, "default": agentReadDefaultLimit,
			"description": "Maximum nodes and maximum links, counted separately."},
	}
	schema := map[string]any{"type": "object", "properties": properties, "additionalProperties": false}
	switch action {
	case "search":
		properties["query"] = map[string]any{"type": "string", "maxLength": agentReadQueryLimit, "default": "",
			"description": "Trimmed, case-insensitive substring in titles, notes, or link labels. Empty lists nodes and links by ID."}
	case "neighbourhood":
		schema["required"] = []string{"nodeId"}
		properties["nodeId"] = map[string]any{"type": "string", "pattern": roomID.String()}
		properties["hops"] = map[string]any{"type": "integer", "minimum": 1, "maximum": 2, "default": 1}
		properties["kind"] = map[string]any{"type": "string", "enum": agentReadKinds}
		properties["direction"] = map[string]any{"type": "string", "enum": agentReadDirections, "default": "both",
			"description": "Direction relative to each visited node. Depends runs from a to b; all other kinds are undirected."}
		properties["noteOffset"] = map[string]any{"type": "integer", "minimum": 0, "maximum": agentReadMaxOffset, "default": 0,
			"description": "Root note offset in Unicode code points. Use nextNoteOffset to continue reading."}
	default:
		return nil
	}
	return schema
}

func (a *agentAPI) read(token, action string, args json.RawMessage) (any, error) {
	if a.rooms == nil || !roomID.MatchString(token) {
		return nil, agentErr(http.StatusNotFound, "room not found")
	}
	state, err := a.rooms.state(a.rooms.roomPath(token), nil)
	if errors.Is(err, os.ErrNotExist) {
		return nil, agentErr(http.StatusNotFound, "room not found")
	}
	if err != nil {
		return nil, agentErr(http.StatusInternalServerError, "private room storage unavailable")
	}

	var obj roomObject
	invalid := agentErr(http.StatusBadRequest, "invalid read arguments")
	if len(args) != 0 && (jsonv2.Unmarshal(args, &obj) != nil || obj == nil) {
		return nil, invalid
	}
	limit, hops, kind, noteOffset := agentReadDefaultLimit, 1, -1, 0
	var query, nodeID, direction string
	for key := range obj {
		var ok bool
		switch key {
		case "limit":
			ok = obj.get(key, &limit) && 1 <= limit && limit <= agentReadMaxLimit
		case "query":
			ok = action == "search" && obj.get(key, &query) && utf8.RuneCountInString(query) <= agentReadQueryLimit
		case "nodeId":
			ok = action == "neighbourhood" && obj.get(key, &nodeID) && roomID.MatchString(nodeID)
		case "hops":
			ok = action == "neighbourhood" && obj.get(key, &hops) && 1 <= hops && hops <= 2
		case "kind":
			var name string
			if action == "neighbourhood" && obj.get(key, &name) {
				kind = slices.Index(agentReadKinds[:], name)
				ok = kind >= 0
			}
		case "direction":
			ok = action == "neighbourhood" && obj.get(key, &direction) && slices.Contains(agentReadDirections[:], direction)
		case "noteOffset":
			ok = action == "neighbourhood" && obj.get(key, &noteOffset) && 0 <= noteOffset && noteOffset <= agentReadMaxOffset
		}
		if !ok {
			return nil, invalid
		}
	}
	result := agentReadResult{Rev: state.Rev, Nodes: []agentReadNode{}, Links: []agentReadLink{}}
	switch action {
	case "search":
		result.search(state, strings.ToLower(strings.TrimSpace(query)), limit)
	case "neighbourhood":
		if nodeID == "" {
			return nil, invalid
		}
		root, ok := state.Nodes[nodeID]
		if !ok {
			return nil, agentErr(http.StatusNotFound, "node not found")
		}
		if noteOffset > utf8.RuneCountInString(root.Note) {
			return nil, invalid
		}
		result.NodeID = nodeID
		rootView := readNode(nodeID, root, noteOffset, agentReadNotePage)
		rootView.Depth = new(0)
		result.Nodes = append(result.Nodes, rootView)
		result.neighbourhood(state, hops, kind, direction, limit)
	default:
		return nil, invalid
	}
	return result, nil
}

func readNode(id string, node nodeData, offset, size int) agentReadNode {
	out := agentReadNode{ID: id, Title: node.Title, Icon: node.Icon, Color: node.Color, Flags: node.Flags, Note: node.Note, NoteOffset: offset}
	start, end := len(node.Note), len(node.Note)
	pos := 0
	for i := range node.Note {
		if pos == offset {
			start = i
		}
		if pos == offset+size {
			end = i
			out.NextNoteOffset = &pos
			break
		}
		pos++
	}
	out.Note = node.Note[start:end]
	return out
}

func readLink(id string, link linkData) agentReadLink {
	kind := ""
	if 0 <= link.Type && link.Type < len(agentReadKinds) {
		kind = agentReadKinds[link.Type]
	}
	return agentReadLink{ID: id, A: link.A, B: link.B, Kind: kind, Label: link.Label}
}

func (r *agentReadResult) search(state roomState, query string, limit int) {
	for _, id := range slices.Sorted(maps.Keys(state.Nodes)) {
		node := state.Nodes[id]
		offset := 0
		if query != "" {
			note := strings.ToLower(node.Note)
			if i := strings.Index(note, query); i >= 0 {
				offset = max(0, utf8.RuneCountInString(note[:i])-80)
			} else if !strings.Contains(strings.ToLower(node.Title), query) {
				continue
			}
		}
		if len(r.Nodes) == limit {
			r.Truncated = true
			break
		}
		r.Nodes = append(r.Nodes, readNode(id, node, offset, agentReadNoteExcerpt))
	}
	for _, id := range slices.Sorted(maps.Keys(state.Links)) {
		link := state.Links[id]
		if !strings.Contains(strings.ToLower(link.Label), query) {
			continue
		}
		if len(r.Links) == limit {
			r.Truncated = true
			break
		}
		r.Links = append(r.Links, readLink(id, link))
	}
}

func (r *agentReadResult) neighbourhood(state roomState, hops, kind int, direction string, limit int) {
	depth := map[string]int{r.NodeID: 0}
	used := make(map[string]bool)
	ids := slices.Sorted(maps.Keys(state.Links))
	// Scan the sorted links once per frontier. Only admit links whose endpoints fit.
	for hop := 0; hop < hops; hop++ {
		for _, id := range ids {
			link := state.Links[id]
			if used[id] || (kind >= 0 && link.Type != kind) {
				continue
			}
			fromA, fromB := direction != "in", direction != "out"
			if link.Type != agentReadDepends {
				fromA, fromB = true, true
			}
			var target string
			if d, ok := depth[link.A]; fromA && ok && d == hop {
				target = link.B
			} else if d, ok := depth[link.B]; fromB && ok && d == hop {
				target = link.A
			} else {
				continue
			}
			if len(r.Links) == limit {
				r.Truncated = true
				return
			}
			if _, seen := depth[target]; !seen {
				if len(r.Nodes) == limit {
					r.Truncated = true
					continue
				}
				depth[target] = hop + 1
				node := readNode(target, state.Nodes[target], 0, agentReadNoteExcerpt)
				node.Depth = new(hop + 1)
				r.Nodes = append(r.Nodes, node)
			}
			used[id] = true
			r.Links = append(r.Links, readLink(id, link))
		}
	}
}
