package main

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"encoding/json/jsontext"
	jsonv2 "encoding/json/v2"
	"errors"
	"maps"
	"net/http"
	"os"
	"regexp"
	"slices"
	"strconv"
	"strings"
)

// A full receipt table rejects new requests; an acknowledged request never expires.
const patchMaxReceipts = 1024

var (
	patchRequestID = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)
	patchAlias     = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9_-]{0,31}$`)
	patchKinds     = []string{"group", "depends", "loose", "opposes"} // canvas enum order
)

type patchReceipt struct {
	Digest [32]byte    `json:"digest"`
	Result patchResult `json:"result"`
}

// Keep only IDs and changed field names, never node bodies, in a durable receipt.
// Link IDs are in connect input order; incident links exclude explicit deletions.
type patchResult struct {
	BaseRev       uint64              `json:"baseRev"`
	Rev           uint64              `json:"rev"`
	CreatedNodes  map[string]string   `json:"createdNodes,omitempty"`
	CreatedLinks  []string            `json:"createdLinks,omitempty"`
	UpdatedNodes  map[string][]string `json:"updatedNodes,omitempty"`
	UpdatedLinks  map[string][]string `json:"updatedLinks,omitempty"`
	DeletedNodes  []string            `json:"deletedNodes,omitempty"`
	DeletedLinks  []string            `json:"deletedLinks,omitempty"`
	IncidentLinks []string            `json:"incidentLinks,omitempty"`
}

type patchResponse struct {
	Applied bool `json:"applied"`
	patchResult
}

type patchInput struct {
	requestID            string
	ifRev                *uint64
	create, nodes, links map[string]roomObject
	connect              []roomObject
	deleteNodes          []string
	deleteLinks          []string
}

func patchMembers(o roomObject, names ...string) bool {
	if o == nil {
		return false
	}
	for k, v := range o {
		if !slices.Contains(names, k) || v.Kind() == 'n' {
			return false
		}
	}
	return true
}

func patchOptional(o roomObject, k string, dst any) bool {
	_, present := o[k]
	return !present || o.get(k, dst)
}

func parsePatch(args json.RawMessage) (p patchInput, ok bool) {
	var top, update, del roomObject
	if jsonv2.Unmarshal(args, &top) != nil || !patchMembers(top, "requestId", "ifRev", "create", "connect", "update", "delete") ||
		!top.get("requestId", &p.requestID) || !patchRequestID.MatchString(p.requestID) ||
		!patchOptional(top, "ifRev", &p.ifRev) || (p.ifRev != nil && *p.ifRev > roomMaxNumber) ||
		!patchOptional(top, "create", &p.create) || !patchOptional(top, "connect", &p.connect) ||
		!patchOptional(top, "update", &update) || !patchOptional(top, "delete", &del) {
		return p, false
	}
	if update != nil && (!patchMembers(update, "nodes", "links") ||
		!patchOptional(update, "nodes", &p.nodes) || !patchOptional(update, "links", &p.links)) {
		return p, false
	}
	if del != nil && (!patchMembers(del, "nodes", "links") ||
		!patchOptional(del, "nodes", &p.deleteNodes) || !patchOptional(del, "links", &p.deleteLinks)) {
		return p, false
	}
	return p, true
}

func (a *agentAPI) patch(token, action string, args json.RawMessage) (any, error) {
	preview := action == "preview"
	if !preview && action != "apply" {
		return nil, agentErr(http.StatusBadRequest, "unknown patch action")
	}
	if !roomID.MatchString(token) {
		return nil, agentErr(http.StatusNotFound, "room not found")
	}
	if len(args) > roomMaxBatch {
		return nil, agentErr(http.StatusRequestEntityTooLarge, "patch too large")
	}
	p, ok := parsePatch(args)
	if !ok {
		return nil, agentErr(http.StatusBadRequest, "invalid patch arguments")
	}
	canonical := jsontext.Value(args).Clone()
	if err := canonical.Format(jsontext.ReorderRawObjects(true)); err != nil {
		return nil, agentErr(http.StatusBadRequest, "invalid patch arguments")
	}
	digest := sha256.Sum256(canonical)

	s := a.rooms
	s.mu.Lock()
	defer s.mu.Unlock()
	file := s.roomPath(token)
	r, previous, err := s.load(file)
	if err != nil {
		return nil, patchStorageError(err)
	}
	if receipt, exists := r.AgentReceipts[p.requestID]; exists {
		if receipt.Digest != digest {
			return nil, agentErr(http.StatusConflict, "requestId already used for a different patch")
		}
		if !preview {
			// A previous rename may have succeeded before directory sync failed.
			if err := syncRoomDirectory(s.dir); err != nil {
				return nil, patchStorageError(err)
			}
		}
		return patchResponse{true, receipt.Result}, nil
	}
	if p.ifRev != nil && *p.ifRev != r.State.Rev {
		return nil, agentErr(http.StatusConflict, "room revision changed")
	}
	if len(r.AgentReceipts) >= patchMaxReceipts {
		return nil, agentErr(http.StatusRequestEntityTooLarge, "room patch receipt limit reached; existing requestIds remain retryable")
	}
	if r.State.Rev >= roomMaxNumber {
		return nil, patchStorageError(errFull)
	}
	result, ops, err := p.plan(r)
	if err != nil {
		return nil, err
	}
	if !r.apply(ops) {
		return nil, patchStorageError(errFull)
	}
	r.State.Rev = result.Rev
	if r.AgentReceipts == nil {
		r.AgentReceipts = make(map[string]patchReceipt)
	}
	r.AgentReceipts[p.requestID] = patchReceipt{Digest: digest, Result: result}
	if preview {
		// Check current quota including the hypothetical receipt, without staging a file.
		b, err := jsonv2.Marshal(r)
		if err != nil {
			return nil, patchStorageError(err)
		}
		if n := int64(len(b)); n > s.maxFile || n > s.capacity-(s.used-previous) {
			return nil, patchStorageError(errFull)
		}
	} else if err := s.persist(file, r, previous); err != nil {
		return nil, patchStorageError(err)
	}
	return patchResponse{!preview, result}, nil
}

func patchStorageError(err error) error {
	switch {
	case errors.Is(err, os.ErrNotExist):
		return agentErr(http.StatusNotFound, "room not found")
	case errors.Is(err, errFull):
		return agentErr(http.StatusRequestEntityTooLarge, "room capacity exceeded")
	default:
		return agentErr(http.StatusInternalServerError, "private room storage unavailable")
	}
}

func (p patchInput) plan(r *roomRecord) (patchResult, []roomOp, error) {
	result := patchResult{BaseRev: r.State.Rev, Rev: r.State.Rev + 1}
	var ops []roomOp
	bad := func(msg string) (patchResult, []roomOp, error) {
		return result, nil, agentErr(http.StatusBadRequest, msg)
	}
	conflict := func(msg string) (patchResult, []roomOp, error) {
		return result, nil, agentErr(http.StatusConflict, msg)
	}
	count := len(p.create) + len(p.connect) + len(p.deleteNodes) + len(p.deleteLinks)
	for _, o := range p.nodes {
		count += len(o)
	}
	for _, o := range p.links {
		count += len(o)
	}
	if count == 0 || count > roomMaxOps || len(p.nodes)+len(p.links) > roomMaxOps {
		return bad("patch must have 1 to 256 operations (one per updated field)")
	}

	deletedNodes := make(map[string]bool, len(p.deleteNodes))
	deletedLinks := make(map[string]bool, len(p.deleteLinks))
	for _, id := range p.deleteNodes {
		if !roomID.MatchString(id) || deletedNodes[id] {
			return bad("invalid or duplicate node deletion ID")
		}
		if _, ok := r.State.Nodes[id]; !ok {
			return conflict("node to delete does not exist: " + id)
		}
		deletedNodes[id] = true
		ops = append(ops, roomOp{kind: "node.del", id: id})
	}
	for _, id := range p.deleteLinks {
		if !roomID.MatchString(id) || deletedLinks[id] {
			return bad("invalid or duplicate link deletion ID")
		}
		if _, ok := r.State.Links[id]; !ok {
			return conflict("link to delete does not exist: " + id)
		}
		deletedLinks[id] = true
		ops = append(ops, roomOp{kind: "link.del", id: id})
	}
	result.DeletedNodes = slices.Sorted(maps.Keys(deletedNodes))
	result.DeletedLinks = slices.Sorted(maps.Keys(deletedLinks))
	pairs := make(map[roomPair]bool)
	if len(p.connect) != 0 || len(deletedNodes) != 0 {
		for id, l := range r.State.Links {
			if deletedLinks[id] {
				continue
			}
			if deletedNodes[l.A] || deletedNodes[l.B] {
				deletedLinks[id] = true
				result.IncidentLinks = append(result.IncidentLinks, id)
			} else if len(p.connect) != 0 {
				pairs[l.pair()] = true
			}
		}
	}
	slices.Sort(result.IncidentLinks)

	allocated := make(map[string]bool, len(p.create)+len(p.connect))
	newID := func() string {
		for {
			var raw [16]byte
			rand.Read(raw[:])
			id := hex.EncodeToString(raw[:])
			_, node := r.State.Nodes[id]
			_, link := r.State.Links[id]
			_, retiredNode := r.RetiredNodes[id]
			_, retiredLink := r.RetiredLinks[id]
			if !node && !link && !retiredNode && !retiredLink && !allocated[id] {
				allocated[id] = true
				return id
			}
		}
	}
	if len(p.create) != 0 {
		result.CreatedNodes = make(map[string]string, len(p.create))
	}
	for _, alias := range slices.Sorted(maps.Keys(p.create)) {
		o := p.create[alias]
		if !patchAlias.MatchString(alias) || !patchMembers(o, "title", "icon", "note", "color", "flags") || o["title"] == nil {
			return bad("invalid create alias or node fields; title is required")
		}
		full := roomObject{"icon": jsontext.Value(`""`), "note": jsontext.Value(`""`), "color": jsontext.Value(`0`), "flags": jsontext.Value(`0`)}
		maps.Copy(full, o)
		raw, err := jsonv2.Marshal(full)
		if err != nil {
			return bad("invalid create node")
		}
		n, ok := parseRoomNode(raw)
		if !ok {
			return bad("invalid fields for create alias: " + alias)
		}
		id := newID()
		result.CreatedNodes[alias] = id
		ops = append(ops, roomOp{kind: "node.add", id: id, node: n})
	}

	result.UpdatedNodes, result.UpdatedLinks = make(map[string][]string), make(map[string][]string)
	for _, id := range slices.Sorted(maps.Keys(p.nodes)) {
		o := p.nodes[id]
		if !roomID.MatchString(id) || len(o) == 0 || !patchMembers(o, "title", "icon", "note", "color", "flags") {
			return bad("invalid node update")
		}
		n, live := r.State.Nodes[id]
		if !live || deletedNodes[id] {
			return conflict("node to update is missing or deleted by this patch: " + id)
		}
		for _, field := range slices.Sorted(maps.Keys(o)) {
			var op roomOp
			if !op.parse(roomObject{"kind": jsontext.Value(`"node.set"`), "id": jsontext.Value(strconv.Quote(id)),
				"field": jsontext.Value(strconv.Quote(field)), "value": o[field]}) {
				return bad("invalid node update field: " + field)
			}
			ops = append(ops, op)
			if (field == "title" && n.Title != op.text) || (field == "icon" && n.Icon != op.text) ||
				(field == "note" && n.Note != op.text) || (field == "color" && n.Color != op.number) ||
				(field == "flags" && n.Flags != op.number&roomFlags) {
				result.UpdatedNodes[id] = append(result.UpdatedNodes[id], field)
			}
		}
	}
	for _, id := range slices.Sorted(maps.Keys(p.links)) {
		o := p.links[id]
		if !roomID.MatchString(id) || len(o) == 0 || !patchMembers(o, "kind", "label") {
			return bad("invalid link update")
		}
		l, live := r.State.Links[id]
		if !live || deletedLinks[id] {
			return conflict("link to update is missing or deleted by this patch: " + id)
		}
		typ, label, ok := patchLinkFields(o, l.Type, l.Label)
		if !ok {
			return bad("invalid link update kind or label")
		}
		if typ != l.Type {
			ops = append(ops, roomOp{kind: "link.set", id: id, field: "type", number: typ})
			result.UpdatedLinks[id] = append(result.UpdatedLinks[id], "kind")
		}
		if label != l.Label {
			ops = append(ops, roomOp{kind: "link.set", id: id, field: "label", text: label})
			result.UpdatedLinks[id] = append(result.UpdatedLinks[id], "label")
		}
	}

	resolve := func(ref string) (id string, valid bool) {
		if alias, ok := strings.CutPrefix(ref, "$"); ok {
			return result.CreatedNodes[alias], patchAlias.MatchString(alias)
		}
		if _, live := r.State.Nodes[ref]; live && !deletedNodes[ref] {
			return ref, true
		}
		return "", roomID.MatchString(ref)
	}
	for _, o := range p.connect {
		var from, to string
		typ, label, ok := patchLinkFields(o, -1, "")
		if !ok || !patchMembers(o, "from", "to", "kind", "label") || !o.get("from", &from) || !o.get("to", &to) {
			return bad("invalid connection; from, to and kind are required")
		}
		a, validA := resolve(from)
		b, validB := resolve(to)
		if !validA || !validB {
			return bad("invalid connection endpoint reference")
		}
		if a == "" || b == "" {
			return conflict("connection endpoint is missing, deleted or an undefined alias")
		}
		if a == b {
			return bad("cannot connect a node to itself")
		}
		l := linkData{A: a, B: b, Type: typ, Label: label}
		if pairs[l.pair()] {
			return conflict("connection pair already exists")
		}
		pairs[l.pair()] = true
		id := newID()
		result.CreatedLinks = append(result.CreatedLinks, id)
		ops = append(ops, roomOp{kind: "link.add", id: id, link: l})
	}
	// Receipt encoding omits empty maps; normalize before returning as well.
	if len(result.UpdatedNodes) == 0 {
		result.UpdatedNodes = nil
	}
	if len(result.UpdatedLinks) == 0 {
		result.UpdatedLinks = nil
	}
	return result, ops, nil
}

func patchLinkFields(o roomObject, typ int, label string) (int, string, bool) {
	if _, present := o["kind"]; present {
		var kind string
		if !o.get("kind", &kind) {
			return 0, "", false
		}
		typ = slices.Index(patchKinds, kind)
	}
	ok := typ >= 0 && patchOptional(o, "label", &label) && roomText(label, 200)
	return typ, label, ok
}

func patchSchema(action string) map[string]any {
	if action != "preview" && action != "apply" {
		return nil
	}
	type schema = map[string]any
	object := func(props schema, required ...string) schema {
		o := schema{"type": "object", "properties": props, "additionalProperties": false}
		if len(required) != 0 {
			o["required"] = required
		}
		return o
	}
	byKey := func(pattern string, values schema) schema {
		return schema{"type": "object", "propertyNames": schema{"pattern": pattern}, "additionalProperties": values, "maxProperties": roomMaxOps}
	}
	array := func(items schema) schema { return schema{"type": "array", "items": items, "maxItems": roomMaxOps} }
	str := func(n int) schema { return schema{"type": "string", "maxLength": n} }
	integer := func(n int) schema { return schema{"type": "integer", "minimum": 0, "maximum": n} }
	pattern := func(p string) schema { return schema{"type": "string", "pattern": p} }
	id := pattern(roomID.String())
	ref := pattern(`^(?:[0-9a-f]{32}|\$[A-Za-z][A-Za-z0-9_-]{0,31})$`)
	kind := schema{"type": "string", "enum": slices.Clone(patchKinds)}
	fields := schema{"title": str(200), "icon": str(80), "note": str(100_000), "color": integer(7), "flags": integer(255)}
	nodeUpdate := object(fields)
	nodeUpdate["minProperties"] = 1
	linkUpdate := object(schema{"kind": kind, "label": str(200)})
	linkUpdate["minProperties"] = 1
	ids := array(id)
	ids["uniqueItems"] = true
	return object(schema{
		"requestId": pattern(patchRequestID.String()),
		"ifRev":     integer(roomMaxNumber),
		"create":    byKey(patchAlias.String(), object(fields, "title")),
		"connect":   array(object(schema{"from": ref, "to": ref, "kind": kind, "label": str(200)}, "from", "to", "kind")),
		"update":    object(schema{"nodes": byKey(roomID.String(), nodeUpdate), "links": byKey(roomID.String(), linkUpdate)}),
		"delete":    object(schema{"nodes": ids, "links": ids}),
	}, "requestId")
}
