.PHONY: lint test format bundle install uninstall test-skip-adoption

# Match the certificate name rather than its annually changing fingerprint.
SIGN_IDENTITY ?= Apple Development

CARGO_TARGET_DIR ?= target
MACOS_DIR := macos
BUNDLE := $(CARGO_TARGET_DIR)/bundle/Ur.app
INSTALLED := $(HOME)/Applications/Ur.app

# One identifier for the entire release build, even for two installs in the same second.
BUILD_ID := $(shell git rev-parse --short=12 HEAD 2>/dev/null || echo none)$(shell test -z "$$(git status --porcelain 2>/dev/null)" || echo -dirty)-$(shell date -u +%Y%m%dT%H%M%S.%NZ)

# lint checks formatting and runs the compiler and Clippy lints configured in
# Cargo.toml, failing on any warning. Also check the protocol, harnesses, holder and daemon for Linux.
lint:
	cargo fmt --all --check
	cargo clippy --workspace --all-targets --all-features --locked -- -D warnings
	cargo clippy -p ur-protocol -p ur-harness -p ur-pi -p ur-hold -p urd --all-targets --target x86_64-unknown-linux-gnu --locked -- -D warnings

test:
	cargo test --workspace --all-features --locked

.PHONY: test-pi
test-pi:
	scripts/test-named.sh '-p urd --bin urd' conversation::live::read_interrupt_follow_up

# Isolated debug stack, but a real window on the current macOS desktop.
.PHONY: test-client-window
test-client-window:
	cargo build --workspace --features ur/driver --locked
	scripts/test-named.sh '-p ur --bin ur --features driver' client::tests::live::macos_conversation_window

# An ordinary urd must list a ticker it did not start, and one that skips adoption must omit it.
test-skip-adoption:
	cargo build -p urd -p ur-hold --locked
	RUSTFLAGS='--cfg ur_skip_adoption' cargo build -p urd -p ur-hold --locked --target-dir target/skip-adoption
	UR_SKIP_ADOPTION_URD="$(CURDIR)/target/skip-adoption/debug/urd" scripts/test-named.sh '-p urd --test holders --all-features' only_urd_that_skips_adoption_omits_the_ticker

# format rewrites the code in the style lint checks.
format:
	cargo fmt --all

# Sign each nested executable before sealing the bundle.
bundle:
	UR_BUILD_ID=$(BUILD_ID) cargo build --workspace --release --locked --target-dir "$(CARGO_TARGET_DIR)"
	rm -rf "$(BUNDLE)"
	mkdir -p "$(BUNDLE)/Contents/MacOS" "$(BUNDLE)/Contents/Library/LaunchAgents"
	cp "$(MACOS_DIR)/Info.plist" "$(BUNDLE)/Contents/Info.plist"
	cp "$(MACOS_DIR)/org.kkestell.ur.plist" "$(BUNDLE)/Contents/Library/LaunchAgents/"
	for exe in ur urd ur-hold ur-ticker; do \
		cp "$(CARGO_TARGET_DIR)/release/$$exe" "$(BUNDLE)/Contents/MacOS/" || exit 1; \
	done
	codesign --force --sign "$(SIGN_IDENTITY)" --identifier org.kkestell.ur.urd "$(BUNDLE)/Contents/MacOS/urd"
	codesign --force --sign "$(SIGN_IDENTITY)" --identifier org.kkestell.ur.ur-hold "$(BUNDLE)/Contents/MacOS/ur-hold"
	codesign --force --sign "$(SIGN_IDENTITY)" --identifier org.kkestell.ur.ur-ticker "$(BUNDLE)/Contents/MacOS/ur-ticker"
	codesign --force --sign "$(SIGN_IDENTITY)" "$(BUNDLE)"
	codesign --verify --strict "$(BUNDLE)"

# Install in ~/Applications and restart urd and the client from the new bundle.
install: bundle
	"$(BUNDLE)/Contents/MacOS/ur" install
	@printf 'Installed Ur build: %s\n' "$(BUILD_ID)"

# Quit the client, unregister urd, and remove the installed bundle.
uninstall:
	"$(INSTALLED)/Contents/MacOS/ur" uninstall

# These gates replace the real Ur.app. Keep the ordinary bundle for recovery.
.PHONY: test-upgrade test-skip-setsid test-pi-upgrade
test-upgrade: bundle
	UR_RECOVERY_BUNDLE="$(BUNDLE)" scripts/test-named.sh '-p ur --test upgrade' installed_upgrade_keeps_running_holders launchd_restarts_a_killed_urd

test-skip-setsid: bundle
	UR_RECOVERY_BUNDLE="$(BUNDLE)" scripts/test-named.sh '-p ur --test upgrade' upgrade_detects_holders_without_setsid

test-pi-upgrade: bundle
	UR_RECOVERY_BUNDLE="$(BUNDLE)" scripts/test-named.sh '-p ur --test upgrade' installed_upgrade_keeps_pi_sessions
