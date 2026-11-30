package nodetunnel

import (
	"bufio"
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"testing"
	"time"
)

func TestExplicitGatewayPath(t *testing.T) {
	observed := make(chan string, 1)
	server, client := innerIdentity(t)
	origin := Handler(t.Context(), server, http.NotFoundHandler())
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		observed <- r.URL.EscapedPath()
		r.URL.Path, r.URL.RawPath = Path, ""
		origin.ServeHTTP(w, r)
	}))
	defer gateway.Close()
	const external = "/team%2Fops/gateway"
	conn, err := DialTLS(t.Context(), parseURL(t, gateway.URL+external), nil, client)
	if err != nil {
		t.Fatal(err)
	}
	conn.Close()
	if path := <-observed; path != external {
		t.Fatalf("gateway received %q, want %q", path, external)
	}
}

func TestPairedStreamsLeaveRoomForControl(t *testing.T) {
	server, client := innerIdentity(t)
	inner := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if err := AdmitPaired(r.Context(), "edge", r.URL.Path == "/control"); err != nil {
			if err != ErrCapacity {
				t.Errorf("unexpected admission error: %v", err)
			}
			http.Error(w, "capacity", 503)
			return
		}
		w.WriteHeader(204)
	})
	gateway := httptest.NewServer(Handler(t.Context(), server, inner))
	defer gateway.Close()
	endpoint := parseURL(t, gateway.URL)
	open := func(path string) int {
		t.Helper()
		conn, err := DialTLS(t.Context(), endpoint, nil, client)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { conn.Close() })
		req, err := http.NewRequest("GET", "https://control.internal"+path, nil)
		if err != nil {
			t.Fatal(err)
		}
		if err = req.Write(conn); err != nil {
			t.Fatal(err)
		}
		res, err := http.ReadResponse(bufio.NewReader(conn), req)
		if err != nil {
			t.Fatal(err)
		}
		if _, err = io.Copy(io.Discard, res.Body); err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		return res.StatusCode
	}
	for range maxPeerData {
		if status := open("/data"); status != 204 {
			t.Fatal("data", status)
		}
	}
	if status := open("/data"); status != 503 {
		t.Fatal("overflow", status)
	}
	if status := open("/control"); status != 204 {
		t.Fatal("control", status)
	}
	if status := open("/control"); status != 204 {
		t.Fatal("replacement", status)
	}
}

func TestLimitsReserveControlAndRelease(t *testing.T) {
	q := new(peerLimits)
	var held []func()
	for i := 0; i < maxPeerData; i++ {
		release := q.take("edge", false)
		if release == nil {
			t.Fatal("early data limit")
		}
		held = append(held, release)
	}
	if q.take("edge", false) != nil {
		t.Fatal("per-node limit missing")
	}
	if other := q.take("other", false); other == nil {
		t.Fatal("other node blocked")
	} else {
		other()
	}
	for i := maxPeerData; i < maxData; i++ {
		release := q.take(strconv.Itoa(i), false)
		if release == nil {
			t.Fatal("global data limit reached early")
		}
		held = append(held, release)
	}
	if q.take("extra", false) != nil {
		t.Fatal("global data limit missing")
	}
	current := q.take("edge", true)
	replacement := q.take("edge", true)
	if current == nil || replacement == nil {
		t.Fatal("data blocked control or replacement")
	}
	if q.take("edge", true) != nil {
		t.Fatal("control overlap unbounded")
	}
	current()
	replacement()

	for _, done := range held {
		done()
	}
	if len(q.peers) != 0 || q.data != 0 || q.controls != 0 {
		t.Fatal("slots retained")
	}
}

func TestExpiredBootstrapCannotAdmit(t *testing.T) {
	q := new(peerLimits)
	fired := make(chan struct{})
	a := &connectionAdmission{limits: q, timer: time.AfterFunc(0, func() { close(fired) }), releaseHandshake: func() {}}
	<-fired
	ctx := context.WithValue(t.Context(), admissionKey{}, a)
	if err := AdmitPaired(ctx, "edge", true); err != ErrInvalidTunnel {
		t.Fatalf("admission after timer fired: %v", err)
	}
	if q.controls != 0 || len(q.peers) != 0 {
		t.Error("expired admission retained a slot")
	}
}

func TestPairedTunnelBindsNodeAndClass(t *testing.T) {
	a := &connectionAdmission{limits: new(peerLimits), timer: time.NewTimer(time.Hour), releaseHandshake: func() {}}
	defer a.close()
	ctx := context.WithValue(t.Context(), admissionKey{}, a)
	for _, tc := range []struct {
		node    string
		control bool
		want    error
	}{
		{"edge", true, nil}, {"edge", true, nil}, {"other", true, ErrInvalidTunnel},
		{"edge", false, ErrInvalidTunnel}, {"edge", true, nil},
	} {
		if err := AdmitPaired(ctx, tc.node, tc.control); err != tc.want {
			t.Errorf("node %s control %t: got %v, want %v", tc.node, tc.control, err, tc.want)
		}
	}
}
