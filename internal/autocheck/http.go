package autocheck

import (
	"net/url"
	"path"
	"regexp"
	"strings"

	"mvdan.cc/sh/v3/syntax"
)

var downloads = map[string]options{
	"curl": {flags: "-s --silent -S --show-error -f --fail -L --location -I --head -O --remote-name", values: "-X --request -o --output --url", end: true},
	"wget": {flags: "-q --quiet --spider", values: "--method -O --output-document -o --output-file", end: true},
}
var downloadName = regexp.MustCompile(`^[-A-Za-z0-9_.]+$`)

func (c *checker) httpRule(name string, args []*syntax.Word) (Verdict, string) {
	words, ok := c.fileArgs(args)
	if !ok {
		return Judge, name + " with a computed argument"
	}
	a, ok := downloads[name].parse(words)
	if !ok {
		return Judge, "unrecognized " + name + " transfer"
	}
	urls := append(a.operands, a.values("--url")...)
	if len(urls) != 1 {
		return Judge, "ambiguous download"
	}
	u, err := url.Parse(urls[0])
	if err != nil || u.Scheme != "http" && u.Scheme != "https" || u.Hostname() == "" || u.User != nil || strings.ContainsAny(urls[0], "[]{}\\") {
		return Judge, "unrecognized download URL"
	}
	methods := a.values("-X", "--request", "--method")
	for range a.values("-I", "--head") {
		methods = append(methods, "HEAD")
	}
	if len(methods) > 1 || len(methods) == 1 && methods[0] != "GET" && methods[0] != "HEAD" {
		return Judge, "unrecognized download method"
	}
	var output []string
	var derived bool
	if name == "curl" {
		output = a.values("-o", "--output")
		remote := a.values("-O", "--remote-name")
		if len(remote) > 1 || len(output) > 0 && len(remote) > 0 {
			return Judge, "ambiguous output"
		}
		derived = len(remote) > 0
	} else {
		logs := a.values("-o", "--output-file")
		if len(logs) > 1 {
			return Judge, "ambiguous output"
		}
		for _, v := range logs {
			c.write(v, name)
		}
		output = a.values("-O", "--output-document")
		derived = len(output) == 0 && len(a.values("--spider")) == 0
	}
	if len(output) > 1 {
		return Judge, "ambiguous output"
	}
	if derived {
		file := path.Base(u.Path)
		if strings.HasSuffix(u.Path, "/") || u.Path == "" {
			if name == "curl" {
				return Judge, "unknown download filename"
			}
			file = "index.html"
		}
		if u.RawQuery != "" || u.RawPath != "" || !downloadName.MatchString(file) || file == "." || file == ".." {
			return Judge, "unknown download filename"
		}
		output = append(output, file)
	}
	for _, v := range output {
		if v != "-" {
			c.write(v, name)
		}
	}
	return Run, ""
}
