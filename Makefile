.PHONY: dev web-deps lint test format screenshots

CARGO_TARGET_DIR ?= target
SCREENSHOTS_DIR ?= target/screenshots

# Run Ox: oxd, and the web client, which restarts on changes. Both stop together.
dev: web-deps
	cargo build --locked -p oxd -p ox-native --target-dir "$(CARGO_TARGET_DIR)"
	"$(CARGO_TARGET_DIR)/debug/oxd" & trap "kill $$!" EXIT; cd web && bun --watch src/index.ts

web-deps:
	cd web && bun install --frozen-lockfile

# See docs/screenshots.md for the one-time Chromium setup.
screenshots: web-deps
	cargo build --locked -p oxd -p ox-native --target-dir "$(CARGO_TARGET_DIR)"
	cd web && bun run test/screenshots.ts "$(abspath $(CARGO_TARGET_DIR))/debug/oxd" "$(abspath $(SCREENSHOTS_DIR))"

# Install Ox in ~/.local/bin and have launchd run it, restarting what changed. Needs macOS.
.PHONY: install
install: web-deps
	cargo build --release --locked -p oxd -p ox-native --target-dir "$(CARGO_TARGET_DIR)"
	cd web && bun build --compile --production src/index.ts --outfile "$(abspath $(CARGO_TARGET_DIR))/release/ox"
	scripts/sign.sh --identifier com.kkestell.oxd "$(CARGO_TARGET_DIR)/release/oxd"
	mkdir -p ~/.local/bin
	cd "$(CARGO_TARGET_DIR)/release" && install -S ox oxd ox-agent ~/.local/bin
	python3 scripts/install.py

# Install the Mac app in /Applications and open it, in place of the one there. It connects to the
# oxd that `make install` has launchd run. Needs Xcode.
OX_APP := '^/Applications/Ox[.]app/Contents/MacOS/Ox( |$$)'
.PHONY: install-mac
install-mac:
	scripts/apple/build.sh
	pkill -f $(OX_APP) || true
	@for i in $$(seq 100); do pgrep -f $(OX_APP) >/dev/null || exit 0; sleep 0.1; done; \
		echo "Ox did not quit" >&2; exit 1
	rm -rf /Applications/Ox.app
	ditto apple/build/Ox.app /Applications/Ox.app
	open /Applications/Ox.app

# Install the iOS app on the iPhone paired with this Mac. Needs Xcode.
.PHONY: install-ios
install-ios:
	python3 scripts/install-ios.py

# Install all of Ox: the iPhone app, the Mac app, and ox and oxd. Those go last, since restarting oxd
# stops the session that runs this.
.PHONY: install-all
install-all:
	$(MAKE) install-ios
	$(MAKE) install-mac
	$(MAKE) install

# Run the Mac or iPhone app of this checkout against an oxd of its own, seeded with sample sessions
# that reply from a script. SELECT opens the session with that title. Needs Xcode.
.PHONY: dev-mac dev-ios
dev-mac dev-ios: dev-%:
	python3 scripts/apple/dev.py $* $(if $(SELECT),--select "$(SELECT)")

# lint checks formatting and runs the compiler and Clippy lints configured in
# Cargo.toml, failing on any warning. Also check the protocol, harnesses and daemon for Linux.
# Only ox-agents may depend on a harness crate, so harness details stay out of the rest.
# Then check the formatting, lints and types of the web client.
lint: web-deps
	cargo fmt --all --check
	@for harness in ox-claude ox-native; do \
		users=$$(cargo tree --locked -i $$harness -e normal,build,dev --depth 1 --prefix none --format '{p}' | tail -n +2 | cut -d' ' -f1 | sort -u | paste -sd' ' -); \
		test "$$users" = ox-agents || { echo "only ox-agents may depend on $$harness, not: $$users"; exit 1; }; \
	done
	cargo clippy --workspace --all-targets --all-features --locked -- -D warnings
	cargo clippy -p ox-protocol -p ox-harness -p ox-claude -p ox-native -p ox-agents -p ox-git -p ox-github -p ox-pairing -p ox-shell -p ox-skills -p ox-tools -p ox-web -p oxd --all-targets --target x86_64-unknown-linux-gnu --locked -- -D warnings
	cd web && bun fmt --check
	cd web && bun lint --type-aware --max-warnings=0
	cd web && bun run biome lint src
	cd web && bun check

# The web client's tests run the oxd that cargo built.
test: web-deps
	cargo test --workspace --all-features --locked
	cd web && OXD="$(abspath $(CARGO_TARGET_DIR))/debug/oxd" bun test

.PHONY: test-claude
test-claude:
	OX_TEST_CLAUDE="$$(command -v claude)" scripts/test-named.sh '-p oxd --test sessions' \
		claude_resumes_its_context claude_sees_an_image_it_reads \
		claude_starts_a_child_and_hears_from_it

# The tests of the Mac and iPhone apps need Xcode. test-apple runs the ones without a screen, some
# of them against the oxd that cargo built.
.PHONY: test-apple
test-apple:
	cargo build --locked -p oxd --target-dir "$(CARGO_TARGET_DIR)"
	OXD="$(abspath $(CARGO_TARGET_DIR))/debug/oxd" swift test --package-path apple

# test-ios and test-mac run the UI tests, or those TESTS names as Class or Class/testName. The iPhone
# ones share the Ox Test simulator across worktrees. The Mac ones take over the pointer and keyboard.
.PHONY: test-ios test-mac
test-ios test-mac: test-%:
	python3 scripts/apple/test_$*.py $(TESTS)

# format rewrites the code in the style lint checks.
format: web-deps
	cargo fmt --all
	cd web && bun fmt
