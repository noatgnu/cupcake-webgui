package services

import (
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/noatgnu/cupcake-webgui/cupcake-wails/backend/models"
)

type BackendFetcher interface {
	GetAvailableReleases() ([]models.ReleaseInfo, error)
	DownloadPortable(opts BackendDownloadOptions) error
	DownloadSource(destPath string, ref string) error
	BackendExists(backendPath string) bool
	IsPortableBackend(backendPath string) bool
}

type UpdateServices interface {
	BackUp() (models.UpdateBackup, error)
	Stop()
	Start() error
	Restore(backup models.UpdateBackup) error
}

type BackendUpdater struct {
	fetcher      BackendFetcher
	services     UpdateServices
	userDataPath string
	mu           sync.Mutex
	busy         bool
	logCallback  func(message string, level string)
	now          func() time.Time
}

type UpdateOptions struct {
	Version       string
	PythonVersion string
}

var ErrUpdateInProgress = errors.New("a backend update or rollback is already running")

func NewBackendUpdater(userDataPath string, fetcher BackendFetcher, services UpdateServices) *BackendUpdater {
	return &BackendUpdater{
		fetcher:      fetcher,
		services:     services,
		userDataPath: userDataPath,
		now:          time.Now,
	}
}

func (u *BackendUpdater) SetLogCallback(callback func(message string, level string)) {
	u.logCallback = callback
}

func (u *BackendUpdater) log(message string, level string) {
	log.Printf("[BackendUpdater] [%s] %s", level, message)
	if u.logCallback != nil {
		u.logCallback(message, level)
	}
}

func (u *BackendUpdater) backendPath() string {
	return filepath.Join(u.userDataPath, "backend")
}

func (u *BackendUpdater) stagingPath() string {
	return filepath.Join(u.userDataPath, "backend-staging")
}

func (u *BackendUpdater) previousPath() string {
	return filepath.Join(u.userDataPath, "backend-previous")
}

func (u *BackendUpdater) recordPath() string {
	return filepath.Join(u.userDataPath, "backend-update.json")
}

func (u *BackendUpdater) begin() error {
	u.mu.Lock()
	defer u.mu.Unlock()
	if u.busy {
		return ErrUpdateInProgress
	}
	u.busy = true
	return nil
}

func (u *BackendUpdater) finish() {
	u.mu.Lock()
	u.busy = false
	u.mu.Unlock()
}

func (u *BackendUpdater) Busy() bool {
	u.mu.Lock()
	defer u.mu.Unlock()
	return u.busy
}

func (u *BackendUpdater) CurrentVersion() string {
	return versionOf(u.backendPath())
}

func versionOf(backendPath string) string {
	data, err := os.ReadFile(filepath.Join(backendPath, "VERSION"))
	if err == nil {
		if version := strings.TrimSpace(string(data)); version != "" {
			return version
		}
	}
	if _, err := os.Stat(filepath.Join(backendPath, ".git")); err == nil {
		return "dev"
	}
	return "unknown"
}

func (u *BackendUpdater) Status() models.BackendUpdateStatus {
	record := u.LastUpdate()
	return models.BackendUpdateStatus{
		CurrentVersion: u.CurrentVersion(),
		Portable:       u.fetcher != nil && u.fetcher.IsPortableBackend(u.backendPath()),
		Busy:           u.Busy(),
		LastUpdate:     record,
		CanRollBack:    record != nil && u.fetcher != nil && u.fetcher.BackendExists(u.previousPath()),
	}
}

func (u *BackendUpdater) LastUpdate() *models.UpdateRecord {
	data, err := os.ReadFile(u.recordPath())
	if err != nil {
		return nil
	}
	var record models.UpdateRecord
	if json.Unmarshal(data, &record) != nil {
		return nil
	}
	return &record
}

func (u *BackendUpdater) saveRecord(record models.UpdateRecord) error {
	data, err := json.MarshalIndent(record, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(u.recordPath(), data, 0600)
}

func (u *BackendUpdater) GetAvailableReleases() ([]models.ReleaseInfo, error) {
	return u.fetcher.GetAvailableReleases()
}

func (u *BackendUpdater) CheckForUpdates() (*models.UpdateInfo, error) {
	u.log("Checking for backend updates...", "info")

	releases, err := u.fetcher.GetAvailableReleases()
	if err != nil {
		return nil, fmt.Errorf("failed to fetch releases: %w", err)
	}

	currentVersion := u.CurrentVersion()
	if len(releases) == 0 {
		return &models.UpdateInfo{CurrentVersion: currentVersion, Message: "No releases found"}, nil
	}

	latest := releases[0]
	available := latest.Tag != "" && currentVersion != latest.Tag
	message := fmt.Sprintf("Backend is up to date (version %s)", currentVersion)
	if available {
		message = fmt.Sprintf("Update available: %s -> %s", currentVersion, latest.Tag)
	}
	return &models.UpdateInfo{
		UpdateAvailable: available,
		CurrentVersion:  currentVersion,
		LatestVersion:   latest.Tag,
		LatestName:      latest.Name,
		PublishedAt:     latest.PublishedAt,
		HasPortable:     latest.HasPortable,
		Message:         message,
	}, nil
}

func (u *BackendUpdater) Update(opts UpdateOptions) (*models.UpdateResult, error) {
	if opts.Version == "" {
		return nil, fmt.Errorf("choose a version to install")
	}
	if err := u.begin(); err != nil {
		return nil, err
	}
	defer u.finish()

	backendPath := u.backendPath()
	result := &models.UpdateResult{PreviousVersion: u.CurrentVersion(), NewVersion: opts.Version}
	fail := func(err error, format string, args ...any) (*models.UpdateResult, error) {
		result.Message = fmt.Sprintf(format, args...)
		u.log(result.Message, "error")
		return result, err
	}

	u.log(fmt.Sprintf("Downloading backend %s while the current one keeps running...", opts.Version), "info")
	if err := u.stage(opts); err != nil {
		os.RemoveAll(u.stagingPath())
		return fail(err, "The download failed, nothing was changed: %v", err)
	}

	u.log("Backing up the database and files...", "info")
	backup, err := u.services.BackUp()
	if err != nil {
		os.RemoveAll(u.stagingPath())
		return fail(err, "The backup failed, nothing was changed: %v", err)
	}
	result.BackupCreated = true

	u.log("Stopping the backend...", "info")
	u.services.Stop()

	if err := os.RemoveAll(u.previousPath()); err != nil {
		u.restartAfterFailure()
		os.RemoveAll(u.stagingPath())
		return fail(err, "Could not clear the previous version folder, nothing was changed: %v", err)
	}
	if err := moveCode(backendPath, u.previousPath()); err != nil {
		moveCode(u.previousPath(), backendPath)
		u.restartAfterFailure()
		os.RemoveAll(u.stagingPath())
		return fail(err, "Could not set the current version aside, nothing was changed: %v", err)
	}
	if err := moveCode(u.stagingPath(), backendPath); err != nil {
		u.putBack()
		u.restartAfterFailure()
		os.RemoveAll(u.stagingPath())
		return fail(err, "Could not install the new version, the previous one was put back: %v", err)
	}
	os.RemoveAll(u.stagingPath())

	record := models.UpdateRecord{
		PreviousVersion: result.PreviousVersion,
		NewVersion:      opts.Version,
		Backup:          backup,
		UpdatedAt:       u.now().UTC().Format(time.RFC3339),
	}
	if err := u.saveRecord(record); err != nil {
		u.log(fmt.Sprintf("Could not record the update: %v", err), "warning")
	}

	u.log(fmt.Sprintf("Starting backend %s...", opts.Version), "info")
	if err := u.services.Start(); err != nil {
		u.log(fmt.Sprintf("Backend %s did not start: %v. Rolling back...", opts.Version, err), "error")
		if rollbackErr := u.rollBack(record); rollbackErr != nil {
			return fail(rollbackErr, "Backend %s did not start (%v), and rolling back failed too: %v", opts.Version, err, rollbackErr)
		}
		result.RolledBack = true
		return fail(err, "Backend %s did not start (%v). Version %s and its data were restored.", opts.Version, err, result.PreviousVersion)
	}

	result.Success = true
	result.Message = fmt.Sprintf("Updated the backend from %s to %s", result.PreviousVersion, opts.Version)
	u.log(result.Message, "success")
	return result, nil
}

func (u *BackendUpdater) stage(opts UpdateOptions) error {
	staging := u.stagingPath()
	if err := os.RemoveAll(staging); err != nil {
		return err
	}
	if u.fetcher.IsPortableBackend(u.backendPath()) {
		if err := u.fetcher.DownloadPortable(BackendDownloadOptions{
			Version:       opts.Version,
			IsPortable:    true,
			PythonVersion: opts.PythonVersion,
			DestPath:      staging,
		}); err != nil {
			return err
		}
	} else if err := u.fetcher.DownloadSource(staging, opts.Version); err != nil {
		return err
	}
	if !u.fetcher.BackendExists(staging) {
		return fmt.Errorf("the download of %s does not contain a backend", opts.Version)
	}
	if versionOf(staging) == "unknown" || versionOf(staging) == "dev" {
		if err := os.WriteFile(filepath.Join(staging, "VERSION"), []byte(opts.Version+"\n"), 0644); err != nil {
			return err
		}
	}
	return nil
}

func (u *BackendUpdater) putBack() {
	discard := filepath.Join(u.userDataPath, "backend-discarded")
	os.RemoveAll(discard)
	if err := moveCode(u.backendPath(), discard); err != nil {
		u.log(fmt.Sprintf("Could not move the new version aside: %v", err), "error")
	}
	if err := moveCode(u.previousPath(), u.backendPath()); err != nil {
		u.log(fmt.Sprintf("Could not put the previous version back: %v", err), "error")
	}
	os.RemoveAll(discard)
	os.RemoveAll(u.previousPath())
}

func (u *BackendUpdater) restartAfterFailure() {
	if err := u.services.Start(); err != nil {
		u.log(fmt.Sprintf("The backend did not start again: %v", err), "error")
	}
}

func (u *BackendUpdater) Rollback() (*models.UpdateResult, error) {
	if err := u.begin(); err != nil {
		return nil, err
	}
	defer u.finish()

	record := u.LastUpdate()
	if record == nil || !u.fetcher.BackendExists(u.previousPath()) {
		return nil, fmt.Errorf("there is no earlier version to go back to")
	}
	result := &models.UpdateResult{PreviousVersion: u.CurrentVersion(), NewVersion: record.PreviousVersion}

	u.log(fmt.Sprintf("Going back to backend %s...", record.PreviousVersion), "info")
	u.services.Stop()
	if err := u.rollBack(*record); err != nil {
		result.Message = fmt.Sprintf("Going back to %s failed: %v", record.PreviousVersion, err)
		u.log(result.Message, "error")
		return result, err
	}
	result.Success = true
	result.RolledBack = true
	result.Message = fmt.Sprintf("Went back to backend %s and restored the data from before the update", record.PreviousVersion)
	u.log(result.Message, "success")
	return result, nil
}

func (u *BackendUpdater) rollBack(record models.UpdateRecord) error {
	u.services.Stop()
	u.putBack()
	if !u.fetcher.BackendExists(u.backendPath()) {
		return fmt.Errorf("the previous version could not be put back")
	}

	u.log("Restoring the data from before the update...", "info")
	restoreErr := u.services.Restore(record.Backup)
	if restoreErr != nil {
		u.log(fmt.Sprintf("Restoring the data failed: %v", restoreErr), "error")
	}
	os.Remove(u.recordPath())

	u.log(fmt.Sprintf("Starting backend %s...", record.PreviousVersion), "info")
	if err := u.services.Start(); err != nil {
		return fmt.Errorf("backend %s did not start: %w", record.PreviousVersion, err)
	}
	if restoreErr != nil {
		return fmt.Errorf("the previous version is running, but its data was not restored: %w", restoreErr)
	}
	return nil
}

func moveCode(from, to string) error {
	entries, err := os.ReadDir(from)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(to, 0755); err != nil {
		return err
	}
	preserved := PreservedBackendEntries(from)
	for _, entry := range entries {
		name := entry.Name()
		if isPreserved(name, preserved) {
			continue
		}
		if err := os.Rename(filepath.Join(from, name), filepath.Join(to, name)); err != nil {
			return err
		}
	}
	return nil
}

func isPreserved(name string, preserved []string) bool {
	for _, prefix := range preserved {
		if name == prefix || strings.HasPrefix(name, prefix) {
			return true
		}
	}
	return false
}

func PreservedBackendEntries(backendPath string) []string {
	return []string{
		filepath.Base(BackendDataDir(backendPath)),
		"db.",
		"media",
		"backups",
		".env",
	}
}
