.PHONY: run-dev restart-dev install build-go build-dev test-go test-live update-fixtures lint-go \
	format-go format-docs measure install-hooks install-skills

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

# run-dev starts oxd built from this checkout. It runs dev.py by its absolute
# path, which restart-dev matches to find this checkout's launcher.
DEV := python3 $(CURDIR)/scripts/dev.py

run-dev:
	GORACE=halt_on_error=1 $(DEV)

# restart-dev rebuilds and restarts this checkout's oxd. On macOS, pkill and
# pgrep skip their own ancestors unless given -a; the launcher, or Ox.app,
# which starts oxd, is an ancestor of every Ox session's shell.
ANCESTORS := $(if $(filter Darwin,$(shell uname -s)),-a)

restart-dev:
	@pkill -USR2 $(ANCESTORS) -xf '[^ ]*[Pp]ython[0-9.]* $(CURDIR)/scripts/dev\.py' ||{ echo "make run-dev is not running in $(CURDIR)" >&2; exit 1; }

# install builds Ox.app with oxd and ox-mcp, without the race detector, quits
# the installed app, replaces it, and opens the new one. A running oxd keeps
# its executable; the new one runs after Quit in the menu bar.
OX_APP := '^/Applications/Ox[.]app/Contents/MacOS/Ox( |$$)'

install:
	go build -buildvcs=false -o apple/build/bin/ $(GO_COMMANDS)
	apple/build.sh apple/build/bin/ox-mcp apple/build/bin/oxd
	pkill $(ANCESTORS) -f $(OX_APP) || true
	@for i in $$(seq 100); do pgrep $(ANCESTORS) -f $(OX_APP) >/dev/null || exit 0; sleep 0.1; done; \
		echo "Ox did not quit" >&2; exit 1
	rm -rf /Applications/Ox.app
	ditto apple/build/Ox.app /Applications/Ox.app
	open /Applications/Ox.app

build-go:
	go build -race -buildvcs=false -o bin/ $(GO_COMMANDS)

build-dev:
	go build -race -buildvcs=false -o .state/bin/ $(GO_COMMANDS)

test-go: lint-go
	scripts/one-at-a-time.sh go test -race ./...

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

# test-live drives Claude Code and Pi with Haiku and agy with Gemini 4 Hydrogen,
# and checks Auto's decision model.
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
