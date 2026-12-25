.PHONY: dev web-deps lint test format screenshots

CARGO_TARGET_DIR ?= target
SCREENSHOTS_DIR ?= target/screenshots

# Run Ur: urd, and the web client, which restarts on changes. Both stop together.
dev: web-deps
	cargo build --locked -p urd -p ur-native --target-dir "$(CARGO_TARGET_DIR)"
	"$(CARGO_TARGET_DIR)/debug/urd" & trap "kill $$!" EXIT; cd web && bun --watch src/index.ts

web-deps:
	cd web && bun install --frozen-lockfile

# See docs/screenshots.md for the one-time Chromium setup.
screenshots: web-deps
	cargo build --locked -p urd -p ur-native --target-dir "$(CARGO_TARGET_DIR)"
	cd web && bun run test/screenshots.ts "$(abspath $(CARGO_TARGET_DIR))/debug/urd" "$(abspath $(SCREENSHOTS_DIR))"

# Install Ur in ~/.local/bin and have launchd run it, restarting it if it is running. Needs macOS.
.PHONY: install
install: web-deps
	cargo build --release --locked -p urd -p ur-native --target-dir "$(CARGO_TARGET_DIR)"
	cd web && bun build --compile --production src/index.ts --outfile "$(abspath $(CARGO_TARGET_DIR))/release/ur"
	mkdir -p ~/.local/bin
	cd "$(CARGO_TARGET_DIR)/release" && install -S ur urd ur-agent ~/.local/bin
	python3 scripts/install.py

# Install the Mac app in /Applications and open it, in place of the one there. It connects to the
# urd that `make install` has launchd run. Needs Xcode.
UR_APP := '^/Applications/Ur[.]app/Contents/MacOS/Ur( |$$)'
.PHONY: install-mac
install-mac:
	scripts/apple/build.sh
	pkill -f $(UR_APP) || true
	@for i in $$(seq 100); do pgrep -f $(UR_APP) >/dev/null || exit 0; sleep 0.1; done; \
		echo "Ur did not quit" >&2; exit 1
	rm -rf /Applications/Ur.app
	ditto apple/build/Ur.app /Applications/Ur.app
	open /Applications/Ur.app

# Install the iOS app on the iPhone paired with this Mac. Needs Xcode.
.PHONY: install-ios
install-ios:
	python3 scripts/install-ios.py

# Run the Mac or iPhone app of this checkout against a urd of its own, seeded with sample sessions
# that reply from a script. SELECT opens the session with that title. Needs Xcode.
.PHONY: dev-mac dev-ios
dev-mac dev-ios: dev-%:
	python3 scripts/apple/dev.py $* $(if $(SELECT),--select "$(SELECT)")

# lint checks formatting and runs the compiler and Clippy lints configured in
# Cargo.toml, failing on any warning. Also check the protocol, harnesses and daemon for Linux.
# Only ur-agents may depend on a harness crate, so harness details stay out of the rest.
# Then check the formatting, lints and types of the web client.
lint: web-deps
	cargo fmt --all --check
	@for harness in ur-claude ur-native; do \
		users=$$(cargo tree --locked -i $$harness -e normal,build,dev --depth 1 --prefix none --format '{p}' | tail -n +2 | cut -d' ' -f1 | sort -u | paste -sd' ' -); \
		test "$$users" = ur-agents || { echo "only ur-agents may depend on $$harness, not: $$users"; exit 1; }; \
	done
	cargo clippy --workspace --all-targets --all-features --locked -- -D warnings
	cargo clippy -p ur-protocol -p ur-harness -p ur-claude -p ur-native -p ur-agents -p ur-git -p ur-pairing -p ur-shell -p ur-skills -p ur-tools -p ur-web -p urd --all-targets --target x86_64-unknown-linux-gnu --locked -- -D warnings
	cd web && bun fmt --check
	cd web && bun lint --type-aware --max-warnings=0
	cd web && bun run biome lint src
	cd web && bun check

# The web client's tests run the urd that cargo built.
test: web-deps
	cargo test --workspace --all-features --locked
	cd web && URD="$(abspath $(CARGO_TARGET_DIR))/debug/urd" bun test

.PHONY: test-claude
test-claude:
	UR_TEST_CLAUDE="$$(command -v claude)" scripts/test-named.sh '-p urd --test sessions' \
		claude_resumes_its_context claude_sees_an_image_it_reads \
		claude_starts_a_child_and_hears_from_it

# The tests of the Mac and iPhone apps need Xcode. test-apple runs the ones without a screen, some
# of them against the urd that cargo built.
.PHONY: test-apple
test-apple:
	cargo build --locked -p urd --target-dir "$(CARGO_TARGET_DIR)"
	URD="$(abspath $(CARGO_TARGET_DIR))/debug/urd" swift test --package-path apple

# test-ios and test-mac run the UI tests, or those TESTS names as Class or Class/testName. The iPhone
# ones share the Ur Test simulator across worktrees. The Mac ones take over the pointer and keyboard.
.PHONY: test-ios test-mac
test-ios test-mac: test-%:
	python3 scripts/apple/test_$*.py $(TESTS)

# format rewrites the code in the style lint checks.
format: web-deps
	cargo fmt --all
	cd web && bun fmt
