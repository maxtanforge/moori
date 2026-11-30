package nodeidentity

import (
	"context"
	"errors"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"
)

type enrollmentTransport func(*http.Request) (*http.Response, error)

func (f enrollmentTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestRetryTransientEnrollmentOnly(t *testing.T) {
	a, err := LoadAuthority(t.TempDir() + "/ca")
	if err != nil {
		t.Fatal(err)
	}
	c, err := LoadClient(t.TempDir(), a.Invitation(strings.Repeat("A", 43)))
	if err != nil {
		t.Fatal(err)
	}
	calls := 0
	httpClient := &http.Client{Transport: enrollmentTransport(func(*http.Request) (*http.Response, error) {
		calls++
		code := http.StatusServiceUnavailable
		if calls > 1 {
			code = http.StatusForbidden
		}
		return &http.Response{StatusCode: code, Body: io.NopCloser(strings.NewReader(""))}, nil
	})}
	ctx, cancel := context.WithTimeout(t.Context(), 4*time.Second)
	defer cancel()
	err = c.EnrollWithRetry(ctx, httpClient)
	if calls != 2 || !errors.Is(err, errEnrollment) {
		t.Fatalf("got %d requests, %v", calls, err)
	}
}

func TestEnrollmentRetriesClosedTunnelPipe(t *testing.T) {
	a, err := LoadAuthority(t.TempDir() + "/ca")
	if err != nil {
		t.Fatal(err)
	}
	c, err := LoadClient(t.TempDir(), a.Invitation(strings.Repeat("A", 43)))
	if err != nil {
		t.Fatal(err)
	}
	calls := 0
	client := &http.Client{Transport: enrollmentTransport(func(*http.Request) (*http.Response, error) {
		calls++
		if calls == 1 {
			return nil, io.ErrClosedPipe
		}
		return &http.Response{StatusCode: http.StatusForbidden, Body: http.NoBody}, nil
	})}
	ctx, cancel := context.WithTimeout(t.Context(), 4*time.Second)
	defer cancel()
	err = c.EnrollWithRetry(ctx, client)
	if calls != 2 || !errors.Is(err, errEnrollment) {
		t.Fatalf("got %d requests, %v", calls, err)
	}
}
