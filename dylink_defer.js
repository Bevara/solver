/*
 * What the loader needs of emscripten's dynamic linker (src/lib/libdylink.js)
 * to link a side module while the session runs. Until now side modules were
 * only linked before the runtime starts, from dynamicLibraries.
 */
addToLibrary({
  /*
   * The symbols a compiled side module needs and nothing provides, to be known
   * before it is linked: an error of the linker leaves it half loaded, in a
   * session that is running.
   *
   * `required` are addresses, which must be known to instantiate the module:
   * without them it cannot be linked (see dylink_report.js). `functions` are
   * only resolved by the linker when they are called: a module may well never
   * call them.
   */
  $missingSymbols__deps: ['$GOT', '$resolveGlobalSymbol', '$isInternalSym', '$getDylinkMetadata', '$UNDEFINED_ADDR'],
  $missingSymbols: (compiled) => {
    var own = new Set(WebAssembly.Module.exports(compiled).map((e) => e.name));
    var weak = getDylinkMetadata(compiled).weakImports;
    var missing = {required: [], functions: []};
    for (var {module, name} of WebAssembly.Module.imports(compiled)) {
      if (isInternalSym(name) || own.has(name) || weak.has(name)) continue;
      var isAddress = module.startsWith('GOT.');
      if (isAddress && GOT[name] && GOT[name].value != UNDEFINED_ADDR) continue;
      if (resolveGlobalSymbol(name, true).sym) continue;
      // an EM_JS function of the module itself
      if (own.has('__em_js__' + name)) continue;
      var list = isAddress ? missing.required : missing.functions;
      if (!list.includes(name)) list.push(name);
    }
    return missing;
  },

  /*
   * Links a side module in the running program. Its constructors are run at
   * once, which is how its filters get registered. The module compiled by the
   * loader is taken from Module.compiledSideModules, as for the modules linked
   * at start (dylink_compiled.js).
   */
  $linkSideModule__deps: ['$loadDynamicLibrary'],
  $linkSideModule: (url) => loadDynamicLibrary(url, {loadAsync: true, global: true, nodelete: true}),
});
