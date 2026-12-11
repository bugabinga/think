package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"slices"
	"strings"
	"testing"
)

func agentReadFixture(t *testing.T, nodes map[string]nodeData, links map[string]linkData) (*agentAPI, string) {
	t.Helper()
	h, rooms := roomHandler(t, t.TempDir(), 8<<20, "")
	payload, err := json.Marshal(map[string]any{"nodes": nodes, "links": links})
	if err != nil {
		t.Fatal(err)
	}
	return &agentAPI{rooms: rooms}, makeRoom(t, h, string(payload))
}

func readAgentGraph(t *testing.T, a *agentAPI, token, action, args string) agentReadResult {
	t.Helper()
	res, err := a.read(token, action, json.RawMessage(args))
	if err != nil {
		t.Fatal(err)
	}
	return res.(agentReadResult)
}

func TestAgentSearchFindsTitlesNotesAndLabels(t *testing.T) {
	const n3 = "10000000000000000000000000000003"
	note := strings.Repeat("Ⱥ😀", 2200) + " NEEdle suffix"
	a, token := agentReadFixture(t, map[string]nodeData{
		n1: {Title: "Needle in title"}, n2: {Title: "the long note", Note: note}, n3: {Title: "other"},
	}, map[string]linkData{
		l1: {A: n1, B: n2, Type: 3, Label: "a needle in a label"}, l2: {A: n2, B: n3, Type: 0},
	})
	file := a.rooms.roomPath(token)
	before, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	search := readAgentGraph(t, a, token, "search", `{"query":" NeEdLe "}`)
	if search.Truncated || search.Rev != 0 || search.NodeID != "" || len(search.Nodes) != 2 || len(search.Links) != 1 ||
		search.Nodes[0].ID != n1 || search.Nodes[1].ID != n2 || !strings.Contains(search.Nodes[1].Note, "NEEdle") || search.Nodes[1].NoteOffset != 4321 ||
		search.Links[0] != (agentReadLink{ID: l1, A: n1, B: n2, Kind: "opposes", Label: "a needle in a label"}) {
		t.Fatalf("unexpected search result: %+v", search)
	}
	browse := readAgentGraph(t, a, token, "search", `{"limit":1}`)
	if !browse.Truncated || len(browse.Nodes) != 1 || browse.Nodes[0].ID != n1 || len(browse.Links) != 1 || browse.Links[0].ID != l1 {
		t.Fatalf("unexpected bounded browse: %+v", browse)
	}
	empty := readAgentGraph(t, a, token, "search", `{"query":"not present"}`)
	if empty.Truncated || empty.Nodes == nil || empty.Links == nil || len(empty.Nodes) != 0 || len(empty.Links) != 0 {
		t.Fatalf("unexpected no-match result: %+v", empty)
	}

	root := fmt.Sprintf(`"nodeId":%q,"limit":1`, n2)
	first := readAgentGraph(t, a, token, "neighbourhood", `{`+root+`}`).Nodes[0]
	if first.NextNoteOffset == nil || *first.NextNoteOffset != 4096 || first.NoteOffset != 0 {
		t.Fatalf("missing root note continuation: %+v", first)
	}
	second := readAgentGraph(t, a, token, "neighbourhood", fmt.Sprintf(`{%s,"noteOffset":%d}`, root, *first.NextNoteOffset)).Nodes[0]
	if second.NextNoteOffset != nil || second.NoteOffset != 4096 || first.Note+second.Note != note {
		t.Fatal("root note pages did not reconstruct the original Unicode text")
	}
	after, err := os.ReadFile(file)
	if err != nil || !bytes.Equal(before, after) {
		t.Fatalf("reads changed persisted room: %v", err)
	}
}

func TestAgentNeighbourhoodBoundsAndFilters(t *testing.T) {
	const (
		n3 = "10000000000000000000000000000003"
		n4 = "10000000000000000000000000000004"
		l3 = "20000000000000000000000000000003"
		l4 = "20000000000000000000000000000004"
		l5 = "20000000000000000000000000000005"
	)
	a, token := agentReadFixture(t, map[string]nodeData{n1: {}, n2: {}, n3: {}, n4: {}}, map[string]linkData{
		l1: {A: n2, B: n3, Type: 1}, l2: {A: n1, B: n2, Type: 1}, l3: {A: n4, B: n1, Type: 2}, l4: {A: n2, B: n4, Type: 0}, l5: {A: n1, B: n3, Type: 0},
	})
	for _, tc := range []struct {
		name, args   string
		nodes, links []string
		depths       []int
		truncated    bool
	}{
		{"default", fmt.Sprintf(`{"nodeId":%q}`, n1), []string{n1, n2, n4, n3}, []string{l2, l3, l5}, []int{0, 1, 1, 1}, false},
		{"two outgoing depends hops", fmt.Sprintf(`{"nodeId":%q,"hops":2,"kind":"depends","direction":"out"}`, n1), []string{n1, n2, n3}, []string{l2, l1}, []int{0, 1, 2}, false},
		{"incoming depends", fmt.Sprintf(`{"nodeId":%q,"kind":"depends","direction":"in"}`, n2), []string{n2, n1}, []string{l2}, []int{0, 1}, false},
		{"outgoing includes undirected", fmt.Sprintf(`{"nodeId":%q,"direction":"out","kind":"loose"}`, n1), []string{n1, n4}, []string{l3}, []int{0, 1}, false},
		{"node cap", fmt.Sprintf(`{"nodeId":%q,"limit":2,"hops":2}`, n1), []string{n1, n2}, []string{l2}, []int{0, 1}, true},
		{"link cap", fmt.Sprintf(`{"nodeId":%q,"limit":4,"hops":2}`, n1), []string{n1, n2, n4, n3}, []string{l2, l3, l5, l1}, []int{0, 1, 1, 1}, true},
		{"cycles emitted once", fmt.Sprintf(`{"nodeId":%q,"hops":2}`, n1), []string{n1, n2, n4, n3}, []string{l2, l3, l5, l1, l4}, []int{0, 1, 1, 1}, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			res := readAgentGraph(t, a, token, "neighbourhood", tc.args)
			var ids, links []string
			var depths []int
			for _, node := range res.Nodes {
				if node.Depth == nil {
					t.Fatalf("missing depth: %+v", node)
				}
				ids, depths = append(ids, node.ID), append(depths, *node.Depth)
			}
			for _, link := range res.Links {
				links = append(links, link.ID)
			}
			if res.NodeID != tc.nodes[0] || res.Truncated != tc.truncated || !slices.Equal(ids, tc.nodes) || !slices.Equal(links, tc.links) || !slices.Equal(depths, tc.depths) {
				t.Fatalf("root=%q, nodes=%v, depths=%v, links=%v, truncated=%t", res.NodeID, ids, depths, links, res.Truncated)
			}
		})
	}
}

func TestAgentReadRejectsInvalidInputAndHidesStorageErrors(t *testing.T) {
	a, token := agentReadFixture(t, map[string]nodeData{n1: {}}, map[string]linkData{})
	for _, args := range []string{`null`, `[]`, `{"Query":"x"}`, `{"query":null}`, `{"limit":1,"limit":2}`, `{"limit":65}`, `{"limit":1.5}`, `{"nodeId":null}`} {
		if res, err := a.read(token, "search", json.RawMessage(args)); err == nil || res != nil {
			t.Errorf("invalid search succeeded: %s", args)
		}
	}
	for _, args := range []string{`{}`, `{"nodeId":"not an ID"}`, `{"nodeId":"` + n2 + `"}`, `{"nodeId":"` + n1 + `","noteOffset":1}`,
		`{"nodeId":"` + n1 + `","kind":"unknown"}`, `{"nodeId":"` + n1 + `","direction":"any"}`, `{"nodeId":"` + n1 + `","hops":3}`} {
		if res, err := a.read(token, "neighbourhood", json.RawMessage(args)); err == nil || res != nil {
			t.Errorf("invalid neighbourhood succeeded: %s", args)
		}
	}
	_, missing := a.read(missingRoom, "search", nil)
	_, invalid := a.read("../../invalid", "search", nil)
	if missing == nil || invalid == nil || missing.Error() != invalid.Error() || strings.Contains(missing.Error(), missingRoom) || strings.Contains(missing.Error(), a.rooms.dir) {
		t.Fatalf("room lookup leaked details: missing=%v invalid=%v", missing, invalid)
	}
	if err := os.WriteFile(a.rooms.roomPath(token), []byte("private broken record"), 0o600); err != nil {
		t.Fatal(err)
	}
	if res, err := a.read(token, "search", nil); err == nil || res != nil || strings.Contains(err.Error(), a.rooms.dir) || strings.Contains(err.Error(), token) || strings.Contains(err.Error(), "private broken record") {
		t.Fatalf("unsafe corrupted room response: %v %v", res, err)
	}
}
