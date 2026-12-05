package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

func wsURL(baseHTTP, query string) string {
	return "ws" + strings.TrimPrefix(baseHTTP, "http") + "/ws?" + query
}

func readJSONTimeout(t *testing.T, conn *websocket.Conn) map[string]any {
	t.Helper()
	_ = conn.SetReadDeadline(time.Now().Add(2 * time.Second))
	var out map[string]any
	if err := conn.ReadJSON(&out); err != nil {
		t.Fatalf("read ws json: %v", err)
	}
	return out
}

func TestHealthAndRoomCreation(t *testing.T) {
	srv := NewServer("../web")
	ts := httptest.NewServer(srv.Handler())
	defer ts.Close()

	// Health
	resp, err := http.Get(ts.URL + "/api/health")
	if err != nil {
		t.Fatalf("GET /api/health: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200, got %d", resp.StatusCode)
	}
	var health map[string]any
	if err := json.NewDecoder(resp.Body).Decode(&health); err != nil {
		t.Fatalf("decode health: %v", err)
	}
	if health["ok"] != true {
		t.Fatalf("expected ok=true, got %v", health["ok"])
	}

	// Create 30 rooms and verify 4-digit non-weak unique codes
	seen := make(map[string]bool)
	for i := 0; i < 30; i++ {
		r, err := http.Post(ts.URL+"/api/rooms", "application/json", strings.NewReader(`{"mode":"battle","pieRule":true}`))
		if err != nil {
			t.Fatalf("POST /api/rooms: %v", err)
		}
		var out struct {
			Room    string `json:"room"`
			Mode    string `json:"mode"`
			PieRule bool   `json:"pieRule"`
		}
		if err := json.NewDecoder(r.Body).Decode(&out); err != nil {
			r.Body.Close()
			t.Fatalf("decode room: %v", err)
		}
		r.Body.Close()
		if !isValidRoomCode(out.Room) || weakCodes[out.Room] {
			t.Fatalf("invalid or weak room code: %q", out.Room)
		}
		if out.Mode != "battle" || !out.PieRule {
			t.Fatalf("unexpected room config: %+v", out)
		}
		if seen[out.Room] {
			t.Fatalf("duplicate room code generated: %s", out.Room)
		}
		seen[out.Room] = true
	}
}

func TestWebSocketRelayCapacityReconnectAndNotFound(t *testing.T) {
	srv := NewServer("../web")
	ts := httptest.NewServer(srv.Handler())
	defer ts.Close()

	// 1) Unknown room as guest returns ROOM_NOT_FOUND
	notFoundConn, _, err := websocket.DefaultDialer.Dial(wsURL(ts.URL, "room=4829&role=guest&cid=g1"), nil)
	if err != nil {
		t.Fatalf("dial guest not found: %v", err)
	}
	msgNF := readJSONTimeout(t, notFoundConn)
	if msgNF["type"] != "ROOM_NOT_FOUND" {
		t.Fatalf("expected ROOM_NOT_FOUND, got %v", msgNF)
	}
	notFoundConn.Close()

	// 2) Create room and connect Host + Guest
	resp, err := http.Post(ts.URL+"/api/rooms", "application/json", nil)
	if err != nil {
		t.Fatalf("create room: %v", err)
	}
	var created struct {
		Room string `json:"room"`
	}
	_ = json.NewDecoder(resp.Body).Decode(&created)
	resp.Body.Close()

	hostConn, _, err := websocket.DefaultDialer.Dial(wsURL(ts.URL, "room="+created.Room+"&role=host&cid=h1"), nil)
	if err != nil {
		t.Fatalf("dial host: %v", err)
	}
	defer hostConn.Close()
	hostInit := readJSONTimeout(t, hostConn)
	if hostInit["type"] != "ROOM_STATE" || hostInit["peerOnline"] != false {
		t.Fatalf("unexpected host init: %v", hostInit)
	}

	guestConn, _, err := websocket.DefaultDialer.Dial(wsURL(ts.URL, "room="+created.Room+"&role=guest&cid=g1"), nil)
	if err != nil {
		t.Fatalf("dial guest: %v", err)
	}
	defer guestConn.Close()
	guestInit := readJSONTimeout(t, guestConn)
	if guestInit["type"] != "ROOM_STATE" || guestInit["peerOnline"] != true {
		t.Fatalf("unexpected guest init: %v", guestInit)
	}

	hostPeerNotice := readJSONTimeout(t, hostConn)
	if hostPeerNotice["type"] != "PEER_JOINED" {
		t.Fatalf("expected PEER_JOINED on host, got %v", hostPeerNotice)
	}

	// 3) Relay GAME_MSG guest -> host
	payload := map[string]any{"type": "GAME_MSG", "data": map[string]any{"type": "EMOTE", "emoteId": "spark"}}
	if err := guestConn.WriteJSON(payload); err != nil {
		t.Fatalf("guest write: %v", err)
	}
	relayed := readJSONTimeout(t, hostConn)
	if relayed["type"] != "GAME_MSG" {
		t.Fatalf("expected relayed GAME_MSG, got %v", relayed)
	}

	// 4) Third distinct client gets ROOM_FULL
	thirdConn, _, err := websocket.DefaultDialer.Dial(wsURL(ts.URL, "room="+created.Room+"&role=guest&cid=g2"), nil)
	if err != nil {
		t.Fatalf("dial 3rd client: %v", err)
	}
	fullMsg := readJSONTimeout(t, thirdConn)
	if fullMsg["type"] != "ROOM_FULL" {
		t.Fatalf("expected ROOM_FULL, got %v", fullMsg)
	}
	thirdConn.Close()

	// 5) Same cid=g1 reconnect replaces old socket cleanly
	guestReconn, _, err := websocket.DefaultDialer.Dial(wsURL(ts.URL, "room="+created.Room+"&role=guest&cid=g1"), nil)
	if err != nil {
		t.Fatalf("dial guest reconnect: %v", err)
	}
	defer guestReconn.Close()
	reconnInit := readJSONTimeout(t, guestReconn)
	if reconnInit["type"] != "ROOM_STATE" || reconnInit["role"] != "guest" {
		t.Fatalf("expected restored guest seat, got %v", reconnInit)
	}
	_ = readJSONTimeout(t, hostConn) // PEER_JOINED from replaced reconnect
}
