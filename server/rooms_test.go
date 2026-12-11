package main

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"
	"time"
)

const (
	n1          = "10000000000000000000000000000001"
	n2          = "10000000000000000000000000000002"
	l1          = "20000000000000000000000000000001"
	l2          = "20000000000000000000000000000002"
	c1          = "30000000000000000000000000000001"
	c2          = "30000000000000000000000000000002"
	missingRoom = "ffffffffffffffffffffffffffffffff"
	roomNode    = `{"title":"initial","icon":"","note":"","color":0,"flags":31}`
	emptyRoom   = `{"nodes":{},"links":{}}`
	seedRoom    = `{"nodes":{"` + n1 + `":` + roomNode + `,"` + n2 + `":` + roomNode + `},"links":{}}`
)

func roomHandler(t *testing.T, data string, quota int64, origin string) (http.Handler, *roomStore) {
	t.Helper()
	s, err := openStore(data, 1024, 50)
	if err != nil {
		t.Fatal(err)
	}
	r, err := openRooms(filepath.Join(data, ".rooms"), quota, origin, "")
	if err != nil {
		t.Fatal(err)
	}
	return newHandler(fstest.MapFS{}, s, newLimiter(2, time.Minute, ""), r), r
}

func roomRequest(h http.Handler, method, path, token, body string, headers ...string) *httptest.ResponseRecorder {
	r := httptest.NewRequest(method, path, strings.NewReader(body))
	r.Header.Set("Content-Type", "application/json")
	if token != "" {
		r.Header.Set("Authorization", "Bearer "+token)
	}
	for i := 0; i < len(headers); i += 2 {
		r.Header.Add(headers[i], headers[i+1])
	}
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	return w
}

func expectRoomCode(t *testing.T, w *httptest.ResponseRecorder, code int) {
	t.Helper()
	if w.Code != code {
		t.Fatalf("got %d, want %d: %s", w.Code, code, w.Body)
	}
	if w.Header().Get("Cache-Control") != "private, no-store" || w.Header().Get("Vary") != "Authorization" {
		t.Fatalf("missing private cache headers: %v", w.Header())
	}
}

func makeRoom(t *testing.T, h http.Handler, body string, headers ...string) string {
	t.Helper()
	w := roomRequest(h, "POST", "/api/rooms", "", body, headers...)
	expectRoomCode(t, w, 201)
	var response map[string]string
	if err := json.Unmarshal(w.Body.Bytes(), &response); err != nil || len(response) != 1 || !roomID.MatchString(response["token"]) {
		t.Fatalf("unexpected creation response: %s", w.Body)
	}
	return response["token"]
}

func readRoomState(t *testing.T, w *httptest.ResponseRecorder) roomState {
	t.Helper()
	expectRoomCode(t, w, 200)
	var state roomState
	d := json.NewDecoder(w.Body)
	d.DisallowUnknownFields()
	if err := d.Decode(&state); err != nil || state.Nodes == nil || state.Links == nil {
		t.Fatalf("invalid state: %+v (%v)", state, err)
	}
	if w.Header().Get("ETag") != fmt.Sprintf(`"%d"`, state.Rev) {
		t.Fatalf("wrong ETag for revision %d: %v", state.Rev, w.Header())
	}
	return state
}

func editRoom(h http.Handler, token, client string, seq int, ops ...string) *httptest.ResponseRecorder {
	return roomRequest(h, "POST", "/api/rooms/edits", token, fmt.Sprintf(`{"client":%q,"seq":%d,"ops":[%s]}`, client, seq, strings.Join(ops, ",")))
}

func nodeSet(id, field, value string) string {
	return fmt.Sprintf(`{"kind":"node.set","id":%q,"field":%q,"value":%s}`, id, field, value)
}

func linkAdd(id, a, b string) string {
	return fmt.Sprintf(`{"kind":"link.add","id":%q,"value":{"a":%q,"b":%q,"type":0,"label":""}}`, id, a, b)
}

func linkSource(id, source string) string {
	return fmt.Sprintf(`{"kind":"link.set","id":%q,"field":"source","value":%q}`, id, source)
}

func TestRoomRestartSequenceAndDeletedIDs(t *testing.T) {
	data := t.TempDir()
	h, stores := roomHandler(t, data, 32<<20, "")
	token := makeRoom(t, h, seedRoom)
	initial := readRoomState(t, roomRequest(h, "GET", "/api/rooms/state", token, ""))
	if initial.Rev != 0 || initial.Nodes[n1].Flags != 6 {
		t.Fatalf("wrong initial state: %+v", initial)
	}
	w := roomRequest(h, "GET", "/api/rooms/state", token, "", "If-None-Match", `"0"`)
	expectRoomCode(t, w, 304)
	if w.Body.Len() != 0 || w.Header().Get("ETag") != `"0"` {
		t.Fatalf("wrong conditional response: %v %q", w.Header(), w.Body)
	}
	expectRoomCode(t, editRoom(h, token, c1, 2), 409)
	s := readRoomState(t, editRoom(h, token, c1, 1, nodeSet(n1, "title", `"first"`), linkAdd(l1, n1, n2), linkSource(l1, n2), linkSource(l1, n2)))
	if s.Rev != 1 || s.Nodes[n1].Title != "first" || s.Links[l1].A != n2 || s.Links[l1].B != n1 {
		t.Fatalf("wrong first edit: %+v", s)
	}
	s = readRoomState(t, editRoom(h, token, c2, 1, nodeSet(n1, "title", `"second"`), nodeSet(n2, "flags", "25")))
	if s.Rev != 2 || s.Nodes[n1].Title != "second" || s.Nodes[n2].Flags != 0 {
		t.Fatalf("wrong second edit: %+v", s)
	}
	if err := os.WriteFile(filepath.Join(stores.dir, ".tmp-interrupted"), []byte("unfinished"), 0600); err != nil {
		t.Fatal(err)
	}
	h, stores = roomHandler(t, data, 32<<20, "")
	if _, err := os.Stat(filepath.Join(stores.dir, ".tmp-interrupted")); !os.IsNotExist(err) {
		t.Fatalf("interrupted write not reclaimed: %v", err)
	}
	s = readRoomState(t, editRoom(h, token, c1, 1, nodeSet(n1, "title", `"first"`), linkSource(l1, n1)))
	if s.Rev != 2 || s.Nodes[n1].Title != "second" || s.Links[l1].A != n2 {
		t.Fatalf("duplicate replayed instead of returning latest: %+v", s)
	}
	s = readRoomState(t, editRoom(h, token, c1, 2, `{"kind":"node.del","id":"`+n1+`"}`))
	if s.Rev != 3 || len(s.Nodes) != 1 || len(s.Links) != 0 {
		t.Fatalf("node deletion did not cascade: %+v", s)
	}
	h, _ = roomHandler(t, data, 32<<20, "")
	s = readRoomState(t, editRoom(h, token, c2, 2, nodeSet(n1, "title", `"stale"`), linkSource(l1, n1),
		`{"kind":"node.add","id":"`+n1+`","value":`+roomNode+`}`, linkAdd(l1, n1, n2),
		`{"kind":"node.add","id":"`+l1+`","value":`+roomNode+`,"near":"`+n1+`"}`, linkAdd(l1, l1, n2)))
	if s.Rev != 4 || len(s.Nodes) != 2 || s.Nodes[l1].Title != "initial" || len(s.Links) != 0 {
		t.Fatalf("stale ops resurrected entities or namespaces collided: %+v", s)
	}
}

func TestRoomConcurrentEditsConverge(t *testing.T) {
	h, _ := roomHandler(t, t.TempDir(), 32<<20, "")
	token := makeRoom(t, h, seedRoom)
	start := make(chan struct{})
	done := make(chan *httptest.ResponseRecorder, 2)
	go func() {
		<-start
		done <- editRoom(h, token, c1, 1, nodeSet(n1, "title", `"a"`), nodeSet(n1, "color", "7"), linkAdd(l1, n1, n2))
	}()
	go func() {
		<-start
		done <- editRoom(h, token, c2, 1, nodeSet(n1, "title", `"b"`), nodeSet(n1, "note", `"note"`), linkAdd(l2, n2, n1))
	}()
	close(start)
	a := readRoomState(t, <-done)
	b := readRoomState(t, <-done)
	if a.Rev > b.Rev {
		a, b = b, a
	}
	n := b.Nodes[n1]
	if a.Rev != 1 || b.Rev != 2 || n.Note != "note" || n.Color != 7 || len(a.Links) != 1 || len(b.Links) != 1 {
		t.Fatalf("lost update or duplicate pair: first %+v, second %+v", a, b)
	}
	for winner, link := range a.Links {
		if b.Links[winner] != link {
			t.Fatal("second add replaced first pair")
		}
		var loser, firstTitle, lastTitle string
		switch winner {
		case l1:
			loser, firstTitle, lastTitle = l2, "a", "b"
		case l2:
			loser, firstTitle, lastTitle = l1, "b", "a"
		default:
			t.Fatalf("unexpected winning link ID %q", winner)
		}
		if a.Nodes[n1].Title != firstTitle || n.Title != lastTitle {
			t.Fatalf("titles by revision: got %q then %q, want %q then %q", a.Nodes[n1].Title, n.Title, firstTitle, lastTitle)
		}
		s := readRoomState(t, editRoom(h, token, c1, 2, `{"kind":"link.del","id":"`+winner+`"}`, linkAdd(loser, n1, n2)))
		if len(s.Links) != 0 {
			t.Fatal("ignored duplicate ID became live after removing winning link")
		}
	}
}

func TestRoomValidationIsStrictAndAtomic(t *testing.T) {
	h, _ := roomHandler(t, t.TempDir(), 32<<20, "")
	for name, payload := range map[string]string{
		"missing record": `{"nodes":{}}`, "null record": `{"nodes":null,"links":{}}`, "array": `{"nodes":[],"links":{}}`,
		"case": `{"Nodes":{},"links":{}}`, "duplicate": `{"nodes":{},"nodes":{},"links":{}}`, "trailing": emptyRoom + "{}",
		"duplicate ID": strings.Replace(seedRoom, n2, n1, 1), "null property": strings.Replace(seedRoom, `"flags":31`, `"flags":null`, 1),
		"position":        strings.Replace(seedRoom, `"flags":31`, `"flags":31,"x":0`, 1),
		"invalid unicode": strings.Replace(seedRoom, `"initial"`, `"\ud800"`, 1),
		"text limit":      strings.Replace(seedRoom, `"initial"`, `"`+strings.Repeat("😀", 101)+`"`, 1),
		"dangling link":   `{"nodes":{},"links":{"` + l1 + `":{"a":"` + n1 + `","b":"` + n2 + `","type":0,"label":""}}}`,
	} {
		t.Run(name, func(t *testing.T) { expectRoomCode(t, roomRequest(h, "POST", "/api/rooms", "", payload), 413) })
	}
	token := makeRoom(t, h, seedRoom)
	readRoomState(t, editRoom(h, token, c1, 1, linkAdd(l1, n1, n2)))
	for name, op := range map[string]string{
		"source outside pair": linkSource(l1, l2),
		"flip":                `{"kind":"link.set","id":"` + l1 + `","field":"flip","value":1}`,
		"endpoints":           `{"kind":"link.set","id":"` + l1 + `","field":"a","value":"` + n2 + `"}`,
		"fraction":            nodeSet(n1, "color", "1.5"), "out of range": nodeSet(n1, "color", "8"),
		"type mismatch": nodeSet(n1, "title", "3"), "null": nodeSet(n1, "note", "null"), "position edit": nodeSet(n1, "x", "0"),
		"bad near": `{"kind":"node.add","id":"` + l2 + `","value":` + roomNode + `,"near":null}`,
	} {
		t.Run(name, func(t *testing.T) {
			expectRoomCode(t, editRoom(h, token, c1, 2, nodeSet(n1, "title", `"not committed"`), op), 413)
		})
	}
	for _, body := range []string{
		`{"client":"` + c1 + `","seq":0,"ops":[]}`,
		`{"client":"` + c1 + `","seq":9007199254740992,"ops":[]}`,
		`{"client":"` + strings.ToUpper(missingRoom) + `","seq":1,"ops":[]}`,
		`{"client":"` + c1 + `","seq":2,"ops":null}`,
		strings.Repeat(" ", roomMaxBatch) + "{}",
	} {
		expectRoomCode(t, roomRequest(h, "POST", "/api/rooms/edits", token, body), 413)
	}
	ops := make([]string, roomMaxOps+1)
	for i := range ops {
		ops[i] = nodeSet(n1, "title", `"too many"`)
	}
	expectRoomCode(t, editRoom(h, token, c1, 2, ops...), 413)
	s := readRoomState(t, editRoom(h, token, c1, 2, nodeSet(n1, "note", `"valid"`)))
	if s.Rev != 2 || s.Nodes[n1].Title != "initial" || s.Nodes[n1].Note != "valid" {
		t.Fatalf("rejected batch consumed seq or changed state: %+v", s)
	}
}

func TestRoomCapabilitiesOriginAndCache(t *testing.T) {
	h, _ := roomHandler(t, t.TempDir(), 8<<20, "https://think.example")
	for _, origin := range []string{"null", "https://other.example", "http://think.example", "https://think.example.evil"} {
		expectRoomCode(t, roomRequest(h, "POST", "/api/rooms", "", emptyRoom, "Origin", origin), 403)
	}
	token := makeRoom(t, h, emptyRoom, "Origin", "https://think.example", "Sec-Fetch-Site", "same-origin")
	if other := makeRoom(t, h, seedRoom); token == other {
		t.Fatal("room capabilities reused")
	}
	expectRoomCode(t, roomRequest(h, "POST", "/api/rooms/edits", token, "{}", "Sec-Fetch-Site", "cross-site"), 403)
	expectRoomCode(t, roomRequest(h, "POST", "/api/rooms/edits", token, "{}", "Origin", "https://other.example"), 403)
	expectRoomCode(t, roomRequest(h, "OPTIONS", "/api/rooms/edits", token, ""), 405)
	for _, bearer := range []string{"", missingRoom, "../../etc/passwd", strings.ToUpper(missingRoom)} {
		for _, path := range []string{"/api/rooms/state", "/api/rooms/state?token=" + token} {
			expectRoomCode(t, roomRequest(h, "GET", path, bearer, "", "If-None-Match", `"0"`), 404)
		}
		expectRoomCode(t, roomRequest(h, "POST", "/api/rooms/edits", bearer, "invalid"), 404)
	}
	expectRoomCode(t, roomRequest(h, "GET", "/api/rooms/state", token, "", "Authorization", "Bearer "+token), 404)
	for _, path := range []string{"/.rooms/" + token, "/api/shares/" + token, "/api/rooms/" + token} {
		if w := roomRequest(h, "GET", path, "", ""); w.Code != 404 {
			t.Fatalf("capability exposed outside authenticated endpoints: %d", w.Code)
		}
	}
	if s := readRoomState(t, roomRequest(h, "GET", "/api/rooms/state", token, "")); len(s.Nodes) != 0 || s.Rev != 0 {
		t.Fatalf("read wrong room or cross-origin write accepted: %+v", s)
	}
}

func TestRoomQuotaAndThrottlesAreIndependentOfShares(t *testing.T) {
	data := t.TempDir()
	h, store := roomHandler(t, data, 2048, "")
	token := makeRoom(t, h, seedRoom)
	const large = `"` // use an otherwise valid note to hit persisted capacity, not request validation
	expectRoomCode(t, editRoom(h, token, c1, 1, nodeSet(n1, "note", large+strings.Repeat("x", 2048)+large)), 413)
	var publicIDs []string
	for _, tag := range []string{"a", "b", "c"} {
		body, err := io.ReadAll(snap(tag))
		if err != nil {
			t.Fatal(err)
		}
		w := roomRequest(h, "POST", "/api/shares", "", string(body))
		if len(publicIDs) == 2 {
			if w.Code != 429 {
				t.Fatalf("share throttle: %d", w.Code)
			}
			break
		}
		if w.Code != 201 {
			t.Fatalf("share create: %d %q", w.Code, w.Body)
		}
		publicIDs = append(publicIDs, w.Body.String())
	}
	for i := 1; i <= 5; i++ {
		readRoomState(t, editRoom(h, token, c1, i, nodeSet(n1, "title", fmt.Sprintf(`"typing %d"`, i))))
	}
	if w := roomRequest(h, "GET", "/api/shares/"+publicIDs[0], "", ""); w.Code != 404 {
		t.Fatalf("first share not evicted: %d", w.Code)
	}
	for {
		w := roomRequest(h, "POST", "/api/rooms", "", emptyRoom)
		if w.Code != 201 {
			expectRoomCode(t, w, 413)
			break
		}
	}
	h, store = roomHandler(t, data, 2048, "")
	expectRoomCode(t, roomRequest(h, "POST", "/api/rooms", "", emptyRoom), 413)
	if s := readRoomState(t, roomRequest(h, "GET", "/api/rooms/state", token, "")); s.Rev != 5 || s.Nodes[n1].Title != "typing 5" {
		t.Fatalf("room lost under quota pressure or share eviction: %+v", s)
	}
	if w := roomRequest(h, "GET", "/api/shares/"+publicIDs[1], "", ""); w.Code != 200 {
		t.Fatalf("room quota evicted the remaining share: %d", w.Code)
	}
	store.access.n = 2 // exhaust only the room-access window; room-create quota still answers 413
	readRoomState(t, roomRequest(h, "GET", "/api/rooms/state", token, ""))
	w := roomRequest(h, "GET", "/api/rooms/state", token, "")
	expectRoomCode(t, w, 429)
	if w.Header().Get("Retry-After") == "" {
		t.Fatal("missing Retry-After")
	}
	expectRoomCode(t, roomRequest(h, "POST", "/api/rooms", "", emptyRoom), 413)
}
