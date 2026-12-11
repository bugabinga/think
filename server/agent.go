package main

import (
	"encoding/json"
	"net/http"
	"strings"
)

// Both transports dispatch against the credential on this request, never a current room.
type agentAPI struct{ rooms *roomStore }
type agentFailure struct {
	status  int
	message string
}

func (e agentFailure) Error() string        { return e.message }
func agentErr(status int, msg string) error { return agentFailure{status, msg} }
func agentSchema(action string) map[string]any {
	switch action {
	case "search", "neighbourhood":
		return readSchema(action)
	case "apply", "preview":
		return patchSchema(action)
	}
	return nil
}
func (a *agentAPI) call(token, action string, args json.RawMessage) (any, error) {
	switch action {
	case "search", "neighbourhood":
		return a.read(token, action, args)
	case "preview", "apply":
		return a.patch(token, action, args)
	}
	return nil, agentErr(404, "unknown graph operation")
}
func (a *agentAPI) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	h := w.Header()
	h.Set("Cache-Control", "private, no-store")
	h.Set("Cross-Origin-Resource-Policy", "same-origin")
	s := a.rooms
	if !s.sameOrigin(r) {
		http.Error(w, "cross-origin request refused", 403)
		return
	}
	if !s.access.allow(r) {
		h.Set("Retry-After", "60")
		http.Error(w, "too many requests", 429)
		return
	}
	select {
	case s.inFlight <- struct{}{}:
		defer func() { <-s.inFlight }()
	default:
		h.Set("Retry-After", "1")
		http.Error(w, "room server busy", 429)
		return
	}
	if r.URL.Path == "/mcp" {
		a.mcp(w, r)
		return
	}
	action := strings.TrimPrefix(r.URL.Path, "/api/agent/")
	if name, ok := strings.CutPrefix(action, "schema/"); ok && r.Method == http.MethodGet {
		if schema := agentSchema(name); schema != nil {
			writeRoomJSON(w, 200, schema)
			return
		}
		http.NotFound(w, r)
		return
	}
	switch action {
	case "search", "neighbourhood", "preview", "apply":
	default:
		http.NotFound(w, r)
		return
	}
	if r.Method != http.MethodPost {
		h.Set("Allow", "POST")
		http.Error(w, "method not allowed", 405)
		return
	}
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
	b, ok := roomBody(w, r, roomMaxBatch)
	if !ok {
		http.Error(w, "expected bounded application/json request", 400)
		return
	}
	result, err := a.call(token, action, b)
	if err != nil {
		status, msg := 500, "room operation failed"
		if e, ok := err.(agentFailure); ok {
			status, msg = e.status, e.message
		}
		writeRoomJSON(w, status, map[string]string{"error": msg})
		return
	}
	writeRoomJSON(w, 200, result)
}
