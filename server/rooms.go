package main

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	json "encoding/json/v2"
	"errors"
	"io"
	"mime"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	roomMaxFile  = 4 << 20 // state plus retry metadata
	roomMaxBatch = 1 << 20
	roomMaxCount = 4096
)

var roomFilename = regexp.MustCompile(`^[0-9a-f]{64}$`)

type roomStore struct {
	dir, origin       string
	creation, access  *limiter
	inFlight          chan struct{}
	maxFile, capacity int64      // capacity excludes one staging file
	mu                sync.Mutex // one process owns this directory; serialize commits
	used              int64
	count             int
}

func openRooms(dir string, quota int64, origin, ipHeader string) (*roomStore, error) {
	if origin != "" {
		u, err := url.Parse(origin)
		if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Hostname() == "" || origin != u.Scheme+"://"+u.Host {
			return nil, errors.New("THINK_ORIGIN must be a canonical HTTP(S) origin")
		}
	}
	if err := os.Mkdir(dir, 0o700); err != nil && !errors.Is(err, os.ErrExist) {
		return nil, err
	} else if err == nil {
		if err := syncRoomDirectory(filepath.Dir(dir)); err != nil {
			return nil, err
		}
	}
	info, err := os.Lstat(dir)
	if err != nil {
		return nil, err
	}
	if !info.IsDir() || info.Mode().Perm()&0o077 != 0 {
		return nil, errors.New("private room directory must be a directory with owner-only permissions")
	}
	f, err := os.Open(dir)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	maxFile := min(quota/2, roomMaxFile)
	s := &roomStore{dir: dir, origin: origin, maxFile: maxFile, capacity: quota - maxFile,
		creation: newLimiter(15, time.Minute, ipHeader), access: newLimiter(2400, time.Minute, ipHeader), inFlight: make(chan struct{}, 8)}
	s.creation.maxKeys, s.access.maxKeys = 4096, 4096
	for {
		entries, err := f.ReadDir(128)
		if err == io.EOF {
			return s, nil
		}
		if err != nil {
			return nil, err
		}
		for _, entry := range entries {
			if strings.HasPrefix(entry.Name(), ".tmp-") && entry.Type().IsRegular() {
				if err := os.Remove(filepath.Join(dir, entry.Name())); err != nil {
					return nil, err
				}
				continue
			}
			if !roomFilename.MatchString(entry.Name()) || !entry.Type().IsRegular() {
				return nil, errors.New("unexpected entry in private room storage")
			}
			info, err := entry.Info()
			if err != nil {
				return nil, err
			}
			if info.Mode().Perm()&0o077 != 0 || info.Size() > s.maxFile || info.Size() > s.capacity-s.used || s.count >= roomMaxCount {
				return nil, errors.New("private room storage permissions or capacity violated")
			}
			s.used += info.Size()
			s.count++
		}
	}
}

// The bearer is not stored, not used as a path component, and not logged.
func (s *roomStore) roomPath(token string) string {
	h := sha256.Sum256([]byte(token))
	return filepath.Join(s.dir, hex.EncodeToString(h[:]))
}

func (s *roomStore) load(file string) (*roomRecord, int64, error) {
	f, err := os.Open(file)
	if err != nil {
		return nil, 0, err
	}
	defer f.Close()
	b, err := io.ReadAll(io.LimitReader(f, s.maxFile+1))
	if err != nil {
		return nil, 0, err
	}
	var r roomRecord
	if int64(len(b)) > s.maxFile || json.Unmarshal(b, &r, json.RejectUnknownMembers(true)) != nil ||
		r.State.Nodes == nil || r.State.Links == nil || r.Clients == nil || r.RetiredNodes == nil || r.RetiredLinks == nil {
		return nil, 0, errors.New("invalid room record")
	}
	return &r, int64(len(b)), nil
}

// persist commits graph, retirement records and sequence high water in one replacement.
// Acknowledgement waits for both the file and its directory entry to be synced.
func (s *roomStore) persist(file string, r *roomRecord, previous int64) error {
	b, err := json.Marshal(r)
	if err != nil {
		return err
	}
	n := int64(len(b))
	if n > s.maxFile || n > s.capacity-(s.used-previous) || (previous == 0 && s.count >= roomMaxCount) {
		return errFull
	}
	tmp, err := os.CreateTemp(s.dir, ".tmp-*")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	_, err = tmp.Write(b)
	if err == nil {
		err = tmp.Sync()
	}
	if err = errors.Join(err, tmp.Close()); err != nil {
		return err
	}
	if err := os.Rename(tmp.Name(), file); err != nil {
		return err
	}
	s.used += n - previous
	if previous == 0 {
		s.count++
	}
	return syncRoomDirectory(s.dir)
}

func syncRoomDirectory(dir string) error {
	d, err := os.Open(dir)
	if err != nil {
		return err
	}
	defer d.Close()
	return d.Sync()
}

func (s *roomStore) create(r *roomRecord) (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for {
		var secret [16]byte
		if _, err := rand.Read(secret[:]); err != nil {
			return "", err
		}
		token := hex.EncodeToString(secret[:])
		file := s.roomPath(token)
		if _, err := os.Lstat(file); err == nil {
			continue // do not replace even in the event of a collision
		} else if !errors.Is(err, os.ErrNotExist) {
			return "", err
		}
		return token, s.persist(file, r, 0)
	}
}

var (
	errRoomGap  = errors.New("room sequence gap")
	errRoomEdit = errors.New("invalid room edit")
)

func (s *roomStore) state(file string, edit *roomEdit) (roomState, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	r, previous, err := s.load(file)
	if err != nil {
		return roomState{}, err
	}
	if edit == nil {
		return r.State, nil
	}
	last := r.Clients[edit.client]
	if edit.seq <= last {
		return r.State, syncRoomDirectory(s.dir) // covers a retry after rename succeeded but directory sync failed
	}
	if edit.seq != last+1 {
		return roomState{}, errRoomGap
	}
	if r.State.Rev == roomMaxNumber || (last == 0 && len(r.Clients) >= roomMaxClients) {
		return roomState{}, errFull
	}
	if !r.apply(edit.ops) {
		return roomState{}, errRoomEdit
	}
	r.State.Rev++
	r.Clients[edit.client] = edit.seq
	return r.State, s.persist(file, r, previous)
}

func (s *roomStore) sameOrigin(r *http.Request) bool {
	if site := r.Header.Values("Sec-Fetch-Site"); len(site) != 0 && !(len(site) == 1 && (site[0] == "same-origin" || site[0] == "none")) {
		return false
	}
	origins := r.Header.Values("Origin")
	if len(origins) == 0 {
		return true // non-browser clients can use the API; no cookies or ambient auth
	}
	expected := s.origin
	if expected == "" {
		scheme := "http://"
		if r.TLS != nil {
			scheme = "https://"
		}
		expected = scheme + r.Host
	}
	return len(origins) == 1 && origins[0] != "null" && strings.EqualFold(origins[0], expected)
}

func roomBody(w http.ResponseWriter, r *http.Request, max int64) ([]byte, bool) {
	ct, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err != nil || ct != "application/json" || r.ContentLength > max {
		return nil, false
	}
	b, err := io.ReadAll(http.MaxBytesReader(w, r.Body, max))
	return b, err == nil
}

func (s *roomStore) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	h := w.Header()
	h.Set("Cache-Control", "private, no-store")
	h.Set("Vary", "Authorization")
	h.Set("Cross-Origin-Resource-Policy", "same-origin")
	var method string
	switch r.URL.Path {
	case "/api/rooms", "/api/rooms/edits":
		method = http.MethodPost
	case "/api/rooms/state":
		method = http.MethodGet
	default:
		http.NotFound(w, r)
		return
	}
	if r.Method != method {
		h.Set("Allow", method)
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	if method == http.MethodPost && !s.sameOrigin(r) {
		http.Error(w, "cross-origin mutation refused", http.StatusForbidden)
		return
	}
	create := r.URL.Path == "/api/rooms"
	lim := s.access
	if create {
		lim = s.creation
	}
	if !lim.allow(r) {
		h.Set("Retry-After", "60")
		http.Error(w, "too many room requests", http.StatusTooManyRequests)
		return
	}
	var file string
	if !create {
		values := r.Header.Values("Authorization")
		if len(values) != 1 {
			http.NotFound(w, r)
			return
		}
		scheme, token, _ := strings.Cut(values[0], " ")
		if !strings.EqualFold(scheme, "Bearer") || !roomID.MatchString(token) {
			http.NotFound(w, r)
			return
		}
		file = s.roomPath(token)
	}
	select {
	case s.inFlight <- struct{}{}:
		defer func() { <-s.inFlight }()
	default:
		h.Set("Retry-After", "1")
		http.Error(w, "room server busy", http.StatusTooManyRequests)
		return
	}
	if create {
		b, ok := roomBody(w, r, roomMaxFile)
		record, valid := parseRoomCreate(b)
		if !ok || !valid {
			roomError(w, r, errRoomEdit)
			return
		}
		token, err := s.create(record)
		if err != nil {
			roomError(w, r, err)
			return
		}
		writeRoomJSON(w, http.StatusCreated, struct {
			Token string `json:"token"`
		}{token})
		return
	}
	var edit *roomEdit
	if method == http.MethodPost {
		// Check capability existence before reading or validating the edit.
		if _, err := os.Stat(file); err != nil {
			roomError(w, r, err)
			return
		}
		b, ok := roomBody(w, r, roomMaxBatch)
		e, valid := parseRoomEdit(b)
		if !ok || !valid {
			roomError(w, r, errRoomEdit)
			return
		}
		edit = &e
	}
	state, err := s.state(file, edit)
	if err != nil {
		roomError(w, r, err)
		return
	}
	etag := `"` + strconv.FormatUint(state.Rev, 10) + `"`
	h.Set("ETag", etag)
	if method == http.MethodGet && matches(strings.Join(r.Header.Values("If-None-Match"), ","), etag) {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	writeRoomJSON(w, http.StatusOK, state)
}

func writeRoomJSON(w http.ResponseWriter, status int, v any) {
	b, err := json.Marshal(v, json.Deterministic(true))
	if err != nil {
		http.Error(w, "cannot encode room response", http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	w.Write(b)
}

func roomError(w http.ResponseWriter, r *http.Request, err error) {
	switch {
	case errors.Is(err, os.ErrNotExist):
		http.NotFound(w, r)
	case errors.Is(err, errRoomGap):
		http.Error(w, "room sequence gap", http.StatusConflict)
	case errors.Is(err, errFull), errors.Is(err, errRoomEdit):
		http.Error(w, "invalid room payload or room capacity exceeded", http.StatusRequestEntityTooLarge)
	default:
		http.Error(w, "private room storage unavailable", http.StatusInternalServerError)
	}
}
