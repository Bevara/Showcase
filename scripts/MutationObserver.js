(function () {
  "use strict";

  /* The solver and the accessors come from the Bevara registry, which
   * answers with Access-Control-Allow-Origin: *. The solver's name carries its
   * version, so it is not written here: it comes from the registry's index.
   * This script spelt mm_solver_1.0.1 by hand and went on asking for it after
   * the registry had moved on, so every element it took over failed on a 404. */
  const REGISTRY = "https://registry.bevara.ddns.net";
  const REGISTRY_ACCESSORS = REGISTRY + "/accessors/";
  const INDEX = REGISTRY_ACCESSORS + "index.json";

  /* First releases that look for their filters while they run. The solver then
   * finds in the registry's index what the file holds, and the observer names
   * no accessor: any format of the registry is decoded, not only those listed
   * at the end of this file. That list is for an older solver, and for a
   * browser that has no H.264 encoder to give the video back with. */
  const DEFER_SINCE = { solver: "1.0.14", tags: "1.0.13" };
  const atLeast = (version, since) => /^\d+\.\d+\.\d+$/.test(version || "")
    && version.localeCompare(since, "en", { numeric: true }) >= 0;

  /* {name, defer, deferVideo} */
  const SOLVER = fetch(INDEX)
    .then(r => { if (!r.ok) throw new Error(r.status + " " + r.statusText); return r.json(); })
    .then(async index => {
      const rt = (index.runtimes || []).find(r => r.name === "bevara:mm_solver");
      if (!rt) throw new Error("the registry index lists no mm_solver");
      const defer = atLeast(rt.version, DEFER_SINCE.solver);
      const tag = (index.tags || []).find(t => t.file === "universal-video_1.js");
      return {
        name: rt.file.replace(/\.wasm$/, ""),
        defer: defer,
        /* the video tag has to know about it too */
        deferVideo: defer && !!tag && atLeast(tag.version, DEFER_SINCE.tags) && await encodesH264()
      };
    });
  /* Without deferred resolution: what the files of the demo take. */
  const ACCESSORS = {
    image: "libjxl_1",
    audio: "liba52_1",
    video: "ogg_1;vorbis_1;theora_1;isobmff_1;libx264_1;libopusenc_1",
    canvas: "ogg_1;vorbis_1;theora_1"
  };

  async function encodesH264() {
    try {
      return (await VideoEncoder.isConfigSupported({ codec: "avc1.42E01E", width: 640, height: 480 })).supported;
    } catch (e) {
      return false;     // no WebCodecs, or a page not served over https
    }
  }
  SOLVER.catch(e => console.error("MutationObserver demo: cannot tell which solver to use (" + e.message + ")"));


  function sendMessageWorker(el, messageHandler, message) {
    return new Promise((resolve, reject) => {

      if (!messageHandler) {
        reject();
      }
      messageHandler.postMessage(message);

      messageHandler.addEventListener('message', m => {
        resolve(m.data);
      });
    });
  }

  function sendMessageNoWorker(el, messageHandler, message) {
    const core = el.getAttribute("using");
    if (window[core]) {
      try {
        return messageHandler({ data: message });
      } catch (error) {
        console.log(error.message);
      }
    }
  }

  function sendMessage(el, messageHandler, message) {
    return el.getAttribute("use-worker") == "" ? sendMessageWorker(el, messageHandler, message) : sendMessageNoWorker(el, messageHandler, message);
  }

  function properties(el, messageHandler, props) {
    const message = {
      event: "get_properties",
      properties: props
    };

    return sendMessage(el, messageHandler, message);
  }

  async function convertWithCanvas(el, messageHandler, format, blob) {
    const res = blob;
    const props = await properties(el, messageHandler, ["width", "height"]);

    if (el.getAttribute("noCleanupOnExit") == null) {
      const message = {
        event: "destroy"
      };

      sendMessage(el, messageHandler, message);
    }

    const canvas = new OffscreenCanvas(props.width, props.height);
    const data = new Uint8ClampedArray(await blob.arrayBuffer());
    const ctx = canvas.getContext('2d');
    let imgData;
    switch (format) {
      case "rgba":
        imgData = new ImageData(data, props.width, props.height);
        ctx.putImageData(imgData, 0, 0);
        return await canvas.convertToBlob();
      case "rgb":
        imgData = new ImageData(props.width, props.height);
        const dest = imgData.data;
        const n = 4 * props.width * props.height;
        let s = 0, d = 0;
        while (d < n) {
          dest[d++] = data[s++];
          dest[d++] = data[s++];
          dest[d++] = data[s++];
          dest[d++] = 255;    // skip alpha byte
        }

        ctx.putImageData(imgData, 0, 0);

        return await canvas.convertToBlob();
    }
  }

  async function dataURLToSrc(el, messageHandler, blob, out) {
    if (!blob) return;

    if (out == "rgb" || out == "rgba") {
      blob = await convertWithCanvas(el, messageHandler, out, blob);
    }

    return URL.createObjectURL(blob);
  }

  async function processMessages(el, res, messageHandler, out) {
    function clear_text(text) {
      return text
        .replaceAll("[37m", '')
        .replaceAll("[0m", '');
    }
    const print = el.getAttribute("print");
    if (res.print) {
      if (print) {
        print.value += clear_text(res.print) + "\n";
      } else {
        console.log(res.print);
      }
    }

    const printerr = el.getAttribute("printerr");
    if (res.printErr) {
      if (printerr) {
        printerr.value += clear_text(res.printErr) + "\n";
      } else {
        console.log(res.printErr);
      }
    }

    if ("exit_code" in res) {
      if (res.blob) {
        const src = await dataURLToSrc(el, messageHandler, res.blob, out);
        if (el instanceof HTMLImageElement || el instanceof HTMLPictureElement)
          el.setAttribute("srcset", src);
        else if (el instanceof HTMLAudioElement|| el instanceof HTMLVideoElement)
          el.setAttribute("src", src);
      }
    }

  }

  function launchNoWorker(el, core, out, script, message) {
    function addLoadEvent(script, func) {
      var oldonload = script.onload;
      if (typeof script.onload != 'function') {
        script.onload = func;
      } else {
        script.onload = function () {
          if (oldonload) {
            oldonload();
          }
          func();
        };
      }
    }

    async function init() {
      const elt = this;
      const messageHandlerNoWorker = await window[core]();
      const res = await messageHandlerNoWorker({ data: message });
      processMessages(el, res, messageHandlerNoWorker, out);
    }

    const scripts = document.querySelectorAll(`script[src$="${script}"]`);
    const bind_init = init.bind(el);

    if (scripts.length > 0) {
      const coreInit = window[core];
      if (coreInit) {
        init();
      } else {
        addLoadEvent(scripts[0], bind_init);
      }
    } else {
      const script_elt = document.createElement('script');
      script_elt.src = script;
      addLoadEvent(script_elt, bind_init);
      document.head.appendChild(script_elt);
      this.script = script_elt;
    }
  }

  /* A Worker must run a script of the page's origin: the registry's solver is
   * started from a one-line worker of this origin that imports it. */
  function createWorker(script) {
    const url = new URL(script, document.baseURI);
    if (url.protocol === "blob:" || url.origin === location.origin) return new Worker(script);
    return new Worker(URL.createObjectURL(new Blob(["importScripts(" + JSON.stringify(url.href) + ");"], { type: "text/javascript" })));
  }

  function launchWorker(el, script, out, message) {
    const worker = createWorker(script);
    if (worker) {
      worker.postMessage(message);

      worker.addEventListener('message', m => {
        processMessages(el, m.data, worker, out);
      });
    }
  }

  async function urlExist(url) {
    try {
      const r = await fetch(url, { method: "HEAD" });
      return r.status < 400 || r.status >= 500;
    } catch (e) {
      return false;
    }
  }

  async function test_url(directories, url) {
    const filter_directories = directories.filter(x => x != "");

    /* Each directory in turn: this returned after the first one. */
    for (const directory of filter_directories) {
      const candidate = new URL(directory + url, document.baseURI).href;
      if (await urlExist(candidate)) {
        return candidate;
      }
    }

    return filter_directories.length > 0 ? "" : url;
  }

  function addScriptDirectoryAndExtIfNeeded(scriptDirectory, url, ext) {
    try {
      const parsed_url = new URL(url);
      if (parsed_url.protocol === 'blob:') {
        return url;
      } else if (parsed_url.protocol === 'http:' || parsed_url.protocol === 'https:') {
        return test_url([], url + ext);
      }

      return test_url(scriptDirectory.split(';'), url + ext);
    } catch (e) {
      return test_url(scriptDirectory.split(';'), url + ext);
    }
  }

  /* el_with: the accessors, or null to let the solver find them */
  async function decode(el, el_using, el_with) {
    let js = null;
    let wasmBinaryFile = null;
    let dynamicLibraries = [];


    /* script-directory first when the element names one, then the registry */
    const scriptDirectory = (el.getAttribute("script-directory") ? el.getAttribute("script-directory") + ";" : "") + REGISTRY_ACCESSORS;

    js = await addScriptDirectoryAndExtIfNeeded(scriptDirectory, el_using, ".js");
    wasmBinaryFile = await addScriptDirectoryAndExtIfNeeded(scriptDirectory, el_using, ".wasm");

    if (el_with) {
      const all_using = await Promise.all(el_with.split(';').map(x => addScriptDirectoryAndExtIfNeeded(scriptDirectory, x, ".wasm")));
      dynamicLibraries = dynamicLibraries.concat(all_using);
    }

    // Set source
    let src = el.getAttribute("src");
    if (el instanceof HTMLCanvasElement){
      src = el.getAttribute("data-url"); // canvas is using a special attribute since its not standard
      el.setAttribute("id", "canvas"); //FIXME : This is only for the demo
    }

    // The attribute goes straight to GPAC, which opens the source itself and
    // resolves nothing: a page-relative path reaches it as it stands and comes
    // back as "Requested URL is not valid or cannot be found".
    try {
      src = new URL(src, document.baseURI).href;
    } catch (e) {
      // An address we cannot parse is left alone rather than mangled.
    }

    // Set output format
    let out = el.getAttribute("out");
    if (!out) {
      if (el instanceof HTMLImageElement || el instanceof HTMLPictureElement)
        out = "rgb";
      else if (el instanceof HTMLAudioElement)
        out = "wav";
      else if (el instanceof HTMLVideoElement)
        out = "mp4";
    }

    const message = {
      event: "init",
      module: {
        dynamicLibraries: dynamicLibraries,
        noInitialRun: true,
        noExitRuntime: true,
        canvas: el instanceof HTMLCanvasElement ? el : null
      },
      wasmBinaryFile: wasmBinaryFile,
      /* patents="any" on the element allows the accessors whose codec requires
       * a patent licence; the solver leaves them out otherwise */
      defer: el_with ? undefined : { index: INDEX, patents: el.getAttribute("patents"), needs: [] },
      src: src,
      dst: el instanceof HTMLCanvasElement ? null : "out." + out,
      useWebcodec: false,
      showStats: el.getAttribute("stats"),
      showGraph: el.getAttribute("graph"),
      showReport: el.getAttribute("report"),
      showLogs: el.getAttribute("logs"),
      get: el.out == "rgb" || el.out == "rgba" ? ["width", "height"] : [],
      print: el.getAttribute("print"),
      printErr: el.getAttribute("printErr"),
      noCleanupOnExit: el.getAttribute("noCleanupOnExit") || el.out == "rgb" || el.out == "rgba",
      loop: el instanceof HTMLCanvasElement ? el.getAttribute("noloop") == "" ? false : true : null,
      width: el.getAttribute("width"),
      height: el.getAttribute("height"),
      vbench: el instanceof HTMLCanvasElement ? el.getAttribute("vbench") : null
    };


    if (!js) {
      console.log("Warning! no accessor is used on the universal, using a usual tag instead...");
      return;
    }
    try {
      el instanceof HTMLCanvasElement ? launchNoWorker(el, el_using, out, js, message): launchWorker(el, js, out, message);
    } catch (e) {
      return;
    }
  }



  /* A video is not decoded here: its progressive playback needs the MSE
   * plumbing, the codec negotiation and the segment handling that live in the
   * universal-video tag. Rather than duplicating them, the observer hands the
   * element over - a customized built-in only upgrades when the parser or
   * createElement builds it, so the plain <video> is swapped for one the tag
   * owns, carrying the same attributes. */
  function upgradeToUniversalVideo(el, using, with_list) {
    if (el.getAttribute("is")) return; // already ours, do not recurse
    const upgraded = document.createElement("video", { is: "universal-video_1" });
    for (const attr of Array.from(el.attributes)) {
      upgraded.setAttribute(attr.name, attr.value);
    }
    upgraded.setAttribute("is", "universal-video_1");
    upgraded.setAttribute("using", using);
    /* a tag that names a registry and no accessor looks for them itself */
    if (with_list) upgraded.setAttribute("with", with_list);
    /* The solver and the accessors come from the registry; force keeps the
     * decode in the pipeline even where the browser could play the source. */
    upgraded.setAttribute("registry", REGISTRY);
    upgraded.setAttribute("force", "");
    el.replaceWith(upgraded);
  }

  new MutationObserver(mutations => mutations.forEach(mutation => mutation.addedNodes.forEach(el => {
    const kind = el instanceof HTMLImageElement || el instanceof HTMLPictureElement ? "image"
      : el instanceof HTMLAudioElement ? "audio" : el instanceof HTMLVideoElement ? "video"
        : el instanceof HTMLCanvasElement ? "canvas" : null;
    if (!kind) return;
    SOLVER.then(solver => {
      /* an element that names its accessors keeps them */
      const named = el.getAttribute("with");
      if (kind === "video") upgradeToUniversalVideo(el, solver.name, named || (solver.deferVideo ? null : ACCESSORS.video));
      else decode(el, solver.name, named || (solver.defer ? null : ACCESSORS[kind]));
    }, () => { });      // said once, above
  }))).observe(document.documentElement, { subtree: true, childList: true });
}());
