package main

import (
	"context"
	"errors"
	"fmt"
	"net"
	"time"

	"github.com/maxtanforge/go-frame/app"
	"github.com/maxtanforge/go-frame/http/server"
)

// The listener is acquired before local execution starts, so a bind failure cannot dispatch work.
type boundHTTP struct {
	*server.Server
	listener net.Listener
}

func (s boundHTTP) Run() error { return s.Serve(s.listener) }

func runControlService(ctx context.Context, srv *server.Server, listener net.Listener, localDone <-chan error, timeout time.Duration, stopping func()) error {
	group, err := app.NewGroup(app.NamedService{Name: "http", Service: boundHTTP{srv, listener}})
	if err != nil {
		return err
	}
	if localDone != nil {
		executor, err := app.NewTask(func(watching context.Context) error {
			select {
			case <-watching.Done():
				return nil
			case err := <-localDone:
				if ctx.Err() != nil {
					return nil
				}
				if err == nil {
					return errors.New("built-in executor stopped unexpectedly")
				}
				return fmt.Errorf("built-in executor stopped: %w", err)
			}
		})
		if err != nil {
			return err
		}
		if err := group.Add(app.NamedService{Name: "local-executor", Service: executor}); err != nil {
			return err
		}
	}
	application, err := app.New(group, app.Options{ShutdownTimeout: timeout, OnShutdown: stopping})
	if err != nil {
		return err
	}
	return application.Run(ctx)
}
