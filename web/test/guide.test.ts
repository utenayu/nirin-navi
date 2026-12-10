// 案内（src/route/guide.ts）と二段階右折の重み（astar.ts）の試験。格子の小さな道路網で確かめる。
// 実行方法: cd web && npm test

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { Router } from '../src/route/astar.ts';
import { F_MOPED, F_MOTO, F_SMALL, type Graph } from '../src/route/graph.ts';
import { cumulative, distancePhrase, Guide, laneIndex, lanePhrase, maneuvers, pointAt, twoStepIndex, turnAngle } from '../src/route/guide.ts';
import { RouteService } from '../src/route/service.ts';

const STEP = 27000; // 1e-7 度。緯度で約 300 m
const X0 = 1370000000;
const Y0 = 350000000;

/** W×H の格子（両方向・全区分・時速 30 km）。節点の番号は y*W+x。 */
function grid(w: number, h: number, step = STEP): Graph {
  const n = w * h;
  const nodeLon = new Int32Array(n);
  const nodeLat = new Int32Array(n);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    nodeLon[y * w + x] = X0 + x * step;
    nodeLat[y * w + x] = Y0 + y * step;
  }
  const adj: number[][] = Array.from({ length: n }, () => []);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    if (x + 1 < w) adj[i].push(i + 1), adj[i + 1].push(i);
    if (y + 1 < h) adj[i].push(i + w), adj[i + w].push(i);
  }
  const m = adj.reduce((s, a) => s + a.length, 0);
  const csrOffset = new Uint32Array(n + 1);
  const edgeTo = new Uint32Array(m);
  const edgeLenDm = new Uint32Array(m);
  const edgeFlags = new Uint16Array(m).fill(F_MOPED | F_SMALL | F_MOTO);
  const edgeSpeed = new Uint8Array(m).fill(30);
  let k = 0;
  for (let i = 0; i < n; i++) {
    csrOffset[i] = k;
    for (const j of adj[i]) {
      edgeTo[k] = j;
      const dx = (nodeLon[j] - nodeLon[i]) * Math.cos((35 * Math.PI) / 180);
      const dy = nodeLat[j] - nodeLat[i];
      edgeLenDm[k] = Math.round(Math.hypot(dx, dy) * 0.0111195 * 10);
      k++;
    }
  }
  csrOffset[n] = k;
  const e32 = new Uint32Array(0);
  return {
    meta: {} as Graph['meta'], nodeLon, nodeLat, csrOffset, edgeTo, edgeLenDm, edgeFlags, edgeSpeed,
    edgeSeg: new Uint32Array(m), segFirst: e32, segLast: e32, shapeLon: new Int32Array(0), shapeLat: new Int32Array(0),
  };
}
const ll = (g: Graph, v: number) => ({ lon: g.nodeLon[v] / 1e7, lat: g.nodeLat[v] / 1e7 });

test('向きの差と距離の言い方', () => {
  assert.equal(turnAngle(0, 90), 90);
  assert.equal(turnAngle(350, 10), 20);
  assert.equal(turnAngle(10, 350), -20);
  assert.equal(distancePhrase(280), '300メートル先');
  assert.equal(distancePhrase(20), '50メートル先');
  assert.equal(distancePhrase(1260), '1.5キロ先');
});

test('二段階右折の交差点での右折を避ける', () => {
  // 3×3 の格子。下の真ん中(1) → 右の真ん中(5)。真ん中(4)で北向きから右折する道と、右下(2)で左折する道は同じ長さ
  const g = grid(3, 3);
  const r = new Router(g);
  const plain = r.route(1, 5, { cls: 'moped' });
  // 真ん中に「北向きに入ると二段階右折」を付けると、右下を回る
  const ts = new Map([[4, [0]]]);
  const avoid = r.route(1, 5, { cls: 'moped', twostep: ts });
  assert.deepEqual(avoid.nodes, [1, 2, 5]);
  assert.ok(Math.abs(avoid.seconds - plain.seconds) < 1e-6, '回り道は同じ長さなので時間は増えない');
  // 南向きに入る向きだけなら、北向きに入る道は重くならない（右折の重みは入り方の向きを見る）
  const other = r.route(1, 5, { cls: 'moped', twostep: new Map([[4, [180]]]) });
  assert.ok(Math.abs(other.seconds - plain.seconds) < 1e-6);
  // 回り道が無いとき（真ん中を必ず通る）は重みの分だけ遅くなっても通る
  const g2 = grid(3, 3);
  for (let e = 0; e < g2.edgeTo.length; e++) {
    // 右下(2)へ出入りする道を閉じる
    const to = g2.edgeTo[e];
    const from = [...g2.csrOffset].findIndex((o, i) => i < 9 && e >= o && e < g2.csrOffset[i + 1]);
    if (to === 2 || from === 2) g2.edgeFlags[e] = 0;
  }
  const forced = new Router(g2).route(1, 5, { cls: 'moped', twostep: ts, twostepPenalty: 60 });
  assert.deepEqual(forced.nodes, [1, 4, 5]);
  assert.ok(Math.abs(forced.seconds - plain.seconds - 60) < 1e-6, '二段階右折の 60 秒が足される');
});

test('曲がる地点の取り出しと二段階右折の印', () => {
  const g = grid(3, 3);
  const svc = new RouteService(g, { nodes: 9, edges: 0, files: {} as never }, 'http://x/');
  // 下の真ん中(1)の少し南から、右上(8)の少し東へ。右折の少ない経路を選ばせるため 1→4→7→8 を作る
  const from = { lon: ll(g, 1).lon, lat: ll(g, 1).lat - 0.0003 };
  const to = { lon: ll(g, 8).lon + 0.0003, lat: ll(g, 8).lat };
  const plan = svc.plan(from, to, { cls: 'moped' });
  assert.ok(plan);
  const ts = twoStepIndex(g, [[7, ll(g, 7).lon, ll(g, 7).lat, [0], []], [99, 0, 0, [0], []]]);
  assert.equal(ts.mismatched, 1, '道路網に無い節点は捨てる');
  const items = maneuvers(g, plan, 'moped', ts.index);
  const kinds = items.map((m) => m.kind + (m.twostep ? `:${m.twostep}` : ''));
  // 経路の節点の並びによって曲がる所が変わるので、最後が目的地・右折がちょうど 1 回を確かめる
  assert.equal(kinds[kinds.length - 1], 'arrive');
  const rights = items.filter((m) => m.kind === 'right');
  assert.equal(rights.length, 1, kinds.join(','));
  if (plan.result.nodes.includes(7)) assert.equal(rights[0].twostep, 'sure');
  // 126cc 以上には二段階右折の印を付けない
  assert.ok(maneuvers(g, plan, 'moto', ts.index).every((m) => !m.twostep));
});

test('寄る車線: 片側 2 車線以上は「左の車線へ」、進行方向別は「早めに右の車線へ」。原付一種の二段階右折では言わない', () => {
  // 3×3 の格子で 0 →(東) 1 で左折 →(北) 4 で右折 →(東) 5
  const g = grid(3, 3);
  const svc = new RouteService(g, { nodes: 9, edges: 0, files: {} as never }, 'http://x/');
  const path = [0, 1, 4, 5];
  const ok = new Set(path.slice(1).map((v, i) => `${path[i]}-${v}`));
  const blocked = new Uint8Array(g.edgeTo.length);
  for (let u = 0; u < 9; u++) for (let e = g.csrOffset[u]; e < g.csrOffset[u + 1]; e++) if (!ok.has(`${u}-${g.edgeTo[e]}`)) blocked[e] = 1;
  const plan = svc.plan(ll(g, 0), ll(g, 5), { cls: 'moto', blocked });
  assert.ok(plan);
  assert.deepEqual(plan.result.nodes, path);
  // 1 には東向きに入る向き（90）に片側 2 車線以上、4 には北向きに入る向き（0）に進行方向別。4 の南向き（180）は別の入り方
  const { index, mismatched } = laneIndex(g, [
    [1, ll(g, 1).lon, ll(g, 1).lat, [[90, 1]]],
    [4, ll(g, 4).lon, ll(g, 4).lat, [[180, 3]]],
    [99, 0, 0, [[0, 1]]],
  ]);
  assert.equal(mismatched, 1, '道路網に無い節点は捨てる');
  const lanesOf = (items: ReturnType<typeof maneuvers>) => items.filter((m) => m.kind !== 'arrive').map((m) => `${m.kind}:${m.lane ?? '-'}`);
  assert.deepEqual(lanesOf(maneuvers(g, plan, 'moto', undefined, null, index)), ['left:multi', 'right:-'], '入り方の向きが違えば付けない');
  index.set(4, [[0, 2]]);
  assert.deepEqual(lanesOf(maneuvers(g, plan, 'moto', undefined, null, index)), ['left:multi', 'right:shinpou']);
  // 原付一種: 二段階右折の表が無いときは右折で言わない。二段階右折（確か・かも）の交差点でも言わない。そうでない交差点では言う
  assert.deepEqual(lanesOf(maneuvers(g, plan, 'moped', undefined, null, index)), ['left:multi', 'right:-']);
  const sure = twoStepIndex(g, [[4, ll(g, 4).lon, ll(g, 4).lat, [0], []]]).index;
  const maybe = twoStepIndex(g, [[4, ll(g, 4).lon, ll(g, 4).lat, [], [0]]]).index;
  const none = twoStepIndex(g, []).index;
  assert.deepEqual(lanesOf(maneuvers(g, plan, 'moped', sure, null, index)), ['left:multi', 'right:-']);
  assert.deepEqual(lanesOf(maneuvers(g, plan, 'moped', maybe, null, index)), ['left:multi', 'right:-']);
  assert.deepEqual(lanesOf(maneuvers(g, plan, 'moped', none, null, index)), ['left:multi', 'right:shinpou']);
  assert.deepEqual(lanesOf(maneuvers(g, plan, 'moto')), ['left:-', 'right:-'], '表が無ければ言わない');
  // 言い方と、走ったときの先の予告（直前の案内には付けない）
  const items = maneuvers(g, plan, 'moto', undefined, null, index);
  assert.equal(lanePhrase(items[0]), '。左の車線へ');
  assert.equal(lanePhrase(items[1]), '。進行方向別の車線があります。早めに右の車線へ');
  const guide = new Guide(plan, items);
  const cum = cumulative(plan.coords);
  const said: string[] = [];
  for (let d = 0; d <= cum[cum.length - 1]; d += 10) {
    const p = pointAt(plan.coords, cum, d);
    said.push(...guide.update(p[0], p[1], 5, 30).speeches.map((x) => x.text));
  }
  const far = said.filter((t) => t.includes('車線'));
  assert.equal(far.length, 2, said.join(' / '));
  assert.ok(/^\d+メートル先、左です。左の車線へ$/.test(far[0]), far[0]);
  assert.ok(/^\d+メートル先、右です。進行方向別の車線があります。早めに右の車線へ$/.test(far[1]), far[1]);
  assert.ok(said.some((t) => t === 'まもなく、右です'), said.join(' / '));
});

test('経由地: 区間をつないだ 1 本の経路・経由地の案内と通過・引き継ぎ・つなげない経由地', () => {
  // 3×3 の格子。左下(0) から 右下(2) を経由して 右上(8) へ。経由地を通るので 0→1→2→5→8 になる
  const g = grid(3, 3);
  const svc = new RouteService(g, { nodes: 9, edges: 0, files: {} as never }, 'http://x/');
  const { plan, failed } = svc.planVia(ll(g, 0), [{ ...ll(g, 2), label: '右下' }], ll(g, 8), { cls: 'moto' });
  assert.ok(plan);
  assert.equal(failed, -1);
  assert.deepEqual(plan.result.nodes, [0, 1, 2, 5, 8]);
  assert.equal(plan.result.edges.length, plan.result.nodes.length - 1, '節点と辺の数が合う（1 本の経路）');
  assert.deepEqual(plan.vias, [{ k: 2, label: '右下' }]);
  const direct = svc.plan(ll(g, 0), ll(g, 8), { cls: 'moto' })!;
  assert.ok(Math.abs(plan.meters - direct.meters) < 1, `同じ長さの経路（${plan.meters} と ${direct.meters}）`);
  // 曲がる地点: 経由地（右下）。右下は角で他に行く道が無いので、左折は曲がる地点にならない
  const items = maneuvers(g, plan, 'moto');
  assert.deepEqual(items.map((m) => m.kind + (m.name ? `:${m.name}` : '')), ['via:右下', 'arrive']);
  assert.ok(Math.abs(items[0].at - cumulative(plan.coords)[plan.nodeAt[2]]) < 1e-6);
  // 走ると「まもなく、経由地、右下です」と「経由地、右下を通過しました」
  const guide = new Guide(plan, items);
  const cum = cumulative(plan.coords);
  const said: string[] = [];
  let passed = 0;
  let mid: [number, number] = [0, 0];
  for (let d = 0; d <= cum[cum.length - 1]; d += 10) {
    const p = pointAt(plan.coords, cum, d);
    const r = guide.update(p[0], p[1], 5, 30);
    said.push(...r.speeches.map((x) => x.text));
    passed = r.state.viasPassed;
    if (passed === 1 && mid[0] === 0) mid = p;
  }
  assert.ok(said.includes('まもなく、経由地、右下です'), said.join(' / '));
  assert.equal(said.filter((t) => t === '経由地、右下を通過しました').length, 1, said.join(' / '));
  assert.equal(passed, 1);
  // 同じ経路で案内を作り直しても「通過しました」をくり返さない
  const again = new Guide(plan, maneuvers(g, plan, 'moto'));
  again.inherit(guide);
  const r2 = again.update(mid[0], mid[1], 5, 30);
  assert.equal(r2.state.viasPassed, 1);
  assert.ok(!r2.speeches.some((x) => x.text.includes('通過')), r2.speeches.map((x) => x.text).join(' / '));
  // 経由地が道から遠すぎる（近くに節点が無い）→ その区間の番号
  const far = svc.planVia(ll(g, 0), [{ lon: ll(g, 2).lon + 0.2, lat: ll(g, 2).lat, label: '遠い' }], ll(g, 8), { cls: 'moto' });
  assert.equal(far.plan, null);
  assert.equal(far.failed, 0);
  // 経由地が無ければ plan と同じ
  assert.deepEqual(svc.planVia(ll(g, 0), [], ll(g, 8), { cls: 'moto' }).plan?.result.nodes, direct.result.nodes);
});

test('案内: 先の予告・直前・到着・経路から外れた', () => {
  const g = grid(3, 3);
  const svc = new RouteService(g, { nodes: 9, edges: 0, files: {} as never }, 'http://x/');
  const plan = svc.plan(ll(g, 0), ll(g, 8), { cls: 'moto' });
  assert.ok(plan);
  const guide = new Guide(plan, maneuvers(g, plan, 'moto'));
  const said: string[] = [];
  let off = false;
  let arrived = false;
  // 線に沿って 10 m ずつ進む（時速 30 km）
  const total = guide.items[guide.items.length - 1].at;
  const c = plan.coords;
  for (let d = 0; d <= total + 5; d += 10) {
    // 線の上の点を求める（guide の中と同じ距離の測り方にするため、線の区間を直線で補う）
    let acc = 0;
    let p = c[c.length - 1];
    for (let i = 1; i < c.length; i++) {
      const kx = Math.cos((c[i][1] * Math.PI) / 180);
      const seg = Math.hypot((c[i][0] - c[i - 1][0]) * kx, c[i][1] - c[i - 1][1]) * (Math.PI / 180) * 6371008.8;
      if (acc + seg >= d) {
        const t = (d - acc) / seg;
        p = [c[i - 1][0] + (c[i][0] - c[i - 1][0]) * t, c[i - 1][1] + (c[i][1] - c[i - 1][1]) * t];
        break;
      }
      acc += seg;
    }
    const { state, speeches } = guide.update(p[0], p[1], 5, 30);
    off ||= state.offRoute;
    arrived ||= state.arrived;
    said.push(...speeches.map((s) => s.text));
  }
  assert.equal(off, false, '線の上を走って外れたことにならない');
  assert.ok(arrived);
  const turn = guide.items.find((m) => m.kind !== 'arrive');
  assert.ok(turn, '曲がる地点がある');
  const word = turn.kind === 'right' ? '右' : '左';
  assert.ok(said.some((t) => /^\d+メートル先、/.test(t) && t.includes(word)), said.join(' / '));
  assert.ok(said.some((t) => t === `まもなく、${word}です`), said.join(' / '));
  assert.ok(said.includes('まもなく目的地です'), said.join(' / '));
  assert.equal(said[said.length - 1], '目的地に着きました。案内を終わります');
  // 曲がる地点ごとに「まもなく」はちょうど 1 回（別の地点で同じ言葉が出るのは正しい）
  const turns = guide.items.filter((m) => m.kind !== 'arrive').length;
  assert.equal(said.filter((t) => t.startsWith('まもなく、')).length, turns, said.join(' / '));
  assert.equal(said.filter((t) => t === '目的地に着きました。案内を終わります').length, 1);

  // 経路から 100 m 以上離れた位置（格子の西の外）が 3 回続くと外れた
  const g2 = new Guide(plan, maneuvers(g, plan, 'moto'));
  const away = [X0 / 1e7 - 0.0015, Y0 / 1e7 + 0.0013];
  assert.equal(g2.update(away[0], away[1], 5, 30).state.offRoute, false);
  assert.equal(g2.update(away[0], away[1], 5, 30).state.offRoute, false);
  assert.equal(g2.update(away[0], away[1], 5, 30).state.offRoute, true);
  // GPS の誤差が大きい（±100 m）ときは外れたと見ない
  const g3 = new Guide(plan, maneuvers(g, plan, 'moto'));
  for (let i = 0; i < 5; i++) assert.equal(g3.update(away[0], away[1], 100, 30).state.offRoute, false);
});

test('模擬の道筋: 経路に沿うと外れず、曲がらずに直進すると外れたと分かる。案内を作り直しても同じ言葉をくり返さない', async () => {
  const { simPathAlongRoute } = await import('../src/alerts/sim.ts');
  const g = grid(4, 4);
  const svc = new RouteService(g, { nodes: 16, edges: 0, files: {} as never }, 'http://x/');
  const plan = svc.plan(ll(g, 0), ll(g, 15), { cls: 'moto' });
  assert.ok(plan);
  const items = maneuvers(g, plan, 'moto');
  const along = simPathAlongRoute(plan.coords, 30);
  const g1 = new Guide(plan, items);
  const said: string[] = [];
  let off = false;
  for (const p of along) {
    const r = g1.update(p.lon, p.lat, 5, p.speedKmh);
    off ||= r.state.offRoute;
    said.push(...r.speeches.map((s) => s.text));
  }
  assert.equal(off, false);
  assert.equal(said[said.length - 1], '目的地に着きました。案内を終わります');
  // 最初の右左折で直進する
  const turn = items.find((m) => m.kind === 'right' || m.kind === 'left');
  assert.ok(turn);
  const dev = simPathAlongRoute(plan.coords, 30, turn.at, 200);
  const g2 = new Guide(plan, items);
  let firstOff = -1;
  dev.forEach((p, i) => {
    if (g2.update(p.lon, p.lat, 5, p.speedKmh).state.offRoute && firstOff < 0) firstOff = i;
  });
  assert.ok(firstOff > 0, '直進した後で外れたと分かる');
  // 曲がる地点を過ぎてから外れたと分かるまで、30 km/h で 1 秒ごとなので 35 m＋3 回ほど（10 点以内）
  const turnIdx = dev.findIndex((p) => Math.hypot(p.lon - turn.lon, p.lat - turn.lat) < 1e-6) ;
  assert.ok(firstOff - turnIdx <= 10 || turnIdx < 0, `${turnIdx} → ${firstOff}`);
  // 途中まで走った案内を作り直して引き継ぐと、話した言葉をくり返さない
  const half = Math.floor(along.length / 2);
  const g3 = new Guide(plan, items);
  const before: string[] = [];
  for (const p of along.slice(0, half)) before.push(...g3.update(p.lon, p.lat, 5, p.speedKmh).speeches.map((s) => s.text));
  const g4 = new Guide(plan, maneuvers(g, plan, 'moto'));
  g4.inherit(g3);
  const p = along[half - 1];
  const again = g4.update(p.lon, p.lat, 5, p.speedKmh).speeches.map((s) => s.text);
  assert.ok(before.length > 0);
  // 引き継がなければ、同じ位置で前に話した言葉をもう一度話す（照合が空振りでないことの確かめ）
  let k = half - 1;
  let fresh: string[] = [];
  for (; k >= 0 && !fresh.some((t) => before.includes(t)); k--) {
    const q = along[k];
    fresh = new Guide(plan, items).update(q.lon, q.lat, 5, q.speedKmh).speeches.map((s) => s.text);
  }
  assert.ok(fresh.some((t) => before.includes(t)), '引き継がないとくり返す');
  const q = along[k + 1];
  const g5 = new Guide(plan, maneuvers(g, plan, 'moto'));
  g5.inherit(g3);
  const again2 = g5.update(q.lon, q.lat, 5, q.speedKmh).speeches.map((s) => s.text);
  assert.deepEqual(again2.filter((t) => before.includes(t)), [], `${fresh.join(' / ')} → ${again2.join(' / ')}`);
  assert.deepEqual(again.filter((t) => before.includes(t)), [], again.join(' / '));
});

test('近い曲がり角: 30 m 以内はまとめ、80 m 以内は「その先」と続けて言う', () => {
  // 約 20 m 間隔の 6×6 格子。通れない辺の表で経路の形を決める（ほかの辺は残すので交差点の出口は 2 つ以上）
  const g = grid(6, 6, 1800);
  const svc = new RouteService(g, { nodes: 36, edges: 0, files: {} as never }, 'http://x/');
  const only = (path: number[]) => {
    const ok = new Set(path.slice(1).map((v, i) => `${path[i]}-${v}`));
    const blocked = new Uint8Array(g.edgeTo.length);
    for (let u = 0; u < 36; u++) for (let e = g.csrOffset[u]; e < g.csrOffset[u + 1]; e++) if (!ok.has(`${u}-${g.edgeTo[e]}`)) blocked[e] = 1;
    return blocked;
  };
  const turnsOf = (path: number[]) => {
    const plan = svc.plan(ll(g, path[0]), ll(g, path[path.length - 1]), { cls: 'moto', blocked: only(path) });
    assert.ok(plan);
    assert.deepEqual(plan.result.nodes, path, '決めた形の経路');
    return maneuvers(g, plan, 'moto').filter((m) => m.kind !== 'arrive').map((m) => m.kind);
  };
  // 階段（東・北・東・北・東）: 20 m ごとに左右へ 4 回曲がるが、まとめるとずれただけなので案内しない
  assert.deepEqual(turnsOf([14, 15, 21, 22, 28, 29]), []);
  // 東へ 2 区画 → 北へ 1 区画 → 西へ 2 区画: 20 m の間に左へ 2 回 → U ターン 1 つ
  assert.deepEqual(turnsOf([12, 13, 14, 20, 19, 18]), ['uturn']);
  // 間が 40 m 以上あればまとめない（東 → 北 2 区画 → 西）
  assert.deepEqual(turnsOf([12, 13, 14, 20, 26, 25, 24]), ['left', 'left']);

  // 約 60 m 間隔: 1 つ目の直前の案内で 2 つ目まで言い、2 つ目の「〜メートル先」は言わない
  const g2 = grid(4, 4, 5400);
  const svc2 = new RouteService(g2, { nodes: 16, edges: 0, files: {} as never }, 'http://x/');
  // 0 → 1 → 5 のように、北へ 1 区画進んで東へ（左右の曲がりが 60 m 間隔になる経路を作るため、目的地を斜め上に）
  const plan2 = svc2.plan(ll(g2, 0), ll(g2, 15), { cls: 'moto' });
  assert.ok(plan2);
  const items2 = maneuvers(g2, plan2, 'moto');
  const turns = items2.filter((m) => m.kind !== 'arrive');
  const close = turns.findIndex((m, i) => i + 1 < turns.length && turns[i + 1].at - m.at < 80);
  assert.ok(close >= 0, `60 m 間隔の曲がり角が無い: ${JSON.stringify(turns)}`);
  const guide = new Guide(plan2, items2);
  const said: string[] = [];
  for (let d = 0; d <= guide.items[guide.items.length - 1].at + 5; d += 3) {
    const c = plan2.coords;
    // 線の上の点（直線で補う）
    let acc = 0;
    let p = c[c.length - 1];
    for (let i = 1; i < c.length; i++) {
      const kx = Math.cos((c[i][1] * Math.PI) / 180);
      const seg = Math.hypot((c[i][0] - c[i - 1][0]) * kx, c[i][1] - c[i - 1][1]) * (Math.PI / 180) * 6371008.8;
      if (acc + seg >= d) {
        const t = (d - acc) / seg;
        p = [c[i - 1][0] + (c[i][0] - c[i - 1][0]) * t, c[i - 1][1] + (c[i][1] - c[i - 1][1]) * t];
        break;
      }
      acc += seg;
    }
    said.push(...guide.update(p[0], p[1], 5, 30).speeches.map((s) => s.text));
  }
  assert.ok(said.some((t) => /^まもなく、.+です。その先、.+です$/.test(t)), said.join(' / '));
});

test('探し直し: 進んでいる向きを渡すと、後ろでなく前方の交差点から出る', () => {
  const g = grid(4, 4);
  const svc = new RouteService(g, { nodes: 16, edges: 0, files: {} as never }, 'http://x/');
  // 節点 1 と 2 の間の、1 に近い所（1 から東へ 3 割）を東向きに走っている。目的地は左上（節点 12）
  const a = ll(g, 1);
  const b = ll(g, 2);
  const here = { lon: a.lon + (b.lon - a.lon) * 0.3, lat: a.lat };
  const to = ll(g, 12);
  // 向きなし: 近い節点 1 から（来た道を戻る）
  assert.equal(svc.plan(here, to, { cls: 'moto' })!.result.nodes[0], 1);
  // 東向き: 前方の節点 2 から
  assert.equal(svc.plan(here, to, { cls: 'moto' }, 90)!.result.nodes[0], 2);
  // 西向きなら節点 1 から
  assert.equal(svc.plan(here, to, { cls: 'moto' }, 270)!.result.nodes[0], 1);
  // 探し直した経路（向きつき）は、最初の交差点（節点 2）で曲がるなら案内に入る。向きなしの経路では入れない
  const p90 = svc.plan(here, to, { cls: 'moto' }, 90)!;
  assert.notEqual(p90.result.nodes[1], 3, '節点 2 で曲がる経路');
  const at2 = (items: { at: number; lon: number }[]) => items.some((m) => Math.abs(m.lon - b.lon) < 1e-9 && m.at < 250);
  assert.equal(at2(maneuvers(g, p90, 'moto')), true);
  assert.equal(at2(maneuvers(g, { ...p90, heading: null }, 'moto')), false);
});
