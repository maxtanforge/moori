// Package maintenance runs bounded periodic housekeeping with an owned lifetime.
package maintenance

import (
	"context"
	"log/slog"
	"time"

	"github.com/maxtanforge/go-frame/schedule"
)

func Start(parent context.Context, name string, interval time.Duration, run func(context.Context) error) func() {
	task := schedule.Task{Name: name, IntervalMS: interval.Milliseconds(), Run: run}
	scheduler, err := schedule.New([]schedule.Task{task}, schedule.Options{
		OnEvent: func(event schedule.Event) {
			if event.State == schedule.Failed {
				slog.Warn(name, "err", event.Err)
			}
		},
	})
	if err != nil {
		panic(err)
	} // All registrations use fixed application intervals.
	ctx, cancel := context.WithCancel(parent)
	done := make(chan struct{})
	go func() {
		defer close(done)
		stopCallback := context.AfterFunc(ctx, func() { _ = scheduler.Close() })
		defer stopCallback()
		defer scheduler.Shutdown(context.Background())
		// Prune once at startup, then schedule subsequent non-overlapping runs.
		if err := run(ctx); err != nil && ctx.Err() == nil {
			slog.Warn(name, "err", err)
		}
		if ctx.Err() == nil {
			if err := scheduler.Run(); err != nil {
				slog.Warn(name, "err", err)
			}
		}
	}()
	return func() { cancel(); <-done }
}
