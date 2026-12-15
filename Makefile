.PHONY: lint test format bundle install uninstall test-spike test-skip-adoption

# Match the certificate name rather than its annually changing fingerprint.
SIGN_IDENTITY ?= Apple Development

BUNDLE := target/bundle/Ur.app
INSTALLED := $(HOME)/Applications/Ur.app

# One identifier for the entire release build, even for two installs in the same second.
BUILD_ID := $(shell git rev-parse --short=12 HEAD 2>/dev/null || echo none)$(shell test -z "$$(git status --porcelain 2>/dev/null)" || echo -dirty)-$(shell date -u +%Y%m%dT%H%M%S.%NZ)

# lint checks formatting and runs the compiler and Clippy lints configured in
# Cargo.toml, failing on any warning. Also check the protocol, holder and daemon for Linux.
lint:
	cargo fmt --all --check
	cargo clippy --workspace --all-targets --all-features --locked -- -D warnings
	cargo clippy -p ur-protocol -p ur-hold -p urd --all-targets --target x86_64-unknown-linux-gnu --locked -- -D warnings

test:
	cargo test --workspace --all-features --locked

# Isolated debug stack, but a real window on the current macOS desktop.
.PHONY: test-client-window
test-client-window:
	cargo build --workspace --features ur/driver --locked
	cargo test -p ur --bin ur --features driver --locked -- --ignored --exact client::tests::live::macos_window_continues_across_a_restart --nocapture

# The restart test must hang against a urd that skips adoption.
test-skip-adoption:
	RUSTFLAGS='--cfg ur_skip_adoption' cargo build -p urd -p ur-hold --locked --target-dir target/skip-adoption
	UR_SKIP_ADOPTION_URD="$(CURDIR)/target/skip-adoption/debug/urd" cargo test -p urd --test holders --all-features --locked -- --ignored --exact restarts_hang_without_adoption

# Run concurrent copies of the test suite on busy cores.
.PHONY: test-load
test-load:
	scripts/test-load.sh $(ROUNDS)

# format rewrites the code in the style lint checks.
format:
	cargo fmt --all

# Sign each nested executable before sealing the bundle.
bundle:
	UR_BUILD_ID=$(BUILD_ID) cargo build --workspace --release --locked
	rm -rf $(BUNDLE)
	mkdir -p $(BUNDLE)/Contents/MacOS $(BUNDLE)/Contents/Library/LaunchAgents
	cp macos/Info.plist $(BUNDLE)/Contents/Info.plist
	cp macos/org.kkestell.ur.plist $(BUNDLE)/Contents/Library/LaunchAgents/
	cp target/release/ur target/release/urd target/release/ur-hold target/release/ur-ticker $(BUNDLE)/Contents/MacOS/
	codesign --force --sign "$(SIGN_IDENTITY)" --identifier org.kkestell.ur.urd $(BUNDLE)/Contents/MacOS/urd
	codesign --force --sign "$(SIGN_IDENTITY)" --identifier org.kkestell.ur.ur-hold $(BUNDLE)/Contents/MacOS/ur-hold
	codesign --force --sign "$(SIGN_IDENTITY)" --identifier org.kkestell.ur.ur-ticker $(BUNDLE)/Contents/MacOS/ur-ticker
	codesign --force --sign "$(SIGN_IDENTITY)" $(BUNDLE)
	codesign --verify --strict $(BUNDLE)

# Install in ~/Applications and restart urd and the client from the new bundle.
install: bundle
	$(BUNDLE)/Contents/MacOS/ur install

# Quit the client, unregister urd, and remove the installed bundle.
uninstall:
	"$(INSTALLED)/Contents/MacOS/ur" uninstall

# This gate uses the real ~/Applications/Ur.app and login keychain.
test-spike:
	cargo test -p ur --test install_spike --locked -- --ignored --nocapture
