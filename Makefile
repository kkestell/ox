.PHONY: run-dev restart-dev install run build-go build-dev build-web test-go test-live test-web test-web-unit update-fixtures lint-go lint-web \
	format-go format-web format-docs measure install-hooks install-skills screenshots profile-transcript profile-web FORCE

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
# embeds; the build reruns when a file of the client changes, or when one is
# added, removed, or renamed, which changes WEB_FILES.
WEB := cmd/ox/web
WEB_DIST := $(WEB)/dist/index.html
WEB_SOURCES := $(wildcard $(shell git ls-files --cached --others --exclude-standard $(WEB)))
WEB_FILES := .state/web-files
GO_COMMANDS := ./cmd/ox ./cmd/ox-mcp ./cmd/oxd ./cmd/ur

# run-dev runs oxd and ox built from this checkout. It runs dev.py by its absolute path, which restart-dev matches to find this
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

# install builds Ox without the race detector, installs it in the Ox data
# directory, and runs oxd and ox as launchd agents, restarting them when they
# already run.
install: $(WEB_DIST)
	go build -buildvcs=false -o .state/install/ $(GO_COMMANDS)
	scripts/install.py .state/install

# run starts the installed oxd and ox that are not running, such as after
# Quit in the menu bar.
run:
	scripts/install.py run

# build-go builds the relay with the embedded web client.
build-go: $(WEB_DIST)
	go build -race -buildvcs=false -o bin/ $(GO_COMMANDS)

# The dev relay needs no production bundle. Leaving out the commit means
# restart-dev restarts a Go service only when its code changes.
build-dev: $(WEB)/node_modules
	go build -race -tags oxdev -buildvcs=false -o .state/bin/ $(GO_COMMANDS)

test-go: lint-go
	scripts/one-at-a-time.sh go test -race ./...

lint-go: $(GOLANGCI_LINT) $(WEB_DIST)
	gofmt -l $$(git ls-files --cached --others --exclude-standard '*.go') | (! grep .)
	go mod tidy -diff
	go fix -diff ./...
	$(GOLANGCI_LINT) run ./...

# format-go rewrites the Go in the style lint-go checks.
format-go:
	gofmt -w $$(git ls-files --cached --others --exclude-standard '*.go')

build-web: $(WEB_DIST)

# macOS ships Make 3.81, which compares timestamps only to the second.
# find -newer also compares subsecond timestamps, for edits right after a build.
$(WEB_DIST): $(WEB)/node_modules $(WEB_SOURCES) $(WEB_FILES) FORCE
	@if [ ! -f $@ ] || [ -n "$$(find $(filter-out FORCE,$^) -prune -newer $@ -print)" ]; then \
		npm --prefix $(WEB) run build; \
	fi

# WEB_FILES lists the client's files. Its rule always runs and rewrites it only
# when the list changes.
$(WEB_FILES): FORCE
	@mkdir -p $(@D)
	@printf '%s\n' $(WEB_SOURCES) | cmp -s - $@ || printf '%s\n' $(WEB_SOURCES) > $@

FORCE:

$(WEB)/node_modules: $(WEB)/package-lock.json FORCE
	@if [ ! -d $@ ] || [ -n "$$(find $< -newer $@ -print)" ]; then \
		npm --prefix $(WEB) ci && touch $@; \
	fi

# lint-web checks the web client with Biome and type-checks it with TypeScript.
lint-web: $(WEB)/node_modules
	npm --prefix $(WEB) run lint

# test-web-unit runs the web client's Vitest unit tests.
test-web-unit: $(WEB)/node_modules
	./scripts/one-at-a-time.sh npm --prefix $(WEB) run test:unit

# test-web runs the web client's lint, its Vitest unit tests, and its
# Playwright tests against a stand-in oxd.
test-web: lint-web
	npm --prefix $(WEB) test

# profile-web checks interaction budgets in production Chromium and installed Safari.
profile-web: $(WEB)/node_modules
	cd $(WEB) && npx playwright install --only-shell chromium && npx playwright test -c bench/performance.config.ts

# profile-transcript measures streaming in production and React profiling builds.
profile-transcript: $(WEB)/node_modules
	cd $(WEB) && npx playwright install --only-shell chromium webkit && npx playwright test -c bench/playwright.config.ts

# format-web rewrites the web client in the style lint-web checks.
format-web: $(WEB)/node_modules
	npm --prefix $(WEB) run format

# screenshots captures the web client headless, light and dark, for every
# scene in docs/screenshots/, or the ones named in ONLY, into
# .state/screenshots/. Optional: PLATFORM=desktop|phone.
screenshots: $(WEB)/node_modules
	scripts/capture.py $(if $(PLATFORM),--platform $(PLATFORM)) $(ONLY)

# update-fixtures rewrites the client fixtures from what oxd serves, which
# test-go checks them against.
update-fixtures:
	go test -race ./internal/server -run TestFixtures -update

# test-live drives real Claude Code with Haiku, Ur through OpenRouter, and Pi
# with Haiku, through oxd.
test-live:
	OX_LIVE=1 scripts/one-at-a-time.sh go test -race -count=1 -run TestLive -v ./internal/server

# measure prints size and complexity of every tracked Go file, as staged.
measure:
	@python3 scripts/metrics.py

format-docs:
	dprint fmt

install-hooks:
	git config core.hooksPath .githooks

# install-skills copies each skill in skills into the Ox skills directory,
# replacing the installed copy.
OX_SKILLS := $(or $(XDG_CONFIG_HOME),$(HOME)/.config)/ox/skills
install-skills:
	mkdir -p "$(OX_SKILLS)"
	for skill in skills/*/; do \
		name=$$(basename "$$skill"); \
		rm -rf "$(OX_SKILLS)/$$name"; \
		cp -R "$$skill" "$(OX_SKILLS)/$$name"; \
	done

$(GOLANGCI_LINT):
	mkdir -p bin
	release=golangci-lint-$(GOLANGCI_LINT_VERSION)-$$(go env GOOS)-$$(go env GOARCH); \
	curl -fsSL https://github.com/golangci/golangci-lint/releases/download/v$(GOLANGCI_LINT_VERSION)/$$release.tar.gz \
		| tar -xzO $$release/golangci-lint > $@
	chmod +x $@
