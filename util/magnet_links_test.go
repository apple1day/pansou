package util

import (
	"os"
	"strings"
	"testing"
)

const testV1Hash = "0123456789abcdef0123456789abcdef01234567"
const testV2Hash = "12200123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"

func TestExtractNetDiskLinksPreservesMagnetParameters(t *testing.T) {
	full := "magnet:?xt=urn:btih:" + testV1Hash + "&dn=Film%26Cut%20%2B%20Extras&tr=https%3A%2F%2Ftracker.example%2Fannounce%3Fkey%3Da%26mode%3Db&tr=udp%3A%2F%2Ftracker2.example%3A80%2Fannounce&x.pe=192.0.2.1%3A6881"
	reordered := "magnet:?dn=Example&tr=udp%3A%2F%2Ftracker.example%3A80%2Fannounce&xt=urn:btih:" + testV1Hash
	v2 := "magnet:?xt=urn:btmh:" + testV2Hash + "&dn=Example"
	cases := []struct{ name, text, want string }{
		{"complete_query", "链接：" + full + "\n结束", full},
		{"xt_not_first", reordered, reordered},
		{"base32", "magnet:?xt=urn:btih:ABCDEFGHIJKLMNOPQRSTUVWXYZ234567&dn=Example", "magnet:?xt=urn:btih:ABCDEFGHIJKLMNOPQRSTUVWXYZ234567&dn=Example"},
		{"literal_ipv6_peer", "magnet:?xt=urn:btih:" + testV1Hash + "&x.pe=[2001:db8::1]:6881", "magnet:?xt=urn:btih:" + testV1Hash + "&x.pe=[2001:db8::1]:6881"},
		{"v2", v2, v2},
		{"hybrid", v2 + "&xt=urn:btih:" + testV1Hash, v2 + "&xt=urn:btih:" + testV1Hash},
		{"html_separators", strings.ReplaceAll(full, "&", "&amp;"), full},
		{"double_html_separators_reordered", strings.ReplaceAll(reordered, "&", "&amp;amp;"), reordered},
		{"uppercase_scheme", "MAGNET:?xt=urn:btih:" + testV1Hash + "&dn=Example", "MAGNET:?xt=urn:btih:" + testV1Hash + "&dn=Example"},
		{"chinese_punctuation", "（" + full + "）。下一条", full},
		{"markdown_boundary", "[资源](" + full + ")", full},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := ExtractNetDiskLinks(tc.text)
			if len(got) != 1 || got[0] != tc.want {
				t.Fatalf("ExtractNetDiskLinks = %#v; want intact URI %q", got, tc.want)
			}
		})
	}
}

func TestExtractNetDiskLinksKeepsAdjacentMagnetQueriesSeparate(t *testing.T) {
	bare := "magnet:?xt=urn:btih:" + testV1Hash
	withTracker := bare + "&tr=udp%3A%2F%2Ftracker.example%3A80%2Fannounce"
	got := ExtractNetDiskLinks(bare + "\n" + withTracker)
	if len(got) != 2 || got[0] != bare || got[1] != withTracker {
		t.Fatalf("must not merge or truncate distinct queries for one hash: %#v", got)
	}
}

func TestSupportedMagnetRequiresValidBitTorrentTopic(t *testing.T) {
	cases := []struct {
		name, link string
		want       bool
	}{
		{"v1_hex", "magnet:?xt=urn:btih:" + testV1Hash, true},
		{"reordered", "magnet:?dn=Example&xt=urn:btih:" + testV1Hash, true},
		{"uppercase_with_whitespace", "  MAGNET:?dn=Example&xt=urn:btih:" + testV1Hash + "  ", true},
		{"base32", "magnet:?xt=urn:btih:ABCDEFGHIJKLMNOPQRSTUVWXYZ234567", true},
		{"v2_sha256", "magnet:?xt=urn:btmh:" + testV2Hash, true},
		{"short_hash", "magnet:?xt=urn:btih:1234", false},
		{"non_hex_40", "magnet:?xt=urn:btih:" + strings.Repeat("g", 40), false},
		{"invalid_base32_digit", "magnet:?xt=urn:btih:ABCDEFGHIJKLMNOPQRSTUVWXYZ234561", false},
		{"overlong_hash", "magnet:?xt=urn:btih:" + testV1Hash + "a", false},
		{"short_v2", "magnet:?xt=urn:btmh:1220abcd", false},
		{"unsupported_v2_algorithm", "magnet:?xt=urn:btmh:1120" + strings.Repeat("a", 64), false},
		{"missing_topic", "magnet:?dn=Example", false},
		{"malformed_escape", "magnet:?xt=urn:btih:" + testV1Hash + "&dn=%zz", false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := isSupportedLink(tc.link); got != tc.want {
				t.Fatalf("isSupportedLink(%q) = %v; want %v", tc.link, got, tc.want)
			}
			if tc.want && GetLinkType(tc.link) != "magnet" {
				t.Fatalf("supported magnet was classified as %q: %q", GetLinkType(tc.link), tc.link)
			}
		})
	}
}

func TestParseSearchResultsKeepsMagnetQueriesIntact(t *testing.T) {
	fixture, err := os.ReadFile("testdata/tg_magnet_query_parameters.html")
	if err != nil {
		t.Fatal(err)
	}
	results, _, err := ParseSearchResults(string(fixture), "magnet_examples")
	if err != nil {
		t.Fatal(err)
	}
	byURL := make(map[string]string)
	for _, result := range results {
		for _, link := range result.Links {
			byURL[link.URL] = link.Type
		}
	}
	expected := map[string]string{
		"magnet:?xt=urn:btih:" + testV1Hash + "&dn=Film%26Cut%20%2B%20Extras&tr=udp%3A%2F%2Ftracker.example%3A80%2Fannounce&tr=https%3A%2F%2Ftracker2.example%2Fannounce": "magnet",
		"magnet:?xt=urn:btih:" + testV1Hash + "&dn=Href%26Cut&tr=https%3A%2F%2Ftracker.example%2Fannounce%3Fkey%3Da%26mode%3Db":                                           "magnet",
		"magnet:?dn=V2%20Example&xt=urn:btmh:" + testV2Hash + "&tr=udp%3A%2F%2Ftracker.example%3A80%2Fannounce":                                                           "magnet",
		"https://pan.quark.cn/s/afterbreak": "quark",
		"https://toapp.mypikpak.com/toapp?__add_url=magnet%3A%3Fxt%3Durn%3Abtih%3A" + testV1Hash + "%26dn%3DFilm%2526Cut%26tr%3Dhttps%253A%252F%252Ftracker.example%252Fannounce%253Ftoken%253Da%2526mode%253Db&source=test": "pikpak",
		"MAGNET:?dn=Case%26Name&xt=urn:btih:" + testV1Hash + "&tr=https%3A%2F%2Ftracker.example%2Fannounce":                                                                                                                  "magnet",
		"magnet:?dn=Entities&xt=urn:btih:" + testV1Hash + "&tr=https%3A%2F%2Ftracker.example%2Fannounce":                                                                                                                     "magnet",
	}
	if len(byURL) != len(expected) {
		t.Errorf("got %d unique links; want %d: %#v", len(byURL), len(expected), byURL)
	}
	for wantURL, wantType := range expected {
		if gotType, ok := byURL[wantURL]; !ok || gotType != wantType {
			t.Errorf("missing intact %s URI %q; got %#v", wantType, wantURL, byURL)
		}
	}
}
