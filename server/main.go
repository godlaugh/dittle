package main

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"log"
	"math/big"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	"github.com/gorilla/websocket"
)

const (
	roomIdleTTL  = 2 * time.Hour
	gcInterval   = 5 * time.Minute
	pingInterval = 25 * time.Second
	pongWait     = 60 * time.Second
	writeWait    = 10 * time.Second
	maxMsgBytes  = 64 * 1024
)

var weakCodes = map[string]bool{
	"0000": true, "1111": true, "2222": true, "3333": true,
	"4444": true, "5555": true, "6666": true, "7777": true,
	"8888": true, "9999": true, "1234": true, "4321": true,
}

type Client struct {
	id      uint64
	cid     string
	role    string
	name    string
	conn    *websocket.Conn
	writeMu sync.Mutex
	closed  atomic.Bool
}

func (c *Client) writeJSON(v any) error {
	b, err := json.Marshal(v)
	if err != nil {
		return err
	}
	return c.writeText(b)
}

func (c *Client) writeText(b []byte) error {
	if c.closed.Load() {
		return errors.New("client closed")
	}
	c.writeMu.Lock()
	defer c.writeMu.Unlock()
	if c.closed.Load() {
		return errors.New("client closed")
	}
	_ = c.conn.SetWriteDeadline(time.Now().Add(writeWait))
	return c.conn.WriteMessage(websocket.TextMessage, b)
}

func (c *Client) writePing() error {
	if c.closed.Load() {
		return errors.New("client closed")
	}
	c.writeMu.Lock()
	defer c.writeMu.Unlock()
	if c.closed.Load() {
		return errors.New("client closed")
	}
	return c.conn.WriteControl(websocket.PingMessage, []byte("ping"), time.Now().Add(writeWait))
}

func (c *Client) close() {
	if c.closed.Swap(true) {
		return
	}
	_ = c.conn.Close()
}

type Room struct {
	Code       string
	Mode       string
	PieRule    bool
	Host       *Client
	Guest      *Client
	LastActive time.Time
}

type Server struct {
	webDir    string
	startedAt time.Time
	mu        sync.Mutex
	rooms     map[string]*Room
	nextID    atomic.Uint64
	upgrader  websocket.Upgrader
}

func NewServer(webDir string) *Server {
	return &Server{
		webDir:    webDir,
		startedAt: time.Now(),
		rooms:     make(map[string]*Room),
		upgrader: websocket.Upgrader{
			ReadBufferSize:  4096,
			WriteBufferSize: 4096,
			CheckOrigin:     func(r *http.Request) bool { return true },
		},
	}
}

func isValidRoomCode(code string) bool {
	if len(code) != 4 {
		return false
	}
	for i := 0; i < 4; i++ {
		if code[i] < '0' || code[i] > '9' {
			return false
		}
	}
	return true
}

func (s *Server) generateRoomCodeLocked() (string, error) {
	for i := 0; i < 200; i++ {
		n, err := rand.Int(rand.Reader, big.NewInt(9000))
		if err != nil {
			return "", err
		}
		code := fmt.Sprintf("%04d", 1000+n.Int64())
		if weakCodes[code] {
			continue
		}
		if _, exists := s.rooms[code]; !exists {
			return code, nil
		}
	}
	return "", errors.New("no free room code available")
}

func (s *Server) StartGC(ctx context.Context) {
	ticker := time.NewTicker(gcInterval)
	go func() {
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				s.pruneExpiredRooms(roomIdleTTL)
			}
		}
	}()
}

func (s *Server) pruneExpiredRooms(ttl time.Duration) int {
	now := time.Now()
	var toClose []*Client
	pruned := 0
	s.mu.Lock()
	for code, room := range s.rooms {
		if now.Sub(room.LastActive) > ttl {
			if room.Host != nil {
				toClose = append(toClose, room.Host)
			}
			if room.Guest != nil {
				toClose = append(toClose, room.Guest)
			}
			delete(s.rooms, code)
			pruned++
		}
	}
	s.mu.Unlock()
	for _, c := range toClose {
		c.close()
	}
	return pruned
}

func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/api/health", s.handleHealth)
	mux.HandleFunc("/api/rooms", s.handleCreateRoom)
	mux.HandleFunc("/api/room/new", s.handleCreateRoom)
	mux.HandleFunc("/ws", s.handleWS)

	fs := http.FileServer(http.Dir(s.webDir))
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		ext := strings.ToLower(filepath.Ext(r.URL.Path))
		if r.URL.Path == "/" || ext == ".html" || ext == ".js" || ext == ".css" || ext == ".webmanifest" {
			w.Header().Set("Cache-Control", "no-cache")
		}
		fs.ServeHTTP(w, r)
	})
	return mux
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

func (s *Server) handleHealth(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"ok": false})
		return
	}
	s.mu.Lock()
	count := len(s.rooms)
	s.mu.Unlock()
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":        true,
		"rooms":     count,
		"uptimeSec": int64(time.Since(s.startedAt).Seconds()),
	})
}

func (s *Server) handleCreateRoom(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost && r.Method != http.MethodGet {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	mode := r.URL.Query().Get("mode")
	pieRule := r.URL.Query().Get("pieRule") == "1" || r.URL.Query().Get("pieRule") == "true"

	if r.Method == http.MethodPost && r.Body != nil {
		var body struct {
			Mode    string `json:"mode"`
			PieRule bool   `json:"pieRule"`
		}
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&body); err == nil {
			if body.Mode != "" {
				mode = body.Mode
			}
			if body.PieRule {
				pieRule = true
			}
		}
	}
	if mode != "battle" {
		mode = "classic"
	}

	s.mu.Lock()
	code, err := s.generateRoomCodeLocked()
	if err == nil {
		s.rooms[code] = &Room{
			Code:       code,
			Mode:       mode,
			PieRule:    mode == "battle" && pieRule,
			LastActive: time.Now(),
		}
	}
	s.mu.Unlock()

	if err != nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"room":    code,
		"mode":    mode,
		"pieRule": mode == "battle" && pieRule,
	})
}

func (s *Server) handleWS(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	roomCode := strings.TrimSpace(q.Get("room"))
	role := strings.TrimSpace(q.Get("role"))
	if role != "host" {
		role = "guest"
	}
	cid := strings.TrimSpace(q.Get("cid"))
	name := strings.TrimSpace(q.Get("name"))
	mode := strings.TrimSpace(q.Get("mode"))
	pieRule := q.Get("pie") == "1" || q.Get("pie") == "true"

	if !isValidRoomCode(roomCode) {
		http.Error(w, "invalid 4-digit room code", http.StatusBadRequest)
		return
	}
	if cid == "" {
		cid = fmt.Sprintf("anon-%d", s.nextID.Add(1))
	}

	conn, err := s.upgrader.Upgrade(w, r, nil)
	if err != nil {
		return
	}

	client := &Client{
		id:   s.nextID.Add(1),
		cid:  cid,
		role: role,
		name: name,
		conn: conn,
	}

	var replaced *Client
	var peer *Client
	var roomMode string
	var roomPie bool
	var seatErr string

	s.mu.Lock()
	room, exists := s.rooms[roomCode]
	if !exists {
		if role == "host" {
			if mode != "battle" {
				mode = "classic"
			}
			room = &Room{
				Code:       roomCode,
				Mode:       mode,
				PieRule:    mode == "battle" && pieRule,
				LastActive: time.Now(),
			}
			s.rooms[roomCode] = room
		} else {
			seatErr = "ROOM_NOT_FOUND"
		}
	}

	if seatErr == "" && room != nil {
		room.LastActive = time.Now()
		// Allow existing cid to reclaim its seat cleanly, otherwise enforce host/guest 2-seat limit
		switch {
		case room.Host != nil && room.Host.cid == cid:
			replaced = room.Host
			client.role = "host"
			room.Host = client
			peer = room.Guest
		case room.Guest != nil && room.Guest.cid == cid:
			replaced = room.Guest
			client.role = "guest"
			room.Guest = client
			peer = room.Host
		case role == "host" && room.Host == nil:
			client.role = "host"
			room.Host = client
			peer = room.Guest
		case role == "guest" && room.Guest == nil:
			client.role = "guest"
			room.Guest = client
			peer = room.Host
		default:
			seatErr = "ROOM_FULL"
		}
		roomMode = room.Mode
		roomPie = room.PieRule
	}
	s.mu.Unlock()

	if seatErr != "" {
		_ = client.writeJSON(map[string]any{"type": seatErr, "room": roomCode})
		client.close()
		return
	}
	if replaced != nil {
		replaced.close()
	}

	peerName := ""
	if peer != nil {
		peerName = peer.name
	}
	if err := client.writeJSON(map[string]any{
		"type":       "ROOM_STATE",
		"room":       roomCode,
		"role":       client.role,
		"mode":       roomMode,
		"pieRule":    roomPie,
		"peerOnline": peer != nil,
		"peerName":   peerName,
	}); err != nil {
		client.close()
		return
	}

	if peer != nil {
		_ = peer.writeJSON(map[string]any{
			"type": "PEER_JOINED",
			"room": roomCode,
			"role": client.role,
			"name": client.name,
		})
	}

	conn.SetReadLimit(maxMsgBytes)
	_ = conn.SetReadDeadline(time.Now().Add(pongWait))
	conn.SetPongHandler(func(string) error {
		_ = conn.SetReadDeadline(time.Now().Add(pongWait))
		return nil
	})

	donePing := make(chan struct{})
	go func() {
		ticker := time.NewTicker(pingInterval)
		defer ticker.Stop()
		for {
			select {
			case <-donePing:
				return
			case <-ticker.C:
				if err := client.writePing(); err != nil {
					client.close()
					return
				}
			}
		}
	}()

	defer func() {
		close(donePing)
		client.close()
		var notifyPeer *Client
		s.mu.Lock()
		if rObj, ok := s.rooms[roomCode]; ok {
			if client.role == "host" && rObj.Host != nil && rObj.Host.id == client.id {
				rObj.Host = nil
				notifyPeer = rObj.Guest
				rObj.LastActive = time.Now()
			} else if client.role == "guest" && rObj.Guest != nil && rObj.Guest.id == client.id {
				rObj.Guest = nil
				notifyPeer = rObj.Host
				rObj.LastActive = time.Now()
			}
		}
		s.mu.Unlock()
		if notifyPeer != nil {
			_ = notifyPeer.writeJSON(map[string]any{
				"type": "PEER_LEFT",
				"room": roomCode,
				"role": client.role,
			})
		}
	}()

	for {
		msgType, raw, err := conn.ReadMessage()
		if err != nil {
			return
		}
		if msgType != websocket.TextMessage {
			continue
		}

		var target *Client
		s.mu.Lock()
		if rObj, ok := s.rooms[roomCode]; ok {
			rObj.LastActive = time.Now()
			if client.role == "host" {
				target = rObj.Guest
			} else {
				target = rObj.Host
			}
		}
		s.mu.Unlock()

		if target != nil {
			_ = target.writeText(raw)
		}
	}
}

func main() {
	addrsFlag := flag.String("addrs", "127.0.0.1:18140,100.67.92.33:18140", "comma-separated listen addresses")
	webDirFlag := flag.String("web", "../web", "directory containing static web assets")
	flag.Parse()

	absWeb, err := filepath.Abs(*webDirFlag)
	if err != nil {
		log.Fatalf("resolve web dir: %v", err)
	}
	if _, err := os.Stat(filepath.Join(absWeb, "index.html")); err != nil {
		log.Fatalf("web dir %s missing index.html: %v", absWeb, err)
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	srv := NewServer(absWeb)
	srv.StartGC(ctx)
	handler := srv.Handler()

	var httpServers []*http.Server
	for _, rawAddr := range strings.Split(*addrsFlag, ",") {
		addr := strings.TrimSpace(rawAddr)
		if addr == "" {
			continue
		}
		ln, err := net.Listen("tcp", addr)
		if err != nil {
			log.Fatalf("listen %s: %v", addr, err)
		}
		httpSrv := &http.Server{
			Addr:              addr,
			Handler:           handler,
			ReadHeaderTimeout: 10 * time.Second,
		}
		httpServers = append(httpServers, httpSrv)
		log.Printf("dittle-server listening on http://%s (web=%s)", addr, absWeb)
		go func(hs *http.Server, l net.Listener) {
			if err := hs.Serve(l); err != nil && !errors.Is(err, http.ErrServerClosed) {
				log.Printf("serve error (%s): %v", hs.Addr, err)
			}
		}(httpSrv, ln)
	}

	if len(httpServers) == 0 {
		log.Fatal("no listen addresses configured")
	}

	<-ctx.Done()
	log.Println("shutting down dittle-server...")
	shutCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	for _, hs := range httpServers {
		_ = hs.Shutdown(shutCtx)
	}
}
