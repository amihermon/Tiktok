// ==UserScript==
// @name         CleanScroll for TikTok web
// @namespace    cleanscroll
// @version      1.0
// @description  Removes ads, sponsored and shop posts from TikTok's website and keeps only high-retention videos in For You.
// @match        https://www.tiktok.com/*
// @match        https://m.tiktok.com/*
// @run-at       document-start
// @inject-into  page
// @grant        none
// ==/UserScript==
// Edit this line to change settings: strictness is off | relaxed | balanced | strict
window.__CLEANSCROLL_CFG = { strictness: 'balanced', minViews: 10000, hideShop: true, hideLive: true };

/*
 * CleanScroll feed filter.
 *
 * Runs inside TikTok's web page before TikTok's own scripts. It rewrites the
 * JSON that the page downloads for its feeds, so ads, sponsored posts, shop
 * posts and low-retention videos are removed before they are ever shown.
 *
 * TikTok does not publish watch time or completion rate, so "retention" is
 * estimated from the public counters every video carries:
 *
 *   score = (likes + 2*comments + 3*shares + 3*saves) / views
 *
 * Shares and saves are weighted highest because people only share or save
 * something they watched to the end. The For You feed then keeps only the
 * top slice of videos by score (how big a slice depends on the strictness
 * setting), measured against everything seen so far in this session.
 */
(function () {
  'use strict';
  var root = typeof window !== 'undefined' ? window : globalThis;
  if (root.__cleanScrollInstalled) return;
  root.__cleanScrollInstalled = true;

  // ---------------------------------------------------------------- config
  var DEFAULTS = {
    strictness: 'balanced', // off | relaxed | balanced | strict
    minViews: 10000,        // below this a video has not proven itself yet
    hideShop: true,         // TikTok Shop, affiliate and promo-code posts
    hideLive: true          // LIVE streams mixed into the feed
  };
  var CFG = {};
  var userCfg = (root.__CLEANSCROLL_CFG && typeof root.__CLEANSCROLL_CFG === 'object') ? root.__CLEANSCROLL_CFG : {};
  Object.keys(DEFAULTS).forEach(function (k) { CFG[k] = (k in userCfg) ? userCfg[k] : DEFAULTS[k]; });

  // Share of For You videos kept, by strictness.
  var KEEP_FRACTION = { off: 1, relaxed: 0.5, balanced: 0.3, strict: 0.15 };
  // Never return fewer than this many videos from a batch, so the feed
  // keeps loading instead of stalling on an empty page.
  var MIN_KEEP_PER_BATCH = 2;
  var HISTORY_LIMIT = 400;

  var stats = { ads: 0, sponsored: 0, lowRetention: 0, kept: 0 };
  var history = []; // recent scores, used as the yardstick for "top slice"

  // ------------------------------------------------------------- helpers
  function num(v) {
    if (typeof v === 'number') return isFinite(v) ? v : 0;
    if (typeof v === 'string') { var n = parseFloat(v); return isFinite(n) ? n : 0; }
    return 0;
  }

  function unwrap(entry) {
    // Some lists hold { type, item: {...} } instead of the item itself.
    if (entry && typeof entry === 'object') {
      if (entry.item && typeof entry.item === 'object' && !entry.stats) return entry.item;
      if (entry.itemStruct && typeof entry.itemStruct === 'object') return entry.itemStruct;
    }
    return entry;
  }

  function counters(it) {
    var s = it.stats || {}, s2 = it.statsV2 || {};
    function pick(k) { return Math.max(num(s[k]), num(s2[k])); }
    return {
      views: pick('playCount'),
      likes: pick('diggCount'),
      comments: pick('commentCount'),
      shares: pick('shareCount'),
      saves: pick('collectCount')
    };
  }

  function retentionScore(it) {
    var c = counters(it);
    if (c.views <= 0) return null;
    return (c.likes + 2 * c.comments + 3 * c.shares + 3 * c.saves) / c.views;
  }

  // ------------------------------------------------------- ad detection
  function isAd(it) {
    if (!it || typeof it !== 'object') return false;
    if (it.isAd === true || it.is_ads === true || it.isAds === true) return true;
    if (num(it.adLabelVersion) > 0) return true;
    if (it.adInfo || it.ad_info || it.rawAdData || it.raw_ad_data || it.adExtra) return true;
    return false;
  }

  var SPONSOR_TAGS = /^(ad|ads|advert|advertisement|sponsored|sponsor|spon|paidpartnership|paidpartner|paidad|gifted|brandpartner|brandambassador|ambassador)$/i;
  var SHOP_TAGS = /^(tiktokshop\w*|ttshop|tiktokmademebuyit|tiktokshopfinds|shopfinds|affiliate\w*|amazonfinds|founditonamazon|amazonmusthaves|amazonfavorites|linkinbio|promocode|discountcode|couponcode|tiktokshopblackfriday|tiktokshopcybermonday|tiktokshopholidayhaul|blackfridaydeals|cybermondaydeals)$/i;
  var SPONSOR_TEXT = /\b(sponsored by|paid partnership|in partnership with|thanks to .{1,40} for sponsoring)\b/i;
  var SHOP_TEXT = /\b(use (my )?code|promo code|discount code|coupon code|tiktok ?shop|orange cart|yellow (basket|cart)|link in (my )?bio to (buy|shop|get|order)|shop (now|here|the link)|click the (orange|yellow) (cart|basket))\b/i;

  function hashtags(it) {
    var out = [];
    if (Array.isArray(it.textExtra)) {
      it.textExtra.forEach(function (t) { if (t && t.hashtagName) out.push(String(t.hashtagName)); });
    }
    if (Array.isArray(it.challenges)) {
      it.challenges.forEach(function (c) { if (c && c.title) out.push(String(c.title)); });
    }
    var desc = typeof it.desc === 'string' ? it.desc : '';
    var m = desc.match(/#[^\s#]+/g);
    if (m) m.forEach(function (t) { out.push(t.slice(1)); });
    return out;
  }

  function isSponsored(it) {
    if (num(it.brandOrganicType) > 0) return true;            // branded content disclosure
    if (it.isPaidPartnership === true || it.paidPartnership === true) return true;
    var tags = hashtags(it);
    for (var i = 0; i < tags.length; i++) if (SPONSOR_TAGS.test(tags[i])) return true;
    var desc = typeof it.desc === 'string' ? it.desc : '';
    return SPONSOR_TEXT.test(desc);
  }

  function isShop(it) {
    if (it.isECVideo === true || num(it.isECVideo) > 0) return true;
    if (it.productInfo || it.products || it.shopInfo || it.ecomInfo) return true;
    if (Array.isArray(it.anchors)) {
      for (var a = 0; a < it.anchors.length; a++) {
        try { if (/product|shop|ecom|commerce|affiliate/i.test(JSON.stringify(it.anchors[a]))) return true; } catch (e) {}
      }
    }
    if (Array.isArray(it.textExtra)) {
      for (var t = 0; t < it.textExtra.length; t++) if (it.textExtra[t] && it.textExtra[t].isCommerce === true) return true;
    }
    var tags = hashtags(it);
    for (var i = 0; i < tags.length; i++) if (SHOP_TAGS.test(tags[i])) return true;
    var desc = typeof it.desc === 'string' ? it.desc : '';
    return SHOP_TEXT.test(desc);
  }

  function isLive(it) {
    return !!(it.liveRoomInfo || it.liveRoom || it.live_room || it.type === 'live');
  }

  function looksLikeVideo(it) {
    return it && typeof it === 'object' && (it.id || it.aweme_id) &&
      (it.stats || it.statsV2 || it.video || it.imagePost || isAd(it) || isLive(it));
  }

  // ----------------------------------------------------- list filtering
  function quantile(sorted, q) {
    if (!sorted.length) return 0;
    var pos = (sorted.length - 1) * q, lo = Math.floor(pos), hi = Math.ceil(pos);
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
  }

  /**
   * Filters one array of feed entries.
   * applyRetention: true for For You style feeds, false for profiles,
   * search and the like (those only lose ads and sponsored posts).
   */
  function filterList(list, applyRetention) {
    var clean = [];
    list.forEach(function (entry) {
      var it = unwrap(entry);
      if (!looksLikeVideo(it)) { clean.push({ entry: entry, it: null, score: null }); return; }
      if (isAd(it)) { stats.ads++; return; }
      if (isSponsored(it) || (CFG.hideShop && isShop(it))) { stats.sponsored++; return; }
      if (CFG.hideLive && isLive(it)) { stats.sponsored++; return; }
      clean.push({ entry: entry, it: it, score: retentionScore(it) });
    });

    var fraction = KEEP_FRACTION[CFG.strictness];
    if (fraction === undefined) fraction = KEEP_FRACTION.balanced;
    if (!applyRetention || fraction >= 1) {
      stats.kept += clean.length;
      return clean.map(function (c) { return c.entry; });
    }

    // Grow the yardstick with this batch, then find the cut-off score.
    clean.forEach(function (c) {
      if (c.score !== null && counters(c.it).views >= CFG.minViews) history.push(c.score);
    });
    if (history.length > HISTORY_LIMIT) history.splice(0, history.length - HISTORY_LIMIT);
    var sorted = history.slice().sort(function (a, b) { return a - b; });
    var cutoff = quantile(sorted, 1 - fraction);

    clean.forEach(function (c) {
      if (!c.it) { c.keep = true; return; }
      c.keep = c.score !== null && counters(c.it).views >= CFG.minViews && c.score >= cutoff;
    });

    // Keep the feed alive: top up with the best remaining videos if needed.
    var keptVideos = clean.filter(function (c) { return c.it && c.keep; }).length;
    if (keptVideos < MIN_KEEP_PER_BATCH) {
      clean.filter(function (c) { return c.it && !c.keep; })
        .sort(function (a, b) { return (b.score || 0) - (a.score || 0); })
        .slice(0, MIN_KEEP_PER_BATCH - keptVideos)
        .forEach(function (c) { c.keep = true; });
    }

    var out = [];
    clean.forEach(function (c) {
      if (c.keep) { out.push(c.entry); if (c.it) stats.kept++; }
      else stats.lowRetention++;
    });
    return out;
  }

  var LIST_KEYS = { itemList: 1, item_list: 1, aweme_list: 1, items: 1 };

  // Walks a payload and filters every feed list in it. Returns true if anything changed.
  function processPayload(obj, applyRetention, depth) {
    depth = depth || 0;
    if (!obj || typeof obj !== 'object' || depth > 6) return false;
    var changed = false;
    Object.keys(obj).forEach(function (k) {
      var v = obj[k];
      if (Array.isArray(v) && LIST_KEYS[k] && v.some(function (e) { return looksLikeVideo(unwrap(e)); })) {
        var filtered = filterList(v, applyRetention);
        if (filtered.length !== v.length) { obj[k] = filtered; changed = true; }
      } else if (v && typeof v === 'object') {
        if (processPayload(v, applyRetention, depth + 1)) changed = true;
      }
    });
    if (changed) report();
    return changed;
  }

  // ------------------------------------------------------ which requests
  var FEED_URL = /\/api\/[^?]*(item_list|recommend|preload|feed|search|related|explore)/i;
  var FYP_URL = /\/api\/(recommend|preload|explore|related)\//i;

  function shouldInspect(url) { return FEED_URL.test(String(url || '')); }
  function isForYou(url) { return FYP_URL.test(String(url || '')); }

  // Returns rewritten JSON text, or null to leave the response untouched.
  function rewrite(url, text) {
    if (typeof text !== 'string' || text.charAt(0) !== '{') return null;
    var obj;
    try { obj = JSON.parse(text); } catch (e) { return null; }
    if (!processPayload(obj, isForYou(url))) return null;
    return JSON.stringify(obj);
  }

  // ------------------------------------------------------- fetch() hook
  var origFetch = root.fetch;
  if (typeof origFetch === 'function' && typeof Response === 'function') {
    root.fetch = function (input, init) {
      var url = typeof input === 'string' ? input : (input && input.url) || String(input || '');
      var pending = origFetch.apply(this, arguments);
      if (!shouldInspect(url)) return pending;
      return pending.then(function (resp) {
        try {
          var type = (resp.headers && resp.headers.get('content-type')) || '';
          if (!resp.ok || (type && type.indexOf('json') === -1 && type.indexOf('text') === -1)) return resp;
          return resp.clone().text().then(function (text) {
            var out = rewrite(url, text);
            if (out === null) return resp;
            var headers = new Headers(resp.headers);
            headers.delete('content-length');
            headers.delete('content-encoding');
            var fresh = new Response(out, { status: resp.status, statusText: resp.statusText, headers: headers });
            try { Object.defineProperty(fresh, 'url', { value: resp.url }); } catch (e) {}
            return fresh;
          }, function () { return resp; });
        } catch (e) { return resp; }
      });
    };
  }

  // -------------------------------------------------- XMLHttpRequest hook
  var XHR = root.XMLHttpRequest;
  if (typeof XHR === 'function') {
    var proto = XHR.prototype;
    var textDesc = Object.getOwnPropertyDescriptor(proto, 'responseText');
    var respDesc = Object.getOwnPropertyDescriptor(proto, 'response');
    var origOpen = proto.open;
    if (textDesc && textDesc.get && respDesc && respDesc.get && origOpen) {
      proto.open = function (method, url) {
        this.__csUrl = String(url || '');
        this.__csText = undefined;
        this.__csJsonDone = false;
        return origOpen.apply(this, arguments);
      };
      var wanted = function (xhr) { return xhr.readyState === 4 && xhr.__csUrl && shouldInspect(xhr.__csUrl); };
      var filteredText = function (xhr) {
        if (xhr.__csText === undefined) {
          var raw = textDesc.get.call(xhr);
          var out = null;
          try { out = rewrite(xhr.__csUrl, raw); } catch (e) {}
          xhr.__csText = out === null ? raw : out;
        }
        return xhr.__csText;
      };
      Object.defineProperty(proto, 'responseText', {
        configurable: true, enumerable: true,
        get: function () { return wanted(this) ? filteredText(this) : textDesc.get.call(this); }
      });
      Object.defineProperty(proto, 'response', {
        configurable: true, enumerable: true,
        get: function () {
          if (!wanted(this)) return respDesc.get.call(this);
          var rt = this.responseType;
          if (rt === '' || rt === 'text') return filteredText(this);
          if (rt === 'json') {
            var obj = respDesc.get.call(this);
            if (!this.__csJsonDone) {
              this.__csJsonDone = true;
              try { processPayload(obj, isForYou(this.__csUrl)); } catch (e) {}
            }
            return obj;
          }
          return respDesc.get.call(this);
        }
      });
    }
  }

  // ------------------------------------------------------------ reporting
  var reportTimer = null;
  function report() {
    if (reportTimer) return;
    reportTimer = setTimeout(function () {
      reportTimer = null;
      try {
        if (root.CleanScrollBridge && root.CleanScrollBridge.report) {
          root.CleanScrollBridge.report(stats.ads, stats.sponsored, stats.lowRetention, stats.kept);
        }
      } catch (e) {}
    }, 500);
  }

  // ------------------------------------------- page-level safety net
  // Anything that slips past the data filter (for example ads baked into
  // the first page load) is hidden here by its on-screen label.
  if (typeof document !== 'undefined' && typeof MutationObserver === 'function') {
    var LABEL = /^(sponsored|ad|ads|promoted|paid partnership|branded content|patrocinado|anuncio|publicidad|sponsorisé|gesponsert|werbung|annonce|pubblicità)$/i;
    var APP_NAG = /^(open( the)? tiktok( app)?|open app|get( the)? app|download( the)? app|watch (more|in) (the )?app|continue in app|open in app)$/i;
    var ITEM_SELECTOR = 'article, [data-e2e="recommend-list-item-container"], [data-e2e*="feed-item"], [class*="DivItemContainer"], [class*="ItemContainer"]';

    var hideItem = function (el) {
      var box = el.closest(ITEM_SELECTOR);
      if (!box || box.__csHidden) return;
      // Never hide something bigger than one video (for example the whole feed).
      if (box.getBoundingClientRect().height > root.innerHeight * 1.6) return;
      box.__csHidden = true;
      Array.prototype.forEach.call(box.querySelectorAll('video'), function (v) { try { v.muted = true; v.pause(); } catch (e) {} });
      box.style.setProperty('display', 'none', 'important');
      stats.ads++;
      report();
    };

    var removeNag = function (el) {
      var node = el;
      for (var i = 0; node && i < 8; i++, node = node.parentElement) {
        var cs = root.getComputedStyle ? root.getComputedStyle(node) : null;
        if (cs && (cs.position === 'fixed' || cs.position === 'sticky')) {
          var h = node.getBoundingClientRect().height;
          if (h < root.innerHeight * 0.45) node.style.setProperty('display', 'none', 'important');
          return;
        }
      }
    };

    var scan = function () {
      var nodes = document.querySelectorAll('span, p, div, a, button');
      for (var i = 0; i < nodes.length; i++) {
        var n = nodes[i];
        if (n.childElementCount > 0) continue;
        var t = (n.textContent || '').trim();
        if (!t || t.length > 32) continue;
        if (LABEL.test(t)) hideItem(n);
        else if (APP_NAG.test(t)) removeNag(n);
      }
    };

    var scheduled = false;
    var schedule = function () {
      if (scheduled) return;
      scheduled = true;
      setTimeout(function () { scheduled = false; try { scan(); } catch (e) {} }, 400);
    };

    var startObserver = function () {
      try {
        new MutationObserver(schedule).observe(document.documentElement, { childList: true, subtree: true });
        schedule();
      } catch (e) {}
    };
    if (document.documentElement) startObserver();
    else document.addEventListener('DOMContentLoaded', startObserver);

    // First page load: TikTok embeds its starting data in a JSON <script>.
    // Clean it the moment it appears, before the app code reads it.
    try {
      var cleanDataScript = function (node) {
        if (!node || node.tagName !== 'SCRIPT' || !node.id || node.__csDone) return;
        if (!/UNIVERSAL_DATA|SIGI_STATE|__NEXT_DATA__/.test(node.id)) return;
        var obj;
        try { obj = JSON.parse(node.textContent); } catch (e) { return; } // still streaming in
        node.__csDone = true;
        var path = (root.location && root.location.pathname) || '/';
        var fyp = path === '/' || /^\/(foryou|explore|[a-z]{2}(-[A-Z]{2})?\/?$)/.test(path);
        try { if (processPayload(obj, fyp)) node.textContent = JSON.stringify(obj); } catch (e) {}
      };
      var dataObserver = new MutationObserver(function (records) {
        records.forEach(function (r) {
          cleanDataScript(r.target);
          Array.prototype.forEach.call(r.addedNodes, cleanDataScript);
        });
      });
      dataObserver.observe(document, { childList: true, subtree: true });
      setTimeout(function () { dataObserver.disconnect(); }, 15000);
    } catch (e) {}
  }

  // Exposed for the settings screen and for tests.
  root.__cleanScroll = {
    config: CFG, stats: stats,
    isAd: isAd, isSponsored: isSponsored, isShop: isShop, isLive: isLive,
    retentionScore: retentionScore, filterList: filterList,
    processPayload: processPayload, rewrite: rewrite,
    resetHistory: function () { history.length = 0; }
  };
})();
