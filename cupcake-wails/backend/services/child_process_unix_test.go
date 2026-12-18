//go:build !windows

package services

import (
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
)

func TestStopEndsTheProcessGroupIncludingGrandchildren(t *testing.T) {
	marker := filepath.Join(t.TempDir(), "grandchild.pid")
	cmd := exec.Command("/bin/sh", "-c", "sleep 60 & echo $! > "+marker+"; wait")
	hideWindow(cmd)
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	child := watchChild(cmd, nil)
	var grandchild int
	for attempt := 0; attempt < 50 && grandchild == 0; attempt++ {
		time.Sleep(50 * time.Millisecond)
		if data, err := os.ReadFile(marker); err == nil {
			grandchild, _ = strconv.Atoi(strings.TrimSpace(string(data)))
		}
	}
	if grandchild == 0 {
		t.Fatal("grandchild did not start")
	}
	child.Stop(5 * time.Second)
	time.Sleep(100 * time.Millisecond)
	if err := syscall.Kill(grandchild, 0); err == nil {
		t.Fatalf("grandchild %d is still running", grandchild)
	}
}

func TestStopAfterRepeatSendsASecondTerminate(t *testing.T) {
	marker := filepath.Join(t.TempDir(), "terms")
	script := "count=0; trap 'count=$((count+1)); echo $count >> " + marker + "; [ $count -ge 2 ] && exit 0' TERM; while true; do sleep 0.1; done"
	cmd := exec.Command("/bin/sh", "-c", script)
	hideWindow(cmd)
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	time.Sleep(200 * time.Millisecond)
	child := watchChild(cmd, nil)
	if !child.StopAfterRepeat(300*time.Millisecond, 3*time.Second) {
		t.Fatal("the second SIGTERM should have ended the process without a kill")
	}
	data, _ := os.ReadFile(marker)
	if got := strings.Fields(string(data)); len(got) != 2 {
		t.Fatalf("terminate signals received: %v", got)
	}
}

func TestKillTreeReachesADescendantInItsOwnSession(t *testing.T) {
	marker := filepath.Join(t.TempDir(), "escaped.pid")
	script := "python3 -c 'import os,time,sys\nif os.fork()==0:\n    os.setsid()\n    open(sys.argv[1],\"w\").write(str(os.getpid()))\n    time.sleep(60)\nelse:\n    time.sleep(60)' " + marker
	cmd := exec.Command("/bin/sh", "-c", script)
	hideWindow(cmd)
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	child := watchChild(cmd, nil)
	var escaped int
	for attempt := 0; attempt < 100 && escaped == 0; attempt++ {
		time.Sleep(50 * time.Millisecond)
		if data, err := os.ReadFile(marker); err == nil && len(data) > 0 {
			escaped, _ = strconv.Atoi(strings.TrimSpace(string(data)))
		}
	}
	if escaped == 0 {
		t.Skip("python3 is not available to start a process in its own session")
	}
	killTree(child.process)
	child.Wait()
	time.Sleep(200 * time.Millisecond)
	if err := syscall.Kill(escaped, 0); err == nil {
		syscall.Kill(escaped, syscall.SIGKILL)
		t.Fatalf("descendant %d in its own session survived", escaped)
	}
}

func TestWaitUntilReadyWaitsForASlowStart(t *testing.T) {
	cmd := exec.Command("sleep", "5")
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	child := watchChild(cmd, nil)
	defer child.Stop(time.Second)
	readyAt := time.Now().Add(600 * time.Millisecond)
	if !waitUntilReady(child, func() bool { return time.Now().After(readyAt) }, 5*time.Second, 50*time.Millisecond) {
		t.Fatal("a process that becomes ready after 600ms was reported as failed")
	}
}

func TestWaitUntilReadyStopsWhenTheProcessExits(t *testing.T) {
	cmd := exec.Command("sh", "-c", "exit 1")
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	child := watchChild(cmd, nil)
	started := time.Now()
	if waitUntilReady(child, func() bool { return false }, 10*time.Second, 50*time.Millisecond) {
		t.Fatal("a process that exited was reported as ready")
	}
	if time.Since(started) > 3*time.Second {
		t.Fatalf("waited %s for a process that had already exited", time.Since(started))
	}
}
