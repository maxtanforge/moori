package datadirlock

import (
	"bufio"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"
)

func TestLockProcess(t *testing.T) {
	dir := os.Getenv("MOORI_TEST_LOCK_DIR")
	if dir == "" {
		return
	}
	held, err := Acquire(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer held.Close()
	fmt.Println("locked")
	io.Copy(io.Discard, os.Stdin)
}

func TestExclusiveUntilOwningProcessExits(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "service")
	child := exec.CommandContext(t.Context(), os.Args[0], "-test.run=^TestLockProcess$")
	child.Env = append(os.Environ(), "MOORI_TEST_LOCK_DIR="+dir)
	in, err := child.StdinPipe()
	if err != nil {
		t.Fatal(err)
	}
	defer in.Close()
	out, err := child.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	child.Stderr = os.Stderr
	if err := child.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() {
		if child.ProcessState == nil {
			child.Process.Kill()
			child.Wait()
		}
	}()
	ready := make(chan bool, 1)
	go func() { scanner := bufio.NewScanner(out); ready <- scanner.Scan() && scanner.Text() == "locked" }()
	select {
	case ok := <-ready:
		if !ok {
			t.Fatal("child failed to acquire lock")
		}
	case <-time.After(15 * time.Second):
		t.Fatal("child lock acquisition timed out")
	}
	if duplicate, err := Acquire(dir); !errors.Is(err, ErrBusy) {
		if duplicate != nil {
			duplicate.Close()
		}
		t.Fatalf("duplicate owner: %v", err)
	}
	if err := child.Process.Kill(); err != nil {
		t.Fatal(err)
	}
	_ = child.Wait()
	after, err := Acquire(dir)
	if err != nil {
		t.Fatal("lock survived process exit", err)
	}
	if err := after.Close(); err != nil {
		t.Fatal(err)
	}
	again, err := Acquire(dir)
	if err != nil {
		t.Fatal(err)
	}
	again.Close()
}
