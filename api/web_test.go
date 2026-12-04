package api

import (
	"bytes"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"pansou/config"
	utiljson "pansou/util/json"
)

func newWebTestRouter(t *testing.T, authEnabled, compressionEnabled bool) *gin.Engine {
	t.Helper()
	oldConfig, oldSearchService, oldMode := config.AppConfig, searchService, gin.Mode()
	t.Cleanup(func() {
		config.AppConfig = oldConfig
		searchService = oldSearchService
		gin.SetMode(oldMode)
	})
	config.AppConfig = &config.Config{
		AuthEnabled:       authEnabled,
		AuthUsers:         map[string]string{"reader": "test-password"},
		AuthJWTSecret:     "web-route-test-secret",
		AuthTokenExpiry:   time.Hour,
		EnableCompression: compressionEnabled,
		MinSizeToCompress: 1,
	}
	return SetupRouter(nil)
}

func TestEmbeddedWebIsPublicWithAuthenticationEnabled(t *testing.T) {
	router := newWebTestRouter(t, true, true)
	for path, contentType := range map[string]string{
		"/":               "text/html",
		"/ui/app.js":      "text/javascript",
		"/ui/theme.js":    "text/javascript",
		"/ui/styles.css":  "text/css",
		"/ui/favicon.svg": "image/svg+xml",
	} {
		t.Run(path, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodGet, path, nil)
			req.Header.Set("Accept-Encoding", "gzip")
			w := httptest.NewRecorder()
			router.ServeHTTP(w, req)
			if w.Code != http.StatusOK || w.Body.Len() == 0 {
				t.Fatalf("public UI asset returned %d (%d bytes)", w.Code, w.Body.Len())
			}
			if !strings.HasPrefix(w.Header().Get("Content-Type"), contentType) {
				t.Errorf("unexpected content type: %s", w.Header().Get("Content-Type"))
			}
			if w.Header().Get("Content-Encoding") != "" {
				t.Error("UI assets must not pass through the API compression middleware")
			}
			if got := w.Header().Get("Content-Length"); got != strconv.Itoa(w.Body.Len()) {
				t.Errorf("content length %q does not match %d body bytes", got, w.Body.Len())
			}
		})
	}
}

func TestEmbeddedWebSupportsHEAD(t *testing.T) {
	router := newWebTestRouter(t, true, false)
	for _, path := range []string{"/", "/ui/app.js", "/ui/theme.js", "/ui/styles.css", "/ui/favicon.svg"} {
		t.Run(path, func(t *testing.T) {
			w := httptest.NewRecorder()
			router.ServeHTTP(w, httptest.NewRequest(http.MethodHead, path, nil))
			if w.Code != http.StatusOK || w.Body.Len() != 0 {
				t.Fatalf("HEAD returned %d with %d body bytes", w.Code, w.Body.Len())
			}
			length, err := strconv.Atoi(w.Header().Get("Content-Length"))
			if err != nil || length <= 0 {
				t.Errorf("HEAD must describe the embedded asset length: %q", w.Header().Get("Content-Length"))
			}
		})
	}
}

func TestEmbeddedWebPreservesAPIAuthentication(t *testing.T) {
	router := newWebTestRouter(t, true, false)
	for _, path := range []string{"/api/search?kw=example", "/api/auth/verify"} {
		w := httptest.NewRecorder()
		method := http.MethodGet
		if path == "/api/auth/verify" {
			method = http.MethodPost
		}
		router.ServeHTTP(w, httptest.NewRequest(method, path, nil))
		if w.Code != http.StatusUnauthorized {
			t.Fatalf("protected API %s returned %d without a token", path, w.Code)
		}
	}

	loginBody := bytes.NewBufferString(`{"username":"reader","password":"test-password"}`)
	login := httptest.NewRequest(http.MethodPost, "/api/auth/login", loginBody)
	login.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	router.ServeHTTP(w, login)
	if w.Code != http.StatusOK {
		t.Fatalf("login failed: %d %s", w.Code, w.Body.String())
	}
	var response LoginResponse
	if err := utiljson.Unmarshal(w.Body.Bytes(), &response); err != nil || response.Token == "" {
		t.Fatalf("login did not return a usable token: %v", err)
	}
	verify := httptest.NewRequest(http.MethodPost, "/api/auth/verify", nil)
	verify.Header.Set("Authorization", "Bearer "+response.Token)
	w = httptest.NewRecorder()
	router.ServeHTTP(w, verify)
	if w.Code != http.StatusOK {
		t.Fatalf("authenticated verify failed: %d %s", w.Code, w.Body.String())
	}
}

func TestEmbeddedWebDoesNotReplaceAPIOrUnknownRoutes(t *testing.T) {
	router := newWebTestRouter(t, false, false)
	w := httptest.NewRecorder()
	router.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/health", nil))
	if w.Code != http.StatusOK || !strings.HasPrefix(w.Header().Get("Content-Type"), "application/json") {
		t.Fatalf("health endpoint no longer returns JSON: %d %s", w.Code, w.Body.String())
	}
	for _, path := range []string{"/missing", "/ui/missing.js", "/api/missing"} {
		w = httptest.NewRecorder()
		router.ServeHTTP(w, httptest.NewRequest(http.MethodGet, path, nil))
		if w.Code != http.StatusNotFound {
			t.Errorf("unknown route %s returned %d; expected 404", path, w.Code)
		}
	}
}
