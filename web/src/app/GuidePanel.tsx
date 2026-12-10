// 走行中の案内の表示: 次に曲がる向きの矢印・そこまでの距離・二段階右折の印・目的地までの残り。
import type { GuideState, TurnKind } from '../route/guide.ts';
import { TURN_WORD } from '../route/guide.ts';
import { formatDistance, formatDuration } from './Destination.tsx';

const ANGLE: Partial<Record<TurnKind, number>> = { right: 90, left: -90, slightRight: 45, slightLeft: -45 };

/** 曲がる向きの矢印（下から伸びて、曲がる向きへ折れる）。 */
export function TurnArrow({ kind }: { kind: TurnKind }) {
  const common = { fill: 'none', stroke: 'currentColor', strokeWidth: 8, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const };
  if (kind === 'arrive') {
    return (
      <svg viewBox="0 0 64 64" width="64" height="64" aria-hidden="true">
        <path d="M32 58 C32 58 14 38 14 26 A18 18 0 0 1 50 26 C50 38 32 58 32 58 Z" fill="#e53935" stroke="#fff" strokeWidth="3" />
        <circle cx="32" cy="26" r="7" fill="#fff" />
      </svg>
    );
  }
  if (kind === 'uturn') {
    return (
      <svg viewBox="0 0 64 64" width="64" height="64" aria-hidden="true">
        <path d="M42 58 V26 A10 10 0 0 0 22 26 V40" {...common} />
        <path d="M12 36 L22 48 L32 36 Z" fill="currentColor" />
      </svg>
    );
  }
  const a = ((ANGLE[kind] ?? 0) * Math.PI) / 180;
  const jx = 32;
  const jy = 34;
  const len = 18;
  const ex = jx + Math.sin(a) * len;
  const ey = jy - Math.cos(a) * len;
  // 矢じり（先の向きに 12 px・幅 12 px）
  const tip = [ex + Math.sin(a) * 10, ey - Math.cos(a) * 10];
  const l = [ex + Math.cos(a) * 9, ey + Math.sin(a) * 9];
  const r = [ex - Math.cos(a) * 9, ey - Math.sin(a) * 9];
  return (
    <svg viewBox="0 0 64 64" width="64" height="64" aria-hidden="true">
      <path d={`M${jx} 60 V${jy} L${ex.toFixed(1)} ${ey.toFixed(1)}`} {...common} />
      <path d={`M${tip.map((v) => v.toFixed(1)).join(' ')} L${l.map((v) => v.toFixed(1)).join(' ')} L${r.map((v) => v.toFixed(1)).join(' ')} Z`} fill="currentColor" />
    </svg>
  );
}

/** 案内を終えるボタン。押し間違えないよう、1 回目は「もう一度押すと終了」に変わるだけ。 */
function CancelButton({ armed, onCancel }: { armed: boolean; onCancel: () => void }) {
  return (
    <button type="button" className={`guide-cancel${armed ? ' armed' : ''}`} onClick={onCancel}>
      {armed ? (
        <>
          もう一度
          <br />
          押すと終了
        </>
      ) : (
        <>
          案内
          <br />
          終了
        </>
      )}
    </button>
  );
}

/** 案内の札。曲がる地点が遠い（2 km より先）ときは「道なり」と出す。 */
export function GuidePanel({
  state, rerouting, cancelArmed, onCancel,
}: { state: GuideState; rerouting: boolean; cancelArmed: boolean; onCancel: () => void }) {
  if (rerouting || state.offRoute) {
    return (
      <div className="guide guide-off" role="status">
        <div className="guide-main">経路を探し直しています…</div>
        <CancelButton armed={cancelArmed} onCancel={onCancel} />
      </div>
    );
  }
  const next = state.next;
  const far = !next || (next.kind !== 'arrive' && state.toNext > 2000);
  const word = next ? (next.kind === 'arrive' ? '目的地' : TURN_WORD[next.kind]) : '';
  return (
    <div className="guide" role="status" aria-label="案内">
      <div className="guide-arrow">{far ? <StraightArrow /> : <TurnArrow kind={next!.kind} />}</div>
      <div className="guide-text">
        <div className="guide-main">
          {far ? (
            '道なり'
          ) : (
            <>
              <span className="guide-dist">{formatDistance(state.toNext)}</span>
              <span className="guide-word">{word}</span>
            </>
          )}
        </div>
        {next?.hw && (
          <div className="guide-hw">
            {next.hw === 'enter'
              ? `${next.name ? `${next.name} ` : ''}入口${next.road ? `・${next.road}` : ''}`
              : next.hw === 'exit'
                ? `${next.name ? `${next.name} ` : ''}出口・${next.kind === 'slightRight' || next.kind === 'right' ? '右' : '左'}側`
                : `${next.name ?? 'JCT'}・${next.kind === 'slightRight' || next.kind === 'right' ? '右' : '左'}方向`}
            {next.dest && <span className="guide-hw-dest">{next.dest}方面</span>}
            {far && <span className="guide-hw-dist">あと {formatDistance(state.toNext)}</span>}
          </div>
        )}
        {!far && next && (state.signalNo || next.lane || next.twostep) && (
          // 何個目の信号・寄る車線・二段階右折の札は 1 行に並べる（縦に積むと案内の枠が高くなり地図を隠す）
          <div className="guide-tags">
            {state.signalNo && <span className="guide-signal">{state.signalNo === 1 ? '次の信号' : `${state.signalNo}つ目の信号`}</span>}
            {next.lane && (next.kind === 'right' || next.kind === 'left') && (
              <span className="guide-lane">{`${next.lane === 'shinpou' ? '早めに' : ''}${TURN_WORD[next.kind]}の車線へ`}</span>
            )}
            {next.twostep && (
              <span className={`guide-twostep ${next.twostep}`}>{next.twostep === 'sure' ? '二段階右折' : '二段階右折かも'}</span>
            )}
          </div>
        )}
        <div className="guide-sub">
          残り {formatDistance(state.remaining)}・約 {formatDuration(state.remainingSec)}
        </div>
      </div>
      <CancelButton armed={cancelArmed} onCancel={onCancel} />
    </div>
  );
}

function StraightArrow() {
  return (
    <svg viewBox="0 0 64 64" width="64" height="64" aria-hidden="true">
      <path d="M32 60 V18" fill="none" stroke="currentColor" strokeWidth="8" strokeLinecap="round" />
      <path d="M20 22 L32 6 L44 22 Z" fill="currentColor" />
    </svg>
  );
}
