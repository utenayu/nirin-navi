import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import { chooseData } from './dataver.ts';
import { registerServiceWorker } from './updates.ts';
import './app.css';

registerServiceWorker();

// 使うデータの版を決めてから画面を出す（保存した版があればすぐ。無ければ公開先の今の版を最大 4 秒待つ）
void chooseData(new URL('.', location.href).href).then((data) => {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App data={data} />
    </StrictMode>,
  );
});
