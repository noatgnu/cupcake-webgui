package services

import (
	"archive/tar"
	"archive/zip"
	"bytes"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/klauspost/compress/zstd"
)

func writeCondaPackage(t *testing.T, files map[string]string) string {
	t.Helper()
	var payload bytes.Buffer
	encoder, err := zstd.NewWriter(&payload)
	if err != nil {
		t.Fatal(err)
	}
	tarWriter := tar.NewWriter(encoder)
	for name, body := range files {
		if err := tarWriter.WriteHeader(&tar.Header{Name: name, Mode: 0644, Size: int64(len(body)), Typeflag: tar.TypeReg}); err != nil {
			t.Fatal(err)
		}
		if _, err := tarWriter.Write([]byte(body)); err != nil {
			t.Fatal(err)
		}
	}
	if err := tarWriter.WriteHeader(&tar.Header{Name: "bin/redis-server", Linkname: "valkey-server", Typeflag: tar.TypeSymlink}); err != nil {
		t.Fatal(err)
	}
	tarWriter.Close()
	encoder.Close()

	packagePath := filepath.Join(t.TempDir(), "sample.conda")
	out, err := os.Create(packagePath)
	if err != nil {
		t.Fatal(err)
	}
	zipWriter := zip.NewWriter(out)
	for name, body := range map[string][]byte{"metadata.json": []byte("{}"), "info-sample.tar.zst": {}, "pkg-sample.tar.zst": payload.Bytes()} {
		entry, err := zipWriter.Create(name)
		if err != nil {
			t.Fatal(err)
		}
		entry.Write(body)
	}
	zipWriter.Close()
	out.Close()
	return packagePath
}

func TestExtractCondaPackageCopiesOnlyWantedFiles(t *testing.T) {
	packagePath := writeCondaPackage(t, map[string]string{
		"bin/valkey-server":    "server",
		"bin/valkey-benchmark": "benchmark",
		"lib/libssl.3.dylib":   "ssl",
	})
	dest := t.TempDir()
	err := extractCondaPackage(packagePath, dest, []condaExtract{
		{from: "bin/valkey-server", to: "bin/valkey-server"},
		{from: "lib/libssl.3.dylib", to: "lib/libssl.3.dylib"},
	})
	if err != nil {
		t.Fatal(err)
	}
	server, err := os.Stat(filepath.Join(dest, "bin", "valkey-server"))
	if err != nil {
		t.Fatalf("valkey-server missing: %v", err)
	}
	if runtime.GOOS != "windows" && server.Mode().Perm()&0100 == 0 {
		t.Fatal("valkey-server is not executable")
	}
	if body, _ := os.ReadFile(filepath.Join(dest, "lib", "libssl.3.dylib")); string(body) != "ssl" {
		t.Fatalf("libssl.3.dylib = %q", body)
	}
	for _, unwanted := range []string{"bin/valkey-benchmark", "bin/redis-server"} {
		if _, err := os.Lstat(filepath.Join(dest, unwanted)); err == nil {
			t.Fatalf("%s should not be extracted", unwanted)
		}
	}
}

func TestExtractCondaPackageReportsMissingFiles(t *testing.T) {
	packagePath := writeCondaPackage(t, map[string]string{"bin/valkey-server": "server"})
	err := extractCondaPackage(packagePath, t.TempDir(), []condaExtract{
		{from: "bin/valkey-server", to: "bin/valkey-server"},
		{from: "lib/libcrypto.3.dylib", to: "lib/libcrypto.3.dylib"},
	})
	if err == nil || !strings.Contains(err.Error(), "lib/libcrypto.3.dylib") {
		t.Fatalf("expected missing libcrypto error, got %v", err)
	}
}

func TestFindMacRedisServerPrefersBundledServer(t *testing.T) {
	dir := t.TempDir()
	if got := FindMacRedisServer(dir); got != "" && strings.HasPrefix(got, dir) {
		t.Fatalf("empty folder reported %s", got)
	}
	bundled := filepath.Join(dir, "bin", "valkey-server")
	os.MkdirAll(filepath.Dir(bundled), 0755)
	os.WriteFile(bundled, []byte("server"), 0755)
	if got := FindMacRedisServer(dir); got != bundled {
		t.Fatalf("FindMacRedisServer = %q, want %q", got, bundled)
	}
}
