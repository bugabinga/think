package main

import (
	"encoding/base64"
	"encoding/json/jsontext"
	json "encoding/json/v2"
	"net/http"
	"net/url"
	"slices"
	"strings"
)

const (
	mcpCurrent = "2026-07-28"
	mcpLegacy  = "2025-11-25"
	mcpDefault = "2025-03-26"
	mcpMeta    = "io.modelcontextprotocol/"
	mcpVersion = "MCP-Protocol-Version"

	mcpInstructions = "Use open_room with a Think room invite, then pass the returned room handle to each graph tool. The invite and handle are bearer credentials: anyone holding either can read and edit the room. Keep them out of logs and shared transcripts, and only use clients you trust with room access. No current room or session is stored."
)

var mcpVersions = []string{mcpCurrent, mcpLegacy, "2025-06-18", mcpDefault}

type mcpToolInfo struct{ name, description string }

var mcpTools = [...]mcpToolInfo{
	{"open_room", "Open a Think room invite from this deployment. Returns a secret room handle."},
	{"search", "Search nodes in the specified Think room."},
	{"neighbourhood", "Read a node's neighbourhood in the specified Think room."},
	{"preview", "Preview proposed graph changes without writing them."},
	{"apply", "Apply graph changes to the specified Think room."},
}

func mcpWrite(w http.ResponseWriter, status int, id jsontext.Value, key string, payload any) {
	res := map[string]any{"jsonrpc": "2.0", key: payload}
	if len(id) != 0 {
		res["id"] = id
	}
	body, err := json.Marshal(res)
	if err != nil {
		status = http.StatusInternalServerError
		body = []byte(`{"jsonrpc":"2.0","error":{"code":-32603,"message":"Internal error"}}`)
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_, _ = w.Write(body)
}

func mcpError(w http.ResponseWriter, status int, id jsontext.Value, code int, message string) {
	mcpWrite(w, status, id, "error", map[string]any{"code": code, "message": message})
}

func mcpHeader(h http.Header, key string, encoded bool) (string, bool) {
	values := h.Values(key)
	if len(values) != 1 || values[0] == "" {
		return "", false
	}
	value := values[0]
	if encoded && strings.HasSuffix(value, "?=") {
		if remainder, hasPrefix := strings.CutPrefix(value, "=?base64?"); hasPrefix {
			payload, hasSuffix := strings.CutSuffix(remainder, "?=")
			if !hasSuffix {
				return "", false // overlapping delimiters
			}
			b, err := base64.StdEncoding.DecodeString(payload)
			return string(b), err == nil
		}
	}
	for _, c := range value {
		if (c < ' ' && c != '\t') || c > '~' {
			return "", false
		}
	}
	return value, true
}

func (a *agentAPI) mcp(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", http.MethodPost)
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	body, ok := roomBody(w, r, roomMaxBatch)
	if !ok {
		mcpError(w, http.StatusBadRequest, nil, -32600, "Expected a bounded application/json request")
		return
	}
	if !jsontext.Value(body).IsValid() {
		mcpError(w, http.StatusBadRequest, nil, -32700, "Parse error")
		return
	}
	var req, params roomObject
	var protocol, method string
	if json.Unmarshal(body, &req) != nil || !req.get("jsonrpc", &protocol) || protocol != "2.0" ||
		!req.get("method", &method) || method == "" || req["result"] != nil || req["error"] != nil {
		mcpError(w, http.StatusBadRequest, nil, -32600, "Invalid request")
		return
	}
	id := req["id"]
	if id != nil && id.Kind() != '"' && (id.Kind() != '0' || strings.ContainsAny(string(id), ".eE")) {
		mcpError(w, http.StatusBadRequest, nil, -32600, "Invalid request ID")
		return
	}
	if req["params"] != nil && !req.get("params", &params) {
		mcpError(w, http.StatusBadRequest, id, -32602, "Expected object parameters")
		return
	}

	version, hasVersion := mcpHeader(r.Header, mcpVersion, false)
	var meta roomObject
	var bodyVersion string
	params.get("_meta", &meta)
	bodyHasVersion := meta.get(mcpMeta+"protocolVersion", &bodyVersion)
	modern := version == mcpCurrent || (bodyHasVersion && (!slices.Contains(mcpVersions, bodyVersion) || bodyVersion == mcpCurrent))
	mismatch := func() { mcpError(w, http.StatusBadRequest, id, -32020, "MCP request header mismatch") }
	if modern {
		var capabilities roomObject
		if id == nil {
			mcpError(w, http.StatusBadRequest, nil, -32600, "Unexpected notification")
			return
		}
		if !bodyHasVersion || !meta.get(mcpMeta+"clientCapabilities", &capabilities) {
			mcpError(w, http.StatusBadRequest, id, -32602, "Missing or invalid MCP request metadata")
			return
		}
		if headerMethod, ok := mcpHeader(r.Header, "Mcp-Method", false); !hasVersion || version != bodyVersion || !ok || headerMethod != method {
			mismatch()
			return
		}
		if method == "tools/call" {
			var name string
			if params.get("name", &name) && name != "" {
				if headerName, ok := mcpHeader(r.Header, "Mcp-Name", true); !ok || headerName != name {
					mismatch()
					return
				}
			}
		}
	}
	if !hasVersion && len(r.Header.Values(mcpVersion)) == 0 {
		version = mcpDefault
	}
	if !slices.Contains(mcpVersions, version) {
		// Only echo a version-shaped value; headers are untrusted and may contain secrets.
		requested := ""
		if len(version) == len(mcpCurrent) && version[4] == '-' && version[7] == '-' &&
			strings.IndexFunc(version[:4]+version[5:7]+version[8:], func(c rune) bool { return c < '0' || c > '9' }) < 0 {
			requested = version
		}
		mcpWrite(w, http.StatusBadRequest, id, "error", map[string]any{
			"code": -32022, "message": "Unsupported protocol version",
			"data": map[string]any{"supported": mcpVersions, "requested": requested},
		})
		return
	}
	if id == nil {
		// A legacy notification never invokes a tool, even if it names a tool method.
		w.WriteHeader(http.StatusAccepted)
		return
	}

	result := map[string]any{}
	info := map[string]string{"name": "think", "version": "1.0.0"}
	capabilities := map[string]any{"tools": map[string]any{}}
	if modern {
		result["resultType"] = "complete"
		result["_meta"] = map[string]any{mcpMeta + "serverInfo": info}
	}
	switch {
	case method == "server/discover" && modern:
		result["supportedVersions"] = mcpVersions
		result["capabilities"] = capabilities
		result["instructions"] = mcpInstructions
	case method == "initialize" && !modern:
		var requested string
		if !params.get("protocolVersion", &requested) || requested == "" {
			mcpError(w, http.StatusBadRequest, id, -32602, "Missing protocol version")
			return
		}
		if requested == mcpCurrent || !slices.Contains(mcpVersions, requested) {
			requested = mcpLegacy
		}
		result["protocolVersion"] = requested
		result["capabilities"] = capabilities
		result["serverInfo"] = info
		result["instructions"] = mcpInstructions
	case method == "ping":
	case method == "tools/list":
		tools := make([]map[string]any, 0, len(mcpTools))
		for _, tool := range mcpTools {
			schema, ok := mcpSchema(tool.name)
			if !ok {
				mcpError(w, http.StatusInternalServerError, id, -32603, "Tool schema unavailable")
				return
			}
			tools = append(tools, map[string]any{"name": tool.name, "description": tool.description, "inputSchema": schema})
		}
		result["tools"] = tools
	case method == "tools/call":
		var name string
		var args roomObject
		if !params.get("name", &name) || !slices.ContainsFunc(mcpTools[:], func(tool mcpToolInfo) bool { return tool.name == name }) ||
			(params["arguments"] != nil && !params.get("arguments", &args)) {
			mcpError(w, http.StatusBadRequest, id, -32602, "Unknown tool or invalid tool parameters")
			return
		}
		value, err := a.mcpTool(r, name, args)
		message := "Tool call failed. Check the room credential and tool arguments."
		if err == nil {
			data, err := json.Marshal(value)
			if err != nil {
				mcpError(w, http.StatusInternalServerError, id, -32603, "Internal error")
				return
			}
			message = string(data)
			result["structuredContent"] = jsontext.Value(data)
		} else {
			result["isError"] = true
			if failure, ok := err.(agentFailure); ok {
				message = failure.message
			}
		}
		result["content"] = []map[string]string{{"type": "text", "text": message}}
	default:
		status := http.StatusOK
		if modern {
			status = http.StatusNotFound
		}
		mcpError(w, status, id, -32601, "Method not found")
		return
	}
	mcpWrite(w, http.StatusOK, id, "result", result)
}

func mcpSchema(name string) (any, bool) {
	if name == "open_room" {
		return map[string]any{
			"type": "object", "required": []string{"link"}, "additionalProperties": false,
			"properties": map[string]any{"link": map[string]string{"type": "string", "description": "Secret Think room invite URL from this deployment."}},
		}, true
	}
	// Adapt the JSON representation, not the shared maps or required slices.
	b, err := json.Marshal(agentSchema(name))
	var schema, properties roomObject
	var required []string
	if err != nil || json.Unmarshal(b, &schema) != nil || schema == nil || !schema.get("properties", &properties) ||
		(schema["required"] != nil && !schema.get("required", &required)) {
		return nil, false
	}
	properties["room"] = jsontext.Value(`{"type":"string","description":"Secret bearer credential returned by open_room. Never expose it in logs or shared transcripts."}`)
	schema["properties"], err = json.Marshal(properties)
	if err != nil {
		return nil, false
	}
	schema["required"], err = json.Marshal(append(required, "room"))
	return schema, err == nil
}

func (a *agentAPI) mcpTool(r *http.Request, name string, args roomObject) (any, error) {
	var token string
	if name == "open_room" {
		var link string
		if len(args) == 1 && args.get("link", &link) {
			token = a.mcpRoomToken(r, link)
		}
		if !roomID.MatchString(token) {
			return nil, agentErr(http.StatusNotFound, "Room unavailable")
		}
		// Read local storage only. Never fetch the URL or return the graph from open_room.
		if _, err := a.rooms.state(a.rooms.roomPath(token), nil); err != nil {
			return nil, agentErr(http.StatusNotFound, "Room unavailable")
		}
		return map[string]string{"room": token}, nil
	}
	if !args.get("room", &token) || !roomID.MatchString(token) {
		return nil, agentErr(http.StatusNotFound, "Room unavailable")
	}
	delete(args, "room")
	data, err := json.Marshal(args)
	if err != nil {
		return nil, err
	}
	return a.call(token, name, data)
}

func (a *agentAPI) mcpRoomToken(r *http.Request, link string) string {
	base, fragment, ok := strings.Cut(link, "#")
	token, valid := strings.CutPrefix(fragment, "r=")
	if !ok || !valid || !roomID.MatchString(token) {
		return ""
	}
	u, err := url.Parse(base)
	if err != nil || u.User != nil || u.Opaque != "" || !u.Query().Has("live") {
		return ""
	}
	origin := a.rooms.origin
	if origin == "" && r.TLS != nil {
		origin = "https://" + r.Host
	}
	if origin == "" {
		origin = "http://" + r.Host
	}
	if !strings.EqualFold(origin, u.Scheme+"://"+u.Host) {
		return ""
	}
	return token
}
