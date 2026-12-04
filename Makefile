.PHONY: dev restart build test live lint format metrics docs hooks skills mac mac-test mac-ui mac-app mac-bundle-test ios iphone install

# A recipe that fails leaves no target behind, such as a partial download.
.DELETE_ON_ERROR:

# lint runs this golangci-lint release, downloaded once into bin. The version
# is in the file's name, so changing it downloads the new release.
GOLANGCI_LINT_VERSION := 2.15.0
GOLANGCI_LINT := bin/golangci-lint-$(GOLANGCI_LINT_VERSION)

# .env holds OPENROUTER_API_KEY, Ur's key under make dev, make live, and
# tests. Only that key reaches oxd and tests.
# It lives in the main checkout, which every worktree reads it from.
-include $(dir $(shell git rev-parse --path-format=absolute --git-common-dir)).env
export OPENROUTER_API_KEY

# dev runs oxd and Ox.app built from this checkout. It runs dev.mjs by its
# absolute path, which restart matches to find this checkout's stack.
DEV := node $(CURDIR)/scripts/dev.mjs

dev: build mac
	GORACE=halt_on_error=1 $(DEV)

# restart rebuilds and restarts what changed in this checkout's make dev. On
# macOS, pkill skips its own ancestors unless given -a, and the stack is an
# ancestor of every Ox session's shell.
ANCESTORS := $(if $(filter Darwin,$(shell uname -s)),-a)

restart:
	@pkill -USR2 $(ANCESTORS) -xf '$(DEV)' ||{ echo "make dev is not running in $(CURDIR)" >&2; exit 1; }

# build leaves the commit out of the binaries, so a binary changes only with
# its code, and restart leaves a service whose code is unchanged running.
build:
	go build -race -buildvcs=false -o bin/ ./cmd/ox-mcp ./cmd/oxd ./cmd/ur

test: lint
	go test -race ./...
	node --test scripts/stack.test.mjs

lint: $(GOLANGCI_LINT)
	gofmt -l $$(git ls-files --cached --others --exclude-standard '*.go') | (! grep .)
	go mod tidy -diff
	go fix -diff ./...
	$(GOLANGCI_LINT) run ./...

# format rewrites the Go in the style lint checks.
format:
	gofmt -w $$(git ls-files --cached --others --exclude-standard '*.go')

# live drives real Claude Code processes with Haiku through oxd, and Ur
# through OpenRouter.
live:
	OX_LIVE=1 go test -race -count=1 -run TestLive -v ./internal/server

# mac builds apple/build/Ox.app, and mac-test runs its tests.
mac:
	apple/build.sh

mac-test:
	cd apple && swift test

# mac-ui runs the Mac UI tests, or the ones named in ONLY, such as
# ONLY=SidebarTests or ONLY=SidebarTests/testPinAndUnpin. They drive the
# screen and pointer while they run. The Mac UI tests workflow runs them on
# GitHub when started by hand.
mac-ui:
	apple/macOS/test.py $(ONLY)

# ios builds the shared app for iPhone Simulator without signing.
ios:
	xcodebuild -project apple/Ox.xcodeproj -scheme Ox -sdk iphonesimulator \
		-derivedDataPath apple/build/ios CODE_SIGNING_ALLOWED=NO build

# iphone builds Ox in Release and installs it on the paired iPhone, or on the
# one whose UDID is in IPHONE.
iphone:
	apple/iOS/install.py $(IPHONE)

# mac-app builds apple/build/Ox.app with oxd, ox-mcp, and ur in its helper
# app, without the race detector, and mac-bundle-test opens a copy of it while
# its oxd runs.
mac-app:
	go build -buildvcs=false -o apple/build/bin/ ./cmd/ox-mcp ./cmd/oxd ./cmd/ur
	apple/build.sh apple/build/bin/ox-mcp apple/build/bin/oxd apple/build/bin/ur

mac-bundle-test: mac-app
	apple/bundle_test.py

# install replaces /Applications/Ox.app with the app mac-app builds. It refuses
# while the installed Ox.app or its oxd runs, since that oxd would start the
# new ur and ox-mcp.
install: mac-app
	@if pgrep -f '^/Applications/Ox.app/Contents/' >/dev/null; then \
		echo "quit Ox and its menu bar oxd first" >&2; exit 1; \
	fi
	rm -rf /Applications/Ox.app
	ditto apple/build/Ox.app /Applications/Ox.app

# metrics prints size and complexity of every tracked Go file, as staged.
metrics:
	@python3 scripts/metrics.py

docs:
	dprint fmt

hooks:
	git config core.hooksPath .githooks

# skills installs the Ox skills for the user's coding agents.
skills:
	npx -y skills add ./.claude/skills --global --yes --skill '*' \
		-a claude-code -a codex -a opencode -a antigravity

$(GOLANGCI_LINT):
	mkdir -p bin
	release=golangci-lint-$(GOLANGCI_LINT_VERSION)-$$(go env GOOS)-$$(go env GOARCH); \
	curl -fsSL https://github.com/golangci/golangci-lint/releases/download/v$(GOLANGCI_LINT_VERSION)/$$release.tar.gz \
		| tar -xzO $$release/golangci-lint > $@
	chmod +x $@
