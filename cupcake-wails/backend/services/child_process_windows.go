//go:build windows

package services

import (
	"fmt"
	"os"
	"os/exec"
)

func terminateTree(process *os.Process) error {
	killTree(process)
	return nil
}

func killRemainingGroup(process *os.Process) {}

func killTree(process *os.Process) {
	cmd := exec.Command("taskkill", "/F", "/T", "/PID", fmt.Sprintf("%d", process.Pid))
	hideWindow(cmd)
	if err := cmd.Run(); err != nil {
		process.Kill()
	}
}
