# Solver
The solver select an optimal arrangement of filters to decode a given source. 

## Requirements

[CMake](https://cmake.org/) is used as a build system. To install it, follow
[Debian build instructions](developing_in_debian.md).

[Emscripten SDK](https://emscripten.org/) is required for building
WebAssembly artifacts. To install it, follow the
[Download and Install](https://emscripten.org/docs/getting_started/downloads.html)
guide:

```bash
cd $OPT

# Get the emsdk repo.
git clone https://github.com/emscripten-core/emsdk.git

# Enter that directory.
cd emsdk

# Download and install the latest SDK tools.
./emsdk install latest

# Make the "latest" SDK "active" for the current user. (writes ~/.emscripten file)
./emsdk activate latest
```

## Building the solver

```bash
# Setup EMSDK and other environment variables. In practice EMSDK is set to be
# $OPT/emsdk.
source $OPT/emsdk/emsdk_env.sh

# Assuming you are in the root level of the cloned repo :
emcmake cmake .
emmake make
```

Once built, you can use and distribute mm_solver_1.0.20.js and mm_solver_1.0.20.wasm with your universal tags.

## Documentation

For more details, please visit our documentation at https://bevara.com/documentation/develop/.

## Publishing it as a runtime

`solver.json` makes this directory a **runtime** for the Bevara registry: the
main module that accessors link against, named by pages as `using="mm_solver_1.0.20"`.

```bash
source <emsdk 7.0.5>/emsdk_env.sh      # third_parties/emsdk_vers.txt
bevara publish --build                  # builds .bevara/.build/mm_solver_1.0.20.js and .wasm, signs, uploads
```

The version is the generation (`set(VERSION "1")` in CMakeLists.txt), the
licence comes from `LICENCE`, and the built-in filters from `loader.js`.
Filters whose `"using"` names `mm_solver_1.0.20` can only be published once this
runtime is.

## Provenance of lib/libgpac_static.a

The static GPAC library is prebuilt and checked in. Its sources, GPAC (LGPL) with
our changes, are public: [Bevara/Access-open](https://github.com/Bevara/Access-open/tree/mm_solver-1.0.19),
branch `mm_solver-1.0.19`, commit 87eee5f81, with `lib/gpac-file-signatures.patch` applied. It is built from them with

```bash
tools/build_gpac.sh <gpac> <build directory>      # configures, builds, copies to lib/
```

which passes the options of `filters/third_parties/build_thirdparties.sh`, plus
`-Os` and an empty `GF_EXPORT` (the solver then exports only what `exports.cmake`
names, 13 % less to download), under the Emscripten release named in `filters/third_parties/emsdk_vers.txt`. Rebuild it
and copy it here whenever that tree or that toolchain moves, otherwise the
solver links yesterday's GPAC.

## Compatibility with the accessors

An accessor's `"using"` list is a statement of fact, not a wish: it names the
runtimes that accessor is known to load with. The registry, the CLI
(`resolvePipeline`, `findSolver`) and the Showcase's registry check all read it
as such, so a wrong entry breaks pages silently - the `avif` demo asked
`mm_solver_minimal_1.0.1` to load two accessors whose lists did not include it,
and died in `reportUndefinedSymbols`.

A new runtime version is added to an accessor's list in one of two ways only:

- **the accessor is rebuilt against it and tested**, which also records the
  emsdk it was built with; or
- **the runtime's dynamic-linking surface is shown unchanged** from a version
  the accessor already lists - same exports, same imports, same table and
  memory - in which case the existing binary is republished with the extended
  list (`scripts/republish-using.js` in Bevara-filter-manager), keeping its
  original emsdk in the manifest rather than stamping the current one.

1.0.5 was declared compatible the second way: 2887 exports, 388 imports,
`memory` and `__indirect_function_table` identical to 1.0.4, as checked with
`WebAssembly.Module.exports/imports` on both binaries before any list was
touched. What changed between the two is inside the main module (the
emscripten download manager), which a side module never links.

1.0.6 changes the WebCodecs encoder (`wcenc`), also inside the main module:
it no longer starves the browser while `isConfigSupported()` answers - a
session used to be cut after 100000 empty passes, which lost every MPEG-1
program stream - and it asks for a resampler when the AAC encoder is handed a
rate it refuses (Chrome takes 44100 and 48000 Hz only). Its surface is checked
the same way against 1.0.5 before any list is extended.

1.0.7 gives `wcenc` the `gopdur` option `encx264` already has, so the
`c=avc:gopdur=1` that progressive playback asks for reaches the WebCodecs
encoder too; before, it was ignored, a single key frame came out and the
first DASH segment only arrived once the whole file was transcoded. `fintra`
still works and wins when both are set. Only `src/filters/enc_webcodec.c`
moved, no header, and the surface is identical to 1.0.6.

1.0.8 leaves the page's title alone. The SDL video output set the window
caption - "GPAC <version>", then the source's name - and under emscripten SDL
writes a window's title into `document.title`, so every page showing a
universal canvas lost its own. `modules/sdl_out/video.c` no longer sets a
caption, nor names the window it creates, when built for emscripten. Nothing
else moved.

1.0.9 lets several solver instances share a page. Each progressive tag runs
its own instance in the page's thread, and the emscripten download manager
kept its fetch registry on the shared `libgpac` factory: instances looked
their fetchers up by a session pointer that only means something in their own
heap, and replies went to the wrong instance. With three progressive Smacker
clips on one page, a clip aborted on "memory access out of bounds" or on
"No data received from fetch", then fell back to whole-file decoding. The
registry now lives on `Module`, the instance
(`src/utils/downloader_emscripten.c` and `em_fetch_in_flight` in `gpac.c`),
and a finished download is marked done, so a fetched source no longer ends
5 s late on the stall timer. No header moved.

1.0.10 keeps a session going when one of its links cannot be made. Asked for
`c=aac` in a browser whose WebCodecs has no AAC encoder (Chromium as Debian
builds it), GPAC drops the audio track; the encoder it had loaded then removed
an output nobody was connected to, a counter was never lowered
(`gf_filter_pid_remove`), and the session stopped handing control back to the
browser: the page froze. The STOP sent up the dropped track is also marked as
a disconnection now (`gf_filter_renegotiate_output_dst`), so a demultiplexer
no longer aborts the download the video is still reading. Only
`src/filter_core/filter_pid.c` and `filter.c` moved, no header.

1.0.10 also compiles the side modules from their Response
(`WebAssembly.compileStreaming`), all at once while the solver compiles, and
hands them to the dynamic linker already compiled (`dylink_compiled.js`
replaces emscripten's `$asyncLoad`): a browser keeps the compiled code of a
module from one visit to the next only when it was compiled that way, and the
linker compiled the bytes, so every visit compiled every side module again. A
response not served as `application/wasm`, a browser without
`compileStreaming`, or a module over the 8 MB Chrome accepts to instantiate
synchronously on the main thread is loaded from its bytes, as before. The time
taken for each module is reported in `message.timings.sideModules`. This is in
`loader.js` and the JavaScript runtime only: the surface is unchanged.

1.0.11 shows 360-degree video cut in regions or in tiles. The compositor maps on
the sphere the projection, the region-wise packing, the rotation and the stereo
layout that `isobmff` reads from OMAF files (cube maps included), and the tiles of
a DASH mosaic (SRD), which it used to put a quarter turn away from the front, over
the picture of the whole instead of below it, or stopped while still in view. The
same source gives sharper and truer 360-degree pictures in general: YUV textures
are filtered, and HD video whose colours are not signaled is read as BT.709.
Nineteen symbols are exported for the DASH client (`dashin`); none is removed, no
header moved.

1.0.11 also fixes two freezes of the canvas. The session was run a hundred steps
per browser frame, up to 2.8 s once the video had ended: it now stops after 8 ms.
And the callback of a closed audio device kept running on freed memory, which
stopped the session with "divide by zero" about one time in eight.

The `destroy` message can now end a session that is running, the interactive ones
included: up to 1.0.10 it ended in a memory error, and the universal canvas did not
send it. A canvas taken out of the page kept its main thread busy for good; it stops
with the universal tags from 1.0.10.

1.0.11 also gives the page what the file says of itself (`metadata()` of the
universal tags), as mm_solver_minimal does from 1.0.4. A filter that reads a format
sets a string property, `Metadata`, a JSON object, on its output pid; `metadata.cpp`
merges those of the session and the loader gives them, as `metadata`, in the final
message (`null` if no filter gives any), or as soon as they are set to a page that
asks with `metadata: true`; `metadataOnly: true` stops the session there.
`get_properties(["pids"])` describes the output pids of every filter with all their
properties. Filters built for an earlier 1.0.x load unchanged.

1.0.12 brings GPAC to its upstream of 2026-12-12 (ABI 19.2) and is built with
Emscripten 7.0.5. Five exports are added and one is gone, `gf_net_set_ntp_shift`,
which no accessor imports; the signatures of the others are unchanged. The accessors
already built load as they are: upstream moved fields of `GF_Compositor` and gave
`gf_sm_load_string` a fourth argument, which would have stopped `btplay` and
`bifsdec`, so the fork keeps the fields where they were and the function as it was,
the new form being linked as `gf_sm_load_string_len`. The parser states kept their layout too (`HEVC_PPS`,
`GF_AC4SubStream`; the field added to `AV1State` comes last): `isobmff` gives its
`HEVCState` to the solver, which read the SEI at the wrong place and altered the
pictures of an HEVC stream in MPEG-TS.

It also resumes a download that was cut or went silent halfway. When the server gave
the length, the rest is asked with a `Range` request, or the file is read again if the
server ignores it. Without a length - Chrome sometimes never delivers the end of a large
file sent that way - the file is asked again after three seconds of silence, and only
continued if the end of what was received is the same: a live stream keeps its
connection. After five attempts without an answer the session ends with an error instead
of waiting for ever.

From 1.0.13, what a page may set on a filter reaches it. A filter
declares it twice: in its `GF_FilterArgs`, and in the member `arguments` of its
manifest, which the build puts in the module as a custom section, `bevara.arguments`
(`filters.cmake`). A message with `arguments: { item: 3 }` is checked by the loader
against what the modules of the page declare, and becomes `--dcmdmx@item=3`, an
option that only that filter reads. A name no module declares, or a value out of its
type or range, is not passed on: the session does not start, unless the message has
`argumentsOptional: true`. The final message tells what was done, as `arguments: {
taken, refused }` (a solver before this one leaves it out). `again: true`, on the
same handler and source, starts a new session on the bytes and the compiled modules
of the last one, for another item of the file. Filters built for an earlier 1.0.x
load unchanged; the surface is the same.

1.0.14 can look for its filters while it runs. When the page gives it a catalog
(`defer: { index, patents, needs }`, what the universal tags send for a `registry`
without `with`), a stream no filter takes is kept waiting instead of dropped:
`resolver.js` looks in the catalog for a chain to the output, its first module is
fetched, checked against the digest of the catalog and linked into the running
session, and the search goes on with what that filter declares. Modules whose codec
requires a patent licence are left out unless `patents` is `"any"`. Each request is
told to the page by a `bevaradefer` event on `window`. Without `defer` nothing
changes. Filters built for an earlier 1.0.x load unchanged.

1.0.16 is smaller: 1,604,832 bytes with brotli instead of 1,835,563. GPAC is built with
`-Os`, and the module exports only the functions that `exports.cmake` names instead of
everything `GF_EXPORT` marks. The surface is therefore **not** the same as before: a
filter that imports a GPAC function no list names would not load. `tools/side_module_exports.py`
derives the list from the built modules; it covers all those of the registry (none loses
a symbol), and has to be run again when a filter starts using another function. It also reads a download ahead of the session
(up to 4 MB) instead of one block per turn of its loop.

1.0.17 exports four more functions, which `bevara publish` calls to list the filters of a
module: with 1.0.16, a filter that names it in `"using"` cannot be published.

1.0.18 no longer takes a source cut short for a whole one. Chrome can end a body early, without
an error, when a server that compresses the file answers its request for the rest: fewer bytes
than announced is how it shows, and the file is asked again without the cache.

1.0.19 seeks where it is asked to. After a seek forward, picture and sound stayed still until the
clock of the old position caught up with the new one, and the pictures a decoder still held could
set it back. A source that loops now goes on giving its position, and keeps the volume that the
page asked for: it came back at 100 % on the second round.

1.0.20 tells a file by three clues when it looks for its first filter: the extension, the
type the server gives, and how the file begins, compared with the `signatures` of the
catalog. A filter these agree on comes first; a signature is believed against the name;
a filter without a signature still goes by the name. A file named wrongly, without an
extension or served as `application/octet-stream` is then found, with the only module it needs.
GPAC gives the first 512 bytes in `gf_fs_describe_unresolved` (`head`), and
`gf_fs_defer_identify` tells it what the file is before `gf_fs_defer_done`. A catalog
without signatures works as before.

A surface check does not see everything, though: structures a side module
reads from memory the main module filled (`GF_HEVCConfig`, for instance) are
not part of it. They come from the same GPAC headers on both sides as long as
an accessor's `include/gpac` matches `filters/third_parties/gpac/include` -
compare them when GPAC moves.
