// Command think serves the think web app and stores shared canvas snapshots.
//
// Configuration, by environment:
//
//	THINK_ADDR       listen address (default :8080)
//	THINK_DATA       directory for shared snapshots and private room storage (default ./data)
//	THINK_MAX_ROOMS  private room disk quota in bytes, including write staging (default 256 MiB)
//	THINK_ORIGIN     public origin, e.g. https://think.example, if TLS terminates at a proxy
//	THINK_MAX_SHARE  largest accepted snapshot in bytes (default 2 MiB)
//	THINK_MAX_STORE  total bytes of snapshots kept; the oldest go first when full (default 1 GiB)
//	THINK_CLIENT_IP  header a trusted reverse proxy puts the client address in, e.g. X-Forwarded-For;
//	                 rate limits are per client only when this is set or there is no proxy
package main

import (
	"bytes"
	"compress/flate"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"embed"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"log/slog"
	"mime"
	"net"
	"net/http"
	"net/netip"
	"os"
	"os/signal"
	"path"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
)

// Require Vite's entry page and bundled JavaScript even for a direct go build.
//
//go:embed all:dist dist/index.html dist/assets/*.js
var dist embed.FS

func main() {
	addr := env("THINK_ADDR", ":8080")
	if len(os.Args) > 1 && os.Args[1] == "healthcheck" { // for container health checks: no shell, no curl
		os.Exit(healthcheck(addr))
	}
	data := env("THINK_DATA", "data")
	max, quota := size("THINK_MAX_SHARE", 2<<20), size("THINK_MAX_STORE", 1<<30)
	s, err := openStore(data, max, quota)
	if err != nil {
		fatal("cannot open data directory", "dir", data, "err", err)
	}
	rooms, err := openRooms(filepath.Join(data, ".rooms"), size("THINK_MAX_ROOMS", 256<<20), os.Getenv("THINK_ORIGIN"), os.Getenv("THINK_CLIENT_IP"))
	if err != nil {
		fatal("cannot open private room storage", "err", err)
	}
	web, err := fs.Sub(dist, "dist")
	if err != nil {
		fatal("embedded files", "err", err)
	}
	srv := &http.Server{
		Addr:              addr,
		Handler:           newHandler(web, s, newLimiter(30, time.Minute, os.Getenv("THINK_CLIENT_IP")), rooms),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       30 * time.Second,
		WriteTimeout:      30 * time.Second,
		IdleTimeout:       2 * time.Minute,
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	drained := make(chan struct{})
	go func() {
		defer close(drained)
		<-ctx.Done()
		shutdown, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		_ = srv.Shutdown(shutdown)
	}()
	slog.Info("serving", "addr", addr, "data", data)
	if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
		fatal("server", "err", err)
	}
	<-drained // ListenAndServe returns at once on Shutdown: requests in flight finish first (up to 10 s)
}

func healthcheck(addr string) int {
	host, port, err := net.SplitHostPort(addr)
	if err != nil {
		return 1
	}
	if ip := net.ParseIP(host); host == "" || ip != nil && ip.IsUnspecified() {
		host = "127.0.0.1" // listening on every interface: loopback is one of them
	}
	c := http.Client{Timeout: 3 * time.Second}
	res, err := c.Get("http://" + net.JoinHostPort(host, port) + "/healthz")
	if err != nil {
		return 1
	}
	res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return 1
	}
	return 0
}

func env(key, def string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return def
}

func size(key string, def int64) int64 {
	n, err := strconv.ParseInt(env(key, strconv.FormatInt(def, 10)), 10, 64)
	if err != nil || n <= 0 {
		fatal(key + " must be a positive number of bytes")
	}
	return n
}

func fatal(msg string, args ...any) {
	slog.Error(msg, args...)
	os.Exit(1)
}

const csp = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; " +
	"font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'"

func newHandler(web fs.FS, s *store, lim *limiter, rooms *roomStore) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, _ *http.Request) { io.WriteString(w, "ok\n") })
	mux.HandleFunc("POST /api/shares", func(w http.ResponseWriter, r *http.Request) {
		if !lim.allow(r) {
			http.Error(w, "too many shares, try again in a minute", http.StatusTooManyRequests)
			return
		}
		id, err := s.put(http.MaxBytesReader(w, r.Body, s.max))
		var tooBig *http.MaxBytesError
		switch {
		case errors.As(err, &tooBig):
			http.Error(w, "snapshot too large", http.StatusRequestEntityTooLarge)
		case errors.Is(err, errInvalid):
			http.Error(w, "not a snapshot", http.StatusBadRequest)
		case errors.Is(err, errFull):
			http.Error(w, "share storage is full", http.StatusInsufficientStorage)
		case err != nil:
			slog.Error("store share", "err", err)
			http.Error(w, "cannot store snapshot", http.StatusInternalServerError)
		default:
			w.Header().Set("Content-Type", "text/plain; charset=utf-8")
			w.WriteHeader(http.StatusCreated)
			io.WriteString(w, id)
		}
	})
	mux.HandleFunc("GET /api/shares/{id}", func(w http.ResponseWriter, r *http.Request) {
		b, err := s.get(r.PathValue("id"))
		if errors.Is(err, fs.ErrNotExist) {
			http.NotFound(w, r)
			return
		}
		if err != nil {
			slog.Error("read share", "err", err)
			http.Error(w, "cannot read snapshot", http.StatusInternalServerError)
			return
		}
		w.Header().Set("Content-Type", "application/octet-stream")
		w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
		w.Write(b)
	})
	agent := &agentAPI{rooms}
	mux.Handle("GET /", newStatic(web))
	return headers(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if rooms != nil && (r.URL.Path == "/mcp" || strings.HasPrefix(r.URL.Path, "/api/agent/")) {
			agent.ServeHTTP(w, r)
			return
		}
		if rooms != nil && (r.URL.Path == "/api/rooms" || strings.HasPrefix(r.URL.Path, "/api/rooms/")) {
			rooms.ServeHTTP(w, r)
			return
		}
		mux.ServeHTTP(w, r)
	}))
}

func headers(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("Content-Security-Policy", csp)
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("Referrer-Policy", "no-referrer")
		h.Set("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
		h.Set("Cross-Origin-Opener-Policy", "same-origin")
		next.ServeHTTP(w, r)
	})
}

/* ---------- shares: content-addressed files ---------- */

var (
	errInvalid = errors.New("not a snapshot")
	errFull    = errors.New("storage full")
	validID    = regexp.MustCompile(`^[A-Za-z0-9_-]{16}$`)
)

// maxInflated bounds a snapshot's JSON; the client refuses anything larger too.
const maxInflated = 32 << 20

type store struct {
	dir        string
	max, quota int64
	mu         sync.Mutex
	used       int64
}

func openStore(dir string, max, quota int64) (*store, error) {
	if err := os.MkdirAll(dir, 0o750); err != nil {
		return nil, err
	}
	s := &store{dir: dir, max: max, quota: quota}
	entries, err := os.ReadDir(dir)
	for _, e := range entries {
		if strings.HasPrefix(e.Name(), ".tmp-") {
			os.Remove(filepath.Join(dir, e.Name())) // a write cut short by a crash
		} else if info, err := e.Info(); err == nil && validID.MatchString(e.Name()) {
			s.used += info.Size()
		}
	}
	return s, err
}

// put stores a snapshot under the hash of its bytes; storing the same snapshot twice is a no-op.
// A snapshot is raw-deflated JSON: anything else is refused, so the store cannot host arbitrary files.
func (s *store) put(r io.Reader) (string, error) {
	b, err := io.ReadAll(r)
	if err != nil {
		return "", err
	}
	if !snapshot(b) {
		return "", errInvalid
	}
	sum := sha256.Sum256(b)
	id := base64.RawURLEncoding.EncodeToString(sum[:12])
	dst := filepath.Join(s.dir, id)
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, err := os.Stat(dst); err == nil {
		now := time.Now()
		os.Chtimes(dst, now, now) // shared again: last in line for eviction
		return id, nil
	}
	if int64(len(b)) > s.quota {
		return "", errFull
	}
	if s.used+int64(len(b)) > s.quota {
		s.evict(int64(len(b)) + s.quota/10) // room for more than this one, so a full store doesn't rescan on every share
		if s.used+int64(len(b)) > s.quota {
			return "", errFull // eviction could not free enough: the quota holds regardless
		}
	}
	tmp, err := os.CreateTemp(s.dir, ".tmp-*")
	if err != nil {
		return "", err
	}
	defer os.Remove(tmp.Name())
	if _, err := tmp.Write(b); err != nil {
		tmp.Close()
		return "", err
	}
	if err := tmp.Close(); err != nil {
		return "", err
	}
	if err := os.Rename(tmp.Name(), dst); err != nil {
		return "", err
	}
	s.used += int64(len(b))
	return id, nil
}

// evict removes the oldest snapshots until `need` more bytes fit. Their links stop working.
func (s *store) evict(need int64) {
	entries, _ := os.ReadDir(s.dir)
	type file struct {
		name string
		size int64
		mod  time.Time
	}
	files := make([]file, 0, len(entries))
	for _, e := range entries {
		if info, err := e.Info(); err == nil && validID.MatchString(e.Name()) {
			files = append(files, file{e.Name(), info.Size(), info.ModTime()})
		}
	}
	slices.SortFunc(files, func(a, b file) int { return a.mod.Compare(b.mod) })
	for _, f := range files {
		if s.used+need <= s.quota {
			return
		}
		if os.Remove(filepath.Join(s.dir, f.name)) == nil {
			s.used -= f.size
		}
	}
}

// snapshot reports whether b is exactly one raw-deflate stream of canvas JSON, nothing after it.
func snapshot(b []byte) bool {
	r := bytes.NewReader(b) // an io.ByteReader: flate reads no further than its stream
	j, err := io.ReadAll(io.LimitReader(flate.NewReader(r), maxInflated+1))
	return err == nil && r.Len() == 0 && len(j) <= maxInflated && bytes.HasPrefix(j, []byte(`{"v":1,`)) && json.Valid(j)
}

func (s *store) get(id string) ([]byte, error) {
	if !validID.MatchString(id) {
		return nil, fs.ErrNotExist
	}
	return os.ReadFile(filepath.Join(s.dir, id))
}

/* ---------- rate limit: fixed window per client ---------- */

type limiter struct {
	mu      sync.Mutex
	n       int
	maxKeys int // zero preserves the share limiter's existing behavior
	window  time.Duration
	header  string // set when a trusted proxy reports the client address
	start   time.Time
	counts  map[string]int
}

func newLimiter(n int, window time.Duration, header string) *limiter {
	return &limiter{n: n, window: window, header: header, counts: map[string]int{}}
}

func (l *limiter) allow(r *http.Request) bool {
	key := l.client(r)
	l.mu.Lock()
	defer l.mu.Unlock()
	if now := time.Now(); now.Sub(l.start) > l.window {
		l.start = now
		clear(l.counts)
	}
	if l.maxKeys != 0 {
		if len(key) > 64 {
			key = ""
		}
		if _, ok := l.counts[key]; !ok && len(l.counts) >= l.maxKeys {
			return false
		}
	}
	if l.counts[key] >= l.n {
		return false
	}
	l.counts[key]++
	return true
}

// client is the requester's address: the last hop the trusted proxy appended, else the connection's.
// IPv6 clients are keyed by their /64, which one host can freely rotate within.
func (l *limiter) client(r *http.Request) string {
	addr := r.RemoteAddr
	if host, _, err := net.SplitHostPort(addr); err == nil {
		addr = host
	}
	// every line of the header: a proxy may add its own line instead of appending to the client's
	if v := strings.Join(r.Header.Values(l.header), ","); l.header != "" && v != "" {
		addr = strings.TrimSpace(v[strings.LastIndexByte(v, ',')+1:])
	}
	if ip, err := netip.ParseAddr(addr); err == nil && ip.Is6() && !ip.Is4In6() {
		p, _ := ip.Prefix(64)
		return p.String()
	}
	return addr
}

/* ---------- static files: embedded, gzipped once at startup ---------- */

type asset struct {
	body, gz []byte
	ctype    string
	etag     string
}

type static struct{ files map[string]*asset }

func newStatic(web fs.FS) *static {
	s := &static{files: map[string]*asset{}}
	fs.WalkDir(web, ".", func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() || strings.HasPrefix(d.Name(), ".") {
			return err
		}
		b, err := fs.ReadFile(web, p)
		if err != nil {
			return err
		}
		sum := sha256.Sum256(b)
		a := &asset{
			body:  b,
			ctype: mime.TypeByExtension(path.Ext(p)),
			etag:  `"` + base64.RawURLEncoding.EncodeToString(sum[:9]) + `"`,
		}
		if a.ctype == "" {
			a.ctype = "application/octet-stream"
		}
		if compressible(a.ctype) && len(b) > 512 {
			var buf bytes.Buffer
			zw, _ := gzip.NewWriterLevel(&buf, gzip.BestCompression)
			zw.Write(b)
			zw.Close()
			if buf.Len() < len(b) {
				a.gz = buf.Bytes()
			}
		}
		s.files["/"+p] = a
		return nil
	})
	return s
}

func compressible(ctype string) bool {
	return strings.HasPrefix(ctype, "text/") || strings.Contains(ctype, "javascript") ||
		strings.Contains(ctype, "json") || strings.Contains(ctype, "svg")
}

// Choose between the two available codings. Explicit weights override the wildcard;
// identity is an acceptable fallback unless the client explicitly excludes it.
func encoding(fields []string, compressed bool) (gzip, acceptable bool) {
	gz, identity, wildcard := -1.0, -1.0, -1.0
	for _, field := range fields {
		for item := range strings.SplitSeq(field, ",") {
			coding, params, err := mime.ParseMediaType(strings.TrimSpace(item))
			if err != nil {
				continue
			}
			q := 1.0
			if raw, ok := params["q"]; ok {
				q, err = strconv.ParseFloat(raw, 64)
				if err != nil || !(q >= 0 && q <= 1) {
					continue
				}
			}
			switch coding {
			case "gzip":
				gz = q
			case "identity":
				identity = q
			case "*":
				wildcard = q
			}
		}
	}
	if gz < 0 {
		gz = wildcard
	}
	if compressed && gz > 0 && gz >= identity {
		return true, true
	}
	return false, identity > 0 || (identity < 0 && wildcard != 0)
}

func (s *static) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	p := r.URL.Path
	a, ok := s.files[p]
	if p == "/" {
		p = "/index.html"
		a, ok = s.files[p]
	}
	if !ok {
		http.NotFound(w, r)
		return
	}
	h := w.Header()
	h.Set("Content-Type", a.ctype)
	h.Set("Vary", "Accept-Encoding")
	etag, body := a.etag, a.body
	gz, ok := encoding(r.Header.Values("Accept-Encoding"), a.gz != nil)
	if !ok {
		w.WriteHeader(http.StatusNotAcceptable)
		return
	}
	if gz { // another representation: another tag
		etag, body = strings.TrimSuffix(etag, `"`)+`-gz"`, a.gz
	}
	h.Set("ETag", etag)
	if strings.HasPrefix(p, "/assets/") {
		h.Set("Cache-Control", "public, max-age=31536000, immutable") // names carry a content hash
	} else {
		h.Set("Cache-Control", "no-cache")
	}
	if matches(r.Header.Get("If-None-Match"), etag) {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	if gz {
		h.Set("Content-Encoding", "gzip")
	}
	h.Set("Content-Length", strconv.Itoa(len(body)))
	if r.Method != http.MethodHead {
		w.Write(body)
	}
}

// matches tells whether an If-None-Match list names etag, by weak comparison (RFC 9110, 13.1.2).
func matches(list, etag string) bool {
	for _, t := range strings.Split(list, ",") {
		if t = strings.TrimPrefix(strings.TrimSpace(t), "W/"); t == "*" || t == etag {
			return true
		}
	}
	return false
}
