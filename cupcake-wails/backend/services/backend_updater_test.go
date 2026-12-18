package services

import (
	"errors"
	"os"
	"path/filepath"
	"testing"

	"github.com/noatgnu/cupcake-webgui/cupcake-wails/backend/models"
)

type fakeFetcher struct {
	portable    bool
	downloadErr error
	code        string
}

func (f *fakeFetcher) GetAvailableReleases() ([]models.ReleaseInfo, error) {
	return []models.ReleaseInfo{{Tag: "0.0.52"}, {Tag: "0.0.51"}}, nil
}

func (f *fakeFetcher) DownloadPortable(opts BackendDownloadOptions) error {
	if f.downloadErr != nil {
		return f.downloadErr
	}
	writeFiles(opts.DestPath, map[string]string{"manage.py": f.code, filepath.Join("python", "bin", "python3"): "new python"})
	return nil
}

func (f *fakeFetcher) DownloadSource(destPath string, ref string) error {
	if f.downloadErr != nil {
		return f.downloadErr
	}
	writeFiles(destPath, map[string]string{"manage.py": f.code, filepath.Join(".git", "HEAD"): ref})
	return nil
}

func (f *fakeFetcher) BackendExists(backendPath string) bool {
	_, err := os.Stat(filepath.Join(backendPath, "manage.py"))
	return err == nil
}

func (f *fakeFetcher) IsPortableBackend(backendPath string) bool {
	return f.portable
}

type fakeServices struct {
	backupErr error
	startErrs []error
	backup    models.UpdateBackup
	events    []string
	restored  []models.UpdateBackup
}

func (s *fakeServices) BackUp() (models.UpdateBackup, error) {
	s.events = append(s.events, "backup")
	return s.backup, s.backupErr
}

func (s *fakeServices) Stop() {
	s.events = append(s.events, "stop")
}

func (s *fakeServices) Start() error {
	s.events = append(s.events, "start")
	if len(s.startErrs) == 0 {
		return nil
	}
	err := s.startErrs[0]
	s.startErrs = s.startErrs[1:]
	return err
}

func (s *fakeServices) Restore(backup models.UpdateBackup) error {
	s.events = append(s.events, "restore")
	s.restored = append(s.restored, backup)
	return nil
}

func writeFiles(root string, files map[string]string) {
	for name, content := range files {
		path := filepath.Join(root, name)
		os.MkdirAll(filepath.Dir(path), 0755)
		os.WriteFile(path, []byte(content), 0600)
	}
}

func readFile(t *testing.T, path string) string {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read %s: %v", path, err)
	}
	return string(data)
}

var keptData = []string{
	filepath.Join("cupcake-vanilla", "cupcake_vanilla.db"),
	filepath.Join("cupcake-vanilla", "media", "uploads", "sample.raw"),
	filepath.Join("backups", "default-2026-12-17.sqlite3"),
}

func installedBackend(t *testing.T) (string, string) {
	t.Helper()
	userData := t.TempDir()
	backend := filepath.Join(userData, "backend")
	files := map[string]string{
		"manage.py": "old code",
		"VERSION":   "0.0.51\n",
		filepath.Join("cupcake_vanilla", "settings.py"): "old settings",
		filepath.Join("python", "bin", "python3"):       "old python",
	}
	for _, name := range keptData {
		files[name] = "data " + name
	}
	writeFiles(backend, files)
	return userData, backend
}

func newTestUpdater(userData string, fetcher *fakeFetcher, services *fakeServices) *BackendUpdater {
	fetcher.code = "new code"
	services.backup = models.UpdateBackup{Database: "db-before.sqlite3", Media: "media-before.tar"}
	return NewBackendUpdater(userData, fetcher, services)
}

func assertDataKept(t *testing.T, backend string) {
	t.Helper()
	for _, name := range keptData {
		if got := readFile(t, filepath.Join(backend, name)); got != "data "+name {
			t.Errorf("%s changed to %q", name, got)
		}
	}
}

func assertEvents(t *testing.T, services *fakeServices, want ...string) {
	t.Helper()
	if len(services.events) != len(want) {
		t.Fatalf("services saw %v, want %v", services.events, want)
	}
	for i := range want {
		if services.events[i] != want[i] {
			t.Fatalf("services saw %v, want %v", services.events, want)
		}
	}
}

func TestAnUpdateSwapsTheCodeAndKeepsTheData(t *testing.T) {
	userData, backend := installedBackend(t)
	services := &fakeServices{}
	updater := newTestUpdater(userData, &fakeFetcher{portable: true}, services)

	result, err := updater.Update(UpdateOptions{Version: "0.0.52"})
	if err != nil || !result.Success {
		t.Fatalf("update failed: %v %+v", err, result)
	}
	assertEvents(t, services, "backup", "stop", "start")
	if got := readFile(t, filepath.Join(backend, "manage.py")); got != "new code" {
		t.Errorf("manage.py = %q, want the new code", got)
	}
	if _, err := os.Stat(filepath.Join(backend, "cupcake_vanilla", "settings.py")); err == nil {
		t.Error("old code was left in the backend folder")
	}
	if updater.CurrentVersion() != "0.0.52" {
		t.Errorf("version = %s, want 0.0.52", updater.CurrentVersion())
	}
	assertDataKept(t, backend)
	if got := readFile(t, filepath.Join(userData, "backend-previous", "manage.py")); got != "old code" {
		t.Errorf("previous version holds %q, want the old code", got)
	}
	status := updater.Status()
	if !status.CanRollBack || status.LastUpdate == nil || status.LastUpdate.PreviousVersion != "0.0.51" || status.LastUpdate.Backup.Database != "db-before.sqlite3" {
		t.Errorf("status after the update = %+v", status)
	}
	if _, err := os.Stat(filepath.Join(userData, "backend-staging")); err == nil {
		t.Error("the staging folder was left behind")
	}
}

func TestASourceInstallIsUpdatedFromSource(t *testing.T) {
	userData, backend := installedBackend(t)
	updater := newTestUpdater(userData, &fakeFetcher{portable: false}, &fakeServices{})

	if _, err := updater.Update(UpdateOptions{Version: "0.0.52"}); err != nil {
		t.Fatal(err)
	}
	if got := readFile(t, filepath.Join(backend, ".git", "HEAD")); got != "0.0.52" {
		t.Errorf("source checkout is at %q, want 0.0.52", got)
	}
	if updater.CurrentVersion() != "0.0.52" {
		t.Errorf("version = %s, want 0.0.52", updater.CurrentVersion())
	}
}

func TestAFailedDownloadChangesNothing(t *testing.T) {
	userData, backend := installedBackend(t)
	services := &fakeServices{}
	updater := newTestUpdater(userData, &fakeFetcher{portable: true, downloadErr: errors.New("offline")}, services)

	result, err := updater.Update(UpdateOptions{Version: "0.0.52"})
	if err == nil || result.Success {
		t.Fatal("the update reported success without a download")
	}
	assertEvents(t, services)
	if got := readFile(t, filepath.Join(backend, "manage.py")); got != "old code" {
		t.Errorf("manage.py = %q, want the old code", got)
	}
	if updater.Status().CanRollBack {
		t.Error("a failed download offered a rollback")
	}
}

func TestAFailedBackupKeepsTheBackendRunning(t *testing.T) {
	userData, backend := installedBackend(t)
	services := &fakeServices{backupErr: errors.New("disk full")}
	updater := newTestUpdater(userData, &fakeFetcher{portable: true}, services)

	if _, err := updater.Update(UpdateOptions{Version: "0.0.52"}); err == nil {
		t.Fatal("the update went ahead without a backup")
	}
	assertEvents(t, services, "backup")
	if got := readFile(t, filepath.Join(backend, "manage.py")); got != "old code" {
		t.Errorf("manage.py = %q, want the old code", got)
	}
}

func TestAVersionThatDoesNotStartIsRolledBack(t *testing.T) {
	userData, backend := installedBackend(t)
	services := &fakeServices{startErrs: []error{errors.New("migration failed")}}
	updater := newTestUpdater(userData, &fakeFetcher{portable: true}, services)

	result, err := updater.Update(UpdateOptions{Version: "0.0.52"})
	if err == nil || result.Success || !result.RolledBack {
		t.Fatalf("result = %+v, err = %v; want a rolled back failure", result, err)
	}
	assertEvents(t, services, "backup", "stop", "start", "stop", "restore", "start")
	if services.restored[0].Database != "db-before.sqlite3" {
		t.Errorf("restored %+v, want the backup made before the update", services.restored[0])
	}
	if got := readFile(t, filepath.Join(backend, "manage.py")); got != "old code" {
		t.Errorf("manage.py = %q, want the old code back", got)
	}
	if updater.CurrentVersion() != "0.0.51" {
		t.Errorf("version = %s, want 0.0.51", updater.CurrentVersion())
	}
	assertDataKept(t, backend)
	if updater.Status().CanRollBack {
		t.Error("a rollback is still offered after rolling back")
	}
}

func TestRollingBackRestoresTheEarlierVersionAndItsData(t *testing.T) {
	userData, backend := installedBackend(t)
	services := &fakeServices{}
	updater := newTestUpdater(userData, &fakeFetcher{portable: true}, services)
	if _, err := updater.Update(UpdateOptions{Version: "0.0.52"}); err != nil {
		t.Fatal(err)
	}
	services.events = nil

	result, err := updater.Rollback()
	if err != nil || !result.Success {
		t.Fatalf("rollback failed: %v %+v", err, result)
	}
	assertEvents(t, services, "stop", "stop", "restore", "start")
	if got := readFile(t, filepath.Join(backend, "manage.py")); got != "old code" {
		t.Errorf("manage.py = %q, want the old code", got)
	}
	if got := readFile(t, filepath.Join(backend, "python", "bin", "python3")); got != "old python" {
		t.Errorf("python = %q, want the old bundled python", got)
	}
	assertDataKept(t, backend)
	if updater.CurrentVersion() != "0.0.51" {
		t.Errorf("version = %s, want 0.0.51", updater.CurrentVersion())
	}
	if updater.Status().CanRollBack {
		t.Error("a second rollback is offered")
	}
	if _, err := updater.Rollback(); err == nil {
		t.Error("rolling back twice did not fail")
	}
}

func TestOnlyOneUpdateRunsAtATime(t *testing.T) {
	userData, _ := installedBackend(t)
	updater := newTestUpdater(userData, &fakeFetcher{portable: true}, &fakeServices{})
	if err := updater.begin(); err != nil {
		t.Fatal(err)
	}
	if _, err := updater.Update(UpdateOptions{Version: "0.0.52"}); !errors.Is(err, ErrUpdateInProgress) {
		t.Errorf("second update returned %v, want ErrUpdateInProgress", err)
	}
	if _, err := updater.Rollback(); !errors.Is(err, ErrUpdateInProgress) {
		t.Errorf("rollback during an update returned %v, want ErrUpdateInProgress", err)
	}
	if !updater.Status().Busy {
		t.Error("status does not show the running update")
	}
}
