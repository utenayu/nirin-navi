// 標識の絵（SVG）。実物の標識に似せた単純な形で、遠目でも分かる大きさと色にする。
import type { AlertKind } from '../alerts/engine.ts';

const RED = '#d0021b';
const BLUE = '#1d4fd8';

export function LimitSign({ kmh, size = 76 }: { kmh: number; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 100 100" role="img" aria-label={`制限速度 ${kmh} キロ`}>
      <circle cx="50" cy="50" r="47" fill="#fff" stroke={RED} strokeWidth="10" />
      <text x="50" y="66" textAnchor="middle" fontSize={kmh >= 100 ? 40 : 50} fontWeight="800" fill={BLUE}>
        {kmh}
      </text>
    </svg>
  );
}

function StopSign() {
  return (
    <svg viewBox="0 0 100 92" role="img" aria-label="一時停止">
      <polygon points="4,6 96,6 50,88" fill={RED} stroke="#fff" strokeWidth="6" strokeLinejoin="round" />
      {/* 逆三角は下ほど狭い。字の下端 y=34 で幅は約 60、字 3 つ分（18×3=54）が収まる */}
      <text x="50" y="34" textAnchor="middle" fontSize="18" fontWeight="800" fill="#fff">
        止まれ
      </text>
    </svg>
  );
}

function NoEntrySign() {
  return (
    <svg viewBox="0 0 100 100" role="img" aria-label="進入禁止">
      <circle cx="50" cy="50" r="47" fill={RED} stroke="#fff" strokeWidth="4" />
      <rect x="16" y="41" width="68" height="18" fill="#fff" />
    </svg>
  );
}

function ClosedSign() {
  return (
    <svg viewBox="0 0 100 100" role="img" aria-label="通行止め">
      <circle cx="50" cy="50" r="45" fill="#fff" stroke={RED} strokeWidth="10" />
      <text x="50" y="45" textAnchor="middle" fontSize="20" fontWeight="800" fill="#000">
        通行
      </text>
      <text x="50" y="70" textAnchor="middle" fontSize="20" fontWeight="800" fill="#000">
        止め
      </text>
    </svg>
  );
}

function TwoStepSign({ maybe }: { maybe: boolean }) {
  return (
    <svg viewBox="0 0 120 100" role="img" aria-label={maybe ? '二段階右折かもしれません' : '原付は二段階右折'}>
      <rect x="4" y="4" width="112" height="92" rx="8" fill={BLUE} stroke={maybe ? '#ffd400' : '#fff'} strokeWidth="6" />
      <text x="60" y="44" textAnchor="middle" fontSize="26" fontWeight="800" fill="#fff">
        原付
      </text>
      <text x="60" y="78" textAnchor="middle" fontSize="26" fontWeight="800" fill="#fff">
        {maybe ? '二段階?' : '二段階'}
      </text>
    </svg>
  );
}

// 速度取締機（標識ではないので、橙の丸にカメラの形）
function CameraSign() {
  return (
    <svg viewBox="0 0 100 100" role="img" aria-label="速度取締機">
      <circle cx="50" cy="50" r="46" fill="#e8590c" stroke="#fff" strokeWidth="5" />
      <rect x="20" y="36" width="50" height="34" rx="6" fill="#fff" />
      <path d="M70 46 L84 38 L84 68 L70 60 Z" fill="#fff" />
      <circle cx="45" cy="53" r="10" fill="#e8590c" />
      <circle cx="45" cy="53" r="5" fill="#fff" />
    </svg>
  );
}

export const ALERT_TEXT: Record<AlertKind, string> = {
  wrongway: '逆走しています',
  closed: '通行止めの道',
  noentry: 'この先 進入禁止',
  closedAhead: 'この先 通行止め',
  stop: 'この先 一時停止',
  twostep: '右折は二段階',
  twostepMaybe: '二段階右折かも（標識を確認）',
  camera: 'この先 速度取締機',
};

export function AlertSign({ kind }: { kind: AlertKind }) {
  switch (kind) {
    case 'stop':
      return <StopSign />;
    case 'wrongway':
    case 'noentry':
      return <NoEntrySign />;
    case 'closed':
    case 'closedAhead':
      return <ClosedSign />;
    case 'twostep':
      return <TwoStepSign maybe={false} />;
    case 'twostepMaybe':
      return <TwoStepSign maybe={true} />;
    case 'camera':
      return <CameraSign />;
  }
}
