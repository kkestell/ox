.PHONY: dev web-deps lint test format screenshots

CARGO_TARGET_DIR ?= target
SCREENSHOTS_DIR ?= target/screenshots

# Serve the web client on this machine, restarting on changes. It talks to the running urd.
dev: web-deps
	cd web && bun --watch src/index.ts

web-deps:
	cd web && bun install --frozen-lockfile

# See docs/screenshots.md for the one-time Chromium setup.
screenshots: web-deps
	cargo build --locked -p urd --target-dir "$(CARGO_TARGET_DIR)"
	cd web && bun run test/screenshots.ts "$(abspath $(CARGO_TARGET_DIR))/debug/urd" "$(abspath $(SCREENSHOTS_DIR))"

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
	cargo clippy -p ur-protocol -p ur-harness -p ur-acp -p ur-claude -p ur-pi -p ur-agents -p ur-shell -p ur-tools -p urd --all-targets --target x86_64-unknown-linux-gnu --locked -- -D warnings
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
	scripts/test-named.sh '-p urd --test sessions' \
		goose_resumes_its_context goose_starts_a_child_and_hears_from_it

.PHONY: test-pi
test-pi:
	scripts/test-named.sh '-p urd --test sessions' \
		pi_resumes_its_context pi_starts_a_child_and_hears_from_it

# CLAUDE names the Claude Code executable, which must run with a private HOME.
CLAUDE ?= $(shell command -v claude)

.PHONY: test-claude
test-claude:
	UR_TEST_CLAUDE=$(CLAUDE) scripts/test-named.sh '-p urd --test sessions' \
		claude_resumes_its_context claude_starts_a_child_and_hears_from_it

# format rewrites the code in the style lint checks.
format: web-deps
	cargo fmt --all
	cd web && bun fmt
