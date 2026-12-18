package main

import (
	"fmt"
	"log"
	"os"
	"strings"

	"github.com/noatgnu/cupcake-webgui/cupcake-wails/backend/models"
	"github.com/noatgnu/cupcake-webgui/cupcake-wails/backend/services"
	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"
)

type appUpdateServices struct {
	app *App
}

func (s *appUpdateServices) output(command string) func(string, bool) {
	return func(output string, isError bool) {
		level := "info"
		if isError {
			level = "error"
		}
		if s.app.wailsApp != nil {
			s.app.wailsApp.Event.Emit("backend-update:log", models.LogMessage{Message: output, Type: level})
		}
		log.Printf("[%s] %s", command, output)
	}
}

func (s *appUpdateServices) BackUp() (models.UpdateBackup, error) {
	a := s.app
	if a.backupManager == nil {
		return models.UpdateBackup{}, fmt.Errorf("backup manager not initialized")
	}
	backendDir := a.getBackendPath()
	if err := a.backupManager.CreateDatabaseBackup(backendDir, a.venvPath, s.output("dbbackup")); err != nil {
		return models.UpdateBackup{}, err
	}
	database, err := a.backupManager.LatestBackup("database")
	if err != nil {
		return models.UpdateBackup{}, err
	}
	if err := a.backupManager.CreateMediaBackup(backendDir, a.venvPath, s.output("mediabackup")); err != nil {
		return models.UpdateBackup{}, err
	}
	media, err := a.backupManager.LatestBackup("media")
	if err != nil {
		return models.UpdateBackup{}, err
	}
	return models.UpdateBackup{Database: database, Media: media}, nil
}

func (s *appUpdateServices) Stop() {
	a := s.app
	a.backendReady = false
	a.emitBackendState()
	if a.backendManager != nil {
		a.backendManager.StopServices()
	}
}

func (s *appUpdateServices) Start() error {
	a := s.app
	if err := a.bringUpBackend(false, a.restartPython()); err != nil {
		return err
	}
	a.emitBackendState()
	if a.mainWindow != nil {
		a.mainWindow.Reload()
	}
	return nil
}

func (s *appUpdateServices) Restore(backup models.UpdateBackup) error {
	a := s.app
	backendDir := a.getBackendPath()
	python := a.restartPython()
	if backup.Database != "" {
		if err := a.backupManager.RestoreDatabaseFrom(backendDir, python, backup.Database, s.output("dbrestore")); err != nil {
			return err
		}
	}
	if backup.Media != "" {
		if err := a.backupManager.RestoreMediaFrom(backendDir, python, backup.Media, s.output("mediarestore")); err != nil {
			return err
		}
	}
	return nil
}

func (a *App) restartPython() string {
	backendDir := a.getBackendPath()
	if services.NewBackendDownloader(nil).IsPortableBackend(backendDir) {
		return a.getPortablePythonPath(backendDir)
	}
	config := a.pythonManager.LoadConfig()
	if config.DistributionType == models.DistributionNative && config.VenvPath != "" {
		if _, err := os.Stat(config.VenvPath); err == nil {
			return config.VenvPath
		}
	}
	if config.PythonPath != "" {
		return config.PythonPath
	}
	return a.venvPath
}

func (a *App) emitBackendState() {
	if a.wailsApp != nil {
		a.wailsApp.Event.Emit("backend-update:status", a.GetBackendUpdateStatus())
	}
}

func (a *App) GetBackendUpdateStatus() models.BackendUpdateStatus {
	if a.backendUpdater == nil {
		return models.BackendUpdateStatus{CurrentVersion: "unknown"}
	}
	return a.backendUpdater.Status()
}

func (a *App) GetBackendReleases() ([]models.ReleaseInfo, error) {
	if a.backendUpdater == nil {
		return nil, fmt.Errorf("backend updater not initialized")
	}
	return a.backendUpdater.GetAvailableReleases()
}

func (a *App) CheckForBackendUpdates() (*models.UpdateInfo, error) {
	if a.backendUpdater == nil {
		return nil, fmt.Errorf("backend updater not initialized")
	}
	return a.backendUpdater.CheckForUpdates()
}

func (a *App) GetCurrentBackendVersion() string {
	if a.backendUpdater == nil {
		return "unknown"
	}
	return a.backendUpdater.CurrentVersion()
}

func (a *App) UpdateBackend(version string) error {
	if a.backendUpdater == nil {
		return fmt.Errorf("backend updater not initialized")
	}
	if strings.TrimSpace(version) == "" {
		return fmt.Errorf("choose a version to install")
	}
	if a.backendUpdater.Busy() {
		return services.ErrUpdateInProgress
	}
	go a.finishUpdate(func() (*models.UpdateResult, error) {
		return a.backendUpdater.Update(services.UpdateOptions{Version: version, PythonVersion: a.pythonManager.LoadConfig().PythonVersion})
	})
	return nil
}

func (a *App) RollbackBackend() error {
	if a.backendUpdater == nil {
		return fmt.Errorf("backend updater not initialized")
	}
	if a.backendUpdater.Busy() {
		return services.ErrUpdateInProgress
	}
	go a.finishUpdate(a.backendUpdater.Rollback)
	return nil
}

func (a *App) finishUpdate(run func() (*models.UpdateResult, error)) {
	result, err := run()
	if result == nil {
		result = &models.UpdateResult{}
		if err != nil {
			result.Message = err.Error()
		}
	}
	if err != nil {
		a.sendBackendLog(fmt.Sprintf("Backend update: %s", result.Message), "error")
	} else {
		a.sendBackendLog(result.Message, "success")
	}
	if a.wailsApp != nil {
		a.wailsApp.Event.Emit("backend-update:finished", result)
	}
	a.emitBackendState()
}

func (a *App) RestoreBackup(backupPath string) error {
	if a.backupManager == nil {
		return fmt.Errorf("backup manager not initialized")
	}
	if a.backendUpdater != nil && a.backendUpdater.Busy() {
		return services.ErrUpdateInProgress
	}
	backups, err := a.backupManager.ListBackups()
	if err != nil {
		return err
	}
	output := (&appUpdateServices{app: a}).output("restore")
	for _, backup := range backups {
		if backup.Path != backupPath {
			continue
		}
		switch backup.Type {
		case "database":
			return a.backupManager.RestoreDatabaseFrom(a.getBackendPath(), a.venvPath, backup.Path, output)
		case "media":
			return a.backupManager.RestoreMediaFrom(a.getBackendPath(), a.venvPath, backup.Path, output)
		default:
			return fmt.Errorf("%s is not a database or media backup", backup.Name)
		}
	}
	return fmt.Errorf("backup %s is not in the backup folder", backupPath)
}

func (a *App) OpenBackupUpdatePanel() {
	if a.backupUpdateWindow != nil {
		a.backupUpdateWindow.Focus()
		return
	}

	a.backupUpdateWindow = a.wailsApp.Window.NewWithOptions(application.WebviewWindowOptions{Name: "backup-update"})
	a.backupUpdateWindow.SetTitle("Backup and Update")
	a.backupUpdateWindow.SetSize(760, 640)
	a.backupUpdateWindow.SetMinSize(620, 520)
	a.backupUpdateWindow.SetURL("/setup/#/backup-update")

	a.backupUpdateWindow.OnWindowEvent(events.Common.WindowClosing, func(e *application.WindowEvent) {
		a.backupUpdateWindow = nil
	})

	a.backupUpdateWindow.Show()
}

func (a *App) CloseBackupUpdateWindow() {
	if a.backupUpdateWindow != nil {
		a.backupUpdateWindow.Close()
		a.backupUpdateWindow = nil
	}
}
