package services

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"
)

func checksumServer(t *testing.T, failures int32, sum string) (*httptest.Server, *int32) {
	t.Helper()
	var calls int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if atomic.AddInt32(&calls, 1) <= failures {
			w.WriteHeader(618)
			return
		}
		fmt.Fprintf(w, "%s  uv.tar.gz\n", sum)
	}))
	t.Cleanup(server.Close)
	return server, &calls
}

func archiveWithSum(t *testing.T) (string, string) {
	t.Helper()
	path := filepath.Join(t.TempDir(), "uv.tar.gz")
	content := []byte("uv archive")
	if err := os.WriteFile(path, content, 0o644); err != nil {
		t.Fatal(err)
	}
	digest := sha256.Sum256(content)
	return path, hex.EncodeToString(digest[:])
}

func TestChecksumDownloadIsRetriedAfterAFailedResponse(t *testing.T) {
	checksumRetryPause = time.Millisecond
	t.Cleanup(func() { checksumRetryPause = time.Second })
	path, sum := archiveWithSum(t)
	server, calls := checksumServer(t, 1, sum)
	if err := verifySHA256(path, server.URL); err != nil {
		t.Fatalf("verifySHA256 failed after a retry: %v", err)
	}
	if *calls != 2 {
		t.Fatalf("expected 2 requests, got %d", *calls)
	}
}

func TestChecksumDownloadGivesUpAfterItsAttempts(t *testing.T) {
	checksumRetryPause = time.Millisecond
	t.Cleanup(func() { checksumRetryPause = time.Second })
	path, sum := archiveWithSum(t)
	server, calls := checksumServer(t, 100, sum)
	err := verifySHA256(path, server.URL)
	if err == nil || err.Error() != "checksum download returned status 618" {
		t.Fatalf("expected the last status as the error, got %v", err)
	}
	if *calls != int32(checksumAttempts) {
		t.Fatalf("expected %d requests, got %d", checksumAttempts, *calls)
	}
}
