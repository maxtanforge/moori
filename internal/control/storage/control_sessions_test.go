package storage

import (
	"testing"
	"time"
)

func TestControlSessionReplacementAndRelease(t *testing.T) {
	s := new(Store)
	ctx := t.Context()
	old, endOld := s.OpenControlSession(ctx, "edge", 1, "first")
	browser, closeBrowser, key, err := s.StreamSession(ctx, "edge", 1, "")
	if err != nil || key != "first" {
		t.Fatal(key, err)
	}
	defer closeBrowser()
	relay, closeRelay, _, err := s.StreamSession(ctx, "edge", 1, key)
	if err != nil {
		t.Fatal(err)
	}
	defer closeRelay()
	current, endCurrent := s.OpenControlSession(ctx, "edge", 1, "next")
	defer endCurrent()
	for _, done := range []<-chan struct{}{old.Done(), browser.Done(), relay.Done()} {
		select {
		case <-done:
		case <-time.After(time.Second):
			t.Fatal("superseded stream did not close")
		}
	}
	endOld()
	for _, req := range []struct {
		node       string
		generation int64
		id         string
	}{{"edge", 1, "first"}, {"other", 1, "next"}, {"edge", 2, "next"}} {
		if _, _, _, err = s.StreamSession(ctx, req.node, req.generation, req.id); err == nil {
			t.Fatal("unexpected stream binding", req)
		}
	}
	next, release, key, err := s.StreamSession(ctx, "edge", 1, "next")
	if err != nil || key != "next" {
		t.Fatal("old owner removed new session", err)
	}
	defer release()
	release()
	if current.Err() != nil {
		t.Fatal("a secondary relay canceled its control owner")
	}
	endCurrent()
	if next.Err() == nil {
		t.Fatal("released stream remains live")
	}
	if _, _, _, err = s.StreamSession(ctx, "edge", 1, ""); err == nil {
		t.Fatal("browser opened a disconnected session")
	}
}
