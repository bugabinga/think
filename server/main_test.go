package main

import (
	"bytes"
	"compress/flate"
	"compress/gzip"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"testing/fstest"
	"time"
)

func server(t *testing.T, max int64, limit int) *httptest.Server {
	return serverWith(t, max, 1<<20, limit, "")
}

func serverWith(t *testing.T, max, quota int64, limit int, header string) *httptest.Server {
	t.Helper()
	web := fstest.MapFS{
		"index.html":     {Data: []byte("<!doctype html><title>think</title>" + strings.Repeat(" ", 600))},
		"assets/app.js":  {Data: []byte("console.log(1)" + strings.Repeat(";", 1000))},
		"assets/a.woff2": {Data: []byte("font")},
	}
	s, err := openStore(t.TempDir(), max, quota)
	if err != nil {
		t.Fatal(err)
	}
	ts := httptest.NewServer(newHandler(web, s, newLimiter(limit, time.Minute, header), nil))
	t.Cleanup(ts.Close)
	return ts
}

// snap is a valid snapshot: raw-deflated canvas JSON, made distinct by tag.
func snap(tag string) io.Reader {
	var b bytes.Buffer
	w, _ := flate.NewWriter(&b, flate.BestCompression)
	io.WriteString(w, `{"v":1,"nodes":[],"links":[],"tag":"`+tag+`"}`)
	w.Close()
	return &b
}

func do(t *testing.T, method, url string, body io.Reader, hdr ...string) (*http.Response, []byte) {
	t.Helper()
	req, _ := http.NewRequest(method, url, body)
	for i := 0; i+1 < len(hdr); i += 2 {
		req.Header.Set(hdr[i], hdr[i+1])
	}
	tr := &http.Transport{DisableCompression: true}
	res, err := (&http.Client{Transport: tr}).Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	b, _ := io.ReadAll(res.Body)
	return res, b
}

func TestShareRoundTrip(t *testing.T) {
	ts := server(t, 1024, 100)
	res, id := do(t, "POST", ts.URL+"/api/shares", snap("a"))
	if res.StatusCode != http.StatusCreated || len(id) != 16 {
		t.Fatalf("create: %d %q", res.StatusCode, id)
	}
	_, again := do(t, "POST", ts.URL+"/api/shares", snap("a"))
	if string(again) != string(id) {
		t.Fatalf("same snapshot, different id: %q %q", id, again)
	}
	res, b := do(t, "GET", ts.URL+"/api/shares/"+string(id), nil)
	if want, _ := io.ReadAll(snap("a")); res.StatusCode != 200 || !bytes.Equal(b, want) {
		t.Fatalf("get: %d %q", res.StatusCode, b)
	}
	if !strings.Contains(res.Header.Get("Cache-Control"), "immutable") {
		t.Fatal("shares are immutable and should be cached")
	}
}

func TestShareRejects(t *testing.T) {
	ts := server(t, 64, 100)
	notJSON, _ := io.ReadAll(snap(`"]`))
	for _, c := range []struct {
		body io.Reader
		code int
	}{
		{strings.NewReader(""), 400},
		{strings.NewReader("plain text, not deflate"), 400},
		{bytes.NewReader(notJSON), 400},
		{io.MultiReader(snap("ok"), strings.NewReader("<script>trailing payload")), 400},
		{snap(strings.Repeat("x", 4096) + "\u0000" + strings.Repeat("yz", 2000)), 413},
	} {
		if res, msg := do(t, "POST", ts.URL+"/api/shares", c.body); res.StatusCode != c.code {
			t.Errorf("got %d %q, want %d", res.StatusCode, msg, c.code)
		}
	}
	for _, id := range []string{"nope", "..%2F..%2Fetc%2Fpasswd", "AAAAAAAAAAAAAAAA"} {
		if res, _ := do(t, "GET", ts.URL+"/api/shares/"+id, nil); res.StatusCode != 404 {
			t.Errorf("id %q: got %d, want 404", id, res.StatusCode)
		}
	}
}

func TestShareReadFailureIsNotMissing(t *testing.T) {
	s, err := openStore(t.TempDir(), 1024, 1<<20)
	if err != nil {
		t.Fatal(err)
	}
	const id = "AAAAAAAAAAAAAAAA"
	// Reading a directory fails even when the tests run as root.
	if err := os.Mkdir(filepath.Join(s.dir, id), 0700); err != nil {
		t.Fatal(err)
	}
	w := httptest.NewRecorder()
	newHandler(fstest.MapFS{}, s, newLimiter(1, time.Minute, ""), nil).ServeHTTP(w, httptest.NewRequest("GET", "/api/shares/"+id, nil))
	if w.Code != http.StatusInternalServerError {
		t.Fatalf("unreadable snapshot: got %d, want 500", w.Code)
	}
}

func TestShareRateLimit(t *testing.T) {
	ts := server(t, 1024, 2)
	codes := []int{}
	for i := range 3 {
		res, _ := do(t, "POST", ts.URL+"/api/shares", snap(strconv.Itoa(i)))
		codes = append(codes, res.StatusCode)
	}
	if codes[0] != 201 || codes[1] != 201 || codes[2] != 429 {
		t.Fatalf("codes %v", codes)
	}
}

func TestStatic(t *testing.T) {
	ts := server(t, 1024, 100)
	res, b := do(t, "GET", ts.URL+"/", nil)
	if res.StatusCode != 200 || !bytes.Contains(b, []byte("<title>think")) {
		t.Fatalf("index: %d", res.StatusCode)
	}
	if res.Header.Get("Cache-Control") != "no-cache" || !strings.Contains(res.Header.Get("Content-Security-Policy"), "script-src 'self'") {
		t.Fatalf("index headers: %v", res.Header)
	}
	res, b = do(t, "GET", ts.URL+"/assets/app.js", nil, "Accept-Encoding", "gzip")
	if res.Header.Get("Content-Encoding") != "gzip" || !strings.Contains(res.Header.Get("Cache-Control"), "immutable") {
		t.Fatalf("asset headers: %v", res.Header)
	}
	zr, err := gzip.NewReader(bytes.NewReader(b))
	if err != nil {
		t.Fatal(err)
	}
	plain, _ := io.ReadAll(zr)
	if !bytes.HasPrefix(plain, []byte("console.log(1)")) {
		t.Fatal("gzip body")
	}
	tag := res.Header.Get("ETag")
	for hdr, want := range map[string]int{tag: 304, `"x", W/` + tag: 304, `"x"`: 200} {
		if res, _ = do(t, "GET", ts.URL+"/assets/app.js", nil, "If-None-Match", hdr, "Accept-Encoding", "gzip"); res.StatusCode != want {
			t.Fatalf("etag %s: %d", hdr, res.StatusCode)
		}
	}
	if res, _ = do(t, "GET", ts.URL+"/assets/app.js", nil, "If-None-Match", tag); res.StatusCode != 200 {
		t.Fatalf("the gzip tag names no plain body: %d", res.StatusCode)
	}
	for _, c := range []struct {
		accept string
		status int
		coding string
	}{
		{"gzip;q=0", 200, ""},
		{"gzip;q=0.1, identity;q=1", 200, ""},
		{"identity;q=0, *;q=1", 200, "gzip"},
		{"*;q=0", 406, ""},
	} {
		res, _ := do(t, "GET", ts.URL+"/assets/app.js", nil, "Accept-Encoding", c.accept)
		if res.StatusCode != c.status || res.Header.Get("Content-Encoding") != c.coding {
			t.Errorf("Accept-Encoding %q: got %d %q, want %d %q", c.accept, res.StatusCode, res.Header.Get("Content-Encoding"), c.status, c.coding)
		}
	}
	if res, _ := do(t, "GET", ts.URL+"/assets/missing.js", nil); res.StatusCode != 404 {
		t.Fatalf("missing asset: %d", res.StatusCode)
	}
	if res, _ := do(t, "GET", ts.URL+"/some/route", nil); res.StatusCode != 404 {
		t.Fatalf("unknown path: %d", res.StatusCode)
	}
	if res, _ := do(t, "GET", ts.URL+"/healthz", nil); res.StatusCode != 200 {
		t.Fatal("healthz")
	}
}

func TestShareEvictsOldest(t *testing.T) {
	one, _ := io.ReadAll(snap("0"))
	ts := serverWith(t, 1024, int64(len(one))*21/2, 100, "") // room for 10 and a half
	share := func(i int) string {
		res, id := do(t, "POST", ts.URL+"/api/shares", snap(strconv.Itoa(i)))
		if res.StatusCode != 201 {
			t.Fatalf("share %d: %d", i, res.StatusCode)
		}
		time.Sleep(10 * time.Millisecond) // distinct modification times
		return string(id)
	}
	ids := []string{}
	for i := range 10 {
		ids = append(ids, share(i))
	}
	share(0)                     // shared again: now the newest
	ids = append(ids, share(10)) // full: the two oldest go, leaving room for more than one
	for i, id := range ids {
		want := 200
		if i == 1 || i == 2 {
			want = 404
		}
		if res, _ := do(t, "GET", ts.URL+"/api/shares/"+id, nil); res.StatusCode != want {
			t.Errorf("share %d: got %d, want %d", i, res.StatusCode, want)
		}
	}
}

func TestClientIP(t *testing.T) {
	l := newLimiter(1, time.Minute, "X-Forwarded-For")
	req := func(remote, fwd string) *http.Request {
		r := httptest.NewRequest("POST", "/", nil)
		r.RemoteAddr = remote
		if fwd != "" {
			r.Header.Set("X-Forwarded-For", fwd)
		}
		return r
	}
	for _, c := range []struct{ remote, fwd, want string }{
		{"10.0.0.1:5", "", "10.0.0.1"},
		{"10.0.0.1:5", "6.6.6.6, 1.2.3.4", "1.2.3.4"},
		{"[2001:db8::1]:5", "", "2001:db8::/64"},
		{"10.0.0.1:5", "2001:db8:0:0:ffff::9", "2001:db8::/64"},
	} {
		if got := l.client(req(c.remote, c.fwd)); got != c.want {
			t.Errorf("%s %q: got %s, want %s", c.remote, c.fwd, got, c.want)
		}
	}
	two := req("10.0.0.1:5", "6.6.6.6")
	two.Header.Add("X-Forwarded-For", "1.2.3.4") // the proxy's own line comes last
	if got := l.client(two); got != "1.2.3.4" {
		t.Errorf("two header lines: got %s", got)
	}
	if (&limiter{}).client(req("10.0.0.1:5", "1.2.3.4")) != "10.0.0.1" {
		t.Error("forwarded header trusted without configuration")
	}
}

func TestHealthcheck(t *testing.T) {
	ts := server(t, 1<<20, 10)
	_, port, _ := net.SplitHostPort(ts.Listener.Addr().String())
	for addr, want := range map[string]int{
		"127.0.0.1:" + port: 0, // the configured host
		":" + port:          0, // every interface: loopback
		"0.0.0.0:" + port:   0,
		"127.0.0.1:1":       1, // nothing there
		"nonsense":          1,
	} {
		if got := healthcheck(addr); got != want {
			t.Errorf("healthcheck(%q) = %d, want %d", addr, got, want)
		}
	}
}
