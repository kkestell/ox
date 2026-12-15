.PHONY: lint test format

# lint checks formatting and runs the compiler and Clippy lints configured in
# Cargo.toml, failing on any warning.
lint:
	cargo fmt --all --check
	cargo clippy --workspace --all-targets --all-features --locked -- -D warnings

test:
	cargo test --workspace --all-features --locked

# Run concurrent copies of the test suite on busy cores.
.PHONY: test-load
test-load:
	scripts/test-load.sh $(ROUNDS)

# format rewrites the code in the style lint checks.
format:
	cargo fmt --all
