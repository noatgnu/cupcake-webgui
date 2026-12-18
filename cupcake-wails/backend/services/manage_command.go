package services

import (
	"encoding/json"
	"os/exec"
	"runtime"
)

const windowsManageWrapper = `
import sys
import multiprocessing

_original_get_context = multiprocessing.get_context
def _patched_get_context(method=None):
    if method == 'fork':
        return _original_get_context('spawn')
    return _original_get_context(method)
multiprocessing.get_context = _patched_get_context

import runpy
sys.argv = ['manage.py'] + sys.argv[1:]
runpy.run_path('manage.py', run_name='__main__')
`

func manageCommand(pythonPath, managePy string, args ...string) *exec.Cmd {
	if runtime.GOOS == "windows" {
		return exec.Command(pythonPath, append([]string{"-c", windowsManageWrapper}, args...)...)
	}
	return exec.Command(pythonPath, append([]string{managePy}, args...)...)
}

func pythonString(value string) string {
	encoded, _ := json.Marshal(value)
	return string(encoded)
}
