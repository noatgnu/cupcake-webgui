//go:build !windows

package services

import (
	"os"
	"os/exec"
	"strconv"
	"strings"
	"syscall"
)

func terminateTree(process *os.Process) error {
	if err := syscall.Kill(-process.Pid, syscall.SIGTERM); err != nil {
		return process.Signal(syscall.SIGTERM)
	}
	return nil
}

func killRemainingGroup(process *os.Process) {
	syscall.Kill(-process.Pid, syscall.SIGKILL)
}

func descendantPids(pid int) []int {
	output, err := exec.Command("pgrep", "-P", strconv.Itoa(pid)).Output()
	if err != nil {
		return nil
	}
	var found []int
	for _, field := range strings.Fields(string(output)) {
		if child, err := strconv.Atoi(field); err == nil {
			found = append(found, child)
			found = append(found, descendantPids(child)...)
		}
	}
	return found
}

func killTree(process *os.Process) {
	for _, pid := range descendantPids(process.Pid) {
		syscall.Kill(pid, syscall.SIGKILL)
	}
	if err := syscall.Kill(-process.Pid, syscall.SIGKILL); err != nil {
		process.Kill()
	}
}
