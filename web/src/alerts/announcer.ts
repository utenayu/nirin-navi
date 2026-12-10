// 判定の結果から、話す言葉を決める（同じ警告は 1 回だけ。逆走と速度超過は間を置いてくり返す）。
// 試験: test/announcer.test.ts
import type { AlertKind, Evaluation } from './engine.ts';

export interface Speech {
  text: string;
  urgent: boolean;
}

export const PHRASE: Record<AlertKind, string> = {
  wrongway: '一方通行を逆に走っています',
  closed: 'この道は通行止めです',
  noentry: 'この先、進入禁止です',
  closedAhead: 'この先、通行止めです',
  stop: 'この先、一時停止です',
  twostep: 'この先の交差点で右折するときは、二段階右折です',
  twostepMaybe: '二段階右折の標識に注意してください',
  camera: 'この先、速度取締機があります',
};

const REPEAT_MS: Partial<Record<AlertKind, number>> = { wrongway: 8000, closed: 20000 };
// 逆走・通行止めは「今その道にいる」状態なので、名前（区間・線）でなく種類で数える。
// 一方通行は区間ごとに名前が変わり、道路網が用意できると線の判定（ow:）から区間の判定（seg:）に移るため、
// 名前で数えると同じ逆走を続けて何度も話していた（2026-12-10 の模擬走行）。警告の無い回から 3 秒たてば新しく話す
// （GPS の更新が遅れて間が空いただけでは言い直さない）。
const STATE_GAP_MS = 3000;
const FORGET_MS = 60000; // 見えなくなって 1 分たてば、次に近づいたときにまた話す
const LIMIT_STABLE_MS = 3000;
const OVER_KMH = 5;
const OVER_STABLE_MS = 3000;
const OVER_REPEAT_MS = 20000;

export class Announcer {
  private readonly spoken = new Map<string, { at: number; seen: number }>();
  private readonly states = new Map<AlertKind, { at: number; seen: number; gone: number | null }>();
  private limitCandidate: number | null = null;
  private limitSince = 0;
  private announcedLimit: number | null = null;
  private overSince: number | null = null;
  private lastOver = -Infinity;

  update(ev: Evaluation, speedKmh: number | null, now: number): Speech[] {
    const out: Speech[] = [];
    for (const a of ev.alerts) {
      const repeat = REPEAT_MS[a.kind];
      if (repeat) {
        const st = this.states.get(a.kind);
        if (st && st.seen === now) continue; // 同じ回に同じ種類が 2 つ
        if (!st || (st.gone !== null && now - st.gone > STATE_GAP_MS) || now - st.at >= repeat) {
          out.push({ text: PHRASE[a.kind], urgent: true });
          this.states.set(a.kind, { at: now, seen: now, gone: null });
        } else {
          st.seen = now;
          st.gone = null;
        }
        continue;
      }
      const s = this.spoken.get(a.id);
      if (!s) {
        out.push({ text: PHRASE[a.kind], urgent: false });
        this.spoken.set(a.id, { at: now, seen: now });
      } else s.seen = now;
    }
    for (const [id, s] of this.spoken) if (now - s.seen > FORGET_MS) this.spoken.delete(id);
    for (const st of this.states.values()) if (st.seen !== now && st.gone === null) st.gone = now;

    // 制限速度が変わったら、3 秒そのままなら知らせる
    if (ev.limitKmh !== this.limitCandidate) {
      this.limitCandidate = ev.limitKmh;
      this.limitSince = now;
    } else if (
      ev.limitKmh !== null &&
      ev.limitKmh !== this.announcedLimit &&
      now - this.limitSince >= LIMIT_STABLE_MS
    ) {
      out.push({ text: `制限速度は、${ev.limitKmh}キロです`, urgent: false });
      this.announcedLimit = ev.limitKmh;
    }

    // 速度超過: 制限 + 5 km/h を 3 秒続けたら、20 秒おきに
    const over = ev.limitKmh !== null && speedKmh !== null && speedKmh > ev.limitKmh + OVER_KMH;
    if (!over) this.overSince = null;
    else if (this.overSince === null) this.overSince = now;
    else if (now - this.overSince >= OVER_STABLE_MS && now - this.lastOver >= OVER_REPEAT_MS) {
      out.push({ text: '速度に注意してください', urgent: false });
      this.lastOver = now;
    }
    return out;
  }

  // 速度超過の状態（画面で速さの表示を赤くする）
  isOver(ev: Evaluation, speedKmh: number | null): boolean {
    return ev.limitKmh !== null && speedKmh !== null && speedKmh > ev.limitKmh + OVER_KMH;
  }
}
