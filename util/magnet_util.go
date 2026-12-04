package util

import (
	"net/url"
	"regexp"
	"strings"
)

// Capture the whole query, not just its hash. A text/HTML boundary ends the
// candidate; URL-escaped punctuation inside parameter values is retained.
const magnetCandidatePattern = `magnet:\?[^\s'"<>()，。；！、（）【】“”‘’]+`

var magnetHTMLSeparatorPattern = regexp.MustCompile(`(?i)&(?:amp|#0*38|#x0*26);`)
var magnetV1TopicPattern = regexp.MustCompile(`(?i)^urn:btih:(?:[a-f0-9]{40}|[a-z2-7]{32})$`)
var magnetV2TopicPattern = regexp.MustCompile(`(?i)^urn:btmh:1220[a-f0-9]{64}$`)

// normalizeMagnetURL checks BitTorrent URI syntax only, never availability.
// Keep the original query encoding, ordering, and repeated tracker parameters:
// decoding an entire URI can turn an escaped '&' inside dn/tr into a separator.
func normalizeMagnetURL(raw string) (string, bool) {
	clean := strings.TrimSpace(raw)
	// Aggregators can escape already escaped HTML. Decode only separators,
	// with a fixed limit, without touching percent-encoded parameter values.
	for i := 0; i < 8; i++ {
		decoded := magnetHTMLSeparatorPattern.ReplaceAllString(clean, "&")
		if decoded == clean {
			break
		}
		clean = decoded
	}
	if !strings.HasPrefix(strings.ToLower(clean), "magnet:?") {
		return "", false
	}
	parsed, err := url.Parse(clean)
	if err != nil {
		return "", false
	}
	query, err := url.ParseQuery(parsed.RawQuery)
	if err != nil {
		return "", false
	}
	for _, topic := range query["xt"] {
		if magnetV1TopicPattern.MatchString(topic) || magnetV2TopicPattern.MatchString(topic) {
			return clean, true
		}
	}
	return "", false
}

// PikPak's app links may carry a URL-encoded magnet as a query parameter. Do not
// decode the outer URI as a whole or the inner magnet's fields escape their value.
func hasPikPakMagnetPayload(raw string) bool {
	parsed, err := url.Parse(raw)
	if err != nil || (parsed.Scheme != "https" && parsed.Scheme != "http") {
		return false
	}
	host := strings.ToLower(parsed.Hostname())
	if host != "mypikpak.com" && !strings.HasSuffix(host, ".mypikpak.com") &&
		host != "mypikpak.net" && !strings.HasSuffix(host, ".mypikpak.net") {
		return false
	}
	if strings.TrimSuffix(parsed.Path, "/") != "/toapp" {
		return false
	}
	return strings.HasPrefix(strings.ToLower(parsed.Query().Get("__add_url")), "magnet:?")
}
