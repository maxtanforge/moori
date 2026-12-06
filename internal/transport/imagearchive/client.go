package imagearchive

import (
	"context"

	"io"
	"net/http"
	"net/url"
	"regexp"

	"github.com/maxtanforge/moori/internal/transport/agentwire"
)

var operationID = regexp.MustCompile("^[a-f0-9]{32}$")

type Client struct {
	endpoint url.URL

	http *http.Client
}

func (c *Client) Close() { c.http.CloseIdleConnections() }

func (c *Client) request(ctx context.Context, method, id string, body io.Reader) (*http.Response, error) {
	if !operationID.MatchString(id) {
		return nil, ErrUnavailable
	}
	endpoint := c.endpoint
	endpoint.Path = "/agent/v1/operations/" + id + "/image-archive"
	req, err := http.NewRequestWithContext(ctx, method, endpoint.String(), body)
	if err != nil {
		return nil, ErrUnavailable
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/x-tar")
	}
	resp, err := c.http.Do(req)
	if err != nil {
		return nil, ErrUnavailable
	}
	if resp.StatusCode == http.StatusRequestEntityTooLarge {
		resp.Body.Close()
		return nil, ErrTooLarge
	}
	if method == http.MethodGet && resp.StatusCode != http.StatusOK || method == http.MethodPost && resp.StatusCode != http.StatusNoContent {
		resp.Body.Close()
		return nil, ErrUnavailable
	}
	return resp, nil
}

func (c *Client) Send(ctx context.Context, id string, source io.ReadCloser) error {
	defer source.Close()
	resp, err := c.request(ctx, http.MethodPost, id, source)
	if err == nil {
		resp.Body.Close()
	}
	return err
}

func (c *Client) Receive(ctx context.Context, id string, consume func(io.Reader) error) error {
	resp, err := c.request(ctx, http.MethodGet, id, nil)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	return consumeArchive(resp.Body, consume)
}

func NewTunnelClient(dial agentwire.TunnelDial) *Client {
	return &Client{endpoint: dial.Endpoint(), http: dial.HTTP(Timeout, 0)}
}
