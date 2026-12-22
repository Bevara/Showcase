// Everything this page loads is resolved against this script rather than the
// document, so it behaves the same whether it is included from the showcase
// home page or from a page of its own.
const HERE = document.currentScript.src;
// What exists, what it decodes and which solver it loads with all come from
// the registry's own index, read from the registry itself (it answers with
// Access-Control-Allow-Origin: *). This page used to read a list frozen at
// some earlier Bevara Access build and to spell the solvers by hand - and went
// on asking for mm_solver_1.0.1 long after the registry had stopped serving it
// under that name, so every video failed on a 404.
const REGISTRY = 'https://registry.bevara.ddns.net';
const REGISTRY_INDEX = REGISTRY + '/accessors/index.json';
// The few accessors in accessors/ that the registry does not publish.
const LOCAL_ACCESSORS = new URL('../scripts/local-accessors.json', HERE).href;
// Where the accessors the registry does not publish are committed. A tag
// naming one of them looks here first and in the registry for the rest; the
// others load from the registry alone.
const SCRIPT_DIRECTORY = new URL('../accessors/', HERE).href;
const MEDIAINFO_WASM = new URL('MediaInfoModule.wasm', HERE).href;

const el = (id) => document.getElementById(id);
const drop = el('drop');
const fileInput = el('file');

// id ("libwebp_1") -> { formats, extensions, support, using, local }
const accessorsById = {};
// The newest of the two solvers, by the name pages give them ("mm_solver_1.0.9").
const SOLVERS = { full: null, minimal: null };
// First releases that look for their accessors while they run: given a
// registry and no "with", the solver finds in the registry's index what the
// file needs. Read from the index, like the solver's name.
const DEFER_SINCE = { solver: '1.0.14', tags: '1.0.13' };
let canDefer = false;
const atLeast = (version, since) => /^\d+\.\d+\.\d+$/.test(version || '') &&
    version.localeCompare(since, 'en', { numeric: true }) >= 0;

// The extensions an accessor claims are in its capabilities, as the input
// property GF_PROP_PID_FILE_EXT ("oga|spx|ogg|ogv").
function extensionsOf(caps) {
    const out = new Set();
    (function walk(v) {
        if (Array.isArray(v)) return v.forEach(walk);
        if (!v || typeof v !== 'object') return;
        if (v.property === 'GF_PROP_PID_FILE_EXT' && typeof v.format === 'string') {
            for (const e of v.format.replace(/"/g, '').split('|')) {
                if (e && e !== '*') out.add(e.trim().toLowerCase());
            }
        }
        Object.values(v).forEach(walk);
    })(caps);
    return [...out];
}

const getJSON = (url) => fetch(url).then((r) => {
    if (!r.ok) throw new Error(`${r.status} ${r.statusText}`);
    return r.json();
});

const listReady = Promise.all([getJSON(REGISTRY_INDEX), getJSON(LOCAL_ACCESSORS).catch(() => ({ accessors: [] }))])
    .then(([index, local]) => {
        for (const r of index.runtimes || []) {
            const module = r.file.replace(/\.wasm$/, '');
            if (r.name === 'bevara:mm_solver') SOLVERS.full = module;
            if (r.name === 'bevara:mm_solver_minimal') SOLVERS.minimal = module;
        }
        if (!SOLVERS.full) throw new Error('the registry index lists no mm_solver');
        const solver = index.runtimes.find((r) => r.name === 'bevara:mm_solver');
        const tags = (index.tags || []).find((t) => t.name === 'bevara:universal-tags');
        canDefer = atLeast(solver.version, DEFER_SINCE.solver) && atLeast(tags?.version, DEFER_SINCE.tags);
        for (const f of index.filters || []) {
            accessorsById[f.file.replace(/\.wasm$/, '')] = {
                formats: f.formats || [], extensions: extensionsOf(f.caps),
                support: f.support || [], using: f.using || [], local: false,
            };
        }
        for (const f of local.accessors || []) {
            const id = f.file.replace(/\.wasm$/, '');
            if (accessorsById[id]) continue;          // published since: the registry wins
            accessorsById[id] = {
                formats: f.formats || [], extensions: f.extensions || [],
                support: f.support || [], using: f.using || [SOLVERS.full], local: true,
            };
        }
    });

let mediainfo = null;
async function analyse(file) {
    if (!mediainfo) {
        mediainfo = await MediaInfo.mediaInfoFactory({
            format: 'JSON',
            locateFile: () => MEDIAINFO_WASM,
        });
    }
    const readChunk = (size, offset) =>
        file.slice(offset, offset + size).arrayBuffer().then((b) => new Uint8Array(b));
    try {
        const result = JSON.parse(await mediainfo.analyzeData(() => file.size, readChunk));
        return result.media?.track ?? [];
    } catch {
        return [];
    }
}

// Same rule as LibrariesService.setRecommended: an accessor is picked when
// one of its declared formats matches a track, or when it claims the
// file extension.
// MediaInfo writes "H.261" and "FLAC" where an accessor declares "H261" and
// "flac": the same format, spelt by two tools. Compare what is left once case
// and punctuation are gone, or the decoder is passed over and only the
// demultiplexer is picked.
const norm = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');

function accessorsFor(tracks, ext) {
    const seen = new Set(tracks.map((t) => norm(t.Format)).filter(Boolean));
    const ids = [];
    for (const [id, a] of Object.entries(accessorsById)) {
        if (a.formats.some((f) => seen.has(norm(f))) || a.extensions.includes(ext)) ids.push(id);
    }
    return ids.sort();
}

// Same rule as TagsService.setRecommended: a video track goes to the
// canvas the compositor draws into. When MediaInfo recognises nothing, what
// the accessors claiming the extension say they support decides.
function tagFor(tracks, ext, ids) {
    if (tracks.some((t) => t['@type'] === 'Video')) return 'canvas';
    if (tracks.some((t) => t['@type'] === 'Image')) return 'img';
    if (tracks.some((t) => t['@type'] === 'Audio')) return 'audio';
    const support = new Set(ids.filter((id) => accessorsById[id].extensions.includes(ext))
        .flatMap((id) => accessorsById[id].support));
    if (support.has('video')) return 'canvas';
    if (support.has('image')) return 'img';
    if (support.has('audio')) return 'audio';
    return null;
}

// Which solver: an accessor's "using" list says which ones it loads with, and
// that list is the contract. The compositor needs the full solver; a still
// picture or a sound takes the light one when every accessor involved lists
// it, and the full one otherwise. Of each, the newest version that they all
// list: the registry's newest may not be declared by the accessors yet. With
// no version in common, the registry's newest is returned, and the caller says
// which accessors do not declare it.
function solverFor(tag, ids) {
    const version = (name) => name.split('_').pop().split('.').map(Number);
    const newer = (x, y) => {
        const [a, b] = [version(x), version(y)];
        return b[0] - a[0] || b[1] - a[1] || b[2] - a[2];
    };
    const lists = ids.map((id) => accessorsById[id].using);
    const common = (pattern) => (lists[0] || [])
        .filter((name) => pattern.test(name) && lists.every((l) => l.includes(name))).sort(newer)[0];
    return (tag !== 'canvas' && common(/^mm_solver_minimal_\d+\.\d+\.\d+$/)) ||
        common(/^mm_solver_\d+\.\d+\.\d+$/) || SOLVERS.full;
}

// accessors: null lets the solver find them (deferred resolution).
// patents="any" then allows what naming an accessor allows: every one of the
// registry, those whose codec requires a patent licence included.
function buildTag(tag, url, accessors, solver) {
    // The compositor reads data-url, and only from an absolute address
    const source = tag === 'canvas' ? 'data-url' : 'src';
    const controls = tag === 'audio' ? ' controls' : '';
    const open = `<${tag} is="universal-${tag}_1" ${source}="${url}" using="${solver}" ` +
        (accessors ? `with="${accessors.join(';')}" ` : 'patents="any" ') + `registry="${REGISTRY}" force` +
        (accessors?.some((id) => accessorsById[id] && accessorsById[id].local) ? ` script-directory="${SCRIPT_DIRECTORY}"` : '') +
        `${controls}>`;
    // <img> is void: giving it a closing tag would be invalid markup.
    return tag === 'img' ? open : `${open}</${tag}>`;
}

// A verdict that Bevara could act on comes with a GitHub issue filled in
// from what the page knows. Only the structure MediaInfo reports goes in,
// field by field from a fixed list: a track's Title, Album or encoder
// string can carry what the person would rather not publish, and so can a
// dropped file's name. An address typed in is public, so it goes in.
const ISSUES = 'https://github.com/Bevara/Showcase/issues/new';
const TRACK_FIELDS = ['Format', 'Format_Profile', 'Format_Version', 'Format_Commercial_IfAny', 'CodecID',
    'Width', 'Height', 'FrameRate', 'BitDepth', 'ColorSpace', 'ChromaSubsampling', 'SamplingRate', 'Channels'];

// MediaInfo pads some values with a space ("jxl ").
const field = (v) => String(v).trim();
const size = (n) => (n < 10240 ? `${n} bytes` : `${(n / 1024).toFixed(0)} KB`);

function describe(source, ext, tracks) {
    const lines = [`Extension: ${ext ? '.' + ext : '(none)'}`, `Size: ${size(source.size)}`];
    if (!source.local) lines.push(`Address: ${source.url}`);
    lines.push('', 'MediaInfo:');
    if (!tracks.length) lines.push('- nothing recognised');
    for (const t of tracks) {
        const fields = TRACK_FIELDS.filter((f) => t[f] !== undefined).map((f) => `${f}=${field(t[f])}`);
        lines.push(`- ${t['@type'] ?? 'Track'}: ${fields.join(', ') || '(no format field)'}`);
    }
    return lines;
}

function offerIssue(kind, source, ext, tracks, tried) {
    const formats = [...new Set(tracks.map((t) => t.Format && field(t.Format)).filter(Boolean))];
    const what = formats.length ? formats.join(' / ') : (ext ? '.' + ext : 'unknown format');
    const lines = describe(source, ext, tracks);
    if (tried) lines.push('', `Accessors: ${tried.accessors.join(', ') || 'none'}`, `Solver: ${tried.solver ?? ''}`);
    lines.push('', `Browser: ${navigator.userAgent}`, `Tester: ${location.origin}${location.pathname}`);
    const request = kind === 'request';
    // encodeURIComponent rather than URLSearchParams: the latter writes a
    // space as "+", which not every reader of the query turns back.
    const params = Object.entries({
        template: request ? 'format-request.yml' : 'decode-failure.yml',
        title: `${request ? 'Format request' : 'Decode failure'}: ${what}`,
        detected: lines.join('\n'),
    }).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
    el('issue-link').href = `${ISSUES}?${params}`;
    el('issue-link').textContent = request ? 'Request this format' : 'Report this file';
    el('issue').hidden = false;
}

function setVerdict(kind, text) {
    el('issue').hidden = true;
    const v = el('verdict');
    v.className = `verdict ${kind}`;
    v.textContent = text;
}

// A dropped file and a URL differ in one place only: what the tag is
// finally pointed at. MediaInfo needs the bytes either way, so a URL is
// fetched once here — which also settles whether it is reachable at all.
async function fromFile(file) {
    return { name: file.name, size: file.size, blob: file, url: URL.createObjectURL(file), local: true };
}

async function fromUrl(raw) {
    const url = new URL(raw, location.href).href;
    const response = await fetch(url);
    if (!response.ok) throw new Error(`${response.status} ${response.statusText}`);
    const blob = await response.blob();
    const name = decodeURIComponent(new URL(url).pathname.split('/').pop()) || 'source';
    return { name, size: blob.size, blob, url, local: false };
}

let currentUrl = null;
async function test(source) {
    el('report').hidden = false;
    el('preview-section').hidden = true;
    el('preview').replaceChildren();
    if (currentUrl) {
        URL.revokeObjectURL(currentUrl);
        currentUrl = null;
    }

    const ext = (source.name.split('.').pop() || '').toLowerCase();
    el('r-file').textContent = `${source.name} — ${(source.size / 1024).toFixed(0)} KB`;
    el('r-format').textContent = 'analysing…';
    el('r-libs').textContent = '';
    el('r-tag').textContent = '';
    el('r-solver').textContent = '';
    el('snippet').textContent = '';
    setVerdict('busy', 'Reading the file…');

    try {
        await listReady;
    } catch (err) {
        setVerdict('no', `The accessor list could not be loaded (${err.message}).`);
        el('r-format').textContent = '';
        return;
    }

    const tracks = await analyse(source.blob);
    const formats = [...new Set(tracks.map((t) => t.Format).filter(Boolean))];
    el('r-format').textContent = formats.length ? formats.join(', ') : 'not recognised by MediaInfo';

    const accessors = accessorsFor(tracks, ext);
    const tag = tagFor(tracks, ext, accessors);
    const solver = tag ? solverFor(tag, accessors) : null;
    const localOnes = accessors.filter((id) => accessorsById[id].local);
    el('r-libs').textContent = accessors.length
        ? accessors.join(', ') + (localOnes.length ? ` (${localOnes.join(', ')}: local build, not in the registry yet)` : '')
        : 'none';
    el('r-tag').textContent = tag ? `<${tag} is="universal-${tag}_1">` : 'undetermined';
    el('r-solver').textContent = solver ?? '';

    if (accessors.length === 0 || !tag) {
        setVerdict('no', 'This format is not supported yet. Ask for it below, or add the accessor ' +
            'yourself with the Bevara Access IDE.');
        offerIssue('request', source, ext, tracks);
        return;
    }

    if (tag === 'canvas' && source.local) {
        setVerdict('no', 'This is a video, and a video cannot be decoded from a dropped file: ' +
            'Put the file somewhere reachable over https and paste its address above.');
        return;
    }

    if (source.local) currentUrl = source.url;

    // A plain element first: a browser that already reads the format would
    // display the preview on its own, and the accessors would get the
    // credit for work they never did.
    setVerdict('busy', 'Analyzing the format and finding the right combination of accessors…');
    const native = await browserHandles(source.url, tag);

    // The solver looks for the accessors itself, in the registry's index.
    let used = null;
    if (canDefer) {
        el('r-libs').textContent = '';
        el('r-solver').textContent = SOLVERS.full;
        setVerdict('busy', `${SOLVERS.full} is looking for the accessors this file needs…`);
        // GPAC reads the extension in the source's name, and a blob: address
        // has none: the tags take the name after "#/".
        const url = source.local ? `${source.url}#/${source.name.replace(/[^A-Za-z0-9._-]/g, '_')}` : source.url;
        used = await decodeDeferred(tag, url, source.name, tracks);
    }

    // Otherwise, or if it found no way, name those that match the format: one
    // that only exists here is not in that index.
    if (!used) {
        el('r-libs').textContent = accessors.join(', ') +
            (localOnes.length ? ` (${localOnes.join(', ')}: local build, not in the registry yet)` : '');
        el('r-solver').textContent = solver;
        // An accessor that does not list the solver was not built for it; say
        // so rather than load it and fail somewhere less readable.
        const strangers = accessors.filter((id) => !accessorsById[id].using.includes(solver));
        if (strangers.length) {
            el('preview-section').hidden = true;
            el('preview').replaceChildren();
            setVerdict('no', `${strangers.join(', ')} does not declare ${solver} among the solvers it loads with, ` +
                'so this combination cannot be assembled from the registry as it stands.');
            offerIssue('report', source, ext, tracks, { accessors, solver });
            return;
        }
        setVerdict('busy', `Decoding with ${accessors.join(', ')} on ${solver}…`);
        const node = show(buildTag(tag, source.url, accessors, solver), buildTag(tag, source.name, accessors, solver));
        // decodingPromise is not a verdict: it settles with the source when
        // the tag steps aside, and resolves empty on formats that still
        // display. What the element ends up holding is the only dependable
        // signal.
        if (await waitForOutput(node, tag, { tracks })) used = accessors;
    }

    if (used && !native) {
        setVerdict('ok', `Supported — decoded with ${used.join(', ')}.`);
    } else if (used) {
        setVerdict('ok', 'Your browser already reads this format on its own. ' +
            `Bevara matters here for browsers that do not.`);
    } else {
        setVerdict('no', `${accessors.join(', ')} claims this format but produced nothing. ` +
            'That is an interesting finding: can you report it below?');
        offerIssue('report', source, ext, tracks, { accessors, solver });
    }
}

// Puts the element on the page, and its markup next to it.
function show(markup, snippet) {
    el('snippet').textContent = snippet;
    el('preview-section').hidden = false;
    const host = document.createElement('div');
    host.innerHTML = markup;
    el('preview').replaceChildren(host);
    return host.firstElementChild;
}

// Decodes without naming any accessor. Returns those the solver loaded, or
// null when it found no way or nothing came out. The solver tells each of its
// requests twice in a "bevaradefer" event: when it comes, and with "ms" once
// it is dealt with.
async function decodeDeferred(tag, url, name, tracks) {
    const loaded = new Set();
    let refused = false;
    // When the last request was dealt with: a wrong choice (a demultiplexer
    // that reads nothing in the file) asks for nothing more and shows nothing.
    let pending = 0, idleSince = Infinity;
    const IDLE = 10000;
    const onRequest = ({ detail }) => {
        pending = Math.max(0, pending + (detail.ms === undefined ? 1 : -1));
        idleSince = pending ? Infinity : Date.now();
        if (detail.ms === undefined) return;
        if (detail.filter && detail.url) {
            loaded.add(detail.url.split('/').pop().replace(/\.wasm$/, ''));
            el('r-libs').textContent = [...loaded].join(', ');
        }
        // nothing opens the file itself: no use waiting for an output
        if (detail.error && detail.type === 'file') refused = true;
    };
    window.addEventListener('bevaradefer', onRequest);
    try {
        const node = show(buildTag(tag, url, null, SOLVERS.full), buildTag(tag, name, null, SOLVERS.full));
        // An <img> can show the source by itself before the solver is done:
        // an output counts once an accessor was loaded for it.
        const decoded = await waitForOutput(node, tag, {
            tracks,
            ready: () => loaded.size > 0,
            stop: () => refused || Date.now() - idleSince > IDLE,
        });
        return decoded ? [...loaded] : null;
    } finally {
        window.removeEventListener('bevaradefer', onRequest);
    }
}

// Renders the file in an ordinary element, away from the page, to find
// out whether the browser needs Bevara for this format at all.
async function browserHandles(url, tag) {
    // An ordinary <canvas> displays nothing on its own; what we want to
    // know is whether the browser reads the format, so ask a <video>.
    const probe = document.createElement(tag === 'canvas' ? 'video' : tag);
    if (tag === 'canvas') tag = 'video';
    if (tag !== 'img') probe.muted = true;
    probe.hidden = true;
    probe.src = url;
    document.body.appendChild(probe);
    const handled = await waitForOutput(probe, tag, { timeout: 6000 });
    probe.remove();
    // Removed, a media element goes on downloading, and Chrome then keeps the
    // solver waiting 20 s for the same address.
    if (tag !== 'img') {
        probe.removeAttribute('src');
        probe.load();
    }
    return handled;
}

// Polls the element until it holds something. A media element reaches
// readyState 1 on its audio track alone, so a video is judged on the
// frame size: an Ogg whose Theora track never decodes still reports
// readyState 4 from its Vorbis track.
function waitForOutput(node, tag, { timeout = 30000, tracks = [], ready = () => true, stop = () => false } = {}) {
    const small = tracks.some((t) => t['@type'] === 'Video' && Number(t.Width) === 320 && Number(t.Height) === 240);
    const done = () => {
        if (tag === 'img') return node.naturalWidth > 0;
        if (tag === 'video') return node.videoWidth > 0;
        // A canvas nothing has drawn into keeps the 300x150 default. The
        // compositor then makes it 0x0 and 320x240 while it starts, and gives
        // it its size once it knows the video.
        if (tag === 'canvas') {
            return node.width > 0 && node.height > 0 && !(node.width === 300 && node.height === 150) &&
                (small || !(node.width === 320 && node.height === 240));
        }
        return node.readyState > 0;
    };
    return new Promise((resolve) => {
        const started = Date.now();
        const tick = () => {
            if (ready() && done()) return resolve(true);
            if (stop()) return resolve(false);
            if (Date.now() - started > timeout) return resolve(false);
            setTimeout(tick, 250);
        };
        tick();
    });
}

drop.addEventListener('click', () => fileInput.click());
drop.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        fileInput.click();
    }
});
async function testFile(file) {
    test(await fromFile(file));
}

fileInput.addEventListener('change', () => {
    if (fileInput.files[0]) testFile(fileInput.files[0]);
});

el('url-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const raw = el('url').value.trim();
    if (!raw) return;
    el('report').hidden = false;
    el('preview-section').hidden = true;
    setVerdict('busy', 'Fetching the address…');
    try {
        test(await fromUrl(raw));
    } catch (err) {
        // A cross-origin address without CORS headers is unreadable here,
        // and the accessors would not reach it either.
        setVerdict('no', `That address could not be read (${err.message}). It must be reachable ` +
            'and, if it sits on another server, allow cross-origin requests.');
    }
});
for (const type of ['dragenter', 'dragover']) {
    drop.addEventListener(type, (e) => {
        e.preventDefault();
        drop.classList.add('over');
    });
}
for (const type of ['dragleave', 'drop']) {
    drop.addEventListener(type, (e) => {
        e.preventDefault();
        drop.classList.remove('over');
    });
}
drop.addEventListener('drop', (e) => {
    const file = e.dataTransfer?.files?.[0];
    if (file) testFile(file);
});
