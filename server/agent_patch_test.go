package main

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"testing"
)

func newPatchRoom(t *testing.T, quota int64, seed string) (*agentAPI, string) {
	t.Helper()
	s, err := openRooms(filepath.Join(t.TempDir(), ".rooms"), quota, "", "")
	if err != nil {
		t.Fatal(err)
	}
	r, ok := parseRoomCreate([]byte(seed))
	if !ok {
		t.Fatal("invalid seed room")
	}
	token, err := s.create(r)
	if err != nil {
		t.Fatal(err)
	}
	return &agentAPI{rooms: s}, token
}

func callPatch(t *testing.T, a *agentAPI, token, action, body string) patchResponse {
	t.Helper()
	res, err := a.patch(token, action, json.RawMessage(body))
	if err != nil {
		t.Fatal(err)
	}
	b, err := json.Marshal(res)
	if err != nil {
		t.Fatal(err)
	}
	var got patchResponse
	if err := json.Unmarshal(b, &got); err != nil {
		t.Fatal(err)
	}
	return got
}

func patchRoomState(t *testing.T, a *agentAPI, token string) roomState {
	t.Helper()
	s, err := a.rooms.state(a.rooms.roomPath(token), nil)
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func patchRoomBytes(t *testing.T, a *agentAPI, token string) []byte {
	t.Helper()
	b, err := os.ReadFile(a.rooms.roomPath(token))
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func TestAgentPatchPreviewApplyAndDelete(t *testing.T) {
	a, token := newPatchRoom(t, 1<<20, seedRoom)
	original := patchRoomBytes(t, a, token)
	body := `{"requestId":"sketch","ifRev":0,
		"create":{"alpha":{"title":"A","note":"new","color":7},"beta":{"title":"B"}},
		"connect":[{"from":"$alpha","to":"$beta","kind":"depends","label":"why"},
			{"from":"` + n1 + `","to":"$alpha","kind":"opposes"}],
		"update":{"nodes":{"` + n1 + `":{"title":"renamed"}}}}`
	preview := callPatch(t, a, token, "preview", body)
	if preview.Applied || preview.BaseRev != 0 || preview.Rev != 1 || len(preview.CreatedNodes) != 2 || len(preview.CreatedLinks) != 2 ||
		!reflect.DeepEqual(preview.UpdatedNodes, map[string][]string{n1: {"title"}}) || !reflect.DeepEqual(original, patchRoomBytes(t, a, token)) {
		t.Fatalf("bad preview or room was written: %+v", preview)
	}
	got := callPatch(t, a, token, "apply", body)
	state := patchRoomState(t, a, token)
	alpha, beta := got.CreatedNodes["alpha"], got.CreatedNodes["beta"]
	if !got.Applied || got.Rev != 1 || state.Rev != 1 || alpha == beta || !roomID.MatchString(alpha) || !roomID.MatchString(beta) ||
		state.Nodes[alpha] != (nodeData{Title: "A", Note: "new", Color: 7}) ||
		state.Nodes[n1] != (nodeData{Title: "renamed", Flags: roomFlags}) || state.Nodes[n2].Title != "initial" ||
		len(got.CreatedLinks) != 2 || len(state.Links) != 2 {
		t.Fatalf("bad apply: %+v, %+v", got, state)
	}
	ab, na := got.CreatedLinks[0], got.CreatedLinks[1]
	if state.Links[ab] != (linkData{A: alpha, B: beta, Type: 1, Label: "why"}) ||
		state.Links[na] != (linkData{A: n1, B: alpha, Type: 3}) {
		t.Fatalf("wrong endpoints or enum mapping: %v", state.Links)
	}
	changed := callPatch(t, a, token, "apply", `{"requestId":"edit","update":{"links":{"`+ab+`":{"kind":"loose"}}}}`)
	state = patchRoomState(t, a, token)
	if state.Links[ab] != (linkData{A: alpha, B: beta, Type: 2, Label: "why"}) ||
		!reflect.DeepEqual(changed.UpdatedLinks, map[string][]string{ab: {"kind"}}) {
		t.Fatalf("partial link update changed other fields: %+v, %v", changed, state.Links)
	}
	remove := `{"requestId":"cut","ifRev":2,"delete":{"nodes":["` + alpha + `"],"links":["` + na + `"]}}`
	beforeDelete := patchRoomBytes(t, a, token)
	for _, action := range []string{"preview", "apply"} {
		cut := callPatch(t, a, token, action, remove)
		if cut.Applied != (action == "apply") || cut.BaseRev != 2 || cut.Rev != 3 ||
			!reflect.DeepEqual(cut.DeletedNodes, []string{alpha}) || !reflect.DeepEqual(cut.DeletedLinks, []string{na}) ||
			!reflect.DeepEqual(cut.IncidentLinks, []string{ab}) {
			t.Fatalf("wrong deletion effects: %+v", cut)
		}
		if action == "preview" && !reflect.DeepEqual(beforeDelete, patchRoomBytes(t, a, token)) {
			t.Fatal("deletion preview wrote room")
		}
	}
	state = patchRoomState(t, a, token)
	if _, present := state.Nodes[alpha]; present || len(state.Nodes) != 3 || len(state.Links) != 0 || state.Rev != 3 {
		t.Fatalf("wrong graph after deletion: %+v", state)
	}
}

func TestAgentPatchRetriesConcurrentAndAfterRestart(t *testing.T) {
	a, token := newPatchRoom(t, 1<<20, emptyRoom)
	const body = `{"requestId":"once","ifRev":0,"create":{"n":{"title":"old"}}}`
	const callers = 8
	var wg sync.WaitGroup
	results := make([]any, callers)
	errs := make([]error, callers)
	for i := range callers {
		wg.Go(func() { results[i], errs[i] = a.patch(token, "apply", json.RawMessage(body)) })
	}
	wg.Wait()
	for i, result := range results {
		if errs[i] != nil || !reflect.DeepEqual(result, results[0]) {
			t.Fatalf("concurrent retry mismatch: %v (%v), first %v", result, errs[i], results[0])
		}
	}
	first := results[0].(patchResponse)
	id := first.CreatedNodes["n"]
	if first.Rev != 1 || !roomID.MatchString(id) {
		t.Fatalf("unexpected first commit: %+v", first)
	}
	// A regular canvas write must preserve the receipt while changing the graph.
	s, err := a.rooms.state(a.rooms.roomPath(token), &roomEdit{client: c1, seq: 1, ops: []roomOp{
		{kind: "node.set", id: id, field: "title", text: "new"},
	}})
	if err != nil || s.Rev != 2 {
		t.Fatalf("canvas write: %+v, %v", s, err)
	}
	reopened, err := openRooms(a.rooms.dir, 1<<20, "", "")
	if err != nil {
		t.Fatal(err)
	}
	a = &agentAPI{rooms: reopened}
	retry := callPatch(t, a, token, "apply", ` {"create": {"n": {"title":"old"}}, "ifRev":0, "requestId":"once"}`)
	if retry.Rev != 1 || retry.CreatedNodes["n"] != id || !retry.Applied {
		t.Fatalf("lost original receipt after restart: %+v", retry)
	}
	if _, err := a.patch(token, "apply", json.RawMessage(`{"requestId":"once","create":{"n":{"title":"different"}}}`)); err == nil {
		t.Fatal("accepted different payload under acknowledged requestId")
	}
	s = patchRoomState(t, a, token)
	if s.Rev != 2 || len(s.Nodes) != 1 || s.Nodes[id].Title != "new" {
		t.Fatalf("retry replayed or replaced later writes: %+v", s)
	}
}

func TestAgentPatchRejectsInvalidOrConflictingBatchAtomically(t *testing.T) {
	a, token := newPatchRoom(t, 1<<20, seedRoom)
	pair := `{"from":"` + n1 + `","to":"` + n2 + `","kind":"group"}`
	reverse := `{"from":"` + n2 + `","to":"` + n1 + `","kind":"opposes"}`
	before := patchRoomBytes(t, a, token)
	for _, tail := range []string{
		`"create":{"x":{"title":"A","title":"B"}}`,
		`"create":{"$x":{"title":"A"}}`,
		`"create":{"x":{"title":null}}`,
		`"create":{"x":{"note":"missing title"}}`,
		`"update":{"nodes":{"` + n1 + `":{"Title":"wrong case"}}}`,
		`"update":{"nodes":{"` + n1 + `":{"note":null}}}`,
		`"update":{"nodes":{"` + n1 + `":{"color":8}}}`,
		`"update":{"nodes":{"` + n1 + `":{"title":"` + strings.Repeat("🎨", 101) + `"}}}`,
		`"update":{"nodes":{"` + n1 + `":{}}}`,
		`"delete":{"nodes":["` + n1 + `","` + n1 + `"]}`,
		`"create":{"x":{"title":"A"}},"connect":[{"from":"$x","to":"$missing","kind":"loose"}]`,
		`"create":{"x":{"title":"A"}},"connect":[{"from":"$x","to":"$x","kind":"loose"}]`,
		`"connect":[` + pair + `,` + reverse + `]`,
		`"connect":[` + strings.Replace(pair, `"group"`, `"GROUP"`, 1) + `]`,
		`"connect":[` + pair + `],"delete":{"nodes":["` + n1 + `"]}`,
		`"ifRev":1,"connect":[` + pair + `]`,
		`"delete":{}`,
	} {
		body := json.RawMessage(`{"requestId":"batch",` + tail + `}`)
		if _, err := a.patch(token, "apply", body); err == nil {
			t.Fatalf("accepted invalid patch: %.350s", body)
		}
		if !reflect.DeepEqual(before, patchRoomBytes(t, a, token)) {
			t.Fatalf("failed patch changed room: %.350s", body)
		}
	}
	got := callPatch(t, a, token, "apply", `{"requestId":"batch","connect":[`+pair+`]}`)
	if got.Rev != 1 || len(got.CreatedLinks) != 1 {
		t.Fatalf("failed attempts poisoned request ID: %+v", got)
	}
	before = patchRoomBytes(t, a, token)
	if _, err := a.patch(token, "apply", json.RawMessage(`{"requestId":"duplicate","connect":[`+reverse+`]}`)); err == nil ||
		!reflect.DeepEqual(before, patchRoomBytes(t, a, token)) {
		t.Fatal("reversed connection replaced existing pair")
	}
}

func TestAgentPatchOperationLimit(t *testing.T) {
	a, token := newPatchRoom(t, 1<<20, emptyRoom)
	before := patchRoomBytes(t, a, token)
	create := make(map[string]map[string]string)
	body := func(count int) json.RawMessage {
		t.Helper()
		for i := len(create); i < count; i++ {
			create[fmt.Sprintf("node%d", i)] = map[string]string{"title": "distinct"}
		}
		b, err := json.Marshal(map[string]any{"requestId": "many", "create": create})
		if err != nil {
			t.Fatal(err)
		}
		return b
	}
	got := callPatch(t, a, token, "preview", string(body(256)))
	if got.Applied || len(got.CreatedNodes) != 256 || !reflect.DeepEqual(before, patchRoomBytes(t, a, token)) {
		t.Fatalf("valid 256-operation preview failed or wrote room: %d nodes", len(got.CreatedNodes))
	}
	if _, err := a.patch(token, "apply", body(257)); err == nil || !reflect.DeepEqual(before, patchRoomBytes(t, a, token)) {
		t.Fatal("257 valid distinct operations were accepted or changed room")
	}
}

func TestAgentPatchQuotaAndReceiptLimit(t *testing.T) {
	a, token := newPatchRoom(t, 2048, emptyRoom)
	before := patchRoomBytes(t, a, token)
	for _, action := range []string{"preview", "apply"} {
		body := json.RawMessage(`{"requestId":"quota","create":{"n":{"title":"n","note":"` + strings.Repeat("x", 1024) + `"}}}`)
		if _, err := a.patch(token, action, body); err == nil || !reflect.DeepEqual(before, patchRoomBytes(t, a, token)) {
			t.Fatalf("%s did not enforce room file quota", action)
		}
	}

	a, token = newPatchRoom(t, 1<<20, emptyRoom)
	const body = `{"requestId":"keep","create":{"n":{"title":"n"}}}`
	keep := callPatch(t, a, token, "apply", body)
	file := a.rooms.roomPath(token)
	r, size, err := a.rooms.load(file)
	if err != nil {
		t.Fatal(err)
	}
	// Fill the metadata budget without fsyncing hundreds of real writes.
	for i := 1; i < patchMaxReceipts; i++ {
		r.AgentReceipts[fmt.Sprint(i)] = r.AgentReceipts["keep"]
	}
	if err := a.rooms.persist(file, r, size); err != nil {
		t.Fatal(err)
	}
	before = patchRoomBytes(t, a, token)
	if _, err := a.patch(token, "apply", json.RawMessage(strings.Replace(body, `"keep"`, `"new"`, 1))); err == nil {
		t.Fatal("accepted new patch at receipt limit")
	}
	if got := callPatch(t, a, token, "apply", body); !reflect.DeepEqual(got, keep) || !reflect.DeepEqual(before, patchRoomBytes(t, a, token)) {
		t.Fatalf("exhaustion lost receipt or changed graph: %+v", got)
	}
}
