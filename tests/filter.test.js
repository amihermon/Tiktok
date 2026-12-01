// Run with: node tests/filter.test.js
// Loads app/src/main/assets/filter.js in a sandbox and checks it against
// mock TikTok feed responses (fetch and XMLHttpRequest paths).
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'app', 'src', 'main', 'assets', 'filter.js'), 'utf8');

function video(id, views, likes, comments, shares, saves, extra) {
  return Object.assign({
    id: String(id), desc: 'video ' + id, isAd: false,
    video: { duration: 15 },
    stats: { playCount: views, diggCount: likes, commentCount: comments, shareCount: shares, collectCount: saves },
    statsV2: { playCount: String(views), diggCount: String(likes), commentCount: String(comments), shareCount: String(shares), collectCount: String(saves) },
    textExtra: []
  }, extra || {});
}

// A realistic batch: mixed engagement, one ad, one sponsored, one shop post, one LIVE.
function batch(offset) {
  const o = offset || 0;
  return {
    statusCode: 0, hasMore: true,
    itemList: [
      video(o + 1, 200000, 30000, 900, 4000, 5000),   // great
      video(o + 2, 500000, 8000, 100, 50, 200),      // weak
      video(o + 3, 90000, 2000, 40, 10, 30),         // weak
      video(o + 4, 1000000, 150000, 3000, 20000, 25000), // great
      video(o + 5, 300000, 20000, 400, 1500, 1200),  // good
      video(o + 6, 50000, 900, 10, 5, 20),           // weak
      video(o + 7, 800, 400, 50, 100, 100),          // too few views to judge
      video(o + 8, 400000, 60000, 800, 9000, 7000, { isAd: true }),                       // ad
      video(o + 9, 400000, 60000, 800, 9000, 7000, { desc: 'Love this #ad #skincare' }),   // sponsored
      video(o + 10, 400000, 60000, 800, 9000, 7000, { textExtra: [{ hashtagName: 'tiktokshop' }] }), // shop
      video(o + 11, 400000, 60000, 800, 9000, 7000, { liveRoomInfo: { roomId: '1' } }),     // LIVE
      video(o + 12, 120000, 4000, 60, 40, 90)        // weak
    ]
  };
}

function load(cfg, extraGlobals) {
  const win = Object.assign({ setTimeout, clearTimeout, console, JSON, Math, Object, Array, String, RegExp, isFinite, parseFloat }, extraGlobals || {});
  win.window = win;
  win.globalThis = win;
  if (cfg) win.__CLEANSCROLL_CFG = cfg;
  vm.createContext(win);
  vm.runInContext(SRC, win);
  return win;
}

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log('ok   ' + name); }
  catch (e) { console.error('FAIL ' + name + '\n     ' + (e && e.stack || e)); process.exitCode = 1; }
}

(async () => {
  await test('detects ads, sponsored, shop and LIVE posts', () => {
    const w = load();
    const cs = w.__cleanScroll;
    const b = batch().itemList;
    assert.strictEqual(cs.isAd(b[7]), true);
    assert.strictEqual(cs.isAd(b[0]), false);
    assert.strictEqual(cs.isSponsored(b[8]), true);
    assert.strictEqual(cs.isSponsored(b[0]), false);
    assert.strictEqual(cs.isShop(b[9]), true);
    assert.strictEqual(cs.isShop(b[0]), false);
    assert.strictEqual(cs.isShop(video(1, 1, 1, 1, 1, 1, { desc: 'use my code SAVE20 at checkout' })), true);
    assert.strictEqual(cs.isShop(video(1, 1, 1, 1, 1, 1, { desc: 'my dad read the code of conduct' })), false);
    assert.strictEqual(cs.isSponsored(video(1, 1, 1, 1, 1, 1, { desc: 'my #adhd morning' })), false, '#adhd is not #ad');
    assert.strictEqual(cs.isLive(b[10]), true);
  });

  await test('For You feed keeps only high-retention videos, never ads', () => {
    const w = load({ strictness: 'balanced' });
    const obj = batch();
    const changed = w.__cleanScroll.processPayload(obj, true);
    assert.strictEqual(changed, true);
    const ids = obj.itemList.map(i => i.id);
    for (const bad of ['8', '9', '10', '11']) assert.ok(!ids.includes(bad), 'removed ' + bad);
    for (const weak of ['2', '3', '6', '12']) assert.ok(!ids.includes(weak), 'weak video ' + weak + ' removed');
    assert.ok(!ids.includes('7'), 'unproven video (800 views) removed');
    assert.ok(ids.includes('1') && ids.includes('4'), 'best videos kept: ' + ids);
  });

  await test('strictness changes how much is kept', () => {
    const counts = {};
    for (const s of ['off', 'relaxed', 'balanced', 'strict']) {
      const w = load({ strictness: s });
      let kept = 0;
      for (let i = 0; i < 10; i++) { const o = batch(i * 100); w.__cleanScroll.processPayload(o, true); kept += o.itemList.length; }
      counts[s] = kept;
    }
    assert.ok(counts.off > counts.relaxed && counts.relaxed > counts.balanced && counts.balanced >= counts.strict, JSON.stringify(counts));
    assert.strictEqual(counts.off, 80, 'off keeps everything except the 4 ad/sponsored per batch');
  });

  await test('a batch is never emptied completely', () => {
    const w = load({ strictness: 'strict' });
    // Prime history with excellent videos, then send a batch of only weak ones.
    const great = { itemList: Array.from({ length: 30 }, (_, i) => video(i, 100000, 30000, 500, 5000, 5000)) };
    w.__cleanScroll.processPayload(great, true);
    const weak = { itemList: Array.from({ length: 8 }, (_, i) => video(1000 + i, 100000, 1000 + i * 10, 5, 5, 5)) };
    w.__cleanScroll.processPayload(weak, true);
    assert.strictEqual(weak.itemList.length, 3);
    assert.strictEqual(weak.itemList.map(v => v.id).join(','), '1005,1006,1007', 'keeps the best three');
  });

  await test('profile / search lists lose ads but keep everything else', () => {
    const w = load({ strictness: 'strict' });
    const out = JSON.parse(w.__cleanScroll.rewrite('https://www.tiktok.com/api/post/item_list/?secUid=x', JSON.stringify(batch())));
    assert.strictEqual(out.itemList.length, 8);
  });

  await test('fetch hook rewrites For You responses', async () => {
    const realFetch = async () => new Response(JSON.stringify(batch()), { status: 200, headers: { 'content-type': 'application/json; charset=utf-8', 'content-length': '999' } });
    const w = load({ strictness: 'balanced' }, { fetch: realFetch, Response, Headers });
    const resp = await w.fetch('https://www.tiktok.com/api/recommend/item_list/?aid=1988&count=12');
    const data = await resp.json();
    assert.ok(data.itemList.length < 12 && data.itemList.length >= 2, 'filtered to ' + data.itemList.length);
    assert.ok(data.itemList.every(i => !i.isAd));
    assert.strictEqual(data.hasMore, true, 'paging info preserved');
    assert.strictEqual(resp.headers.get('content-length'), null, 'stale content-length dropped');
  });

  await test('fetch hook leaves unrelated requests alone', async () => {
    const body = JSON.stringify(batch());
    const realFetch = async () => new Response(body, { headers: { 'content-type': 'application/json' } });
    const w = load({}, { fetch: realFetch, Response, Headers });
    const resp = await w.fetch('https://www.tiktok.com/api/user/detail/?uniqueId=x');
    assert.strictEqual(await resp.text(), body);
  });

  await test('XMLHttpRequest hook rewrites text and json responses', () => {
    const body = JSON.stringify(batch());
    function FakeXHR() { this.readyState = 0; this.responseType = ''; }
    FakeXHR.prototype.open = function () { this.readyState = 1; };
    Object.defineProperty(FakeXHR.prototype, 'responseText', { configurable: true, get() { return this.readyState === 4 ? body : ''; } });
    Object.defineProperty(FakeXHR.prototype, 'response', { configurable: true, get() {
      if (this.readyState !== 4) return null;
      if (this.responseType === 'json') { if (!this._obj) this._obj = JSON.parse(body); return this._obj; }
      return body;
    } });
    const w = load({ strictness: 'balanced' }, { XMLHttpRequest: FakeXHR });
    const x = new w.XMLHttpRequest();
    x.open('GET', 'https://www.tiktok.com/api/recommend/item_list/?count=12');
    x.readyState = 4;
    const n1 = JSON.parse(x.responseText).itemList.length;
    assert.ok(n1 < 12, 'text filtered to ' + n1);
    assert.strictEqual(JSON.parse(x.response).itemList.length, n1, 'response matches responseText');

    const j = new w.XMLHttpRequest();
    j.responseType = 'json';
    j.open('GET', 'https://www.tiktok.com/api/recommend/item_list/?count=12');
    j.readyState = 4;
    assert.ok(j.response.itemList.length < 12);
    assert.ok(j.response.itemList.every(i => !i.isAd));
  });

  await test('handles wrapped entries and junk safely', () => {
    const w = load();
    const obj = { data: { itemList: batch().itemList.map(it => ({ type: 1, item: it })) } };
    w.__cleanScroll.processPayload(obj, false);
    assert.strictEqual(obj.data.itemList.length, 8);
    assert.strictEqual(w.__cleanScroll.rewrite('x/api/recommend/item_list/', 'not json'), null);
    assert.strictEqual(w.__cleanScroll.rewrite('x/api/recommend/item_list/', '{"statusCode":0}'), null);
  });

  console.log(`\n${passed} tests passed${process.exitCode ? ', some FAILED' : ''}`);
})();
