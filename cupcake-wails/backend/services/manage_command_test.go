package services

import (
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
)

var awkwardValues = []string{
	`C:\Users\RUNNER~1\AppData\Local\Temp\backups\default.sqlite3`,
	`it's "quoted"`,
	"two\nlines",
	`ends with a backslash\`,
	"accents é and emoji 🧁",
	`'''; import os; os._exit(3) #`,
}

func findPython(t *testing.T) string {
	t.Helper()
	for _, name := range []string{"python3", "python"} {
		if path, err := exec.LookPath(name); err == nil {
			return path
		}
	}
	t.Skip("no Python on this machine")
	return ""
}

func TestManagementCommandArgumentsReachManagePyUnchanged(t *testing.T) {
	python := findPython(t)
	dir := t.TempDir()
	managePy := filepath.Join(dir, "manage.py")
	script := "import json, sys\nsys.stdout.write(json.dumps(sys.argv[1:]))\n"
	if err := os.WriteFile(managePy, []byte(script), 0644); err != nil {
		t.Fatal(err)
	}
	args := append([]string{"dbrestore", "--input-path"}, awkwardValues...)
	commands := map[string]*exec.Cmd{
		"this system":         manageCommand(python, managePy, args...),
		"the Windows wrapper": exec.Command(python, append([]string{"-c", windowsManageWrapper}, args...)...),
	}
	for name, cmd := range commands {
		cmd.Dir = dir
		output, err := cmd.Output()
		if err != nil {
			t.Fatalf("%s: manage.py failed: %v", name, err)
		}
		var received []string
		if err := json.Unmarshal(output, &received); err != nil {
			t.Fatalf("%s: manage.py printed %q: %v", name, output, err)
		}
		if len(received) != len(args) {
			t.Fatalf("%s: manage.py received %q, want %q", name, received, args)
		}
		for i := range args {
			if received[i] != args[i] {
				t.Errorf("%s: argument %d = %q, want %q", name, i, received[i], args[i])
			}
		}
	}
}

func TestPythonStringKeepsEveryValueIntact(t *testing.T) {
	python := findPython(t)
	for _, value := range awkwardValues {
		cmd := exec.Command(python, "-c", "import sys\nsys.stdout.buffer.write(("+pythonString(value)+").encode('utf-8'))")
		output, err := cmd.Output()
		if err != nil {
			t.Fatalf("Python could not read %q: %v", value, err)
		}
		if string(output) != value {
			t.Errorf("Python read %q, want %q", output, value)
		}
	}
}
