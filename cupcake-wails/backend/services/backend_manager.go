package services

import (
	"bufio"
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"log"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/noatgnu/cupcake-webgui/cupcake-wails/backend/models"
)

type BackendManager struct {
	userDataPath     string
	isDev            bool
	redisManager     *RedisManager
	backendPort      int
	processMu        sync.Mutex
	djangoProcess    *childProcess
	rqProcess        *childProcess
	logCallback      func(message string, msgType string)
	statusCallback   func(service, status, message string)
	progressCallback func(progress CommandProgress)
	tracker          *ProcessTracker
	launcherSecret   string
	signIn           models.SignInSettings
	backupDirMu      sync.Mutex
	backupDir        string
}

func NewBackendManager(userDataPath string, isDev bool, redisManager *RedisManager) *BackendManager {
	return &BackendManager{
		userDataPath:   userDataPath,
		isDev:          isDev,
		redisManager:   redisManager,
		backendPort:    8000,
		launcherSecret: newLauncherSecret(),
		signIn:         DefaultSignInSettings(),
	}
}

func newLauncherSecret() string {
	buffer := make([]byte, 32)
	if _, err := rand.Read(buffer); err != nil {
		panic(fmt.Sprintf("no randomness for the launcher secret: %v", err))
	}
	return hex.EncodeToString(buffer)
}

// SetProcessTracker records every process the manager starts in tracker.
func (b *BackendManager) SetProcessTracker(tracker *ProcessTracker) {
	b.tracker = tracker
}

// SetSignInSettings sets the sign-in settings the backend is started with.
func (b *BackendManager) SetSignInSettings(settings models.SignInSettings) {
	b.signIn = settings
}

// LauncherSecret is the secret the backend accepts for the launcher's automatic sign-in during this launch.
func (b *BackendManager) LauncherSecret() string {
	return b.launcherSecret
}

func (b *BackendManager) track(process *os.Process, processType, executable string) {
	if b.tracker != nil {
		b.tracker.TrackProcess(process.Pid, processType, executable)
	}
}

func (b *BackendManager) untrack(process *os.Process) {
	if b.tracker != nil {
		b.tracker.UntrackProcess(process.Pid)
	}
}

func (b *BackendManager) django() *childProcess {
	b.processMu.Lock()
	defer b.processMu.Unlock()
	return b.djangoProcess
}

func (b *BackendManager) rqWorker() *childProcess {
	b.processMu.Lock()
	defer b.processMu.Unlock()
	return b.rqProcess
}

func (b *BackendManager) watch(cmd *exec.Cmd, slot **childProcess) {
	b.processMu.Lock()
	defer b.processMu.Unlock()
	*slot = watchChild(cmd, func(child *childProcess) {
		b.untrack(child.process)
		b.processMu.Lock()
		if *slot == child {
			*slot = nil
		}
		b.processMu.Unlock()
	})
}

func (b *BackendManager) stopChild(slot **childProcess, name string) {
	b.processMu.Lock()
	child := *slot
	b.processMu.Unlock()
	if child == nil {
		return
	}
	repeatAfter := time.Duration(0)
	if slot == &b.rqProcess {
		repeatAfter = 3 * time.Second
	}
	b.log(fmt.Sprintf("Stopping %s...", name), "info")
	if child.StopAfterRepeat(repeatAfter, 10*time.Second) {
		b.log(fmt.Sprintf("%s stopped", name), "success")
	} else {
		b.log(fmt.Sprintf("%s forcefully killed", name), "warning")
	}
	b.processMu.Lock()
	if *slot == child {
		*slot = nil
	}
	b.processMu.Unlock()
}

func (b *BackendManager) SetProgressCallback(callback func(progress CommandProgress)) {
	b.progressCallback = callback
}

func (b *BackendManager) SetLogCallback(callback func(message string, msgType string)) {
	b.logCallback = callback
}

func (b *BackendManager) SetStatusCallback(callback func(service, status, message string)) {
	b.statusCallback = callback
}

func (b *BackendManager) log(message, msgType string) {
	log.Printf("[BackendManager] [%s] %s", msgType, message)
	if b.logCallback != nil {
		b.logCallback(message, msgType)
	}
}

func (b *BackendManager) GetBackendPort() int {
	return b.backendPort
}

func (b *BackendManager) RunMigrations(backendDir, pythonPath string) error {
	b.log("Running Django migrations...", "info")

	managePy := filepath.Join(backendDir, "manage.py")

	var cmd *exec.Cmd
	if runtime.GOOS == "windows" {
		wrapperScript := `
import sys
import multiprocessing

_original_get_context = multiprocessing.get_context
def _patched_get_context(method=None):
    if method == 'fork':
        return _original_get_context('spawn')
    return _original_get_context(method)
multiprocessing.get_context = _patched_get_context

import runpy
sys.argv = ['manage.py', 'migrate', '--no-input']
runpy.run_path('manage.py', run_name='__main__')
`
		cmd = exec.Command(pythonPath, "-c", wrapperScript)
	} else {
		cmd = exec.Command(pythonPath, managePy, "migrate", "--no-input")
	}
	cmd.Dir = backendDir
	cmd.Env = b.getBackendEnv(backendDir)
	hideWindow(cmd)

	output, err := cmd.CombinedOutput()
	if err != nil {
		b.log(fmt.Sprintf("Migration error: %s", string(output)), "error")
		return fmt.Errorf("migration failed: %w", err)
	}

	b.log("Migrations completed successfully", "success")
	return nil
}

func (b *BackendManager) CollectStaticFiles(backendDir, pythonPath string) error {
	b.log("Collecting static files...", "info")

	managePy := filepath.Join(backendDir, "manage.py")

	var cmd *exec.Cmd
	if runtime.GOOS == "windows" {
		wrapperScript := `
import sys
import multiprocessing

_original_get_context = multiprocessing.get_context
def _patched_get_context(method=None):
    if method == 'fork':
        return _original_get_context('spawn')
    return _original_get_context(method)
multiprocessing.get_context = _patched_get_context

import runpy
sys.argv = ['manage.py', 'collectstatic', '--no-input']
runpy.run_path('manage.py', run_name='__main__')
`
		cmd = exec.Command(pythonPath, "-c", wrapperScript)
	} else {
		cmd = exec.Command(pythonPath, managePy, "collectstatic", "--no-input")
	}
	cmd.Dir = backendDir
	cmd.Env = b.getBackendEnv(backendDir)
	hideWindow(cmd)

	output, err := cmd.CombinedOutput()
	if err != nil {
		b.log(fmt.Sprintf("Collectstatic warning: %s", string(output)), "warning")
		return nil
	}

	b.log("Static files collected", "success")
	return nil
}

func (b *BackendManager) StartRedisServer() error {
	if b.redisManager == nil {
		return fmt.Errorf("redis manager not initialized")
	}
	return b.redisManager.StartRedis()
}

// BackendDataDir is where the backend's Wails settings keep their database and media,
// derived from WAILS_APP_DATA.
func BackendDataDir(backendDir string) string {
	return filepath.Join(backendDir, "cupcake-vanilla")
}

// MediaRoot is the MEDIA_ROOT the Django backend running from backendDir stores files under.
func MediaRoot(backendDir string) string {
	return filepath.Join(BackendDataDir(backendDir), "media")
}

func (b *BackendManager) StartDjangoServer(backendDir, pythonPath string) error {
	b.log("Starting Django server...", "info")

	if child := b.django(); child != nil && child.Running() {
		b.log("Django already running", "warning")
		return nil
	}

	availablePort := b.findAvailablePort(b.backendPort)
	b.backendPort = availablePort

	var cmd *exec.Cmd
	if runtime.GOOS == "windows" {
		wrapperScript := fmt.Sprintf(`
import sys
import multiprocessing

_original_get_context = multiprocessing.get_context
def _patched_get_context(method=None):
    if method == 'fork':
        return _original_get_context('spawn')
    return _original_get_context(method)
multiprocessing.get_context = _patched_get_context

import uvicorn
uvicorn.run(
    'cupcake_vanilla.asgi_wails:application',
    host='127.0.0.1',
    port=%d,
    workers=1,
)
`, availablePort)
		cmd = exec.Command(pythonPath, "-c", wrapperScript)
	} else {
		cmd = exec.Command(pythonPath, "-m", "uvicorn",
			"cupcake_vanilla.asgi_wails:application",
			"--host", "127.0.0.1",
			"--port", fmt.Sprintf("%d", availablePort),
			"--workers", "1",
		)
	}

	cmd.Dir = backendDir
	cmd.Env = b.getBackendEnv(backendDir)
	hideWindow(cmd)

	stdout, _ := cmd.StdoutPipe()
	stderr, _ := cmd.StderrPipe()

	if err := cmd.Start(); err != nil {
		return fmt.Errorf("failed to start Django: %w", err)
	}

	b.track(cmd.Process, "django", pythonPath)

	go func() {
		scanner := bufio.NewScanner(stdout)
		for scanner.Scan() {
			b.log(scanner.Text(), "info")
		}
	}()

	go func() {
		scanner := bufio.NewScanner(stderr)
		for scanner.Scan() {
			b.log(scanner.Text(), "error")
		}
	}()

	b.watch(cmd, &b.djangoProcess)

	maxRetries := 10
	for i := 0; i < maxRetries; i++ {
		time.Sleep(time.Second)
		if b.IsDjangoRunning() {
			b.log(fmt.Sprintf("Django server started on port %d", availablePort), "success")
			return nil
		}
		b.log(fmt.Sprintf("Waiting for Django server to start (attempt %d/%d)...", i+1, maxRetries), "info")
	}

	return fmt.Errorf("Django server failed to start after %d attempts", maxRetries)
}

func (b *BackendManager) StartRQWorker(backendDir, pythonPath string) error {
	b.log("Starting RQ worker...", "info")

	if child := b.rqWorker(); child != nil && child.Running() {
		b.log("RQ worker already running", "warning")
		return nil
	}

	managePy := filepath.Join(backendDir, "manage.py")

	var cmd *exec.Cmd
	if runtime.GOOS == "windows" {
		wrapperScript := `
import sys
import multiprocessing

_original_get_context = multiprocessing.get_context
def _patched_get_context(method=None):
    if method == 'fork':
        return _original_get_context('spawn')
    return _original_get_context(method)
multiprocessing.get_context = _patched_get_context

import runpy
sys.argv = ['manage.py', 'rqworker', 'default', 'high', 'low']
runpy.run_path('manage.py', run_name='__main__')
`
		cmd = exec.Command(pythonPath, "-c", wrapperScript)
	} else {
		cmd = exec.Command(pythonPath, managePy, "rqworker", "default", "high", "low")
	}
	cmd.Dir = backendDir
	cmd.Env = b.getBackendEnv(backendDir)
	hideWindow(cmd)

	stdout, _ := cmd.StdoutPipe()
	stderr, _ := cmd.StderrPipe()

	if err := cmd.Start(); err != nil {
		return fmt.Errorf("failed to start RQ worker: %w", err)
	}

	b.track(cmd.Process, "rqworker", pythonPath)

	go func() {
		scanner := bufio.NewScanner(stdout)
		for scanner.Scan() {
			b.log(fmt.Sprintf("[RQ] %s", scanner.Text()), "info")
		}
	}()

	go func() {
		scanner := bufio.NewScanner(stderr)
		for scanner.Scan() {
			b.log(fmt.Sprintf("[RQ] %s", scanner.Text()), "error")
		}
	}()

	b.watch(cmd, &b.rqProcess)

	time.Sleep(time.Second)

	b.log("RQ worker started", "success")
	return nil
}

func (b *BackendManager) StopServices() {
	b.log("Stopping all services...", "info")

	b.stopChild(&b.rqProcess, "RQ worker")
	b.stopChild(&b.djangoProcess, "Django server")

	var redis *childProcess
	if b.redisManager != nil {
		redis = b.redisManager.redis()
	}
	if stopped := stopRunningChildren(10*time.Second, redis); stopped > 0 {
		b.log(fmt.Sprintf("Stopped %d running command(s)", stopped), "info")
	}

	if b.redisManager != nil {
		b.redisManager.StopRedis()
	}

	b.log("All services stopped", "success")
}

func (b *BackendManager) IsDjangoRunning() bool {
	conn, err := net.DialTimeout("tcp", fmt.Sprintf("127.0.0.1:%d", b.backendPort), time.Second)
	if err != nil {
		return false
	}
	conn.Close()
	return true
}

func (b *BackendManager) findAvailablePort(startPort int) int {
	for port := startPort; port < startPort+100; port++ {
		conn, err := net.DialTimeout("tcp", fmt.Sprintf("127.0.0.1:%d", port), 100*time.Millisecond)
		if err != nil {
			return port
		}
		conn.Close()
	}
	return startPort
}

func (b *BackendManager) SetBackupDir(dir string) {
	b.backupDirMu.Lock()
	defer b.backupDirMu.Unlock()
	b.backupDir = dir
}

func (b *BackendManager) backupLocation(backendDir string) string {
	b.backupDirMu.Lock()
	defer b.backupDirMu.Unlock()
	if b.backupDir != "" {
		return b.backupDir
	}
	return filepath.Join(backendDir, "backups")
}

func (b *BackendManager) getBackendEnv(backendDir string) []string {
	env := os.Environ()

	mediaPath := MediaRoot(backendDir)
	backupPath := b.backupLocation(backendDir)

	debugValue := "false"
	if b.isDev {
		debugValue = "true"
	}

	customEnv := map[string]string{
		"DJANGO_SETTINGS_MODULE":        "cupcake_vanilla.settings_wails",
		"DEBUG":                         debugValue,
		"WAILS_DEBUG":                   debugValue,
		"ALLOWED_HOSTS":                 "localhost,127.0.0.1",
		"REDIS_URL":                     b.redisManager.GetRedisURL(),
		"REDIS_HOST":                    "localhost",
		"REDIS_PORT":                    fmt.Sprintf("%d", b.redisManager.GetRedisPort()),
		"WAILS_APP_DATA":                backendDir,
		"MEDIA_ROOT":                    mediaPath,
		"WAILS_MEDIA_ROOT":              mediaPath,
		"DBBACKUP_STORAGE_LOCATION":     backupPath,
		"ENABLE_CUPCAKE_MACARON":        "true",
		"ENABLE_CUPCAKE_MINT_CHOCOLATE": "true",
		"ENABLE_CUPCAKE_RED_VELVET":     "true",
		"ENABLE_CUPCAKE_SALTED_CARAMEL": "true",
		"PYTHONDONTWRITEBYTECODE":       "1",
		"PYTHONUNBUFFERED":              "1",
	}
	for key, value := range signInEnvironment(b.signIn, b.launcherSecret) {
		customEnv[key] = value
	}

	for key, value := range customEnv {
		found := false
		for i, e := range env {
			if strings.HasPrefix(e, key+"=") {
				env[i] = fmt.Sprintf("%s=%s", key, value)
				found = true
				break
			}
		}
		if !found {
			env = append(env, fmt.Sprintf("%s=%s", key, value))
		}
	}

	return env
}

func (b *BackendManager) RunManagementCommand(backendDir, pythonPath, command string, args []string, outputCallback func(string, bool)) error {
	b.log(fmt.Sprintf("Running management command: %s", command), "info")

	managePy := filepath.Join(backendDir, "manage.py")

	var cmd *exec.Cmd
	if runtime.GOOS == "windows" {
		allArgs := append([]string{command}, args...)
		argsStr := "["
		for i, arg := range allArgs {
			if i > 0 {
				argsStr += ", "
			}
			argsStr += fmt.Sprintf("'%s'", strings.ReplaceAll(arg, "'", "\\'"))
		}
		argsStr += "]"

		wrapperScript := fmt.Sprintf(`
import sys
import multiprocessing

_original_get_context = multiprocessing.get_context
def _patched_get_context(method=None):
    if method == 'fork':
        return _original_get_context('spawn')
    return _original_get_context(method)
multiprocessing.get_context = _patched_get_context

import runpy
sys.argv = ['manage.py'] + %s
runpy.run_path('manage.py', run_name='__main__')
`, argsStr)
		cmd = exec.Command(pythonPath, "-c", wrapperScript)
	} else {
		cmdArgs := append([]string{managePy, command}, args...)
		cmd = exec.Command(pythonPath, cmdArgs...)
	}
	cmd.Dir = backendDir
	cmd.Env = b.getBackendEnv(backendDir)
	hideWindow(cmd)

	stdout, _ := cmd.StdoutPipe()
	stderr, _ := cmd.StderrPipe()

	child, err := startOwnedChild(cmd)
	if err != nil {
		return fmt.Errorf("failed to start command: %w", err)
	}
	b.track(cmd.Process, "command", pythonPath)

	readOutput := func(reader *bufio.Reader, isError bool) {
		newCommandOutputReader(
			func(line string) {
				b.log(line, map[bool]string{true: "error", false: "info"}[isError])
				if outputCallback != nil {
					outputCallback(line, isError)
				}
			},
			func(text string, percent int) {
				if b.progressCallback != nil {
					b.progressCallback(CommandProgress{Command: command, Text: text, Percent: percent})
				}
			},
		).read(reader)
	}

	var readers sync.WaitGroup
	readers.Add(2)
	go func() {
		defer readers.Done()
		readOutput(bufio.NewReader(stdout), false)
	}()
	go func() {
		defer readers.Done()
		readOutput(bufio.NewReader(stderr), true)
	}()

	readers.Wait()
	if err := child.finish(cmd, func(child *childProcess) { b.untrack(child.process) }); err != nil {
		return fmt.Errorf("command failed: %w", err)
	}

	b.log(fmt.Sprintf("Command %s completed", command), "success")
	return nil
}

// KillOrphanedProcesses stops the backend, worker and Redis processes a previous run of the app left behind;
// no other process on the computer is touched.
func (b *BackendManager) KillOrphanedProcesses() {
	if b.tracker == nil {
		return
	}
	if stopped := b.tracker.KillOrphanedProcesses(); stopped > 0 {
		b.log(fmt.Sprintf("Stopped %d process(es) left behind by the previous run", stopped), "info")
	}
}

// RestartWebServer restarts the web server and worker, which picks up changed sign-in settings.
func (b *BackendManager) RestartWebServer(backendDir, pythonPath string) error {
	b.stopChild(&b.rqProcess, "RQ worker")
	b.stopChild(&b.djangoProcess, "Django server")
	if err := b.StartDjangoServer(backendDir, pythonPath); err != nil {
		return err
	}
	return b.StartRQWorker(backendDir, pythonPath)
}

func (b *BackendManager) GetSchemaCount(backendDir, pythonPath string) (int, error) {
	return b.runDjangoShellCommand(backendDir, pythonPath,
		"from ccv.models import Schema; print(Schema.objects.filter(is_builtin=True).count())")
}

func (b *BackendManager) GetColumnTemplateCount(backendDir, pythonPath string) (int, error) {
	return b.runDjangoShellCommand(backendDir, pythonPath,
		"from ccv.models import MetadataColumnTemplate; print(MetadataColumnTemplate.objects.count())")
}

func (b *BackendManager) GetOntologyCounts(backendDir, pythonPath string) (map[string]int, error) {
	counts := make(map[string]int)

	managePy := filepath.Join(backendDir, "manage.py")
	script := `
from ccv.models import (
    PSIMSOntology, CellOntology, MondoDisease, UberonAnatomy,
    Species, Unimod, Tissue, MSUniqueVocabularies,
    HumanDisease, SubcellularLocation, NCBITaxonomy, ChEBICompound
)
psims_count = PSIMSOntology.objects.count()
cell_count = CellOntology.objects.count()
mondo_count = MondoDisease.objects.count()
uberon_count = UberonAnatomy.objects.count()
species_count = Species.objects.count()
unimod_count = Unimod.objects.count()
tissue_count = Tissue.objects.count()
ms_vocab_count = MSUniqueVocabularies.objects.count()
human_disease_count = HumanDisease.objects.count()
subcellular_count = SubcellularLocation.objects.count()
ncbi_count = NCBITaxonomy.objects.count()
chebi_count = ChEBICompound.objects.count()
total = (psims_count + cell_count + mondo_count + uberon_count +
         species_count + unimod_count + tissue_count + ms_vocab_count +
         human_disease_count + subcellular_count + ncbi_count + chebi_count)
print(f'psims:{psims_count}')
print(f'cell:{cell_count}')
print(f'mondo:{mondo_count}')
print(f'uberon:{uberon_count}')
print(f'species:{species_count}')
print(f'unimod:{unimod_count}')
print(f'tissue:{tissue_count}')
print(f'msVocab:{ms_vocab_count}')
print(f'humanDisease:{human_disease_count}')
print(f'subcellularLoc:{subcellular_count}')
print(f'ncbi:{ncbi_count}')
print(f'chebi:{chebi_count}')
print(f'total:{total}')
`

	var cmd *exec.Cmd
	if runtime.GOOS == "windows" {
		escapedScript := strings.ReplaceAll(script, "'", "\\'")
		escapedScript = strings.ReplaceAll(escapedScript, "\n", "\\n")

		wrapperScript := fmt.Sprintf(`
import sys
import multiprocessing

_original_get_context = multiprocessing.get_context
def _patched_get_context(method=None):
    if method == 'fork':
        return _original_get_context('spawn')
    return _original_get_context(method)
multiprocessing.get_context = _patched_get_context

import runpy
sys.argv = ['manage.py', 'shell', '--no-startup', '-c', '''%s''']
runpy.run_path('manage.py', run_name='__main__')
`, escapedScript)
		cmd = exec.Command(pythonPath, "-c", wrapperScript)
	} else {
		cmd = exec.Command(pythonPath, managePy, "shell", "--no-startup", "-c", script)
	}
	cmd.Dir = backendDir
	cmd.Env = b.getBackendEnv(backendDir)
	hideWindow(cmd)

	output, err := cmd.CombinedOutput()
	if err != nil {
		b.log(fmt.Sprintf("GetOntologyCounts error: %v, output: %s", err, string(output)), "error")
		return nil, fmt.Errorf("%v: %s", err, string(output))
	}

	validOntologies := map[string]bool{
		"psims": true, "cell": true, "mondo": true, "uberon": true,
		"species": true, "unimod": true, "tissue": true, "msVocab": true,
		"humanDisease": true, "subcellularLoc": true, "ncbi": true, "chebi": true,
		"total": true,
	}

	lines := strings.Split(strings.TrimSpace(string(output)), "\n")
	for _, line := range lines {
		parts := strings.Split(line, ":")
		if len(parts) == 2 {
			name := strings.TrimSpace(parts[0])
			if validOntologies[name] {
				count, _ := strconv.Atoi(strings.TrimSpace(parts[1]))
				counts[name] = count
			}
		}
	}

	return counts, nil
}

func (b *BackendManager) runDjangoShellCommand(backendDir, pythonPath, script string) (int, error) {
	managePy := filepath.Join(backendDir, "manage.py")

	var cmd *exec.Cmd
	if runtime.GOOS == "windows" {
		escapedScript := strings.ReplaceAll(script, "\\", "\\\\")
		escapedScript = strings.ReplaceAll(escapedScript, "'", "\\'")
		escapedScript = strings.ReplaceAll(escapedScript, "\n", "\\n")

		wrapperScript := fmt.Sprintf(`
import sys
import multiprocessing

_original_get_context = multiprocessing.get_context
def _patched_get_context(method=None):
    if method == 'fork':
        return _original_get_context('spawn')
    return _original_get_context(method)
multiprocessing.get_context = _patched_get_context

import runpy
sys.argv = ['manage.py', 'shell', '--no-startup', '-c', '%s']
runpy.run_path('manage.py', run_name='__main__')
`, escapedScript)
		cmd = exec.Command(pythonPath, "-c", wrapperScript)
	} else {
		cmd = exec.Command(pythonPath, managePy, "shell", "--no-startup", "-c", script)
	}
	cmd.Dir = backendDir
	cmd.Env = b.getBackendEnv(backendDir)
	hideWindow(cmd)

	b.log(fmt.Sprintf("Running Django shell: python=%s, manage.py=%s", pythonPath, managePy), "info")

	output, err := cmd.CombinedOutput()
	outputStr := strings.TrimSpace(string(output))

	if err != nil {
		b.log(fmt.Sprintf("Django shell error: %v, output: %s", err, outputStr), "error")
		return 0, fmt.Errorf("%v: %s", err, outputStr)
	}

	lines := strings.Split(outputStr, "\n")
	lastLine := strings.TrimSpace(lines[len(lines)-1])

	count, err := strconv.Atoi(lastLine)
	if err != nil {
		b.log(fmt.Sprintf("Failed to parse count from last line: %s (full output: %s)", lastLine, outputStr), "error")
		return 0, fmt.Errorf("failed to parse count: %s", lastLine)
	}

	return count, nil
}
