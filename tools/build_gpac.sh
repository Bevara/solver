#!/bin/bash
# build_gpac.sh <gpac sources> <build directory>: the libgpac_static.a of the full solver, copied to lib/.
#
# Two differences with a plain build of GPAC:
# - GF_EXPORT is empty. It is EMSCRIPTEN_KEEPALIVE otherwise, which keeps the
#   whole public API in the solver, used or not. What modules need is named in
#   exports.cmake (see side_module_exports.py). <emscripten.h> came with it.
# - -Os instead of -O3.
# Needs emsdk_env.sh sourced.
set -e
[ $# = 2 ] || { sed -n 2,3p "$0"; exit 1; }
src=$(cd "$1" && pwd); lib=$(cd "$(dirname "$0")/.." && pwd)/lib
mkdir -p "$2"; cd "$2"
emconfigure "$src/configure" --enable-pic --use-xvid=no --disable-qjs --use-png=no --use-jpeg=no --disable-ogg --use-vorbis=no \
  --extra-libs=-sERROR_ON_UNDEFINED_SYMBOLS=0 --extra-cflags="-DGF_EXPORT= -include emscripten.h"
sed -i.bak 's/^OPTFLAGS=-O3/OPTFLAGS=-Os/' config.mak
grep -q '^OPTFLAGS=-Os' config.mak
emmake make -j4 lib
cp bin/gcc/libgpac_static.a "$lib/"
