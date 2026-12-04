// Package webui serves the search page bundled into the PanSou executable.
package webui

import (
	"embed"
	"net/http"
	"strconv"

	"github.com/gin-gonic/gin"
)

//go:embed static/index.html static/styles.css static/app.js static/theme.js static/favicon.svg
var assets embed.FS

// RegisterRoutes registers only the page and its fixed assets. It deliberately
// avoids a catch-all handler so unknown routes and API errors remain unchanged.
// Register it before authentication: only the UI shell is public; API requests
// from the page still pass through the API's normal authentication middleware.
func RegisterRoutes(router gin.IRoutes) {
	files := []struct {
		path        string
		file        string
		contentType string
	}{
		{"/", "static/index.html", "text/html; charset=utf-8"},
		{"/ui/styles.css", "static/styles.css", "text/css; charset=utf-8"},
		{"/ui/app.js", "static/app.js", "text/javascript; charset=utf-8"},
		{"/ui/theme.js", "static/theme.js", "text/javascript; charset=utf-8"},
		{"/ui/favicon.svg", "static/favicon.svg", "image/svg+xml"},
	}

	for _, file := range files {
		content, err := assets.ReadFile(file.file)
		if err != nil {
			// Every file is required by go:embed, so an error indicates a broken
			// binary rather than a request that can be served without this asset.
			panic(err)
		}
		contentType := file.contentType
		handler := func(c *gin.Context) {
			// Asset names stay stable across builds. Revalidate them so a new
			// executable cannot leave the browser running an older UI script.
			c.Header("Cache-Control", "no-cache")
			c.Header("Content-Type", contentType)
			c.Header("Content-Length", strconv.Itoa(len(content)))
			c.Header("X-Content-Type-Options", "nosniff")
			c.Header("Referrer-Policy", "no-referrer")
			if c.Request.Method == http.MethodHead {
				c.Status(http.StatusOK)
				return
			}
			c.Data(http.StatusOK, contentType, content)
		}
		router.GET(file.path, handler)
		router.HEAD(file.path, handler)
	}
}
