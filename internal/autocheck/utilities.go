package autocheck

import (
	"path/filepath"
	"regexp"
	"slices"
	"strings"

	"mvdan.cc/sh/v3/syntax"
)

// Unlisted flags have no known effect or arity. In particular, none of
// these search/display modes selects another program.
var utilityOptions = map[string]options{
	"fd":      {flags: "-H -I -i -s -p -a --hidden --no-ignore --absolute-path --full-path", values: "-t --type -e --extension -d --max-depth", end: true},
	"rg":      {flags: "-i -s -n -l -L -F -v -w -x -c -H -h --files --hidden --no-ignore --line-number --files-with-matches --fixed-strings", values: "-e --regexp -g --glob -t --type -A -B -C", end: true},
	"bat":     {flags: "-n -p --plain --number --paging=never", end: true},
	"uniq":    {flags: "-c -d -u -i", values: "-f -s", end: true},
	"base64":  {flags: "-d -D --decode", values: "-i --input -o --output", end: true},
	"tree":    {flags: "-a -d -f -i -l -p -s -h -J", values: "-L -o"},
	"yq":      {flags: "-r -P --prettyPrint -i --inplace", end: true},
	"sort":    {flags: "-r -n -u -f -b -h -V", values: "-k -t -o --output", end: true},
	"mkdir":   {flags: "-p -v --parents", values: "-m --mode", end: true},
	"touch":   {flags: "-a -m -c -h", values: "-t -r", end: true},
	"tee":     {flags: "-a -i --append", end: true},
	"cp":      {flags: "-a -R -r -p -P -f -n -v -T", values: "-t --target-directory", end: true},
	"mv":      {flags: "-f -n -v -T", values: "-t --target-directory", end: true},
	"ln":      {flags: "-s -f -n -v -T", values: "-t --target-directory", end: true},
	"install": {flags: "-d -p -v", values: "-t --target-directory -m", end: true},
	"rsync":   {flags: "-a -v -r -t -z -h -n --archive --verbose --recursive --times --dry-run", end: true},
}
var simpleSelector = regexp.MustCompile(`^\.(?:[A-Za-z_][A-Za-z_0-9]*|\[\])?(?:\.[A-Za-z_][A-Za-z_0-9]*|\[\])*$`)

func (c *checker) utility(name string, args []*syntax.Word) (Verdict, string) {
	words, ok := c.fileArgs(args)
	if !ok {
		return Judge, name + " with a computed argument"
	}
	switch name {
	case "sed":
		return c.sedRule(words)
	case "lipo":
		if len(words) >= 2 && slices.Contains([]string{"-info", "-archs", "-detailed_info"}, words[0]) && !slices.ContainsFunc(words[1:], isOption) {
			return Run, ""
		}
		if len(words) >= 4 && words[0] == "-create" && words[len(words)-2] == "-output" && !slices.ContainsFunc(words[1:len(words)-2], isOption) && !isOption(words[len(words)-1]) {
			c.write(words[len(words)-1], name)
			return Run, ""
		}
		return Judge, "unrecognized lipo operation"
	case "xxd":
		if len(words) > 0 && (words[0] == "-p" || words[0] == "-g" && len(words) > 1 && words[1] == "1") {
			if words[0] == "-g" {
				words = words[1:]
			}
			words = words[1:]
		}
		if len(words) > 2 || slices.ContainsFunc(words, isOption) {
			return Judge, "unrecognized xxd operation"
		}
		if len(words) == 2 {
			c.write(words[1], name)
		}
		return Run, ""
	}
	spec := utilityOptions[name]
	a, ok := spec.parse(words)
	if !ok {
		return Judge, "unrecognized " + name + " operation"
	}
	// BSD getopt stops at the first operand. A later option could
	// instead be a filename, so don't use the GNU parse alone.
	switch name {
	case "uniq", "base64", "mkdir", "touch", "tee", "cp", "mv", "ln", "install":
		leading, _ := spec.prefix(words)
		if len(leading.operands) != len(a.operands) {
			switch name {
			case "cp", "mv", "ln", "install":
				if !c.copyTargets(name, leading) {
					return Judge, "ambiguous output"
				}
			default:
				return Judge, "unrecognized " + name + " operation"
			}
		}
	}
	for _, opt := range a.opts {
		c.sensitive(opt.value)
	}
	files := a.operands
	switch name {
	case "uniq":
		if len(files) > 2 {
			return Judge, "unrecognized uniq operation"
		}
		if len(files) == 2 {
			c.write(files[1], name)
		}
	case "tree", "base64":
		out := a.values("-o", "--output")
		if len(out) > 1 {
			return Judge, "ambiguous output"
		}
		for _, v := range out {
			c.write(v, name)
		}
	case "yq":
		if len(files) > 0 && files[0] == "eval" {
			files = files[1:]
		}
		if len(files) == 0 || !simpleSelector.MatchString(files[0]) {
			return Judge, "unrecognized yq expression"
		}
		if len(a.values("-i", "--inplace")) > 0 {
			if len(files) < 2 {
				return Judge, "ambiguous output"
			}
			for _, v := range files[1:] {
				c.write(v, name)
			}
		}
	case "sort":
		if len(a.values("-o", "--output")) > 0 {
			return Judge, "sort writes a file"
		}
	case "cp", "mv", "ln", "install":
		if !c.copyTargets(name, a) {
			return Judge, "ambiguous output"
		}
	case "mkdir", "touch", "tee":
		for _, v := range files {
			c.write(v, name)
		}
	case "rsync":
		if len(files) < 2 {
			return Judge, "unrecognized rsync operation"
		}
		for _, v := range files {
			if strings.Contains(v, ":") {
				return Judge, "remote rsync"
			}
			c.write(v, name)
		}
		c.copyInto(name, files[len(files)-1], files[:len(files)-1])
	}
	return Run, ""
}

func (c *checker) copyTargets(name string, a argv) bool {
	files := a.operands
	targets := a.values("-t", "--target-directory")
	if len(targets) > 1 || len(targets) > 0 && len(a.values("-T")) > 0 {
		return false
	}
	for _, v := range append(files, targets...) {
		c.write(v, name)
	}
	switch {
	case name == "install" && len(a.values("-d")) > 0:
	case len(targets) == 1:
		c.copyInto(name, targets[0], files)
	case len(files) >= 2:
		c.copyInto(name, files[len(files)-1], files[:len(files)-1])
	case name == "ln" && len(files) == 1:
		c.copyInto(name, ".", files)
	default:
		return false
	}
	return true
}

// A destination can be a directory even when the option doesn't say so.
func (c *checker) copyInto(name, dest string, sources []string) {
	for _, src := range sources {
		c.write(filepath.Join(dest, filepath.Base(src)), name)
	}
}
func isOption(s string) bool { return s != "-" && strings.HasPrefix(s, "-") }

// Keep scripts small enough to recognize in full. In particular, neither
// script files, extra commands nor substitution flags can introduce effects.
var sedScript = regexp.MustCompile(`^([0-9]+(,[0-9]+)?)?p$|^s/[-A-Za-z0-9_ .]+/[-A-Za-z0-9_ .]*/[gp]?$`)
var backupSuffix = regexp.MustCompile(`^[-A-Za-z0-9_.]+$`)

func (c *checker) sedRule(words []string) (Verdict, string) {
	inPlace, bsdEmpty, positional := false, false, false
	backup := ""
	var scripts, files []string
	for len(words) > 0 {
		w := words[0]
		words = words[1:]
		switch {
		case positional && isOption(w):
			return Judge, "unrecognized sed operation"
		case w == "-n" || w == "-E":
		case w == "-e" || w == "--expression":
			if len(words) == 0 {
				return Judge, "unrecognized sed operation"
			}
			scripts = append(scripts, words[0])
			words = words[1:]
		case w == "-i" || w == "--in-place" || strings.HasPrefix(w, "-i") || strings.HasPrefix(w, "--in-place="):
			if inPlace {
				return Judge, "unrecognized sed operation"
			}
			inPlace = true
			switch {
			case w == "-i":
				if len(words) == 0 {
					return Judge, "sed -i on no files"
				}
				switch words[0] {
				case "":
					bsdEmpty = true
					words = words[1:]
				case "-e":
					backup = "-e"
				default:
					return Judge, "unrecognized sed operation"
				}
			case w != "--in-place":
				if s, ok := strings.CutPrefix(w, "--in-place="); ok {
					backup = s
				} else {
					backup = strings.TrimPrefix(w, "-i")
				}
				if !backupSuffix.MatchString(backup) {
					return Judge, "unrecognized sed operation"
				}
			}
		case isOption(w):
			return Judge, "unrecognized sed operation"
		case len(scripts) == 0:
			positional = true
			scripts = append(scripts, w)
			if bsdEmpty {
				c.write(w, "sed -i")
			}
		default:
			positional = true
			files = append(files, w)
		}
	}
	if len(scripts) == 0 || slices.ContainsFunc(scripts, func(s string) bool { return !sedScript.MatchString(s) }) {
		return Judge, "unrecognized sed script"
	}
	if inPlace {
		// With bare -i, BSD may consume -e as its suffix. A second
		// expression would change the role of the first script in that parse.
		if backup == "-e" && len(scripts) != 1 {
			return Judge, "unrecognized sed operation"
		}
		if len(files) == 0 {
			return Judge, "sed -i on no files"
		}
		for _, f := range files {
			c.write(f, "sed -i")
			if backup != "" {
				c.write(f+backup, "sed -i")
			}
		}
	}
	return Run, ""
}
