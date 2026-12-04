// 語音：客戶台詞朗讀（瀏覽器內建 speechSynthesis）與櫃員語音輸入（瀏覽器內建 SpeechRecognition）。
// 都是瀏覽器提供的功能，不需要額外服務，也沒有外部程式庫。
//  • 朗讀支援國語（zh-TW）與英文（en-US）。瀏覽器沒有台語語音，所以台語只顯示文字。
//  • 語音輸入固定辨識國語：學員用講的提問。Chrome 的語音辨識會把聲音送到 Google 處理；演練內容皆為虛構。
(function () {
  const synth = window.speechSynthesis || null;
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition || null;
  const SPEECH_LANG = { zh: 'zh-TW', en: 'en-US' };

  const canSpeak = Boolean(synth && window.SpeechSynthesisUtterance);
  const canListen = Boolean(SR);

  let voices = [];
  function loadVoices() { if (synth) voices = synth.getVoices() || []; }
  if (synth) {
    loadVoices();
    if (typeof synth.addEventListener === 'function') synth.addEventListener('voiceschanged', loadVoices);
  }

  // 語音能量：送給 motion-core（WebGL 背景與輸入框旁的聲波指示器）。只是視覺效果，失敗不影響語音。
  const energy = (v, release) => { try { window.dispatchEvent(new CustomEvent('shield:speech', { detail: { energy: v, release: Boolean(release) } })); } catch { /* 忽略 */ } };
  let envTimer = null;
  function envelope(mood) {
    clearInterval(envTimer);
    const base = mood === '趕時間' ? 0.75 : mood === '緊張' ? 0.6 : 0.45;
    const rate = mood === '趕時間' ? 90 : 130;
    envTimer = setInterval(() => energy(base * (0.55 + 0.45 * Math.random())), rate);
  }
  function quiet() { clearInterval(envTimer); envTimer = null; energy(0, true); }

  function voiceFor(tag) {
    const norm = (v) => String(v.lang || '').replace('_', '-').toLowerCase();
    const want = tag.toLowerCase();
    return voices.find((v) => norm(v) === want) || voices.find((v) => norm(v).startsWith(want.slice(0, 2))) || null;
  }

  // 台語沒有語音；其餘語言要有對應的聲音才算可朗讀
  function speakable(lang) { return canSpeak && Boolean(SPEECH_LANG[lang]); }

  // 括號裡是動作描述（例如（他看向旁邊）），不念出來
  function spoken(text) {
    return String(text).replace(/[（(][^）)]*[）)]/g, ' ').replace(/\s+/g, ' ').trim();
  }

  // mood：沉穩／趕時間／緊張，只微調語速與音高，讓客戶聽起來有點差別
  function speak(text, lang, mood) {
    if (!speakable(lang)) return false;
    const line = spoken(text);
    if (!line) return false;
    synth.cancel();
    const u = new window.SpeechSynthesisUtterance(line);
    const tag = SPEECH_LANG[lang];
    u.lang = tag;
    const v = voiceFor(tag);
    if (v) u.voice = v;
    u.rate = mood === '趕時間' ? 1.2 : mood === '緊張' ? 0.95 : 1;
    u.pitch = mood === '緊張' ? 1.12 : 1;
    u.onstart = () => envelope(mood);
    u.onboundary = () => energy(mood === '趕時間' ? 1 : 0.85);
    u.onend = quiet; u.onerror = quiet;
    synth.speak(u);
    return true;
  }

  function stop() { if (synth) synth.cancel(); quiet(); }

  // 語音輸入：onText(目前辨識到的整段文字, 是否已定稿)；onEnd(錯誤代碼或 null)
  function listen({ lang, onText, onEnd }) {
    if (!canListen) return null;
    const rec = new SR();
    rec.lang = lang === 'en-US' ? 'en-US' : 'zh-TW';
    rec.interimResults = true;
    rec.continuous = false;
    rec.maxAlternatives = 1;
    let failed = null;
    rec.onresult = (e) => {
      let text = '';
      let final = false;
      for (let i = 0; i < e.results.length; i += 1) {
        text += e.results[i][0].transcript;
        if (e.results[i].isFinal) final = true;
      }
      energy(final ? 0.4 : 0.55 + 0.45 * Math.random());
      onText(text, final);
    };
    rec.onerror = (e) => { failed = e.error || 'error'; };
    rec.onend = () => { quiet(); onEnd(failed); };
    try { rec.start(); energy(0.25); } catch { onEnd('error'); return null; }
    return rec;
  }

  window.shieldSpeech = { canSpeak, canListen, speakable, speak, stop, listen, hasVoice: (lang) => Boolean(SPEECH_LANG[lang] && voiceFor(SPEECH_LANG[lang])) };
})();
