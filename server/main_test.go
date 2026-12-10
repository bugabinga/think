package main

import (
	"bytes"
	"compress/gzip"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"
	"time"
)

func server(t *testing.T, max int64, limit int) *httptest.Server {
	t.Helper()
	web := fstest.MapFS{
		"index.html":     {Data: []byte("<!doctype html><title>think</title>" + strings.Repeat(" ", 600))},
		"assets/app.js":  {Data: []byte("console.log(1)" + strings.Repeat(";", 1000))},
		"assets/a.woff2": {Data: []byte("font")},
	}
	ts := httptest.NewServer(newHandler(web, &store{dir: t.TempDir(), max: max}, newLimiter(limit, time.Minute)))
	t.Cleanup(ts.Close)
	return ts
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
	res, id := do(t, "POST", ts.URL+"/api/shares", strings.NewReader("snapshot"))
	if res.StatusCode != http.StatusCreated || len(id) != 16 {
		t.Fatalf("create: %d %q", res.StatusCode, id)
	}
	_, again := do(t, "POST", ts.URL+"/api/shares", strings.NewReader("snapshot"))
	if string(again) != string(id) {
		t.Fatalf("same snapshot, different id: %q %q", id, again)
	}
	res, b := do(t, "GET", ts.URL+"/api/shares/"+string(id), nil)
	if res.StatusCode != 200 || string(b) != "snapshot" {
		t.Fatalf("get: %d %q", res.StatusCode, b)
	}
	if !strings.Contains(res.Header.Get("Cache-Control"), "immutable") {
		t.Fatal("shares are immutable and should be cached")
	}
}

func TestShareRejects(t *testing.T) {
	ts := server(t, 8, 100)
	for _, c := range []struct {
		body string
		code int
	}{{"", 400}, {"123456789", 413}} {
		if res, _ := do(t, "POST", ts.URL+"/api/shares", strings.NewReader(c.body)); res.StatusCode != c.code {
			t.Errorf("body %q: got %d, want %d", c.body, res.StatusCode, c.code)
		}
	}
	for _, id := range []string{"nope", "..%2F..%2Fetc%2Fpasswd", "AAAAAAAAAAAAAAAA"} {
		if res, _ := do(t, "GET", ts.URL+"/api/shares/"+id, nil); res.StatusCode != 404 {
			t.Errorf("id %q: got %d, want 404", id, res.StatusCode)
		}
	}
}

func TestShareRateLimit(t *testing.T) {
	ts := server(t, 1024, 2)
	codes := []int{}
	for i := range 3 {
		res, _ := do(t, "POST", ts.URL+"/api/shares", strings.NewReader(strings.Repeat("x", i+1)))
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
	res, _ = do(t, "GET", ts.URL+"/assets/app.js", nil, "If-None-Match", res.Header.Get("ETag"))
	if res.StatusCode != http.StatusNotModified {
		t.Fatalf("etag: %d", res.StatusCode)
	}
	if res, _ := do(t, "GET", ts.URL+"/assets/missing.js", nil); res.StatusCode != 404 {
		t.Fatalf("missing asset: %d", res.StatusCode)
	}
	if res, b := do(t, "GET", ts.URL+"/some/route", nil); res.StatusCode != 200 || !bytes.Contains(b, []byte("think")) {
		t.Fatalf("app route: %d", res.StatusCode)
	}
	if res, _ := do(t, "GET", ts.URL+"/healthz", nil); res.StatusCode != 200 {
		t.Fatal("healthz")
	}
}
