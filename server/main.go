// Command think serves the think web app and stores shared canvas snapshots.
//
// Configuration, by environment:
//
//	THINK_ADDR       listen address (default :8080)
//	THINK_DATA       directory for shared snapshots (default ./data)
//	THINK_MAX_SHARE  largest accepted snapshot in bytes (default 2 MiB)
package main

import (
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"embed"
	"encoding/base64"
	"errors"
	"io"
	"io/fs"
	"log/slog"
	"mime"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
)

//go:embed all:dist
var dist embed.FS

func main() {
	addr := env("THINK_ADDR", ":8080")
	if len(os.Args) > 1 && os.Args[1] == "healthcheck" { // for container health checks: no shell, no curl
		os.Exit(healthcheck(addr))
	}
	data := env("THINK_DATA", "data")
	max, err := strconv.ParseInt(env("THINK_MAX_SHARE", "2097152"), 10, 64)
	if err != nil || max <= 0 {
		fatal("THINK_MAX_SHARE must be a positive number of bytes")
	}
	if err := os.MkdirAll(data, 0o750); err != nil {
		fatal("cannot create data directory", "dir", data, "err", err)
	}
	web, err := fs.Sub(dist, "dist")
	if err != nil {
		fatal("embedded files", "err", err)
	}
	srv := &http.Server{
		Addr:              addr,
		Handler:           newHandler(web, &store{dir: data, max: max}, newLimiter(30, time.Minute)),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       30 * time.Second,
		WriteTimeout:      30 * time.Second,
		IdleTimeout:       2 * time.Minute,
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	go func() {
		<-ctx.Done()
		shutdown, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		_ = srv.Shutdown(shutdown)
	}()
	slog.Info("serving", "addr", addr, "data", data)
	if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
		fatal("server", "err", err)
	}
}

func healthcheck(addr string) int {
	_, port, _ := net.SplitHostPort(addr)
	c := http.Client{Timeout: 3 * time.Second}
	res, err := c.Get("http://127.0.0.1:" + port + "/healthz")
	if err != nil || res.StatusCode != http.StatusOK {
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

func fatal(msg string, args ...any) {
	slog.Error(msg, args...)
	os.Exit(1)
}

const csp = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: https:; " +
	"font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'"

func newHandler(web fs.FS, s *store, lim *limiter) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, _ *http.Request) { io.WriteString(w, "ok\n") })
	mux.HandleFunc("POST /api/shares", func(w http.ResponseWriter, r *http.Request) {
		if !lim.allow(clientIP(r)) {
			http.Error(w, "too many shares, try again in a minute", http.StatusTooManyRequests)
			return
		}
		id, err := s.put(http.MaxBytesReader(w, r.Body, s.max))
		var tooBig *http.MaxBytesError
		switch {
		case errors.As(err, &tooBig):
			http.Error(w, "snapshot too large", http.StatusRequestEntityTooLarge)
		case errors.Is(err, errEmpty):
			http.Error(w, "empty snapshot", http.StatusBadRequest)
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
		if err != nil {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/octet-stream")
		w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
		w.Write(b)
	})
	mux.Handle("GET /", newStatic(web))
	return headers(mux)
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

// clientIP is the connection's address. Behind a reverse proxy all clients share one limit.
func clientIP(r *http.Request) string {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return r.RemoteAddr
	}
	return host
}

/* ---------- shares: content-addressed files ---------- */

var (
	errEmpty = errors.New("empty")
	validID  = regexp.MustCompile(`^[A-Za-z0-9_-]{16}$`)
)

type store struct {
	dir string
	max int64
}

// put stores a snapshot under the hash of its bytes; storing the same snapshot twice is a no-op.
func (s *store) put(r io.Reader) (string, error) {
	b, err := io.ReadAll(r)
	if err != nil {
		return "", err
	}
	if len(b) == 0 {
		return "", errEmpty
	}
	sum := sha256.Sum256(b)
	id := base64.RawURLEncoding.EncodeToString(sum[:12])
	dst := filepath.Join(s.dir, id)
	if _, err := os.Stat(dst); err == nil {
		return id, nil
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
	return id, os.Rename(tmp.Name(), dst)
}

func (s *store) get(id string) ([]byte, error) {
	if !validID.MatchString(id) {
		return nil, fs.ErrNotExist
	}
	return os.ReadFile(filepath.Join(s.dir, id))
}

/* ---------- rate limit: fixed window per client ---------- */

type limiter struct {
	mu     sync.Mutex
	n      int
	window time.Duration
	start  time.Time
	counts map[string]int
}

func newLimiter(n int, window time.Duration) *limiter {
	return &limiter{n: n, window: window, counts: map[string]int{}}
}

func (l *limiter) allow(key string) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	if now := time.Now(); now.Sub(l.start) > l.window {
		l.start = now
		clear(l.counts)
	}
	l.counts[key]++
	return l.counts[key] <= l.n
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

func (s *static) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	p := r.URL.Path
	a, ok := s.files[p]
	if p == "/" || !ok && !strings.HasPrefix(p, "/assets/") && path.Ext(p) == "" {
		p, a, ok = "/index.html", s.files["/index.html"], s.files["/index.html"] != nil
	}
	if !ok {
		http.NotFound(w, r)
		return
	}
	h := w.Header()
	h.Set("Content-Type", a.ctype)
	h.Set("Vary", "Accept-Encoding")
	h.Set("ETag", a.etag)
	if strings.HasPrefix(p, "/assets/") {
		h.Set("Cache-Control", "public, max-age=31536000, immutable") // names carry a content hash
	} else {
		h.Set("Cache-Control", "no-cache")
	}
	if r.Header.Get("If-None-Match") == a.etag {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	body := a.body
	if a.gz != nil && strings.Contains(r.Header.Get("Accept-Encoding"), "gzip") {
		h.Set("Content-Encoding", "gzip")
		body = a.gz
	}
	h.Set("Content-Length", strconv.Itoa(len(body)))
	if r.Method != http.MethodHead {
		w.Write(body)
	}
}
