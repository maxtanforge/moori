// Package secrets fetches and stages versioned secret bundles for Docker.
package secrets

import (
	"context"

	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"regexp"

	"time"

	"github.com/maxtanforge/moori/internal/transport/agentwire"
)

var ErrDenied = errors.New("required secret versions were denied or unavailable")
var ErrRetry = errors.New("secret provider temporarily unavailable")
var executionID = regexp.MustCompile(`^[A-Za-z0-9_.:-]{1,128}$`)

type Client struct {
	endpoint url.URL
	http     *http.Client
}

func (c *Client) Close() { c.http.CloseIdleConnections() }

func (c *Client) Fetch(ctx context.Context, execution, digest string) (map[string][]byte, error) {
	if !executionID.MatchString(execution) || len(digest) != 71 {
		return nil, ErrDenied
	}
	endpoint := c.endpoint
	endpoint.Path = "/agent/v1/executions/" + execution + "/secrets"
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint.String(), nil)
	if err != nil {
		return nil, ErrRetry
	}
	req.Header.Set("X-Moori-Snapshot-Digest", digest)
	resp, err := c.http.Do(req)
	if err != nil {
		return nil, ErrRetry
	}
	defer resp.Body.Close()
	switch resp.StatusCode {
	case http.StatusOK:
	case http.StatusUnauthorized, http.StatusForbidden, http.StatusNotFound, http.StatusConflict:
		return nil, ErrDenied
	default:
		return nil, ErrRetry
	}
	const limit = 512 << 10
	data, err := io.ReadAll(io.LimitReader(resp.Body, limit+1))
	defer clear(data)
	if err != nil || len(data) > limit {
		return nil, ErrRetry
	}
	var result map[string][]byte
	if err := json.Unmarshal(data, &result); err != nil || len(result) == 0 {
		for _, value := range result {
			clear(value)
		}
		return nil, ErrDenied
	}
	return result, nil
}

func NewTunnelClient(dial agentwire.TunnelDial) *Client {
	return &Client{endpoint: dial.Endpoint(), http: dial.HTTP(8*time.Second, 5*time.Second)}
}
