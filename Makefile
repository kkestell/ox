.PHONY: run-dev restart-dev dev-mac dev-ios build-mac install restart install-ios build-go build-dev test-go test-live \
	test-mac test-ios test-bundle update-fixtures lint-go format-go format-docs install-hooks install-skills

# A recipe that fails leaves no target behind, such as a partial download.
.DELETE_ON_ERROR:

# lint-go runs this golangci-lint release, downloaded once into bin. The version
# is in the file's name, so changing it downloads the new release.
GOLANGCI_LINT_VERSION := 2.15.0
GOLANGCI_LINT := bin/golangci-lint-$(GOLANGCI_LINT_VERSION)

# Auto's decision model uses OPENROUTER_API_KEY under run-dev and test-live.
# Every worktree reads .env from the main checkout.
-include $(dir $(shell git rev-parse --path-format=absolute --git-common-dir)).env
export OPENROUTER_API_KEY

GO_COMMANDS := ./cmd/ox-mcp ./cmd/oxd

# run-dev starts oxd built from this checkout. It runs oxd.py by its absolute
# path, which restart-dev matches to find this checkout's launcher.
DEV := python3 $(CURDIR)/scripts/oxd.py

run-dev:
	GORACE=halt_on_error=1 $(DEV)

# restart-dev rebuilds and restarts this checkout's oxd. On macOS, pkill and
# pgrep skip their own ancestors unless given -a; the launcher, or Ox.app,
# which starts oxd, is an ancestor of every Ox session's shell.
ANCESTORS := $(if $(filter Darwin,$(shell uname -s)),-a)

restart-dev:
	@pkill -USR2 $(ANCESTORS) -xf '[^ ]*[Pp]ython[0-9.]* $(CURDIR)/scripts/oxd\.py' ||{ echo "make run-dev is not running in $(CURDIR)" >&2; exit 1; }

# dev-mac and dev-ios run this checkout's Mac or iPhone app against a fresh
# oxd seeded with sample sessions, which reply from a script. SELECT opens the
# seeded session with that title; see scripts/apple/dev.py.
dev-mac:
	python3 scripts/apple/dev.py mac $(if $(SELECT),--select "$(SELECT)")

dev-ios:
	python3 scripts/apple/dev.py ios $(if $(SELECT),--select "$(SELECT)")

# build-mac builds apple/build/Ox.app with oxd and ox-mcp, without the race
# detector.
build-mac:
	go build -buildvcs=false -o apple/build/bin/ $(GO_COMMANDS)
	scripts/apple/build.sh apple/build/bin/ox-mcp apple/build/bin/oxd

# install quits the installed app, replaces it with build-mac's, and opens the
# new one. A running oxd keeps its executable; restart runs the new one.
OX_APP := '^/Applications/Ox[.]app/Contents/MacOS/Ox( |$$)'

install: build-mac
	pkill $(ANCESTORS) -f $(OX_APP) || true
	@for i in $$(seq 100); do pgrep $(ANCESTORS) -f $(OX_APP) >/dev/null || exit 0; sleep 0.1; done; \
		echo "Ox did not quit" >&2; exit 1
	rm -rf /Applications/Ox.app
	ditto apple/build/Ox.app /Applications/Ox.app
	open /Applications/Ox.app

# restart restarts the installed Ox.app and its oxd once no session is working.
# It returns at once, so an Ox session can run it and then end its turn.
restart:
	python3 scripts/apple/restart.py

# install-ios installs a Release build on the paired iPhone, or on the one
# IPHONE names by UDID when several are paired.
install-ios:
	python3 scripts/apple/install_ios.py $(IPHONE)

build-go:
	go build -race -buildvcs=false -o bin/ $(GO_COMMANDS)

build-dev:
	go build -race -buildvcs=false -o .state/bin/ $(GO_COMMANDS)

test-go: lint-go
	go test -race ./...

lint-go: $(GOLANGCI_LINT)
	gofmt -l $$(git ls-files --cached --others --exclude-standard '*.go') | (! grep .)
	go mod tidy -diff
	go fix -diff ./...
	$(GOLANGCI_LINT) run ./...

# format-go rewrites the Go in the style lint-go checks.
format-go:
	gofmt -w $$(git ls-files --cached --others --exclude-standard '*.go')

# update-fixtures rewrites the client fixtures from what oxd serves, which
# test-go checks them against.
update-fixtures:
	go test -race ./internal/server -run TestFixtures -update

# test-mac and test-ios run the UI tests, or those TESTS names as Class or
# Class/testName. The Mac tests use the pointer and keyboard; the iPhone tests
# run in a disposable simulator.
test-mac:
	python3 scripts/apple/test_mac.py $(TESTS)

test-ios:
	python3 scripts/apple/test_ios.py $(TESTS)

# test-bundle checks that opening build-mac's Ox.app launches it beside its
# own oxd.
test-bundle: build-mac
	python3 scripts/apple/bundle_test.py

# test-live drives Claude Code and Pi with Haiku and agy with Gemini 4 Hydrogen,
# and checks Auto's decision model.
test-live:
	OX_LIVE=1 go test -race -count=1 -run TestLive -v ./internal/server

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
