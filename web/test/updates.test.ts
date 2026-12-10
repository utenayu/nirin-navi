// 新しい版の知らせと切り替え（src/app/updates.ts）の試験。無線アプリ pwa/test/updates.test.mjs と同じ場面を確かめる。
// 実行方法: cd web && npm test

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { AppUpdate } from '../src/app/updates.ts';

function setup(timeout = 1000) {
  const old = {};
  const sw = Object.assign(new EventTarget(), { controller: old as unknown });
  let posts = 0;
  let reloads = 0;
  const worker = {
    postMessage() {
      posts++;
      sw.controller = worker;
      sw.dispatchEvent(new Event('controllerchange'));
    },
  };
  const registration = Object.assign(new EventTarget(), { waiting: worker as unknown, installing: null, update: async () => {} });
  const update = new AppUpdate({ serviceWorker: sw as unknown as ServiceWorkerContainer, timeout, reload: () => reloads++ });
  update.bind(registration as unknown as ServiceWorkerRegistration);
  return { update, sw, worker, registration, counts: () => ({ posts, reloads }) };
}

test('待っている新しい版は、押すまで切り替えない・開き直さない', async () => {
  const t = setup();
  assert.ok(t.update.available);
  assert.deepEqual(t.counts(), { posts: 0, reloads: 0 });
  t.update.dismiss();
  assert.ok(t.update.dismissed);
  assert.ok(t.update.available);
  await t.update.apply();
  await t.update.apply();
  assert.deepEqual(t.counts(), { posts: 1, reloads: 1 });
});

test('別の窓が切り替えても開き直さない。押せば開き直す', async () => {
  const t = setup();
  t.registration.waiting = null;
  t.sw.controller = t.worker;
  t.sw.dispatchEvent(new Event('controllerchange'));
  assert.equal(t.counts().reloads, 0);
  assert.equal(await t.update.apply(), true);
  assert.deepEqual(t.counts(), { posts: 0, reloads: 1 });
});

test('切り替えが時間切れでも画面は使え、もう一度押せる', async () => {
  const t = setup(15);
  const send = t.worker.postMessage;
  t.worker.postMessage = () => {};
  assert.equal(await t.update.apply(), false);
  assert.equal(t.counts().reloads, 0);
  assert.equal(t.update.applying, false);
  assert.match(t.update.error, /更新/);
  t.worker.postMessage = send;
  assert.equal(await t.update.apply(), true);
  assert.equal(t.counts().reloads, 1);
});

test('初めて入れたときは新しい版として知らせない', () => {
  const t = setup();
  t.sw.controller = null;
  t.update.available = false;
  t.update.refresh();
  assert.equal(t.update.available, false);
});

test('更新の確認: 見つかった・最新・失敗', async () => {
  const t = setup();
  t.registration.waiting = null;
  assert.equal(await t.update.check(), 'latest');
  t.registration.update = async () => {
    (t.registration as { waiting: unknown }).waiting = t.worker;
  };
  assert.equal(await t.update.check(), 'found');
  t.registration.update = async () => {
    throw new Error('ネットなし');
  };
  assert.equal(await t.update.check(), 'error');
});
