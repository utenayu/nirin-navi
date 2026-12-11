// 高速の分岐の案内板（緑の板 1 枚。案内のまとまり（.guide-stack）の中、青の案内の上に出す）。中身は src/route/board.ts が作る。
import { boardDistance, type Board, type BoardSide } from '../route/board.ts';

/** 上向きの矢印を angle 度（右が正）回したもの。分岐の角度は ±90 度までにまるめる */
function Arrow({ angle, size = 34 }: { angle: number; size?: number }) {
  const a = Math.max(-90, Math.min(90, angle));
  return (
    <svg className="hb-arrow" width={size} height={size} viewBox="0 0 40 40" aria-hidden="true">
      <g transform={`rotate(${a} 20 22)`}>
        <path d="M20 4 L31 17 L24 17 L24 36 L16 36 L16 17 L9 17 Z" fill="currentColor" />
      </g>
    </svg>
  );
}

const SIDE_ANGLE: Record<BoardSide, number> = { left: -45, straight: 0, right: 45 };
const SIDE_WORD: Record<BoardSide, string> = { left: '左', straight: 'まっすぐ', right: '右' };

export function HighwayBoard({ board, dist }: { board: Board; dist: number }) {
  const route = board.branches.find((b) => b.onRoute);
  const auto = board.branches.some((b) => b.auto);
  const label = `${board.title || '分岐'}まで ${boardDistance(dist)}。${route ? `${SIDE_WORD[route.side]}、${route.dests.join('・') || route.road || ''}方面` : ''}`;
  return (
    <div className="hboard" role="status" aria-label={label}>
      <div className="hb-head">
        {board.num && <span className="hb-num">{board.num}</span>}
        <span className="hb-title nw">{board.title || '分岐'}</span>
        <span className="hb-dist">{boardDistance(dist)}</span>
      </div>
      {board.branches.map((b, i) => (
        <div key={i} className={`hb-row${b.onRoute ? ' on' : ''}`}>
          {/* 向きは左右の決まり（side）に合わせる。2 本とも少し左へ向かう Y 字でも、右の道は右向き（車線の矢印とそろえる） */}
          <Arrow angle={b.side === 'straight' ? 0 : (b.side === 'left' ? -1 : 1) * Math.max(35, Math.min(90, Math.abs(b.angle)))} />
          <div className="hb-body">
            {(b.refs.length > 0 || b.road || b.exit) && (
              <div className="hb-road">
                {b.refs.map((r) => (
                  <span key={r} className="hb-ref">
                    {r}
                  </span>
                ))}
                {b.exit ? <span className="hb-exit">出口</span> : b.road && <span className="hb-name nw">{b.road}</span>}
              </div>
            )}
            <div className="hb-dests">
              {/* 地名ごとに折り返さない（「足 / 助」と切れて読みにくかった）。区切りの「・」は前の地名の後ろに付ける */}
              {(b.dests.length ? b.dests : b.road ? [b.road] : []).map((d, k, all) => (
                <span key={k} className="nw">
                  {d}
                  {k < all.length - 1 ? '・' : ''}
                </span>
              ))}
              {b.auto && <span className="hb-auto">※</span>}
            </div>
          </div>
        </div>
      ))}
      {board.lanes && (
        <div className="hb-lanes" aria-label="車線">
          {board.lanes.map((l, i) => (
            <span key={i} className={`hb-lane${l.route ? ' on' : ''}`}>
              {l.turns.map((t, k) => (
                <Arrow key={k} angle={SIDE_ANGLE[t]} size={22} />
              ))}
            </span>
          ))}
          {board.lanesFrom === 'count' && <span className="hb-note">車線数から推定</span>}
        </div>
      )}
      {auto && <div className="hb-note">※ 方面はその先の IC・JCT の名前から作成</div>}
    </div>
  );
}
