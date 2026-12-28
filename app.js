const $ = id => document.getElementById(id);
const MODELS = "models-v1";  // kept across app updates (sw.js)
const worker = new Worker("worker.js");
let state = "loading";  // loading, failed, ready, starting, recording, working
let mic = null, timer = 0, lock = null, answer = null;

function set(next, message) {
  state = next;
  document.body.classList.toggle("recording", next === "recording");
  $("mic").disabled = !["ready", "recording", "failed"].includes(next);
  $("mic").setAttribute("aria-label", next === "recording" ? "Закончить и скопировать" : next === "failed" ? "Повторить загрузку" : "Начать запись");
  $("lang").disabled = next === "recording" || next === "working" || next === "starting";
  $("text").readOnly = $("lang").disabled;
  if (message !== undefined) $("status").textContent = message;
}
function setText(t) { $("text").value = t; $("copy").disabled = !t.trim(); }

// --- Loading: each file is stored once, so later launches need no network ---

async function load(url, onBytes) {
  const cache = await caches.open(MODELS).catch(() => null);
  let r = await cache?.match(url);
  if (!r) {
    r = await fetch(url);
    if (!r.ok) throw new Error(`${url}: ${r.status}`);
    const parts = [], reader = r.body.getReader();
    for (let s; !(s = await reader.read()).done;) { parts.push(s.value); onBytes(s.value.length); }
    const blob = new Blob(parts);
    await cache?.put(url, new Response(blob)).catch(() => {});  // no space: works, but downloads again next time
    r = new Response(blob);
  }
  const buf = await r.arrayBuffer(), head = new Uint8Array(buf, 0, 2);
  if (head[0] !== 0x1f || head[1] !== 0x8b) return buf;
  return new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
}

async function init() {
  set("loading", "Загружаю…");
  let got = 0;
  const total = 36.1e6, onBytes = n => {
    got += n;
    $("progress").hidden = false;
    $("progress").value = got / total;
    $("status").textContent = `Скачиваю модель, один раз: ${Math.min(99, Math.round(100 * got / total))}%`;
  };
  try {
    const [asr, vad, para] = await Promise.all(["en-ru-uk.tzf", "silero_vad.onnx", "tinypar.tpar"].map(f => load(`engine/${f}.gz`, onBytes)));
    $("status").textContent = "Готовлю…";
    await ask({ type: "init", asr, vad, para }, [asr, vad, para]);
    set("ready", "Нажмите и говорите");
    navigator.storage?.persist?.().catch(() => {});
  } catch (e) {
    console.error(e);
    set("failed", navigator.onLine ? "Не загрузилось. Нажмите, чтобы повторить" : "Для первого запуска нужен интернет");
  }
  $("progress").hidden = true;
}

// One question to the worker at a time; "text" messages come on their own while recording.
function ask(message, transfer = []) {
  return new Promise((resolve, reject) => { answer = { resolve, reject }; worker.postMessage(message, transfer); });
}
worker.onmessage = ({ data }) => {
  if (data.type === "text") { if (state === "recording") { setText(data.text); $("text").scrollTop = $("text").scrollHeight; } }
  else if (data.type === "error") answer?.reject(new Error(data.message));
  else answer?.resolve(data);
};
worker.onerror = e => answer?.reject(new Error(e.message));

// --- Recording ---

async function start() {
  set("starting", "Включаю микрофон…");
  const ctx = new AudioContext();  // before any await: Safari allows sound only from the tap itself
  ctx.resume();
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: true } });
    await ctx.audioWorklet.addModule("recorder.js");
    await ctx.resume();
  } catch (e) {
    console.error(e);
    stream?.getTracks().forEach(t => t.stop());
    ctx.close();
    return set("ready", e.name === "NotAllowedError" ? "Нет доступа к микрофону: разрешите его и нажмите снова" : "Микрофон не включился, нажмите ещё раз");
  }
  const node = new AudioWorkletNode(ctx, "recorder"), begun = Date.now();
  worker.postMessage({ type: "start", lang: $("lang").value });
  node.port.onmessage = ({ data }) => {
    let sum = 0;
    for (const v of data) sum += v * v;
    $("mic").style.setProperty("--level", Math.min(1, Math.sqrt(sum / data.length) * 8).toFixed(2));
    worker.postMessage({ type: "push", pcm: data }, [data.buffer]);
  };
  ctx.createMediaStreamSource(stream).connect(node);
  // A call or another app took the microphone: keep what was said.
  stream.getAudioTracks()[0].onended = () => finish(false);
  mic = { ctx, stream };
  setText("");
  set("recording", "Говорите… 0:00");
  $("status").setAttribute("aria-live", "off");  // the clock must not be read aloud every second
  timer = setInterval(() => {
    const s = Math.floor((Date.now() - begun) / 1000);
    $("status").textContent = `Говорите… ${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
  }, 500);
  navigator.wakeLock?.request("screen").then(l => { if (state === "recording") lock = l; else l.release(); }).catch(() => {});
}

function finish(tapped) {
  if (state !== "recording") return;
  clearInterval(timer);
  $("status").removeAttribute("aria-live");
  set("working", "Распознаю…");
  lock?.release(); lock = null;
  const { ctx, stream } = mic;
  const result = (async () => {
    await new Promise(r => setTimeout(r, 200));  // the last word is still on its way
    stream.getTracks().forEach(t => t.stop());
    ctx.close();
    $("mic").style.setProperty("--level", 0);
    return (await ask({ type: "finish" })).text;
  })();
  // The clipboard opens only during a tap, before the text exists: it gets a promise of the text.
  const copied = tapped ? copy(result.then(t => t || Promise.reject(new Error("no speech")))) : Promise.resolve(false);
  result.then(async text => {
    setText(text);
    if (!text) return set("ready", "Речь не распознана, попробуйте ещё раз");
    const ok = await copied;
    set("ready", ok ? "Скопировано, можно вставлять" : "Готово, нажмите «Скопировать»");
  }).catch(e => { console.error(e); set("ready", "Не получилось распознать, попробуйте ещё раз"); });
}

async function copy(text) {
  try {
    const blob = Promise.resolve(text).then(t => new Blob([t], { type: "text/plain" }));
    blob.catch(() => {});
    await navigator.clipboard.write([new ClipboardItem({ "text/plain": blob })]);
    return true;
  } catch { return false; }
}

$("mic").onclick = () => state === "ready" ? start() : state === "recording" ? finish(true) : state === "failed" ? init() : null;
$("copy").onclick = async () => {
  const ok = await copy($("text").value);
  if (state === "ready") $("status").textContent = ok ? "Скопировано, можно вставлять" : "Не скопировалось: выделите текст вручную";
};
$("text").oninput = () => { $("copy").disabled = !$("text").value.trim(); };
document.addEventListener("visibilitychange", () => { if (document.hidden) finish(false); });  // iOS mutes the microphone there

try { $("lang").value = localStorage.getItem("lang") || "ru"; } catch {}
$("lang").onchange = () => { try { localStorage.setItem("lang", $("lang").value); } catch {} };
const ios = /iPhone|iPad/.test(navigator.userAgent), app = navigator.standalone || matchMedia("(display-mode: standalone)").matches;
$("install").hidden = !ios || app;
navigator.serviceWorker?.register("sw.js").catch(console.error);
init();
