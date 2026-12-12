// @ts-nocheck -- plain browser APIs, loosely typed on purpose.
// Voice: push-to-talk / one-click talk with the Web Speech API and spoken replies with speechSynthesis.
// The language comes from config.toml ([voice] lang) through /api/config; setLang() applies it.
// Note: in Edge/Chrome the recognition is processed in the browser vendor's cloud.
function createVoice() {
  let levelSink = (_x) => {};
  let lang = "en-US";
  const prefix = () => lang.slice(0, 2).toLowerCase();

  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  const synth = window.speechSynthesis;
  const store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : v; } catch { return d; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch {} },
  };

  // ---------------- recognition ----------------
  let rec = null, listening = false, finalText = "", onFinal = null, onInterim = null, onEnd = null;
  let micStream = null, analyser = null, levelTimer = null;

  async function startMeter() {
    try {
      micStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const ac = new (window.AudioContext || window.webkitAudioContext)();
      const src = ac.createMediaStreamSource(micStream);
      analyser = ac.createAnalyser();
      analyser.fftSize = 512;
      src.connect(analyser);
      const buf = new Uint8Array(analyser.fftSize);
      levelTimer = setInterval(() => {
        analyser.getByteTimeDomainData(buf);
        let sum = 0;
        for (const v of buf) sum += ((v - 128) / 128) ** 2;
        levelSink(Math.min(1, Math.sqrt(sum / buf.length) * 4));
      }, 50);
      startMeter.ac = ac;
    } catch { /* meter is optional */ }
  }
  function stopMeter() {
    clearInterval(levelTimer);
    micStream && micStream.getTracks().forEach((t) => t.stop());
    startMeter.ac && startMeter.ac.close().catch(() => {});
    micStream = analyser = null;
  }

  function startListening(handlers) {
    if (!SR || listening) return false;
    onFinal = handlers.onFinal; onInterim = handlers.onInterim; onEnd = handlers.onEnd;
    finalText = "";
    rec = new SR();
    rec.lang = lang;
    rec.interimResults = true;
    // continuous=false: recognition ends by itself when the user stops talking.
    rec.continuous = handlers.continuous !== false;
    rec.maxAlternatives = 1;
    rec.onresult = (e) => {
      let interim = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i];
        if (r.isFinal) finalText += r[0].transcript;
        else interim += r[0].transcript;
      }
      onInterim && onInterim((finalText + " " + interim).trim());
    };
    rec.onerror = (e) => { if (e.error !== "no-speech" && e.error !== "aborted") handlers.onError && handlers.onError(e.error); };
    rec.onend = () => {
      listening = false;
      stopMeter();
      const text = finalText.trim();
      onEnd && onEnd();
      if (text && onFinal) onFinal(text);
    };
    try { rec.start(); } catch { return false; }
    listening = true;
    startMeter();
    return true;
  }
  function stopListening() { if (rec && listening) rec.stop(); }

  // ---------------- synthesis ----------------
  let muted = store.get("hud.muted", "0") === "1";
  let voiceName = store.get("hud.voice", "");
  let voices = [];
  let buffer = "";
  let queue = 0;
  let onSpeakingChange = () => {};

  function loadVoices() {
    if (!synth) return [];
    voices = synth.getVoices().filter((v) => v.lang && v.lang.toLowerCase().startsWith(prefix()));
    voices.sort((a, b) => score(b) - score(a));
    return voices;
  }
  function score(v) {
    let s = 0;
    if (v.lang.toLowerCase() === lang.toLowerCase()) s += 4;
    if (/natural|online|neural/i.test(v.name)) s += 3;
    if (v.localService) s += 1;
    return s;
  }
  function pickVoice() {
    return voices.find((v) => v.name === voiceName) || voices[0] || null;
  }

  function plain(md) {
    return md
      .replace(/```[\s\S]*?```/g, " ")
      .replace(/`([^`]*)`/g, "$1")
      .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
      .replace(/^#+\s*/gm, "")
      .replace(/^\s*[-*+]\s+/gm, "")
      .replace(/[*_~>|]/g, "")
      .replace(/\[TARS\]\s*/gi, "")
      .replace(/https?:\/\/\S+/g, "link")
      .replace(/\s+/g, " ")
      .trim();
  }

  function speakNow(text) {
    const t = plain(text);
    if (!synth || muted || !t) return;
    const u = new SpeechSynthesisUtterance(t);
    const v = pickVoice();
    if (v) { u.voice = v; u.lang = v.lang; } else { u.lang = lang; }
    u.rate = 1.04; u.pitch = 0.95;
    u.onstart = () => onSpeakingChange(true);
    u.onboundary = () => levelSink(0.6 + Math.random() * 0.4);
    u.onend = u.onerror = () => { queue = Math.max(0, queue - 1); if (!queue) onSpeakingChange(false); };
    queue++;
    synth.speak(u);
  }

  // Feed streamed text; speaks whole sentences as they complete.
  function feed(chunk) {
    buffer += chunk;
    const re = /[\s\S]*?(?:[.!?…:](?=\s)|\n\s*\n|\n(?=\s*[-*\d]))/y;
    let m, consumed = 0;
    re.lastIndex = 0;
    while ((m = re.exec(buffer)) && m[0].length) {
      const piece = buffer.slice(consumed, re.lastIndex);
      if (plain(piece).length >= 2) speakNow(piece);
      consumed = re.lastIndex;
    }
    buffer = buffer.slice(consumed);
  }
  function flush() { if (buffer.trim()) speakNow(buffer); buffer = ""; }
  function cancel() { buffer = ""; queue = 0; synth && synth.cancel(); onSpeakingChange(false); }

  function setMuted(m) { muted = m; store.set("hud.muted", m ? "1" : "0"); if (m) cancel(); }
  function setVoice(name) { voiceName = name; store.set("hud.voice", name); }
  function setLang(l) { if (!l || l === lang) return; lang = l; loadVoices(); onVoicesChange(voices); }

  let onVoicesChange = (_v) => {};
  if (synth) {
    loadVoices();
    synth.addEventListener("voiceschanged", () => { loadVoices(); onVoicesChange(voices); });
  }

  return {
    canListen: !!SR,
    canSpeak: !!synth,
    startListening, stopListening,
    isListening: () => listening,
    feed, flush, cancel,
    isMuted: () => muted, setMuted,
    voices: () => voices, currentVoice: () => (pickVoice() || {}).name || "", setVoice, setLang,
    onSpeaking(fn) { onSpeakingChange = fn; },
    onVoices(fn) { onVoicesChange = fn; },
    setLevelSink(fn) { levelSink = fn; },
  };
}

export type Voice = ReturnType<typeof createVoice>;
export const voice: any = createVoice();
