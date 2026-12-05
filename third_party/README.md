# third_party

`rise-public/` is `Ellipsis-Labs/rise-public` at the commit in `rise-public/PINNED_COMMIT` (eee611d, MIT),
without `.git` and `target/`, with `../phoenix-guard-gate.patch` applied (the gate prototype).
It is gitignored (31 MB); rebuild it with:

    git clone https://github.com/Ellipsis-Labs/rise-public third_party/rise-public
    git -C third_party/rise-public checkout eee611d && git -C third_party/rise-public apply ../../phoenix-guard-gate.patch

The guard crate depends on its `rust/sdk` (`phoenix-rise`, feature `cpi`) and `rust/litesvm-test` by path.
Phoenix mainnet binaries live in `../.cache/phoenix-bpf` (gitignored; refreshed by `scripts/ci.sh`).
