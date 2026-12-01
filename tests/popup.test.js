// Run with: npm install jsdom && node tests/popup.test.js
// Checks the on-page clean-up: "get the app" popups, sponsored labels,
// and that the feed and the real sign-in window are left alone.
'use strict';
const fs = require('fs');
const path = require('path');
const assert = require('assert');
let JSDOM;
try { ({ JSDOM } = require('jsdom')); } catch (e) { console.log('skipped (jsdom not installed)'); process.exit(0); }

const SRC = fs.readFileSync(path.join(__dirname, '..', 'app', 'src', 'main', 'assets', 'filter.js'), 'utf8');

const html = `<!doctype html><html><body style="overflow: hidden">
  <div id="feed">
    <article id="v1"><video></video><span>funny cat</span></article>
    <article id="v2"><video></video><span>Sponsored</span></article>
  </div>
  <div id="nag" role="dialog"><p>Watch more videos in the TikTok app</p>
    <button id="open">Open TikTok</button><button id="notnow">Not now</button></div>
  <div id="mask" style="position: fixed; top: 0; left: 0; width: 100%; height: 100%"></div>
  <div id="banner" style="position: fixed; bottom: 0"><span>Open app</span></div>
  <div id="login" role="dialog"><p>Log in to TikTok</p><input type="text"><p>Get the TikTok app</p></div>
</body></html>`;

const dom = new JSDOM(html, { runScripts: 'outside-only', pretendToBeVisual: true });
const { window } = dom;
// jsdom has no layout; give the full-screen mask a real size.
window.HTMLElement.prototype.getBoundingClientRect = function () {
  return this.id === 'mask' ? { width: window.innerWidth, height: window.innerHeight } : { width: 300, height: 60 };
};
window.HTMLMediaElement.prototype.pause = function () {};
let notNowClicked = false;
window.document.getElementById('notnow').addEventListener('click', () => { notNowClicked = true; });
window.eval(SRC);

setTimeout(() => {
  const $ = id => window.document.getElementById(id);
  const hidden = id => $(id).style.display === 'none';
  try {
    assert.ok(notNowClicked, 'pressed "Not now"');
    assert.ok(hidden('nag'), 'app popup hidden');
    assert.ok(hidden('mask'), 'dark backdrop hidden');
    assert.ok(hidden('banner'), '"Open app" banner hidden');
    assert.strictEqual(window.document.body.style.overflow, '', 'scrolling unlocked');
    assert.ok(hidden('v2'), 'sponsored video hidden');
    assert.ok(!hidden('v1'), 'normal video kept');
    assert.ok(!hidden('feed'), 'feed kept');
    assert.ok(!hidden('login'), 'sign-in window kept');
    console.log('ok   popup clean-up (9 checks)');
  } catch (e) {
    console.error('FAIL ' + e.message);
    process.exitCode = 1;
  }
  window.close();
}, 800);
