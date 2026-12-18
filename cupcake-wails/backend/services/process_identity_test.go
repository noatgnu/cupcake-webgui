package services

import (
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

func TestProcessMarkersIncludeTheFrameworkPythonApp(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("Python.framework is a macOS layout")
	}
	root := t.TempDir()
	framework := filepath.Join(root, "Library", "Frameworks", "Python.framework", "Versions", "3.14")
	os.MkdirAll(filepath.Join(framework, "bin"), 0755)
	interpreter := filepath.Join(framework, "bin", "python3.14")
	os.WriteFile(interpreter, []byte{}, 0755)
	venvPython := filepath.Join(root, "venv", "bin", "python")
	os.MkdirAll(filepath.Dir(venvPython), 0755)
	if err := os.Symlink(interpreter, venvPython); err != nil {
		t.Skip("symbolic links are not available")
	}

	markers := ProcessMarkers(venvPython)
	resolvedFramework, _ := filepath.EvalSymlinks(framework)
	app := resolvedFramework + "/Resources/Python.app/Contents/MacOS/Python"
	if len(markers) != 3 || markers[0] != venvPython || markers[2] != app {
		t.Fatalf("markers = %v", markers)
	}
	description := app + " -m uvicorn cupcake_vanilla.asgi_wails:application --port 8000"
	matched := false
	for _, marker := range markers {
		matched = matched || DescriptionMatches(description, marker)
	}
	if !matched {
		t.Fatal("the Python.app process should match the venv interpreter")
	}
}

func TestProcessMarkersForAnOrdinaryExecutable(t *testing.T) {
	path := filepath.Join(t.TempDir(), "valkey-server")
	os.WriteFile(path, []byte{}, 0755)
	markers := ProcessMarkers(path)
	if markers[0] != path {
		t.Fatalf("markers = %v", markers)
	}
	for _, marker := range markers {
		if filepath.Base(marker) == "Python" {
			t.Fatalf("unexpected framework marker in %v", markers)
		}
	}
}
