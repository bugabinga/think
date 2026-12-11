package main

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func mcpTestAPI(t *testing.T, origin string) *agentAPI {
	t.Helper()
	rooms, err := openRooms(filepath.Join(t.TempDir(), ".rooms"), 8<<20, origin, "")
	if err != nil {
		t.Fatal(err)
	}
	return &agentAPI{rooms: rooms}
}

func mcpTestRoom(t *testing.T, a *agentAPI, title string) string {
	t.Helper()
	record, ok := parseRoomCreate([]byte(fmt.Sprintf(`{"nodes":{"10000000000000000000000000000001":{"title":%q,"icon":"","note":"","color":0,"flags":0}},"links":{}}`, title)))
	if !ok {
		t.Fatal("invalid room fixture")
	}
	token, err := a.rooms.create(record)
	if err != nil {
		t.Fatal(err)
	}
	return token
}

type mcpTestReply struct {
	RPC    string          `json:"jsonrpc"`
	ID     json.RawMessage `json:"id"`
	Result struct {
		ResultType      string                        `json:"resultType"`
		ProtocolVersion string                        `json:"protocolVersion"`
		Supported       []string                      `json:"supportedVersions"`
		Capabilities    map[string]any                `json:"capabilities"`
		Structured      json.RawMessage               `json:"structuredContent"`
		Content         []struct{ Type, Text string } `json:"content"`
		IsError         bool                          `json:"isError"`
		Tools           []struct {
			Name        string `json:"name"`
			InputSchema struct {
				Type       string         `json:"type"`
				Properties map[string]any `json:"properties"`
				Required   []string       `json:"required"`
			} `json:"inputSchema"`
		} `json:"tools"`
	} `json:"result"`
	Error *struct {
		Code int `json:"code"`
		Data struct {
			Supported []string `json:"supported"`
		} `json:"data"`
	} `json:"error"`
}

func mcpTestExchange(t *testing.T, s *httptest.Server, method, body string, status int, headers ...string) (mcpTestReply, string) {
	t.Helper()
	r, err := http.NewRequest(method, s.URL+"/mcp", strings.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	r.Header.Set("Content-Type", "application/json")
	r.Header.Set("Accept", "application/json, text/event-stream")
	for i := 0; i < len(headers); i += 2 {
		r.Header.Set(headers[i], headers[i+1])
	}
	res, err := s.Client().Do(r)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	b, err := io.ReadAll(res.Body)
	if err != nil {
		t.Fatal(err)
	}
	if res.StatusCode != status {
		t.Fatalf("got HTTP %d, want %d", res.StatusCode, status)
	}
	if res.Header.Get("Cache-Control") != "private, no-store" || res.Header.Get("Mcp-Session-Id") != "" {
		t.Fatalf("unprotected or stateful response: %v", res.Header)
	}
	var reply mcpTestReply
	switch status {
	case http.StatusMethodNotAllowed:
		if res.Header.Get("Allow") != "POST" || len(b) != 0 {
			t.Fatal("expected POST-only transport with no SSE")
		}
	case http.StatusAccepted:
		if len(b) != 0 {
			t.Fatal("notification unexpectedly returned a body")
		}
	default:
		if res.Header.Get("Content-Type") != "application/json" || json.Unmarshal(b, &reply) != nil || reply.RPC != "2.0" {
			t.Fatal("expected a JSON-RPC response")
		}
	}
	return reply, string(b)
}

func mcpTestCall(t *testing.T, s *httptest.Server, name, args string) (mcpTestReply, string) {
	t.Helper()
	return mcpTestExchange(t, s, "POST", fmt.Sprintf(`{"jsonrpc":"2.0","id":"call","method":"tools/call","params":{"name":%q,"arguments":%s}}`, name, args), 200,
		"MCP-Protocol-Version", "2025-11-25")
}

func TestMCPStreamableHTTPLegacy(t *testing.T) {
	a := mcpTestAPI(t, "https://think.example")
	privateTitle := "private title from existing room"
	token := mcpTestRoom(t, a, privateTitle)
	other := mcpTestRoom(t, a, "other room only")
	s := httptest.NewServer(http.HandlerFunc(a.mcp))
	defer s.Close()

	for _, method := range []string{"GET", "DELETE"} {
		mcpTestExchange(t, s, method, "", 405)
	}
	reply, raw := mcpTestExchange(t, s, "POST", `{"jsonrpc":"2.0","id":9007199254740993,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"test","version":"1"}}}`, 200)
	if string(reply.ID) != "9007199254740993" || reply.Result.ProtocolVersion != "2025-11-25" || reply.Result.Capabilities["tools"] == nil || strings.Contains(raw, token) {
		t.Fatal("initialize did not negotiate tools privately")
	}
	mcpTestExchange(t, s, "POST", `{"jsonrpc":"2.0","method":"notifications/initialized"}`, 202, "MCP-Protocol-Version", "2025-11-25")
	// Requests with no protocol header work for older Streamable HTTP clients.
	reply, _ = mcpTestExchange(t, s, "POST", `{"jsonrpc":"2.0","id":"ping","method":"ping"}`, 200)
	if string(reply.ID) != `"ping"` || reply.Error != nil {
		t.Fatal("ping response ID missing or invalid")
	}
	reply, raw = mcpTestExchange(t, s, "POST", `{"jsonrpc":"2.0","id":2,"method":"tools/list"}`, 200, "MCP-Protocol-Version", "2025-11-25")
	var names []string
	for _, tool := range reply.Result.Tools {
		names = append(names, tool.Name)
		field := "room"
		if tool.Name == "open_room" {
			field = "link"
		}
		if tool.InputSchema.Type != "object" || !slices.Contains(tool.InputSchema.Required, field) || tool.InputSchema.Properties[field] == nil {
			t.Fatalf("%s lacks required %s schema", tool.Name, field)
		}
		if tool.Name == "neighbourhood" && (!slices.Contains(tool.InputSchema.Required, "nodeId") || tool.InputSchema.Properties["nodeId"] == nil) {
			t.Fatal("MCP adapter discarded required dispatcher arguments")
		}
	}
	slices.Sort(names)
	if !slices.Equal(names, []string{"apply", "neighbourhood", "open_room", "preview", "search"}) || strings.Contains(raw, privateTitle) || strings.Contains(raw, token) {
		t.Fatal("unexpected public tool discovery")
	}
	if b, _ := json.Marshal(agentSchema("search")); strings.Contains(string(b), `"room"`) {
		t.Fatal("MCP adapter mutated shared dispatcher schema")
	}

	reply, raw = mcpTestCall(t, s, "open_room", fmt.Sprintf(`{"link":%q}`, "https://think.example/?live=1#r="+token))
	var opened map[string]string
	if reply.Result.IsError || json.Unmarshal(reply.Result.Structured, &opened) != nil || len(opened) != 1 || opened["room"] != token || strings.Contains(raw, privateTitle) {
		t.Fatal("open_room failed to return only an explicit credential")
	}
	if len(reply.Result.Content) != 1 || reply.Result.Content[0].Type != "text" || reply.Result.Content[0].Text != string(reply.Result.Structured) {
		t.Fatal("missing backwards-compatible text representation")
	}
	for _, tc := range []struct{ room, want, not string }{
		{other, "other room only", privateTitle},
		{opened["room"], privateTitle, "other room only"},
	} {
		reply, raw := mcpTestCall(t, s, "search", fmt.Sprintf(`{"room":%q,"query":"room","limit":1}`, tc.room))
		if reply.Result.IsError || !strings.Contains(string(reply.Result.Structured), tc.want) || strings.Contains(raw, tc.not) || strings.Contains(raw, tc.room) {
			t.Fatal("search did not isolate results to the explicit room")
		}
	}
	// Opening a room and even supplying HTTP auth never authorize another POST implicitly.
	reply, raw = mcpTestExchange(t, s, "POST", `{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"search","arguments":{}}}`, 200,
		"Mcp-Session-Id", token, "Authorization", "Bearer "+token)
	if !reply.Result.IsError || strings.Contains(raw, privateTitle) || strings.Contains(raw, token) {
		t.Fatal("missing credential used ambient auth")
	}
}

func TestMCPRoomInvites(t *testing.T) {
	a := mcpTestAPI(t, "")
	token := mcpTestRoom(t, a, "private title")
	fileHash := sha256.Sum256([]byte(token))
	s := httptest.NewTLSServer(http.HandlerFunc(a.mcp))
	defer s.Close()

	reply, _ := mcpTestCall(t, s, "open_room", fmt.Sprintf(`{"link":%q}`, s.URL+"/?live=1#r="+token))
	if reply.Result.IsError || !strings.Contains(string(reply.Result.Structured), token) {
		t.Fatal("direct TLS invite rejected")
	}
	for _, tc := range []struct{ name, link string }{
		{"foreign", "https://foreign.invalid/?live=1#r=" + token},
		{"different scheme", strings.Replace(s.URL, "https:", "http:", 1) + "/?live=1#r=" + token},
		{"userinfo", strings.Replace(s.URL, "https://", "https://foreign.invalid@", 1) + "/?live=1#r=" + token},
		{"missing live mode", s.URL + "/#r=" + token},
		{"wrong fragment", s.URL + "/?live=1#room=" + token},
		{"escaped fragment", s.URL + "/?live=1#r%3d" + token},
		{"suffix", s.URL + "/?live=1#r=" + token + "&x=1"},
		{"missing room", s.URL + "/?live=1#r=ffffffffffffffffffffffffffffffff"},
		{"storage hash", s.URL + "/?live=1#r=" + hex.EncodeToString(fileHash[:])},
	} {
		t.Run(tc.name, func(t *testing.T) {
			reply, raw := mcpTestCall(t, s, "open_room", fmt.Sprintf(`{"link":%q}`, tc.link))
			if !reply.Result.IsError || reply.Result.Structured != nil || strings.Contains(raw, tokFromTestLink(tc.link)) {
				t.Fatal("invalid invite accepted or reflected")
			}
		})
	}
}

func tokFromTestLink(link string) string {
	return link[strings.LastIndexAny(link, "#=")+1:]
}

func TestMCPStreamableHTTPModern(t *testing.T) {
	a := mcpTestAPI(t, "https://think.example")
	s := httptest.NewServer(http.HandlerFunc(a.mcp))
	defer s.Close()
	const meta = `"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientCapabilities":{}}`
	const discover = `{"jsonrpc":"2.0","id":1,"method":"server/discover","params":{` + meta + `}}`
	const list = `{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{` + meta + `}}`
	const call = `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{` + meta + `,"name":"open_room","arguments":{}}}`
	reply, _ := mcpTestExchange(t, s, "POST", discover, 200, "MCP-Protocol-Version", "2026-07-28", "Mcp-Method", "server/discover")
	if reply.Result.ResultType != "complete" || reply.Result.Capabilities["tools"] == nil ||
		!slices.Contains(reply.Result.Supported, "2026-07-28") || !slices.Contains(reply.Result.Supported, "2025-11-25") {
		t.Fatal("modern public discovery missing supported capabilities or versions")
	}
	reply, _ = mcpTestExchange(t, s, "POST", list, 200, "MCP-Protocol-Version", "2026-07-28", "Mcp-Method", "tools/list")
	if len(reply.Result.Tools) != 5 || reply.Result.ResultType != "complete" {
		t.Fatal("modern discovery did not expose tools without initialization")
	}
	reply, _ = mcpTestExchange(t, s, "POST", call, 200, "MCP-Protocol-Version", "2026-07-28", "Mcp-Method", "tools/call", "Mcp-Name", "=?base64?b3Blbl9yb29t?=")
	if reply.Error != nil || !reply.Result.IsError || reply.Result.ResultType != "complete" {
		t.Fatal("encoded tool-name header did not reach tool argument validation")
	}

	for _, tc := range []struct {
		name, body, version, method, tool string
		status, code                      int
	}{
		{"missing version header", list, "", "tools/list", "", 400, -32020},
		{"mismatched version", list, "2025-11-25", "tools/list", "", 400, -32020},
		{"mismatched method", list, "2026-07-28", "ping", "", 400, -32020},
		{"missing tool header", call, "2026-07-28", "tools/call", "", 400, -32020},
		{"mismatched tool", call, "2026-07-28", "tools/call", "search", 400, -32020},
		{"overlapping tool header delimiters", call, "2026-07-28", "tools/call", "=?base64?=", 400, -32020},
		{"invalid base64 tool header", call, "2026-07-28", "tools/call", "=?base64?*?=", 400, -32020},
		{"missing metadata", `{"jsonrpc":"2.0","id":1,"method":"tools/list"}`, "2026-07-28", "tools/list", "", 400, -32602},
		{"unsupported version", strings.Replace(list, "2026-07-28", "2080-01-01", 1), "2080-01-01", "tools/list", "", 400, -32022},
		{"unknown method", strings.Replace(list, "tools/list", "resources/list", 1), "2026-07-28", "resources/list", "", 404, -32601},
		{"multiple messages", `[{"jsonrpc":"2.0","id":1,"method":"ping"}]`, "", "", "", 400, -32600},
		{"malformed JSON", `{"jsonrpc":`, "", "", "", 400, -32700},
		{"null ID", `{"jsonrpc":"2.0","id":null,"method":"ping"}`, "", "", "", 400, -32600},
		{"invalid params", `{"jsonrpc":"2.0","id":1,"method":"ping","params":[]}`, "", "", "", 400, -32602},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var headers []string
			for k, v := range map[string]string{"MCP-Protocol-Version": tc.version, "Mcp-Method": tc.method, "Mcp-Name": tc.tool} {
				if v != "" {
					headers = append(headers, k, v)
				}
			}
			reply, _ := mcpTestExchange(t, s, "POST", tc.body, tc.status, headers...)
			if reply.Error == nil || reply.Error.Code != tc.code {
				t.Fatalf("expected JSON-RPC error code %d, got %+v", tc.code, reply.Error)
			}
			if tc.code == -32022 && !slices.Contains(reply.Error.Data.Supported, "2026-07-28") {
				t.Fatal("protocol error did not list supported versions")
			}
		})
	}
}
