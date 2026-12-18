package services

import (
	"os"
	"os/exec"
	"sync"
	"time"
)

type childProcess struct {
	process *os.Process
	exited  chan struct{}
	err     error
}

var runningChildren = struct {
	sync.Mutex
	set map[*childProcess]struct{}
}{set: map[*childProcess]struct{}{}}

func registerChild(cmd *exec.Cmd) *childProcess {
	child := &childProcess{process: cmd.Process, exited: make(chan struct{})}
	runningChildren.Lock()
	runningChildren.set[child] = struct{}{}
	runningChildren.Unlock()
	return child
}

func (c *childProcess) finish(cmd *exec.Cmd, onExit func(*childProcess)) error {
	c.err = cmd.Wait()
	runningChildren.Lock()
	delete(runningChildren.set, c)
	runningChildren.Unlock()
	if onExit != nil {
		onExit(c)
	}
	close(c.exited)
	return c.err
}

func watchChild(cmd *exec.Cmd, onExit func(*childProcess)) *childProcess {
	child := registerChild(cmd)
	go child.finish(cmd, onExit)
	return child
}

func startOwnedChild(cmd *exec.Cmd) (*childProcess, error) {
	if err := cmd.Start(); err != nil {
		return nil, err
	}
	return registerChild(cmd), nil
}

func (c *childProcess) Pid() int {
	return c.process.Pid
}

func (c *childProcess) Running() bool {
	select {
	case <-c.exited:
		return false
	default:
		return true
	}
}

func (c *childProcess) Wait() error {
	<-c.exited
	return c.err
}

func (c *childProcess) Stop(grace time.Duration) bool {
	return c.StopAfterRepeat(0, grace)
}

func (c *childProcess) StopAfterRepeat(repeatAfter, grace time.Duration) bool {
	if !c.Running() {
		return true
	}
	if err := terminateTree(c.process); err != nil {
		killTree(c.process)
	}
	if repeatAfter > 0 {
		select {
		case <-c.exited:
			killRemainingGroup(c.process)
			return true
		case <-time.After(repeatAfter):
		}
		terminateTree(c.process)
	}
	select {
	case <-c.exited:
		killRemainingGroup(c.process)
		return true
	case <-time.After(grace):
	}
	killTree(c.process)
	select {
	case <-c.exited:
	case <-time.After(5 * time.Second):
	}
	return false
}

func stopRunningChildren(grace time.Duration, keep ...*childProcess) int {
	runningChildren.Lock()
	children := make([]*childProcess, 0, len(runningChildren.set))
	for child := range runningChildren.set {
		kept := false
		for _, other := range keep {
			kept = kept || other == child
		}
		if !kept {
			children = append(children, child)
		}
	}
	runningChildren.Unlock()

	var wg sync.WaitGroup
	for _, child := range children {
		wg.Add(1)
		go func(child *childProcess) {
			defer wg.Done()
			child.Stop(grace)
		}(child)
	}
	wg.Wait()
	return len(children)
}

func waitUntilReady(child *childProcess, ready func() bool, timeout, interval time.Duration) bool {
	deadline := time.Now().Add(timeout)
	for {
		if ready() {
			return true
		}
		if !child.Running() || time.Now().After(deadline) {
			return false
		}
		select {
		case <-child.exited:
			return ready()
		case <-time.After(interval):
		}
	}
}
