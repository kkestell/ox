.PHONY: run-dev restart-dev build-go build-web build-mac build-mac-release build-ios test-go test-web test-web-e2e bench-web \
	test-kit test-live update-fixtures test-mac-ui test-ios-ui lint-go lint-web format-go format-web format-docs \
	measure install-mac install-iphone install-hooks screenshots compare compare-references

# A recipe that fails leaves no target behind, such as a partial download.
.DELETE_ON_ERROR:

# lint-go runs this golangci-lint release, downloaded once into bin. The version
# is in the file's name, so changing it downloads the new release.
GOLANGCI_LINT_VERSION := 2.15.0
GOLANGCI_LINT := bin/golangci-lint-$(GOLANGCI_LINT_VERSION)

# .env holds OPENROUTER_API_KEY, Ur's key under run-dev, test-live, and
# tests. Only that key reaches oxd and tests. It lives in the main checkout,
# which every worktree reads it from.
-include $(dir $(shell git rev-parse --path-format=absolute --git-common-dir)).env
export OPENROUTER_API_KEY

# The web client lives in cmd/ox/web. build-web builds it into dist, which ox
# embeds; the build reruns when a file it reads changes.
WEB := cmd/ox/web
WEB_DIST := $(WEB)/dist/index.html
WEB_SOURCES := $(shell find $(WEB)/src $(WEB)/public -type f 2>/dev/null) \
	$(addprefix $(WEB)/,index.html package-lock.json tsconfig.json vite.config.ts)

# run-dev runs oxd, the ox web relay, and Ox.app built from this checkout, and the iPhone app in a
# new simulator device when the checkout's configuration sets iphone_port. It
# runs dev.py by its absolute path, which restart-dev matches to find this
# checkout's stack. On macOS, Python reports its executable's full path.
DEV := python3 $(CURDIR)/scripts/dev.py

run-dev:
	GORACE=halt_on_error=1 $(DEV)

# restart-dev rebuilds and restarts what changed in this checkout's run-dev. On
# macOS, pkill skips its own ancestors unless given -a, and the stack is an
# ancestor of every Ox session's shell.
ANCESTORS := $(if $(filter Darwin,$(shell uname -s)),-a)

restart-dev:
	@pkill -USR2 $(ANCESTORS) -xf '[^ ]*[Pp]ython[0-9.]* $(CURDIR)/scripts/dev\.py' ||{ echo "make run-dev is not running in $(CURDIR)" >&2; exit 1; }

# build-go leaves the commit out of the binaries, so a binary changes only with
# its code, and restart-dev leaves a service whose code is unchanged running.
# ox embeds the web client's build.
build-go: $(WEB_DIST)
	go build -race -buildvcs=false -o bin/ ./cmd/ox ./cmd/ox-mcp ./cmd/oxd ./cmd/ur

test-go: lint-go
	go test -race ./...

lint-go: $(GOLANGCI_LINT) $(WEB_DIST)
	gofmt -l $$(git ls-files --cached --others --exclude-standard '*.go') | (! grep .)
	go mod tidy -diff
	go fix -diff ./...
	$(GOLANGCI_LINT) run ./...

# format-go rewrites the Go in the style lint-go checks.
format-go:
	gofmt -w $$(git ls-files --cached --others --exclude-standard '*.go')

# build-web builds the web client into dist, which ox embeds; the build reruns
# when a file it reads changes.
build-web: $(WEB_DIST)

$(WEB_DIST): $(WEB)/node_modules $(WEB_SOURCES)
	npm --prefix $(WEB) run build

$(WEB)/node_modules: $(WEB)/package-lock.json
	npm --prefix $(WEB) ci
	touch $@

# lint-web checks the web client's TypeScript and CSS, and test-web runs its
# unit tests.
lint-web: $(WEB)/node_modules
	npm --prefix $(WEB) run lint

test-web: lint-web
	npm --prefix $(WEB) test

# test-web-e2e drives the web client in headless Chromium against oxd with the
# fake harness, or the specs named in ONLY, such as ONLY=session.
test-web-e2e: $(WEB)/node_modules
	npm --prefix $(WEB) run e2e -- $(ONLY)

# bench-web measures streaming, scrolling, and bundle size against budgets.
# ONLY selects scenario prefixes; RUNS, BASE, and PROFILE configure the run.
bench-web: $(WEB)/node_modules
	npm --prefix $(WEB) run bench -- $(ONLY)

# format-web rewrites the web client in the style lint-web checks.
format-web: $(WEB)/node_modules
	npm --prefix $(WEB) run format

# update-fixtures rewrites OxKit's fixtures from what oxd serves, which
# test-go checks them against.
update-fixtures:
	go test -race ./internal/server -run TestFixtures -update

# test-live drives real Claude Code with Haiku, Ur through OpenRouter, and Pi
# with Haiku, through oxd.
test-live:
	OX_LIVE=1 go test -race -count=1 -run TestLive -v ./internal/server

# build-mac builds apple/build/Ox.app.
build-mac:
	apple/build.sh

# test-kit runs the tests of OxKit, the logic the Mac and iPhone apps share.
test-kit:
	cd apple && swift test

# test-mac-ui runs the Mac UI tests, or the ones named in ONLY, such as
# ONLY=TranscriptTests or ONLY=TranscriptTests/testJumpsBackToTheBottom. They
# drive the screen and pointer while they run.
test-mac-ui:
	apple/macOS/test.py $(ONLY)

# test-ios-ui runs the iPhone UI tests, or the ones named in ONLY, such as
# ONLY=TranscriptTests or ONLY=TranscriptTests/testJumpsBackToTheBottom, on a
# disposable simulator, each against a disposable oxd.
test-ios-ui:
	apple/iOS/test.py $(ONLY)

# build-ios builds the shared app for iPhone Simulator without signing.
build-ios:
	xcodebuild -project apple/Ox.xcodeproj -scheme Ox -sdk iphonesimulator \
		-derivedDataPath apple/build/ios CODE_SIGNING_ALLOWED=NO build

# install-iphone builds Ox in Release and installs it on the paired iPhone, or
# on the one whose UDID is in IPHONE.
install-iphone:
	apple/iOS/install.py $(IPHONE)

# build-mac-release builds apple/build/Ox.app with oxd, ox-mcp, and ur in its
# helper app, without the race detector.
build-mac-release:
	go build -buildvcs=false -o apple/build/bin/ ./cmd/ox-mcp ./cmd/oxd ./cmd/ur
	apple/build.sh apple/build/bin/ox-mcp apple/build/bin/oxd apple/build/bin/ur

# install-mac checks that the app build-mac-release builds opens while its oxd
# runs, then replaces /Applications/Ox.app with it. It refuses while the
# installed Ox.app or its oxd runs, since that oxd would start the new ur and
# ox-mcp.
install-mac: build-mac-release
	@if pgrep -f '^/Applications/Ox.app/Contents/' >/dev/null; then \
		echo "quit Ox and its menu bar oxd first" >&2; exit 1; \
	fi
	apple/bundle_test.py
	rm -rf /Applications/Ox.app
	ditto apple/build/Ox.app /Applications/Ox.app

# measure prints size and complexity of every tracked Go and Swift file, as staged.
measure:
	@python3 scripts/metrics.py

format-docs:
	dprint fmt

install-hooks:
	git config core.hooksPath .githooks

# screenshots captures light and dark PNGs into docs/images/ for every scene in
# docs/screenshots/ (or the scenes named in ONLY), using a stand-in oxd.
# Optional: PLATFORM=mac|ios, SIMULATOR=<udid>.
screenshots:
	scripts/screenshots.py capture $(if $(PLATFORM),--platform $(PLATFORM)) $(if $(SIMULATOR),--simulator $(SIMULATOR)) $(ONLY)

# compare-references captures Ox.app's references for scripts/compare.py, once
# per Ox.app source, into a cache every checkout shares, for every scene or the
# ones named in ONLY. Optional: PLATFORM=mac|ios, SIMULATOR=<udid>. The Mac
# capture drives the screen and pointer while it runs.
compare-references:
	scripts/screenshots.py references $(if $(PLATFORM),--platform $(PLATFORM)) $(if $(SIMULATOR),--simulator $(SIMULATOR)) $(ONLY)

# compare captures the web client headless for every scene or the ones named
# in ONLY, and writes images that set it beside Ox.app's references.
# Optional: PLATFORM=desktop|phone.
compare:
	scripts/compare.py $(if $(PLATFORM),--platform $(PLATFORM)) $(ONLY)

$(GOLANGCI_LINT):
	mkdir -p bin
	release=golangci-lint-$(GOLANGCI_LINT_VERSION)-$$(go env GOOS)-$$(go env GOARCH); \
	curl -fsSL https://github.com/golangci/golangci-lint/releases/download/v$(GOLANGCI_LINT_VERSION)/$$release.tar.gz \
		| tar -xzO $$release/golangci-lint > $@
	chmod +x $@
