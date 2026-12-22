#!/bin/sh
# oi-kit の中身を WebAssembly にして src/engine/ に書き出す。Rust の部分を変えたときだけ動かす。
#   rustup target add wasm32-unknown-unknown
#   cargo install wasm-bindgen-cli --version 0.2.130 --locked
set -eu
cd "$(dirname "$0")"
cargo build --release --locked --target wasm32-unknown-unknown
wasm-bindgen --target web --remove-name-section --remove-producers-section --out-dir ../src/engine target/wasm32-unknown-unknown/release/ghost_engine.wasm
rm -f ../src/engine/*_bg.wasm.d.ts
