// Package datadirlock coordinates the active service owner of a local data directory.
package datadirlock

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
)

var ErrBusy = errors.New("another Moori service owns the data directory")

// Acquire obtains a nonblocking, process-lifetime lock. Close the file after
// stopping all service workers. Leave the sidecar in place across restarts:
// unlinking a locked inode could let a second service acquire a different one.
func Acquire(dir string) (*os.File, error) {
	if dir == "" {
		return nil, errors.New("missing service data directory")
	}
	if err := os.MkdirAll(dir, 0700); err != nil {
		return nil, err
	}
	f, err := os.OpenFile(filepath.Join(dir, ".moori-serve.lock"), os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return nil, err
	}
	if err := tryLock(f); err != nil {
		f.Close()
		return nil, fmt.Errorf("lock service data directory %q: %w", dir, err)
	}
	return f, nil
}
