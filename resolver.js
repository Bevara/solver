/*
 * Deferred resolution, the page's side: which module to load for a pid no
 * registered filter takes. Included before loader.js, which takes it from the
 * global when it is evaluated: both solvers may be loaded in one page.
 *
 * The catalog is an index.json as the registry publishes it, at
 * <registry>/accessors/index.json, or one a site serves itself: no registry
 * is needed then. Of each entry of "filters", are read:
 *
 *   file, url   the module. "url", if present, is used as it is, relative to
 *               the index; without it, "file" is next to the index
 *   caps        the capabilities of its filters, extracted from their sources
 *   priority, using, license, patents, size, brSize, integrity   (optional)
 *
 * Nothing but the index is downloaded to know whether a file can be decoded:
 * the whole chain, from the pid to where it must go, is searched on paper,
 * among the filters already registered and those of the index together. Then
 * only its first filter is loaded, if it is not there yet. What comes out of
 * it is known once it runs, and is searched for in turn.
 */
var bevaraResolver = (() => {
  /* flags of a GF_FilterCapability (gpac/filters.h) */
  const INPUT = 2, OUTPUT = 4, EXCLUDED = 8, LOADED = 16, STATIC = 32, OPTIONAL = 64, PRESENT = 128;

  /* Constants the filters define for themselves, which an index extracted
   * from their sources gives by name. */
  const fourcc = (s) => ((s.charCodeAt(0) << 24) | (s.charCodeAt(1) << 16) | (s.charCodeAt(2) << 8) | s.charCodeAt(3)) >>> 0;
  const LOCAL_NAMES = {
    DV_CODEC_VIDEO: fourcc("dvsd"), DV_CODEC_AUDIO: fourcc("dvau"), MPEG2V_RAW_ES: fourcc("M2V "),
    GF_HLS_SAMPLE_AES_SCHEME: fourcc("saes"), GF_PIXEL_GREY16: fourcc("GR16"),
    ISOM_FILE_EXT: "mp4|mpg4|m4a|m4i|3gp|3gpp|3g2|3gp2|iso|ismv|m4s|heif|heic|iff|avci|avif|mj2|mov|qt|cmfv|cmfa|cmft",
    ISOM_FILE_MIME: "video/mp4|audio/mp4|application/mp4|video/3gpp|audio/3gpp|video/3gp2|audio/3gp2|video/iso.segment|audio/iso.segment|image/heif|image/heic|image/avci|video/jp2|video/quicktime",
    DASHIN_FILE_EXT: "mpd|m3u8|3gm|ism",
    DASHIN_MIMES: "application/dash+xml|video/vnd.3gpp.mpd|audio/vnd.3gpp.mpd|video/vnd.mpeg.dash.mpd|audio/vnd.mpeg.dash.mpd|audio/mpegurl|video/mpegurl|application/vnd.ms-sstr+xml|application/x-mpegurl|application/vnd.apple.mpegurl"
  };

  const MAX_STEPS = 8;

  /* "a" "b" -> ab, then its alternatives */
  const strings = (s) => String(s).toLowerCase().split("|").map((x) => x.trim()).filter(Boolean);

  function equal(a, b) {
    if (typeof a == "string" && typeof b == "string") {
      if (a == "*" || b == "*") return true;
      const known = strings(b);
      return strings(a).some((x) => known.includes(x));
    }
    return typeof a == typeof b && a === b;
  }

  /*
   * A filter is brought to one shape, whether described by GPAC (numbers) or by
   * an index (names): {name, priority, bundles: [[cap]]}, with
   * cap = {prop, value, flags, priority}.
   */
  function fromGPAC(f) {
    const bundles = [[]];
    for (const c of f.caps) {
      if (c) bundles[bundles.length - 1].push({ prop: c[0], value: c[1], flags: c[2], priority: c[3] });
      else bundles.push([]);
    }
    return { name: f.name, priority: f.priority || 0, bundles: bundles };
  }

  function fromIndex(f, names) {
    const constant = (s) => {
      if (s in names) return names[s];
      if (s in LOCAL_NAMES) return LOCAL_NAMES[s];
      const m = /^GF_4CC\(\s*'(.)'\s*,\s*'(.)'\s*,\s*'(.)'\s*,\s*'(.)'\s*\)$/.exec(s);
      if (m) return fourcc(m.slice(1).join(""));
      if (/^".*"$/s.test(s)) return s.slice(1, -1).replace(/"\s*"/g, "");
      if (s == "GF_TRUE") return true;
      if (s == "GF_FALSE") return false;
      return Symbol.for(s);       // equal to itself only
    };
    const cap = (side) => (c) => ({
      prop: constant(c.property),
      value: c.format === undefined ? null : constant(String(c.format)),
      flags: side | (c.excluded ? EXCLUDED : 0) | (c.loaded_filter ? LOADED : 0) | (c.static ? STATIC : 0)
        | (c.optional ? OPTIONAL : 0) | (c.present ? PRESENT : 0),
      priority: c.priority || 0
    });
    return {
      name: f.filter,
      priority: f.priority || 0,
      bundles: (f.bundles || []).map((b) => (b.inputs || []).map(cap(INPUT)).concat((b.outputs || []).map(cap(OUTPUT))))
    };
  }

  function createSearch(names) {
    const TYPE = names.GF_PROP_PID_STREAM_TYPE, EXT = names.GF_PROP_PID_FILE_EXT, MIME = names.GF_PROP_PID_MIME;
    const FILE = names.GF_STREAM_FILE;
    /* an extension and a MIME type say the same thing */
    const same = (a, b) => a === b || ((a === EXT || a === MIME) && (b === EXT || b === MIME));

    /* The bundle of the filter that accepts the pid, or null:
     * gf_filter_pid_caps_match(), for a filter not explicitly loaded. */
    function accepts(filter, props, extTrusted) {
      const statics = [];
      for (const bundle of filter.bundles) {
        const inputs = bundle.filter((c) => c.flags & INPUT);
        const known = statics.concat(inputs);
        statics.push(...inputs.filter((c) => c.flags & STATIC));
        if (!inputs.length) continue;
        if (bundle.some((c) => (c.flags & OUTPUT) && (c.flags & LOADED))) continue;
        const ignoreExt = !extTrusted && filter.bundles.some((b) => b.some((c) => (c.flags & INPUT) && c.prop === MIME));
        let matched = true, hasExt = false, mimeMatched = false;
        for (const cap of inputs) {
          if (ignoreExt && cap.prop === EXT) { hasExt = true; continue; }
          if (cap.flags & OPTIONAL) continue;
          let value = props.get(cap.prop);
          if (value === undefined && cap.prop === EXT) value = props.get(MIME);
          if (value === undefined && cap.prop === MIME) value = props.get(EXT);
          if (cap.flags & PRESENT) {
            if (value === undefined) matched = false;
          } else if (value === undefined) {
            if (!(cap.flags & EXCLUDED)) matched = false;
          } else {
            let ok = false;
            for (const c of known) {
              if (!same(cap.prop, c.prop)) continue;
              if (c.flags & LOADED) { ok = false; break; }
              const eq = equal(value, c.value);
              if (c.flags & EXCLUDED) {
                if (eq) { ok = false; break; }
                ok = true;
              } else if (eq) { ok = true; break; }
            }
            if (!ok) matched = false;
            else if (cap.prop === MIME) mimeMatched = true;
          }
          if (!matched) break;
        }
        if (matched && !(hasExt && !mimeMatched)) return bundle;
      }
      return null;
    }

    /*
     * Whether a filter names what the pid carries: its codec or, for a file,
     * its extension or type. Some accept whatever they do not exclude: a
     * wrapper of FFmpeg, which finds out what it was built with when it is
     * configured, says it takes any codec.
     */
    function namesIt(filter, props, extTrusted) {
      const bundle = accepts(filter, props, extTrusted);
      if (!bundle) return false;
      const keys = props.get(TYPE) === FILE ? [EXT, MIME] : [names.GF_PROP_PID_CODECID];
      return bundle.some((c) => (c.flags & INPUT) && !(c.flags & (EXCLUDED | OPTIONAL)) && keys.includes(c.prop));
    }

    /*
     * The modules worth loading for this pid. As soon as one of the index names
     * what it carries, the others are not tried, even if the page does not let
     * that one be used: they would be downloaded one after the other to refuse
     * it. A file is only given to those that name it. A multiplexer is told by
     * what it writes, and rightly takes any codec.
     */
    function candidates(pid, filters) {
      const props = propsOf(pid);
      const writes = (f) => {
        const bundle = accepts(f.filter, props, pid.extTrusted);
        const node = bundle && f.nodes.find((n) => n.bundle === bundle);
        return !!node && node.output.has(EXT);
      };
      const named = new Set(filters.filter((f) => namesIt(f.filter, props, pid.extTrusted)));
      if (props.get(TYPE) === FILE) return named;
      return named.size ? new Set(filters.filter((f) => named.has(f) || writes(f))) : new Set(filters);
    }

    const propsOf = (pid) => new Map(pid.props.filter((p) => p[1] !== null).map((p) => [p[0], p[1]]));

    /* The capabilities of one side of a bundle: property -> {yes, no}, the
     * values it lists and those it excludes. */
    function sideOf(bundle, filter, side) {
      const map = new Map();
      const add = (c) => {
        const prop = c.prop === MIME ? EXT : c.prop;
        if (!map.has(prop)) map.set(prop, { yes: [], no: [], optional: true, loaded: false });
        const e = map.get(prop);
        (c.flags & EXCLUDED ? e.no : e.yes).push(c.value);
        if (!(c.flags & (EXCLUDED | OPTIONAL))) e.optional = false;
        if (c.flags & LOADED) e.loaded = true;
      };
      for (const b of filter.bundles) {
        for (const c of b) if ((c.flags & side) && (b === bundle || (c.flags & STATIC))) add(c);
        if (b === bundle) break;    // a static capability holds in the bundles after its own
      }
      return map;
    }

    /* Whether what a filter outputs may enter another, as far as capabilities
     * tell: a demultiplexer does not say what is in the file, and what is not
     * said is assumed possible. The real pid is checked when it exists.
     * gf_filter_caps_to_caps_match(), one stream type at a time. */
    function mayFeed(out, type, input) {
      if (!input.size) return true;
      for (const [prop, o] of out) {
        if (prop === TYPE) continue;
        const i = input.get(prop);
        if (!i) {
          if (o.optional) continue;
          return false;
        }
        if (o.yes.length) {
          if (!o.yes.some((v) => !i.no.some((x) => equal(x, v)) && (!i.yes.length || i.yes.some((x) => equal(x, v))))) return false;
        } else if (i.yes.length && i.yes.every((v) => o.no.some((x) => equal(x, v)))) return false;
      }
      const t = input.get(TYPE);
      if (t && type !== null) {
        if (t.no.includes(type)) return false;
        if (t.yes.length && !t.yes.includes(type)) return false;
      }
      return true;
    }

    /*
     * Prepares a filter for the search; `module` is its entry in the index,
     * null for a registered filter.
     */
    function prepare(filter, module, declared) {
      const nodes = filter.bundles.map((b) => ({ bundle: b, input: sideOf(b, filter, INPUT), output: sideOf(b, filter, OUTPUT) }))
        /* a side only valid for a filter loaded explicitly, which these are not */
        .filter((n) => n.output.size && ![...n.output.values(), ...n.input.values()].some((e) => e.loaded));
      return { name: filter.name, priority: filter.priority, filter: filter, nodes: nodes, module: module, declared: declared };
    }

    const compare = (a, b) => {
      for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] - b[i];
      return 0;
    };

    /*
     * The shortest chain from the pid to one of its destinations, as the list
     * of its filters, or null. As GPAC does, fewer filters come first, then
     * their priority. Then what is there already, then the modules that
     * declare this solver, then the smallest download.
     *
     * pid: as gf_fs_describe_unresolved() gives it. filters: prepared filters.
     * first: those of the index the chain may start with, see candidates().
     */
    function search(pid, filters, first) {
      const props = propsOf(pid);
      const pidType = props.has(TYPE) ? props.get(TYPE) : null;
      const dests = pid.dests.map((d) => {
        const f = fromGPAC(d);
        return { name: d.name, inputs: f.bundles.map((b) => sideOf(b, f, INPUT)).filter((m) => m.size), any: !d.caps.length };
      });
      const arrives = (out, type) => dests.some((d) => d.any || d.inputs.some((i) => mayFeed(out, type, i)));

      const usable = filters.filter((f) => f.nodes.length && f.name != pid.from);
      const heap = [], best = new Map();
      const extend = (from, f, node, inType) => {
        const cost = from ? from.cost.slice() : [0, 0, 0, 0, 0];
        cost[0]++;
        cost[1] += f.priority;
        if (f.module && !(from && from.chain.some((x) => x.module === f.module))) {
          cost[2]++;
          cost[3] += f.declared ? 0 : 1;
          cost[4] += f.module.brSize || f.module.size || 0;
        }
        const t = node.output.get(TYPE);
        const ext = node.output.get(EXT);
        /* what has an extension is a file */
        const types = t && t.yes.length ? [...new Set(t.yes)] : ext && ext.yes.length ? [FILE] : [inType];
        for (const type of types) {
          /* A decoder does not turn a picture into sound: only filters
           * loaded explicitly change the type of a stream, a file apart. */
          if (inType !== null && inType !== FILE && type !== FILE && type !== inType) continue;
          const state = { cost: cost, chain: (from ? from.chain : []).concat(f), output: node.output, type: type, muxed: type === FILE && inType !== FILE };
          const known = best.get(node) || best.set(node, new Map()).get(node);
          if (known.has(type) && compare(known.get(type), cost) <= 0) continue;
          known.set(type, cost);
          heap.push(state);
        }
      };

      for (const f of usable) {
        if (f.module && !first.has(f)) continue;
        const bundle = accepts(f.filter, props, pid.extTrusted);
        const node = bundle && f.nodes.find((n) => n.bundle === bundle);
        if (node) extend(null, f, node, pidType);
      }
      while (heap.length) {
        let min = 0;
        for (let i = 1; i < heap.length; i++) if (compare(heap[i].cost, heap[min].cost) < 0) min = i;
        const state = heap.splice(min, 1)[0];
        if (arrives(state.output, state.type)) return state.chain;
        /* what a multiplexer writes is for the destination, not for a
         * demultiplexer that would open it again */
        if (state.muxed || state.chain.length >= MAX_STEPS) continue;
        for (const f of usable) {
          if (state.chain.includes(f)) continue;
          for (const node of f.nodes) if (node.input.size && mayFeed(state.output, state.type, node.input)) extend(state, f, node, state.type);
        }
      }
      return null;
    }

    /*
     * The modules worth loading for a file, from the likeliest, and as what:
     * [{first: filters of the index, pid: the file as they know it, ext, mime}].
     *
     * Three things tell a file: its extension, the type the server gives, and
     * how it begins, compared with the signatures of the index (see
     * signatures.js in the registry). Where they agree there is no doubt. A
     * signature that says something else is right, a file may be mislabeled.
     * But a module of which the index has no signature is not contradicted by
     * those of the others: its format may be made of theirs. Among signatures
     * the longest is the most precise: a JPEG-LS file also begins as a JPEG
     * does. One shared by several formats (a ZIP archive, text) only confirms.
     */
    function guesses(pid, filters, sourceType) {
      const props = propsOf(pid), ext = props.get(EXT);
      let mime = props.get(MIME) || sourceType || null;
      mime = mime && String(mime).split(";")[0].trim().toLowerCase();
      if (/octet-|^binary\/|^text\/plain$|^application\/(x-)?(binary|download|force-download|unknown)$/.test(mime)) mime = null;
      const as = (e, m) => {
        const now = new Map(props);
        e ? now.set(EXT, e) : now.delete(EXT);
        m ? now.set(MIME, m) : now.delete(MIME);
        return { ext: e || null, mime: m || null, pid: Object.assign({}, pid, { props: [...now], extTrusted: !m }) };
      };
      const known = new Map();   // one description of the file for each name it goes by
      const named = (e, m) => {
        const key = (e || "") + " " + (m || "");
        if (!known.has(key)) known.set(key, as(e, m));
        return known.get(key);
      };
      const takes = (f, guess) => namesIt(f.filter, propsOf(guess.pid), guess.pid.extTrusted);
      const head = bytesOf(pid.head), text = head.length > 0 && isText(head), groups = new Map();
      for (const f of filters) {
        const byExt = ext && takes(f, named(ext)), byMime = mime && takes(f, named(null, mime));
        let length = 0, told = null, declared = false;
        for (const s of f.module.signatures || []) {
          if (ext && s.ext.includes(ext)) declared = true;
          const n = matchOf(s, head, text);
          if (!n) continue;
          const confirms = byMime || (byExt && s.ext.includes(ext));
          if ((s.shared || s.text) && !confirms) continue;
          if (n <= length) continue;
          const e = byExt && s.ext.includes(ext) ? ext : s.ext.find((e) => takes(f, named(e)));
          if (e) { length = n; told = e; }
        }
        const byName = byExt || byMime;
        if (!byName && !told) continue;
        /* without the start of the file, nothing is confirmed nor contradicted */
        const rank = !head.length ? 1 : told && byName ? 0 : told ? 2 : declared ? 3 : 1;
        const guess = byMime && !byExt ? named(null, mime) : told ? named(told) : named(ext);
        const order = [rank, rank === 0 || rank === 2 ? -length : byExt && byMime ? 0 : byMime ? 1 : 2];
        const key = JSON.stringify([order, guess.ext, guess.mime]);
        if (!groups.has(key)) groups.set(key, { order: order, guess: guess, first: new Set() });
        groups.get(key).first.add(f);
      }
      const list = [...groups.values()], agreed = Math.min(...list.filter((g) => g.order[0] === 0).map((g) => g.order[1]));
      /* a longer signature than the one that agrees with the name goes before it */
      for (const g of list) if (g.order[0] === 2 && g.order[1] < agreed && agreed < 0) g.order = [-1, g.order[1]];
      return list.sort((a, b) => compare(a.order, b.order)).map((g) => Object.assign({ first: g.first }, g.guess));
    }

    /* The filters that take the pid as it is and give what its destination asks
     * of it, `pid.convert`: 16-bit grey to RGB, RGB to YUV... Only those that
     * say so of each property. The first is the best. */
    function converters(pid, filters) {
      const props = propsOf(pid);
      const type = props.get(TYPE);
      const cost = (f) => [f.priority, f.declared ? 0 : 1, f.module.brSize || f.module.size || 0];
      return filters.filter((f) => f.nodes.some((n) => pid.convert.every(([prop, value]) => {
        const i = n.input.get(prop), o = n.output.get(prop), t = n.output.get(TYPE);
        return i && i.yes.some((v) => equal(v, props.get(prop))) && o && o.yes.some((v) => equal(v, value)) && (!t || t.yes.includes(type));
      }) && accepts({ bundles: [n.bundle] }, props, pid.extTrusted))).sort((a, b) => compare(cost(a), cost(b)));
    }

    return { search: search, candidates: candidates, guesses: guesses, isFile: (pid) => propsOf(pid).get(TYPE) === FILE, prepare: prepare, accepts: accepts, converters: converters };
  }

  const bytesOf = (hex) => {
    const bytes = new Uint8Array((hex || "").length >> 1);
    for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(hex.substr(2 * i, 2), 16);
    return bytes;
  };

  /* No byte a text does not have, or it says it is UTF-16. */
  function isText(head) {
    if ((head[0] === 0xFF && head[1] === 0xFE) || (head[0] === 0xFE && head[1] === 0xFF)) return true;
    return head.every((c) => c >= 32 || (c >= 9 && c <= 13) || c === 26 || c === 27);
  }

  /* How many bytes of a signature the start of a file has, 0 if it differs. */
  function matchOf(signature, head, text) {
    let longest = signature.text && text ? 1 : 0;
    for (const magic of signature.magic || []) {
      let n = 0;
      for (let i = 0; i < magic.length && n >= 0; i += 2) {
        const bytes = bytesOf(magic[i + 1]);
        n = bytes.every((b, k) => head[magic[i] + k] === b) ? n + bytes.length : -1;
      }
      longest = Math.max(longest, n);
    }
    return longest;
  }

  /* Whether the page lets a module be used. A module whose codec requires a
   * patent licence is left out, unless the page says it may be used:
   * patents="any". */
  const allowed = (entry, patents) => patents === "any" || !entry.patents || entry.patents.status !== "licence-required";

  /*
   * Answers the requests of one session.
   *
   * options   {index: URL, patents: "any" or not, needs: [names of filters]}
   * host      what the solver provides:
   *   solver            its name, mm_solver_1.0.12
   *   names()           the constants of capabilities, name -> value
   *   load(url, integrity)   downloads, checks and links a module; rejects if
   *                     it cannot be
   *   answer(request, filter)   resumes the pid, returns 0 if it is; "*" has
   *                     it searched again, "" given up
   *   identify(request, ext, mime)   optional, says what a file is before
   *                     answer(), when its name does not or is wrong
   *   sourceType()      optional, the MIME type the server gave, when the
   *                     source of the session does not know it
   *   gone()            true once the session is
   *   log(text)
   *   progress(done)    a request came, then was dealt with: "ms" is then set.
   *                     The object added to report
   * report    list to which what was done is added, one object per request
   */
  function createResolver(options, host, report) {
    let indexURL = String(options.index);
    try { indexURL = new URL(indexURL, host.base).href; } catch (e) { }   // fetch() tells what is wrong with it
    /* asked for now, while the solver compiles */
    const indexLoaded = host.fetch(indexURL).then((r) => {
      if (!r.ok) throw new Error("HTTP " + r.status);
      return r.json();
    });
    indexLoaded.catch(() => { });   // told to who asks for it
    let catalog = null, engine = null;
    const modules = new Map(), broken = new Map(), offered = new Map(), original = new Map();
    let linking = Promise.resolve();
    let nbLinked = 0;       // modules that brought filters

    async function getCatalog() {
      const index = await indexLoaded;
      if (!catalog) {
        const names = host.names();
        engine = createSearch(names);
        catalog = [];
        for (const entry of index.filters || []) {
          if (!entry.caps || !(entry.url || entry.file)) continue;
          const declared = (entry.using || []).includes(host.solver);
          for (const f of entry.caps) catalog.push(engine.prepare(fromIndex(f, names), entry, declared));
        }
      }
      return catalog;
    }

    function load(entry) {
      if (!modules.has(entry)) {
        const url = new URL(entry.url || entry.file, indexURL).href;
        modules.set(entry, host.prepare(url, entry.integrity, entry.simd).then((link) => {
          /* one at a time: linking moves the ends of the memory and table */
          const linked = linking.then(link).then((result) => {
            if (result.filters.length) nbLinked++;
            return result;
          });
          linking = linked.catch(() => { });
          return linked;
        }));
      }
      return modules.get(entry);
    }

    /* The filters the page knows it needs whatever the file holds, such as the
     * writer of the format it asked for: looked for at once, while the session
     * starts. What cannot be loaded is asked for again when it is missed. */
    async function start() {
      try {
        const all = await getCatalog();
        for (const name of options.needs || []) {
          const f = all.find((f) => f.name == name && allowed(f.module, options.patents));
          if (f) load(f.module).catch(() => { });
        }
      } catch (e) { }
    }

    /* "file", "visual", "audio"...: what the pid carries */
    function typeOf(pid) {
      const names = host.names();
      const type = pid.props.find((p) => p[0] === names.GF_PROP_PID_STREAM_TYPE);
      const name = type && Object.keys(names).find((n) => n.startsWith("GF_STREAM_") && names[n] === type[1]);
      return name ? name.slice(10).toLowerCase() : null;
    }

    /* The pid is connected, but not in a format its destination takes. */
    async function convert(pid, done, refused, all) {
      const what = 'nothing converts "' + pid.name + '" from ' + pid.from + " for " + pid.dests.map((d) => d.name).join(" or ");
      const before = nbLinked;
      const known = engine.converters(pid, all).filter((f) => !refused.has(f.name));
      const reasons = known.filter((f) => !allowed(f.module, options.patents)).map((f) => f.module.name + ' requires a patent licence: patents="any" allows it');
      for (const f of known.filter((f) => allowed(f.module, options.patents))) {
        if (host.gone()) return true;
        let loaded;
        try {
          loaded = await load(f.module);
        } catch (e) {
          reasons.push(f.module.name + " cannot be used: " + (e && e.message || e));
          continue;
        }
        if (host.gone()) return true;
        for (const name of new Set([f.name, ...loaded.filters])) {
          const code = host.answer(pid.request, name);
          if (code == host.NOT_FOUND) return true;
          if (code != 0) continue;
          Object.assign(done, loaded, { module: f.module.name, version: f.module.version, patents: f.module.patents && f.module.patents.status, filter: name });
          host.log(pid.from + " -> " + name + " (" + f.module.name + ") to convert for " + pid.dests.map((d) => d.name).join(", ") + ", " + Math.round(performance.now() - done.start) + " ms");
          return true;
        }
      }
      if (nbLinked > before && !known.length) {
        done.again = true;      // brought by the request of another pid
        host.answer(pid.request, "*");
        return true;
      }
      done.error = what + " in " + indexURL + (reasons.length ? " (" + reasons.join("; ") + ")" : "");
      return false;
    }

    async function resolve(pid) {
      const before = nbLinked;
      const done = { pid: pid.name, type: typeOf(pid), from: pid.from, filter: null, start: performance.now() };
      report.push(done);
      if (host.progress) host.progress(done);
      if (!offered.has(pid.pid)) offered.set(pid.pid, new Set());
      const refused = offered.get(pid.pid);
      pid.refused.forEach((name) => refused.add(name));
      const what = 'nothing takes "' + pid.name + '" from ' + pid.from + " to " + (pid.dests.map((d) => d.name).join(" or ") || "an output");
      try {
        const all = await getCatalog();
        if (pid.convert) {
          done.convert = true;
          if (!host.gone() && !await convert(pid, done, refused, all)) {
            host.log(done.error);
            if (!host.gone()) host.answer(pid.request, "");
          }
          return;
        }
        /* a filter registered since the pid was described is loaded again for
         * nothing: load() knows the modules, not GPAC's description */
        const local = new Set(pid.filters.map((f) => f.name));
        const registered = pid.filters.filter((f) => f.caps).map((f) => engine.prepare(fromGPAC(f), null, true));
        const remote = all.filter((f) => !local.has(f.name));
        /* a file asked for again is as it came, not as it was tried */
        const file = !!host.identify && engine.isFile(pid);
        if (file) {
          if (!original.has(pid.pid)) original.set(pid.pid, { props: pid.props, extTrusted: pid.extTrusted });
          Object.assign(pid, original.get(pid.pid));
        }
        const source = pid.from === "fin" && host.sourceType ? host.sourceType() : null;
        const guesses = file ? engine.guesses(pid, remote, source) : [{ first: engine.candidates(pid, remote), pid: pid }];
        if (!guesses.length) guesses.push({ first: new Set(), pid: pid });
        let guess = guesses[0];
        /* the first guess for which there is a chain */
        const search = (filters) => {
          for (const g of guesses) {
            const chain = engine.search(g.pid, filters, g.first);
            if (chain) { guess = g; return chain; }
          }
          return null;
        };
        const lacking = new Set();    // filters their module turned out not to hold
        const here = registered.filter((f) => !refused.has(f.name));
        for (; ;) {
          if (host.gone()) return;
          const usable = remote.filter((f) => !broken.has(f.module) && !lacking.has(f) && !refused.has(f.name));
          const mine = here.filter((f) => !refused.has(f.name));
          let chain = search(mine.concat(usable));
          /* what the file needs is there, and the page does not let it be used:
           * another way to the same guess, not another guess */
          if (chain && chain.some((f) => f.module && !allowed(f.module, options.patents)))
            chain = engine.search(guess.pid, mine.concat(usable.filter((f) => allowed(f.module, options.patents))), guess.first);
          if (!chain) {
            /* the pid was described before the modules asked for by others came:
             * one of them may hold what the index does not say it does */
            await Promise.all([...modules.values()].map((m) => m.catch(() => { })));
            if (host.gone()) return;
            if (nbLinked > before) {
              done.again = true;
              host.answer(pid.request, "*");
              return;
            }
            const other = search(here.concat(usable));
            const locked = other ? other.filter((f) => f.module && !allowed(f.module, options.patents)) : [];
            done.error = locked.length
              ? what + " without " + locked.map((f) => f.module.name + " (" + (f.module.patents.note || f.module.patents.status) + ")").join(", ")
              + ', which requires a patent licence: patents="any" allows it'
              : what + " in " + indexURL;
            /* a module that would have done, had it loaded */
            const lost = search(here.concat(remote.filter((f) => !lacking.has(f) && !refused.has(f.name))));
            const reasons = lost ? [...new Set(lost.filter((f) => broken.has(f.module)).map((f) => broken.get(f.module)))] : [];
            if (reasons.length) done.error += " (" + reasons.join("; ") + ")";
            break;
          }
          const step = chain[0];
          refused.add(step.name);
          if (step.module) {
            try {
              const loaded = await load(step.module);
              done.module = step.module.name;
              done.version = step.module.version;
              done.patents = step.module.patents && step.module.patents.status;
              Object.assign(done, loaded);
            } catch (e) {
              /* the fault of the module, not of the filter: another may hold it */
              const reason = (step.module.name || step.module.file) + " cannot be used: " + (e && e.message || e);
              broken.set(step.module, reason);
              host.log(reason);
              refused.delete(step.name);
              continue;
            }
          }
          if (host.gone()) return;
          let name = step.name;
          if (file) host.identify(pid.request, guess.ext, guess.mime);
          let code = host.answer(pid.request, name);
          if (step.module && code == host.FILTER_NOT_FOUND) {
            /* Not under this name: a wrapper of FFmpeg is renamed when it is
             * built. GPAC tells whether one of those the module holds fits. */
            for (name of done.filters) {
              if (refused.has(name)) continue;
              refused.add(name);
              code = host.answer(pid.request, name);
              if (code == 0 || code == host.NOT_FOUND) break;
            }
          }
          if (code == 0) {
            done.filter = name;
            if (file) done.as = guess.ext || guess.mime;
            done.chain = [name].concat(chain.slice(1).map((f) => f.name));
            host.log(pid.from + " -> " + name + (step.module ? " (" + step.module.name + ")" : "") + ", " + Math.round(performance.now() - done.start) + " ms");
            return;
          }
          if (code == host.NOT_FOUND) return;       // the pid is gone
          if (step.module && !done.filters.includes(step.name)) {
            /* the index is wrong: another module may hold it */
            host.log(step.module.name + " does not hold " + step.name);
            lacking.add(step);
            refused.delete(step.name);
          }
        }
      } catch (e) {
        done.error = what + ": " + indexURL + " cannot be read (" + (e && e.message || e) + ")";
      } finally {
        done.ms = performance.now() - done.start;
        if (host.progress) host.progress(done);
      }
      host.log(done.error);
      if (!host.gone()) host.answer(pid.request, "");
    }

    return { resolve: resolve, start: start };
  }

  return { createResolver: createResolver, createSearch: createSearch, fromIndex: fromIndex, fromGPAC: fromGPAC, allowed: allowed };
})();

/* Node: a program that runs the solver without loader.js brings its own host */
if (typeof module == "object" && module && typeof module.exports == "function") module.exports.bevaraResolver = bevaraResolver;
