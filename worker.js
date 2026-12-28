// TinyASR (WebAssembly). Recognizes while the recording goes on, so little is left to do at the end.
let x, models = 0, file = 0, text = "";
const mem = () => new Uint8Array(x.memory.buffer);

function put(bytes) { const p = x.tinyasr_alloc(bytes.length); mem().set(bytes, p); return p; }
function str(p) { if (!p) return null; const m = mem(); let e = p; while (m[e]) e++; return new TextDecoder().decode(m.slice(p, e)); }
function withError(call) {
  const err = x.tinyasr_alloc(512);
  mem()[err] = 0;
  const r = call(err), message = str(err);
  x.tinyasr_dealloc(err, 512);
  if (!r) throw new Error(message || "TinyASR");
  return r;
}
function push(pcm) {
  const p = x.tinyasr_alloc(pcm.length * 4);
  new Float32Array(x.memory.buffer, p, pcm.length).set(pcm);
  x.tinyasr_file_push(file, p, pcm.length);
  x.tinyasr_dealloc(p, pcm.length * 4);
}
function drain() {
  let changed = false;
  for (let r; (r = x.tinyasr_file_next(file));) {
    for (const w of JSON.parse(str(r))) {
      text += (text && !w.join && !text.endsWith("\n") ? " " : "") + w.text;
      changed = true;
    }
  }
  return changed;
}

async function init({ asr, vad, para }) {
  if (!x) {
    const get = async name => (await fetch(`engine/${name}.wasm`)).arrayBuffer();
    let code = await get("tinyasr-relaxed").catch(() => null);  // faster, where the browser has relaxed SIMD
    if (!code || !WebAssembly.validate(code)) code = await get("tinyasr");
    x = (await WebAssembly.instantiate(code, { env: { now: () => performance.now() / 1000 } })).instance.exports;
  }
  const [a, v, q] = [asr, vad, para].map(b => put(new Uint8Array(b)));
  models = withError(err => x.tinyasr_load(a, asr.byteLength, v, vad.byteLength, err, 512));
  withError(err => x.tinyasr_set_para(models, q, para.byteLength, err, 512));
  x.tinyasr_dealloc(a, asr.byteLength); x.tinyasr_dealloc(v, vad.byteLength); x.tinyasr_dealloc(q, para.byteLength);
}

let failed = null;
const handlers = {
  async init(m) { await init(m); postMessage({ type: "ready" }); },
  start({ lang }) {
    failed = null; text = "";
    if (file) x.tinyasr_file_free(file);
    const l = put(new TextEncoder().encode(lang + "\0"));
    file = withError(err => x.tinyasr_file_new(models, l, 0, err, 512));
    x.tinyasr_dealloc(l, lang.length + 1);
    push(new Float32Array(4800));  // without a short silence first, the model drops a word said at once
  },
  push({ pcm }) { if (!file) return; push(pcm); if (drain()) postMessage({ type: "text", text: text.trim() }); },
  finish() {
    if (failed) throw failed;
    push(new Float32Array(8000));
    x.tinyasr_file_finish(file);
    drain();
    x.tinyasr_file_free(file); file = 0;
    postMessage({ type: "done", text: text.trim() });
  },
};
let queue = Promise.resolve();
onmessage = ({ data }) => {
  queue = queue.then(() => handlers[data.type](data)).catch(e => {
    if (data.type === "init" || data.type === "finish") postMessage({ type: "error", message: String(e?.message || e) });
    else failed ??= e;  // told at "finish"
  });
};
