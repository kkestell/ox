.PHONY: dev web-deps lint test format bundle install uninstall

# Match the certificate name rather than its annually changing fingerprint.
SIGN_IDENTITY ?= Apple Development

CARGO_TARGET_DIR ?= target
MACOS_DIR := macos
BUNDLE := $(CARGO_TARGET_DIR)/bundle/Ur.app
INSTALLED := $(HOME)/Applications/Ur.app

# One identifier for the entire release build, even for two installs in the same second.
BUILD_ID := $(shell git rev-parse --short=12 HEAD 2>/dev/null || echo none)$(shell test -z "$$(git status --porcelain 2>/dev/null)" || echo -dirty)-$(shell date -u +%Y%m%dT%H%M%S.%NZ)

# Serve the web client on this machine, restarting on changes. It talks to the running urd.
dev: web-deps
	cd web && bun --watch src/index.ts

web-deps:
	cd web && bun install --frozen-lockfile

# lint checks formatting and runs the compiler and Clippy lints configured in
# Cargo.toml, failing on any warning. Also check the protocol, harnesses and daemon for Linux.
# Only ur-agents may depend on a harness crate, so harness details stay out of the rest.
# Then check the formatting, lints and types of the web client.
lint: web-deps
	cargo fmt --all --check
	@for harness in ur-acp ur-claude ur-pi; do \
		users=$$(cargo tree --locked -i $$harness -e normal,build,dev --depth 1 --prefix none --format '{p}' | tail -n +2 | cut -d' ' -f1 | sort -u | paste -sd' ' -); \
		test "$$users" = ur-agents || { echo "only ur-agents may depend on $$harness, not: $$users"; exit 1; }; \
	done
	cargo clippy --workspace --all-targets --all-features --locked -- -D warnings
	cargo clippy -p ur-protocol -p ur-harness -p ur-acp -p ur-claude -p ur-pi -p ur-agents -p urd --all-targets --target x86_64-unknown-linux-gnu --locked -- -D warnings
	cd web && bun fmt --check
	cd web && bun lint --type-aware --max-warnings=0
	cd web && bun run biome lint src
	cd web && bun check

# The web client's tests run the urd that cargo built.
test: web-deps
	cargo test --workspace --all-features --locked
	cd web && URD="$(abspath $(CARGO_TARGET_DIR))/debug/urd" bun test

.PHONY: test-goose
test-goose:
	scripts/test-named.sh '-p urd --bin urd' conversation::live::read_interrupt_follow_up
	scripts/test-named.sh '-p urd --test sessions' goose_resumes_its_context

.PHONY: test-pi
test-pi:
	scripts/test-named.sh '-p urd --test sessions' pi_resumes_its_context

# CLAUDE names the Claude Code executable, which must run with a private HOME.
CLAUDE ?= $(shell command -v claude)

.PHONY: test-claude
test-claude:
	UR_TEST_CLAUDE=$(CLAUDE) scripts/test-named.sh '-p urd --test sessions' claude_resumes_its_context

# format rewrites the code in the style lint checks.
format: web-deps
	cargo fmt --all
	cd web && bun fmt

# Sign each nested executable before sealing the bundle.
bundle:
	UR_BUILD_ID=$(BUILD_ID) cargo build --workspace --release --locked --target-dir "$(CARGO_TARGET_DIR)"
	rm -rf "$(BUNDLE)"
	mkdir -p "$(BUNDLE)/Contents/MacOS" "$(BUNDLE)/Contents/Library/LaunchAgents"
	cp "$(MACOS_DIR)/Info.plist" "$(BUNDLE)/Contents/Info.plist"
	cp "$(MACOS_DIR)/org.kkestell.ur.plist" "$(BUNDLE)/Contents/Library/LaunchAgents/"
	for exe in ur urd; do \
		cp "$(CARGO_TARGET_DIR)/release/$$exe" "$(BUNDLE)/Contents/MacOS/" || exit 1; \
	done
	codesign --force --sign "$(SIGN_IDENTITY)" --identifier org.kkestell.ur.urd "$(BUNDLE)/Contents/MacOS/urd"
	codesign --force --sign "$(SIGN_IDENTITY)" "$(BUNDLE)"
	codesign --verify --strict "$(BUNDLE)"

# Install in ~/Applications and restart urd from the new bundle.
install: bundle
	"$(BUNDLE)/Contents/MacOS/ur" install
	@printf 'Installed Ur build: %s\n' "$(BUILD_ID)"

# Unregister urd and remove the installed bundle.
uninstall:
	"$(INSTALLED)/Contents/MacOS/ur" uninstall

# These gates replace the real Ur.app. Keep the ordinary bundle for recovery.
.PHONY: test-upgrade test-goose-upgrade
test-upgrade: bundle
	UR_RECOVERY_BUNDLE="$(BUNDLE)" scripts/test-named.sh '-p ur --test upgrade' launchd_restarts_a_killed_urd

test-goose-upgrade: bundle
	UR_RECOVERY_BUNDLE="$(BUNDLE)" scripts/test-named.sh '-p ur --test upgrade' installed_upgrade_continues_goose_work
