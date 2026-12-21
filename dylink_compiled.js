/*
 * Replaces emscripten's $asyncLoad (src/lib/libcore.js), through which the
 * dynamic linker fetches each side module named in dynamicLibraries
 * (loadDynamicLibrary -> loadLibData -> asyncLoad).
 *
 * Upstream returns the bytes, and the linker compiles them with
 * WebAssembly.instantiate(bytes). A browser keeps the compiled code of a
 * module from one visit to the next only when it was compiled from its
 * Response (WebAssembly.compileStreaming, instantiateStreaming): the HTTP
 * cache spared the download of a side module, but every visit compiled it
 * again.
 *
 * The loader (loader.js) compiles the side modules from their Response before
 * the runtime starts, and hands them over in Module.compiledSideModules, keyed
 * by the URL asked for here. loadWebAssemblyModule() takes a
 * WebAssembly.Module as well as bytes - it reads the dylink.0 section with
 * WebAssembly.Module.customSections() and instantiates the module as it is -
 * so the compiled module is returned in place of the bytes. A URL the loader
 * did not compile, or whose compilation failed, is fetched as upstream does,
 * and its errors are reported as they were.
 */
addToLibrary({
  $asyncLoad: async (url) => {
    var compiled = await Module['compiledSideModules']?.[url];
    if (compiled) return compiled;
    var arrayBuffer = await readAsync(url);
    return new Uint8Array(arrayBuffer);
  },
});
