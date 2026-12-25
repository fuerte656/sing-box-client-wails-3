// Package download fetches URLs for the core installer and remote profiles.
package download

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"net/http"
	"os"
	"strings"
	"time"
)

// Timeout bounds a whole download, like curl --max-time in the Neutralino client.
const Timeout = 5 * time.Minute

// ToFile downloads url into path, replacing it only once the download is complete.
func ToFile(ctx context.Context, url string, path string, userAgent string) error {
	_, err := ToFileChecked(ctx, url, userAgent, path, "")
	return err
}

// ToFileChecked downloads url into path while computing the SHA-256 of the bytes that arrive.
// The file is replaced only once the download is complete; when expectedSHA256 is not empty
// (bare hex or "sha256:...", as GitHub's releases API reports it) the download must match it,
// or the file keeps its old content. It returns the SHA-256 of what was downloaded.
func ToFileChecked(ctx context.Context, url string, userAgent string, path string, expectedSHA256 string) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, Timeout)
	defer cancel()
	body, err := get(ctx, url, userAgent)
	if err != nil {
		return "", err
	}
	defer body.Close()
	tmp := path + ".download"
	f, err := os.Create(tmp)
	if err != nil {
		return "", err
	}
	hash := sha256.New()
	_, copyErr := io.Copy(io.MultiWriter(f, hash), body)
	closeErr := f.Close()
	digest := hex.EncodeToString(hash.Sum(nil))
	if copyErr != nil || closeErr != nil {
		_ = os.Remove(tmp)
		if copyErr != nil {
			return "", copyErr
		}
		return "", closeErr
	}
	if expected := normalizeSHA256(expectedSHA256); expected != "" && !strings.EqualFold(expected, digest) {
		_ = os.Remove(tmp)
		return "", fmt.Errorf("checksum mismatch: the release asset should be %s but arrived as %s", expected, digest)
	}
	if err := os.Rename(tmp, path); err != nil {
		_ = os.Remove(tmp)
		return "", err
	}
	return digest, nil
}

// normalizeSHA256 strips an algorithm prefix ("sha256:") from a checksum.
func normalizeSHA256(checksum string) string {
	checksum = strings.TrimSpace(checksum)
	if i := strings.Index(checksum, ":"); i >= 0 {
		checksum = checksum[i+1:]
	}
	return checksum
}

func get(ctx context.Context, url string, userAgent string) (io.ReadCloser, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return nil, err
	}
	if userAgent != "" {
		req.Header.Set("User-Agent", userAgent)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return nil, err
	}
	if resp.StatusCode != http.StatusOK {
		resp.Body.Close()
		return nil, fmt.Errorf("download failed: %s", resp.Status)
	}
	return resp.Body, nil
}
