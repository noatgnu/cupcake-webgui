package services

import (
	"io"
	"os/exec"
	"runtime"
	"strings"
	"testing"
	"time"
)

func startShell(t *testing.T, script string) *exec.Cmd {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("needs a POSIX shell")
	}
	cmd := exec.Command("/bin/sh", "-c", script)
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	return cmd
}

func TestChildProcessStopsGracefully(t *testing.T) {
	exits := 0
	child := watchChild(startShell(t, "exec sleep 30"), func(*childProcess) { exits++ })
	if !child.Running() {
		t.Fatal("child should be running")
	}
	if !child.Stop(5 * time.Second) {
		t.Fatal("sleep should stop on SIGTERM")
	}
	if child.Running() || exits != 1 {
		t.Fatalf("running=%v exits=%d", child.Running(), exits)
	}
	if !child.Stop(time.Second) {
		t.Fatal("stopping a stopped child should succeed")
	}
}

func TestChildProcessKilledWhenItIgnoresTerminate(t *testing.T) {
	cmd := startShell(t, "trap '' TERM; while true; do sleep 0.1; done")
	time.Sleep(200 * time.Millisecond)
	child := watchChild(cmd, func(*childProcess) {})
	if child.Stop(300 * time.Millisecond) {
		t.Fatal("a child ignoring SIGTERM should be reported as killed")
	}
	if child.Running() {
		t.Fatal("child should be gone after the kill")
	}
}

func TestRestartKeepsTheNewProcessWhenTheOldOneExits(t *testing.T) {
	manager := NewBackendManager(t.TempDir(), false, nil)
	manager.watch(startShell(t, "exec sleep 30"), &manager.djangoProcess)
	old := manager.django()
	manager.watch(startShell(t, "exec sleep 30"), &manager.djangoProcess)
	replacement := manager.django()
	defer replacement.Stop(time.Second)

	old.Stop(5 * time.Second)
	if manager.django() != replacement {
		t.Fatal("the old process exiting cleared the new one")
	}

	manager.stopChild(&manager.djangoProcess, "Django server")
	if manager.django() != nil || replacement.Running() {
		t.Fatal("stopChild should stop the process and clear its slot")
	}
}

func TestShutdownStopsCommandsAndKeepsTheirOutput(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("needs a POSIX shell")
	}
	quick := exec.Command("/bin/sh", "-c", "for i in 1 2 3 4 5; do echo line$i; done")
	hideWindow(quick)
	stdout, _ := quick.StdoutPipe()
	owned, err := startOwnedChild(quick)
	if err != nil {
		t.Fatal(err)
	}
	output, _ := io.ReadAll(stdout)
	if err := owned.finish(quick, nil); err != nil {
		t.Fatal(err)
	}
	if strings.Count(string(output), "line") != 5 {
		t.Fatalf("output was cut short: %q", output)
	}

	long := exec.Command("/bin/sh", "-c", "exec sleep 60")
	hideWindow(long)
	running, err := startOwnedChild(long)
	if err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() { done <- running.finish(long, nil) }()
	if stopped := stopRunningChildren(2 * time.Second); stopped != 1 {
		t.Fatalf("stopped %d commands, want 1", stopped)
	}
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("the command was not stopped")
	}
}
