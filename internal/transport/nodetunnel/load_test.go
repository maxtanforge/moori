package nodetunnel

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"sync"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"github.com/maxtanforge/moori/internal/control/storage"
	"github.com/maxtanforge/moori/internal/transport/agentwire"
	"github.com/maxtanforge/moori/internal/transport/nodeidentity"
)

// Set MOORI_TUNNEL_LOAD=1 to run this bounded loopback measurement. Bytes
// stream from a fixed-size generator and never accumulate in a test fixture.
func TestSyntheticTunnelLoad(t *testing.T) {
	if os.Getenv("MOORI_TUNNEL_LOAD") != "1" {
		t.Skip("set MOORI_TUNNEL_LOAD=1 to measure transport load")
	}
	for _, scenario := range []struct {
		name      string
		upload    int64
		terminals int
	}{
		{"idle", 0, 0}, {"slow-upload-8MiB", 8 << 20, 0}, {"slow-upload-32MiB", 32 << 20, 0}, {"four-terminal-sockets", 0, 4},
	} {
		t.Run(scenario.name, func(t *testing.T) { measureLoad(t, scenario.upload, scenario.terminals) })
	}
}

type generatedBytes struct{}

func (generatedBytes) Read(p []byte) (int, error) { clear(p); return len(p), nil }

func measureLoad(t *testing.T, upload int64, terminals int) {
	ctx, cancel := context.WithTimeout(t.Context(), 90*time.Second)
	defer cancel()
	dir := t.TempDir()
	db, err := storage.Open(ctx, filepath.Join(dir, "control.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	authority, err := nodeidentity.LoadAuthority(filepath.Join(dir, "service.authority"))
	if err != nil {
		t.Fatal(err)
	}
	token, _, err := db.IssueAgentCredential(ctx, "bench-node", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	identity, err := nodeidentity.LoadClient(dir, authority.Invitation(token))
	if err != nil {
		t.Fatal(err)
	}
	authenticate := func(r *http.Request) (agentwire.Peer, error) {
		if r.TLS == nil || len(r.TLS.PeerCertificates) != 1 {
			return agentwire.Peer{}, errors.New("missing client certificate")
		}
		id, gen, err := db.AuthenticateAgentCertificate(r.Context(), r.TLS.PeerCertificates[0].Raw)
		if err == nil && !AdmitPaired(r.Context(), id, r.URL.Path == "/agent/v1/connect") {
			err = errors.New("paired tunnel capacity reached")
		}
		return agentwire.Peer{ID: id, Generation: gen}, err
	}
	control := agentwire.Handler{Authenticate: authenticate, Serve: func(ctx context.Context, peer agentwire.Peer, c *agentwire.Channel) {
		defer c.Close()
		idle, _ := agentwire.Encode(agentwire.KindIdle, struct{}{})
		for {
			msg, err := c.Receive()
			if err != nil || msg.Kind != agentwire.KindHeartbeat || c.Send(idle) != nil {
				return
			}
		}
	}}
	ready := make(chan struct{}, terminals+1)
	data := http.NewServeMux()
	data.HandleFunc("/upload", func(w http.ResponseWriter, r *http.Request) {
		ready <- struct{}{}
		var buf [32 << 10]byte
		var n int64
		for {
			k, err := io.ReadFull(r.Body, buf[:])
			n += int64(k)
			if err == io.EOF || err == io.ErrUnexpectedEOF {
				break
			}
			if err != nil {
				return
			}
			time.Sleep(5 * time.Millisecond)
		}
		if n != upload {
			http.Error(w, "incomplete", 400)
			return
		}
		w.WriteHeader(204)
	})
	data.HandleFunc("/terminal", func(w http.ResponseWriter, r *http.Request) {
		ws, err := (&websocket.Upgrader{}).Upgrade(w, r, nil)
		if err != nil {
			return
		}
		defer ws.Close()
		for {
			kind, payload, err := ws.ReadMessage()
			if err != nil || ws.WriteMessage(kind, payload) != nil {
				return
			}
		}
	})
	mux := http.NewServeMux()
	mux.Handle(nodeidentity.EnrollPath, authority.Enroll(db, storage.ErrForbidden))
	mux.Handle("/agent/v1/connect", control)
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		if _, err := authenticate(r); err != nil {
			w.WriteHeader(403)
			return
		}
		data.ServeHTTP(w, r)
	})
	server := httptest.NewServer(Handler(ctx, authority.TLSConfig(), mux))
	defer server.Close()
	endpoint, err := url.Parse(server.URL)
	if err != nil {
		t.Fatal(err)
	}
	makeDial := func() agentwire.TunnelDial {
		cfg := identity.TLSConfig()
		return func(ctx context.Context) (net.Conn, error) { return DialTLS(ctx, endpoint, nil, cfg) }
	}
	bootstrap := makeDial().HTTP(10*time.Second, 10*time.Second)
	err = identity.Enroll(ctx, bootstrap)
	bootstrap.CloseIdleConnections()
	if err != nil {
		t.Fatal(err)
	}
	dial := makeDial()
	controlConn, err := dial.Control(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		if controlConn != nil {
			controlConn.Close()
		}
	}()
	runtime.GC()
	var mem runtime.MemStats
	runtime.ReadMemStats(&mem)
	baseline, peak := mem.HeapAlloc, mem.HeapAlloc
	var wg sync.WaitGroup
	loadCtx, stop := context.WithCancel(ctx)
	defer func() { stop(); wg.Wait() }()
	workers := terminals
	if upload > 0 {
		workers++
	}
	results := make(chan error, workers)
	for range terminals {
		wg.Add(1)
		go func() { defer wg.Done(); results <- terminalTraffic(loadCtx, dial, ready) }()
	}
	if upload > 0 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			client := dial.HTTP(80*time.Second, 80*time.Second)
			defer client.CloseIdleConnections()
			req, err := http.NewRequestWithContext(loadCtx, http.MethodPost, "https://moori.internal/upload", io.LimitReader(generatedBytes{}, upload))
			if err == nil {
				req.ContentLength = upload
				var resp *http.Response
				resp, err = client.Do(req)
				if err == nil {
					resp.Body.Close()
					if resp.StatusCode != 204 {
						err = fmt.Errorf("upload status %d", resp.StatusCode)
					}
				}
			}
			results <- err
		}()
	}
	for range workers {
		select {
		case <-ready:
		case err := <-results:
			t.Fatalf("load failed to start: %v", err)
		case <-ctx.Done():
			t.Fatal(ctx.Err())
		}
	}
	heartbeat, _ := agentwire.Encode(agentwire.KindHeartbeat, struct{}{})
	var rtt, reconnect []time.Duration
	uploadDone := upload == 0
	for len(rtt) < 64 || !uploadDone {
		if err := ctx.Err(); err != nil {
			t.Fatal(err)
		}
		start := time.Now()
		if err := controlConn.Send(heartbeat); err != nil {
			t.Fatal(err)
		}
		msg, err := controlConn.Receive()
		if err != nil || msg.Kind != agentwire.KindIdle {
			t.Fatal("heartbeat reply", msg.Kind, err)
		}
		rtt = append(rtt, time.Since(start))
		if len(rtt)%10 == 0 && len(reconnect) < 5 {
			controlConn.Close()
			start = time.Now()
			controlConn, err = dial.Control(ctx)
			if err != nil {
				t.Fatal(err)
			}
			reconnect = append(reconnect, time.Since(start))
		}
		runtime.ReadMemStats(&mem)
		peak = max(peak, mem.HeapAlloc)
		select {
		case err := <-results:
			if err != nil || upload == 0 {
				t.Fatal("load ended unexpectedly", err)
			}
			if len(rtt) < 64 {
				t.Fatalf("upload completed before 64 concurrent heartbeat samples: %d", len(rtt))
			}
			uploadDone = true
		default:
		}
		time.Sleep(5 * time.Millisecond)
	}
	stop()
	wg.Wait()
	close(results)
	for err := range results {
		if err != nil {
			t.Fatal(err)
		}
	}
	slices.Sort(rtt)
	slices.Sort(reconnect)
	p95 := rtt[(95*len(rtt)+99)/100-1]
	t.Logf("samples=%d heartbeat_P95=%v reconnect_median=%v reconnect_max=%v heap_peak_MiB=%.2f heap_growth_MiB=%.2f", len(rtt), p95, reconnect[len(reconnect)/2], reconnect[len(reconnect)-1], float64(peak)/(1<<20), float64(peak-baseline)/(1<<20))
}

func terminalTraffic(ctx context.Context, dial agentwire.TunnelDial, ready chan<- struct{}) error {
	d := dial.WebSocket(10 * time.Second)
	ws, _, err := d.DialContext(ctx, "wss://moori.internal/terminal", nil)
	if err != nil {
		return err
	}
	defer ws.Close()
	closeOnCancel := context.AfterFunc(ctx, func() { ws.Close() })
	defer closeOnCancel()
	payload := bytes.Repeat([]byte("a"), 1024)
	first := true
	for ctx.Err() == nil {
		if err = ws.WriteMessage(websocket.BinaryMessage, payload); err != nil {
			break
		}
		var echoed []byte
		_, echoed, err = ws.ReadMessage()
		if err != nil {
			break
		}
		if !bytes.Equal(echoed, payload) {
			return errors.New("terminal echo mismatch")
		}
		if first {
			ready <- struct{}{}
			first = false
		}
		time.Sleep(5 * time.Millisecond)
	}
	if ctx.Err() != nil {
		return nil
	}
	return err
}
