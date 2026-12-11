// 日本語の音声（Web Speech API）。iPhone の Safari は、最初の発声を指で押した操作の中で行う必要がある。
let voice: SpeechSynthesisVoice | null = null;
let enabled = false;
let muted = false; // 画面のスピーカーのボタンで音声案内を切っている間

// 話した言葉の記録（試験と不具合の調べ用。最新 50 件）
export const spokenLog: string[] = [];

function pickVoice(): void {
  if (!('speechSynthesis' in window)) return;
  const vs = speechSynthesis.getVoices().filter((v) => v.lang.replace('_', '-').startsWith('ja'));
  voice = vs.find((v) => v.localService) ?? vs[0] ?? null;
}

export function speechSupported(): boolean {
  return 'speechSynthesis' in window && 'SpeechSynthesisUtterance' in window;
}

// 「走り始める」を押したときに呼ぶ（押した操作の中で 1 回話して、以後話せるようにする）。
export function unlockSpeech(firstText: string): void {
  if (!speechSupported()) return;
  pickVoice();
  speechSynthesis.addEventListener?.('voiceschanged', pickVoice);
  enabled = true;
  say(firstText, true);
}

// urgent は今話しているものを止めて話す。
export function say(text: string, urgent = false): void {
  if (!enabled || !speechSupported()) return;
  // 切っている間も記録には残す（試験で「何を言うはずだったか」を見る。頭に（消音）を付ける）
  spokenLog.push(muted ? `（消音）${text}` : text);
  if (spokenLog.length > 50) spokenLog.shift();
  if (muted) return;
  if (urgent) speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.lang = 'ja-JP';
  if (voice) u.voice = voice;
  u.rate = 1.05;
  u.volume = 1;
  speechSynthesis.speak(u);
}

/** 音声案内を切る・入れる。切ったら今話しているものも止める。 */
export function setMuted(m: boolean): void {
  muted = m;
  if (m && speechSupported()) speechSynthesis.cancel();
}

export function isMuted(): boolean {
  return muted;
}
