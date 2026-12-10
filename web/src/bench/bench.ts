// 段階 0: 速さの計測の画面。

import { CLASS_RULES } from '../route/astar.ts';
import type { BenchMessage, BenchRow } from './bench.worker.ts';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const start = $<HTMLButtonElement>('start');
const status = $<HTMLParagraphElement>('status');
const result = $<HTMLElement>('result');
const text = $<HTMLPreElement>('text');
const copy = $<HTMLButtonElement>('copy');

const median = (a: number[]) => {
  if (!a.length) return NaN;
  const s = [...a].sort((x, y) => x - y);
  return s[Math.floor(s.length / 2)];
};
const f0 = (n: number) => (Number.isFinite(n) ? n.toFixed(0) : '-');
const f1 = (n: number) => (Number.isFinite(n) ? n.toFixed(1) : '-');

function rowText(r: BenchRow): string {
  return `${CLASS_RULES[r.cls].label} ${r.bucket}: 中央 ${f0(median(r.ms))} ms / 最大 ${f0(Math.max(...r.ms))} ms`
    + ` / 調べた節点 中央 ${f0(median(r.settled))} / 道のり 中央 ${f1(median(r.km))} km`
    + ` / 所要 中央 ${f0(median(r.minutes))} 分${r.notFound ? ` / 着けない ${r.notFound} 本` : ''}`;
}

start.addEventListener('click', () => {
  start.disabled = true;
  result.hidden = false;
  const lines: string[] = [
    `端末: ${navigator.userAgent}`,
    `CPU の数: ${navigator.hardwareConcurrency ?? '不明'}`,
    `日時: ${new Date().toLocaleString('ja-JP')}`,
  ];
  text.textContent = lines.join('\n');
  const worker = new Worker(new URL('./bench.worker.ts', import.meta.url), { type: 'module' });
  worker.onmessage = (ev: MessageEvent<BenchMessage>) => {
    const m = ev.data;
    if (m.type === 'progress') {
      status.textContent = m.text;
      return;
    }
    if (m.type === 'loaded') {
      const t = m.timing;
      lines.push(
        `道路網: 節点 ${m.nodes} / 有向区間 ${m.edges}`,
        `取り寄せ ${f0(t.downloadMs)} ms（${f1(t.bytesGz / 1e6)} MB）/ 解凍 ${f0(t.gunzipMs)} ms（${f1(t.bytesRaw / 1e6)} MB）/ 読み込み ${f0(t.parseMs)} ms`,
      );
    } else if (m.type === 'row') {
      lines.push(rowText(m.row));
    } else if (m.type === 'done') {
      lines.push(`合計 ${f1(m.totalMs / 1000)} 秒`);
      status.textContent = '終わりました。「結果をコピー」で送ってください';
      worker.terminate();
      start.disabled = false;
    } else if (m.type === 'error') {
      lines.push(`エラー: ${m.text}`);
      status.textContent = 'エラーで止まりました';
      worker.terminate();
      start.disabled = false;
    }
    text.textContent = lines.join('\n');
  };
  worker.onerror = (e) => {
    lines.push(`Worker のエラー: ${e.message}`);
    text.textContent = lines.join('\n');
    status.textContent = 'エラーで止まりました';
    start.disabled = false;
  };
  worker.postMessage({ base: new URL('data/graph/', location.href).href });
});

copy.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(text.textContent ?? '');
    copy.textContent = 'コピーしました';
  } catch {
    copy.textContent = 'コピーできませんでした（文字を長押しで選んでください）';
  }
});
