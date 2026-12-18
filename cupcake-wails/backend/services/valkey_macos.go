package services

import (
	"archive/tar"
	"archive/zip"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"time"

	"github.com/klauspost/compress/zstd"
)

const (
	MacValkeyVersion   = "9.1.0"
	MacOpenSSLMajor    = "3."
	condaForgeFilesAPI = "https://api.anaconda.org/package/conda-forge/%s/files"
	condaForgeDownload = "https://conda.anaconda.org/conda-forge/%s"
)

var macHomebrewAndMacPortsDirs = []string{"/opt/homebrew/bin", "/usr/local/bin", "/opt/local/bin"}

type condaPackageFile struct {
	Basename   string   `json:"basename"`
	Version    string   `json:"version"`
	SHA256     string   `json:"sha256"`
	UploadTime string   `json:"upload_time"`
	Labels     []string `json:"labels"`
	Attrs      struct {
		Subdir string `json:"subdir"`
	} `json:"attrs"`
}

type condaExtract struct {
	from string
	to   string
}

func condaSubdir() string {
	if runtime.GOARCH == "arm64" {
		return "osx-arm64"
	}
	return "osx-64"
}

func macServerCandidates(redisDir string) []string {
	candidates := []string{
		filepath.Join(redisDir, "bin", "valkey-server"),
		filepath.Join(redisDir, "valkey-server"),
		filepath.Join(redisDir, "redis-server"),
	}
	for _, dir := range macHomebrewAndMacPortsDirs {
		candidates = append(candidates, filepath.Join(dir, "valkey-server"), filepath.Join(dir, "redis-server"))
	}
	return candidates
}

func FindMacRedisServer(redisDir string) string {
	for _, candidate := range macServerCandidates(redisDir) {
		if info, err := os.Stat(candidate); err == nil && !info.IsDir() {
			return candidate
		}
	}
	return ""
}

func latestCondaFile(client *http.Client, name, subdir string, matches func(string) bool) (condaPackageFile, error) {
	resp, err := client.Get(fmt.Sprintf(condaForgeFilesAPI, name))
	if err != nil {
		return condaPackageFile{}, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return condaPackageFile{}, fmt.Errorf("conda-forge listing for %s returned %s", name, resp.Status)
	}
	var files []condaPackageFile
	if err := json.NewDecoder(resp.Body).Decode(&files); err != nil {
		return condaPackageFile{}, err
	}
	var found []condaPackageFile
	for _, file := range files {
		if file.Attrs.Subdir != subdir || !strings.HasSuffix(file.Basename, ".conda") || !matches(file.Version) {
			continue
		}
		onMain := len(file.Labels) == 0
		for _, label := range file.Labels {
			if label == "main" {
				onMain = true
			}
		}
		if onMain {
			found = append(found, file)
		}
	}
	if len(found) == 0 {
		return condaPackageFile{}, fmt.Errorf("no %s package for %s on conda-forge", name, subdir)
	}
	sort.Slice(found, func(i, j int) bool { return found[i].UploadTime < found[j].UploadTime })
	return found[len(found)-1], nil
}

func fileSHA256(filePath string) (string, error) {
	f, err := os.Open(filePath)
	if err != nil {
		return "", err
	}
	defer f.Close()
	hash := sha256.New()
	if _, err := io.Copy(hash, f); err != nil {
		return "", err
	}
	return hex.EncodeToString(hash.Sum(nil)), nil
}

func extractCondaPackage(packagePath, destDir string, wanted []condaExtract) error {
	archive, err := zip.OpenReader(packagePath)
	if err != nil {
		return err
	}
	defer archive.Close()
	for _, entry := range archive.File {
		if !strings.HasPrefix(entry.Name, "pkg-") || !strings.HasSuffix(entry.Name, ".tar.zst") {
			continue
		}
		inner, err := entry.Open()
		if err != nil {
			return err
		}
		defer inner.Close()
		decoder, err := zstd.NewReader(inner)
		if err != nil {
			return err
		}
		defer decoder.Close()
		return extractWantedFiles(tar.NewReader(decoder), destDir, wanted)
	}
	return fmt.Errorf("%s holds no package payload", filepath.Base(packagePath))
}

func extractWantedFiles(reader *tar.Reader, destDir string, wanted []condaExtract) error {
	remaining := map[string]string{}
	for _, item := range wanted {
		remaining[item.from] = item.to
	}
	for len(remaining) > 0 {
		header, err := reader.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			return err
		}
		target, ok := remaining[path.Clean(header.Name)]
		if !ok || header.Typeflag != tar.TypeReg {
			continue
		}
		destPath := filepath.Join(destDir, filepath.FromSlash(target))
		if err := os.MkdirAll(filepath.Dir(destPath), 0755); err != nil {
			return err
		}
		out, err := os.OpenFile(destPath, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0755)
		if err != nil {
			return err
		}
		if _, err := io.Copy(out, reader); err != nil {
			out.Close()
			return err
		}
		if err := out.Close(); err != nil {
			return err
		}
		delete(remaining, path.Clean(header.Name))
	}
	if len(remaining) > 0 {
		var missing []string
		for name := range remaining {
			missing = append(missing, name)
		}
		sort.Strings(missing)
		return fmt.Errorf("package is missing %s", strings.Join(missing, ", "))
	}
	return nil
}

func (v *ValkeyDownloader) downloadCondaPackage(client *http.Client, name string, matches func(string) bool, destDir string, wanted []condaExtract) error {
	file, err := latestCondaFile(client, name, condaSubdir(), matches)
	if err != nil {
		return err
	}
	url := fmt.Sprintf(condaForgeDownload, file.Basename)
	log.Printf("[ValkeyDownloader] Downloading from: %s", url)
	tempFile := filepath.Join(os.TempDir(), fmt.Sprintf("%s_%d.conda", name, os.Getpid()))
	defer os.Remove(tempFile)
	if err := v.downloadManager.DownloadFile(url, tempFile); err != nil {
		return fmt.Errorf("download of %s failed: %w", name, err)
	}
	if file.SHA256 != "" {
		sum, err := fileSHA256(tempFile)
		if err != nil {
			return err
		}
		if sum != file.SHA256 {
			return fmt.Errorf("%s checksum mismatch", file.Basename)
		}
	}
	return extractCondaPackage(tempFile, destDir, wanted)
}

func (v *ValkeyDownloader) downloadMacValkey(destPath string) error {
	if existing := FindMacRedisServer(destPath); existing != "" {
		log.Printf("[ValkeyDownloader] Using Redis/Valkey at %s", existing)
		return nil
	}
	client := &http.Client{Timeout: 60 * time.Second}
	staging := destPath + ".partial"
	os.RemoveAll(staging)
	defer os.RemoveAll(staging)
	if err := v.downloadCondaPackage(client, "valkey-server", func(version string) bool { return version == MacValkeyVersion }, staging, []condaExtract{
		{from: "bin/valkey-server", to: "bin/valkey-server"},
		{from: "bin/valkey-cli", to: "bin/valkey-cli"},
	}); err != nil {
		return err
	}
	if err := v.downloadCondaPackage(client, "openssl", func(version string) bool { return strings.HasPrefix(version, MacOpenSSLMajor) }, staging, []condaExtract{
		{from: "lib/libssl.3.dylib", to: "lib/libssl.3.dylib"},
		{from: "lib/libcrypto.3.dylib", to: "lib/libcrypto.3.dylib"},
	}); err != nil {
		return err
	}
	if err := os.MkdirAll(destPath, 0755); err != nil {
		return err
	}
	for _, dir := range []string{"bin", "lib"} {
		os.RemoveAll(filepath.Join(destPath, dir))
		if err := os.Rename(filepath.Join(staging, dir), filepath.Join(destPath, dir)); err != nil {
			return err
		}
	}
	log.Printf("[ValkeyDownloader] Installed Valkey %s in %s", MacValkeyVersion, destPath)
	return nil
}
