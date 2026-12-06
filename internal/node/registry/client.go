package registry

import (
	"context"

	"encoding/json"

	"io"
	"net/http"
	"net/url"
	"regexp"

	"time"

	"github.com/maxtanforge/moori/internal/core/registry"
	"github.com/maxtanforge/moori/internal/transport/agentwire"
)

var requestID = regexp.MustCompile(`^[A-Za-z0-9_.:-]{1,128}$`)

type Client struct {
	endpoint url.URL
	http     *http.Client
}

func (c *Client) Close() { c.http.CloseIdleConnections() }

func (c *Client) Fetch(ctx context.Context, execution, digest string) (map[string]registry.Credential, error) {
	if !requestID.MatchString(execution) || execution == "." || execution == ".." || len(digest) != 71 {
		return nil, registry.ErrDenied
	}
	var result map[string]registry.Credential
	if err := c.fetch(ctx, "/agent/v1/executions/"+execution+"/registry", digest, &result); err != nil {
		return nil, err
	}
	if result == nil || len(result) > 64 {
		return nil, registry.ErrDenied
	}
	return result, nil
}

func (c *Client) FetchOperation(ctx context.Context, operation string) (registry.Credential, error) {
	var result registry.Credential
	if !requestID.MatchString(operation) || operation == "." || operation == ".." {
		return result, registry.ErrDenied
	}
	if err := c.fetch(ctx, "/agent/v1/operations/"+operation+"/registry", "", &result); err != nil {
		return registry.Credential{}, err
	}
	return result, nil
}

func (c *Client) fetch(ctx context.Context, path, digest string, dest any) error {
	endpoint := c.endpoint
	endpoint.Path = path
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint.String(), nil)
	if err != nil {
		return registry.ErrDenied
	}
	if digest != "" {
		req.Header.Set("X-Moori-Snapshot-Digest", digest)
	}
	resp, err := c.http.Do(req)
	if err != nil {
		return registry.ErrRetry
	}
	defer resp.Body.Close()
	switch resp.StatusCode {
	case http.StatusOK:
	case http.StatusPreconditionFailed:
		return registry.ErrAmbiguous
	case http.StatusUpgradeRequired:
		return registry.ErrSecureTransport
	case http.StatusUnauthorized, http.StatusForbidden, http.StatusConflict, http.StatusBadRequest:
		return registry.ErrDenied
	case http.StatusNotFound:
		return registry.ErrDenied
	default:
		return registry.ErrRetry
	}
	const limit = 2 << 20
	data, err := io.ReadAll(io.LimitReader(resp.Body, limit+1))
	defer clear(data)
	if err != nil || len(data) > limit {
		return registry.ErrRetry
	}
	if err := json.Unmarshal(data, dest); err != nil {
		return registry.ErrDenied
	}
	return nil
}

func NewTunnelClient(dial agentwire.TunnelDial) *Client {
	return &Client{endpoint: dial.Endpoint(), http: dial.HTTP(8*time.Second, 5*time.Second)}
}
