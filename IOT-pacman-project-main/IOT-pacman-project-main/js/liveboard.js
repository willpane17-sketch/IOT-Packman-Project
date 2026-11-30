/* ==========================================================================
   liveboard.js - the live leaderboard that sits beside the maze.

   Shows the top ten for whichever map and mode are selected. When the game
   was opened from server.js it listens on /api/live, so a score set on any
   other screen slides into place here within a moment. During a run your
   current score is slotted into the table as a "NOW" row, with how far you
   are from the next place up.

   Offline (no server) it still works - it just shows this browser's table
   and says LOCAL instead of LIVE.
   ========================================================================== */
(function (global) {
  'use strict';

  const SHOWN = 10;
  const FALLBACK_POLL = 15000;     // in case the live stream is blocked
  const FEED_SHOWN = 4;

  let el = {};
  let scope = { map: null, mode: null, mapName: '', modeName: '' };
  let rows = [];
  let run = { score: 0, active: false };
  let stream = null;
  let live = false;
  let feed = [];
  let pollTimer = null;
  let flashName = null;
  let toastTimer = null;
  let lastRunAt = -2;

  /** Which place the run in progress would take, or -1 if off the table. */
  function runSlot() {
    if (!run.active || run.score <= 0) return -1;
    const top = rows.slice(0, SHOWN);
    const i = top.findIndex(function (r) { return run.score > r.score; });
    return i === -1 ? (top.length < SHOWN ? top.length : -1) : i;
  }

  /* ---- helpers -------------------------------------------------------- */

  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  /** 000123 with the padding zeros dimmed, so the real digits stand out. */
  function scoreHtml(n) {
    const s = String(Math.max(0, Math.round(n || 0)));
    const pad = Math.max(0, 6 - s.length);
    return '<span class="z">' + '0'.repeat(pad) + '</span>' + s;
  }

  function nice(n) { return Math.round(n).toLocaleString('en-GB'); }

  function ago(t) {
    const s = Math.max(0, (Date.now() - t) / 1000);
    if (s < 45) return 'now';
    if (s < 3600) return Math.round(s / 60) + 'm';
    if (s < 86400) return Math.round(s / 3600) + 'h';
    return Math.round(s / 86400) + 'd';
  }

  function me() {
    const c = global.Accounts && Accounts.current();
    return c ? c.name : null;
  }

  function mapLabel(key) {
    const m = global.Maze && Maze.MAPS && Maze.MAPS.find(function (x) { return x.key === key; });
    return m ? m.name : key;
  }

  function modeLabel(key) {
    return key ? key.charAt(0).toUpperCase() + key.slice(1) : '';
  }

  /* ---- data ------------------------------------------------------------ */

  function refresh() {
    if (!global.Accounts || !scope.map) return Promise.resolve();
    return Accounts.table(scope.map, scope.mode).then(function (r) {
      rows = (r || []).filter(function (x) { return x.score > 0; });
      paint();
    }).catch(function () { /* offline - keep what we had */ });
  }

  /* ---- painting ---------------------------------------------------------- */

  /** Remember where every row is, so moves can be animated after a repaint. */
  function snapshot() {
    const pos = {};
    if (!el.list) return pos;
    el.list.querySelectorAll('li[data-key]').forEach(function (li) {
      pos[li.dataset.key] = li.getBoundingClientRect().top;
    });
    return pos;
  }

  function animateMoves(before) {
    if (reduced()) return;
    el.list.querySelectorAll('li[data-key]').forEach(function (li) {
      const was = before[li.dataset.key];
      if (was === undefined) { li.classList.add('enter'); return; }
      const dy = was - li.getBoundingClientRect().top;
      if (Math.abs(dy) < 1) return;
      li.animate([{ transform: 'translateY(' + dy + 'px)' }, { transform: 'none' }],
        { duration: 420, easing: 'cubic-bezier(0.2, 0.9, 0.3, 1)' });
    });
  }

  function reduced() {
    return global.matchMedia && global.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  function paint() {
    if (!el.list) return;
    const mine = me();
    const top = rows.slice(0, SHOWN);

    // where the run in progress would land
    const runAt = runSlot();
    const showRun = runAt !== -1;
    lastRunAt = runAt;

    const items = [];
    top.forEach(function (r, i) {
      if (i === runAt) items.push({ run: true });
      items.push({ row: r, rank: i + 1 });
    });
    if (showRun && runAt === top.length) items.push({ run: true });

    const before = snapshot();
    if (!items.length) {
      el.list.innerHTML = '<li class="live-empty"><b>No scores yet</b>' +
        '<span>Finish a run signed in to claim #1</span></li>';
    } else {
      let shift = 0;
      el.list.innerHTML = items.map(function (it) {
        if (it.run) {
          shift = 1;
          return '<li class="live-row is-run" data-key="__run">' +
            '<span class="rk">' + (runAt + 1) + '</span>' +
            '<span class="nm">' + (mine ? esc(mine) : 'You') + '<em>now</em></span>' +
            '<span class="sc">' + scoreHtml(run.score) + '</span></li>';
        }
        const r = it.row;
        const rank = it.rank + shift;
        const cls = ['live-row'];
        if (it.rank <= 3) cls.push('top' + it.rank);
        if (mine && r.name === mine) cls.push('is-me');
        if (flashName && r.name === flashName) cls.push('flash');
        if (rank > SHOWN) cls.push('pushed');
        return '<li class="' + cls.join(' ') + '" data-key="' + esc(r.name) + '">' +
          '<span class="rk">' + rank + '</span>' +
          '<span class="nm">' + esc(r.name) + '</span>' +
          '<span class="sc">' + scoreHtml(r.score) + '</span></li>';
      }).join('');
    }
    animateMoves(before);
    flashName = null;
    paintYou();
  }

  /** The strip under the table: your standing, or what to beat next. */
  function paintYou() {
    if (!el.you) return;
    const mine = me();

    if (run.active && run.score > 0) {
      const above = rows.filter(function (r) { return r.score >= run.score && r.name !== mine; });
      const next = above[above.length - 1];
      const myBest = mine ? (rows.find(function (r) { return r.name === mine; }) || {}).score || 0 : 0;
      let html;
      if (!next) {
        html = '<span class="you-big gold">Top of the board</span>' +
          '<span class="you-sub">Hold on to it!</span>';
      } else {
        const gap = next.score - run.score + 1;
        html = '<span class="you-big">' + nice(gap) + ' to pass</span>' +
          '<span class="you-sub">' + esc(next.name) + ' &middot; #' +
          (rows.indexOf(next) + 1) + '</span>';
      }
      if (mine && run.score > myBest && myBest > 0) html += '<span class="you-tag">New best pace</span>';
      if (!mine) html += '<span class="you-tag dim">Guest - sign in to save it</span>';
      el.you.innerHTML = html;
      el.you.className = 'live-you is-run';
      return;
    }

    if (!mine) {
      el.you.innerHTML = '<span class="you-sub">Playing as guest</span>' +
        '<button type="button" class="live-join" data-act="signin">Sign in to compete</button>';
      el.you.className = 'live-you';
      return;
    }
    const idx = rows.findIndex(function (r) { return r.name === mine; });
    if (idx === -1) {
      el.you.innerHTML = '<span class="you-sub">' + esc(mine) + '</span>' +
        '<span class="you-big">No run here yet</span>';
    } else {
      el.you.innerHTML = '<span class="you-sub">Your best &middot; ' + esc(mine) + '</span>' +
        '<span class="you-big"><b>#' + (idx + 1) + '</b> &nbsp;' + nice(rows[idx].score) + '</span>';
    }
    el.you.className = 'live-you';
  }

  function paintFeed() {
    if (!el.feed) return;
    const items = feed.slice(0, FEED_SHOWN);
    el.feedWrap.hidden = !live || !items.length;
    el.feed.innerHTML = items.map(function (f) {
      const tag = f.rank === 1 ? '<i class="tag gold">#1</i>'
        : f.pb ? '<i class="tag">PB</i>' : '';
      return '<li><span class="f-nm">' + esc(f.name) + '</span>' + tag +
        '<span class="f-sc">' + nice(f.score) + '</span>' +
        '<span class="f-where">' + esc(mapLabel(f.map)) + ' &middot; ' + esc(modeLabel(f.mode)) +
        '</span><span class="f-at">' + ago(f.at) + '</span></li>';
    }).join('');
  }

  function setStatus(isLive) {
    live = isLive;
    if (!el.pill) return;
    el.pill.classList.toggle('on', isLive);
    el.pillText.textContent = isLive ? 'Live' : (global.Accounts && Accounts.isRemote() ? 'Connecting' : 'Local');
    el.pill.title = isLive ? 'Scores update the moment anyone finishes a run'
      : 'Scores saved in this browser only';
    if (el.online) el.online.hidden = !isLive;
    paintFeed();
  }

  /** A small pop-up for other people's scores, for screens too narrow for the panel. */
  function toast(f) {
    if (!el.toast || f.name === me()) return;
    if (el.root && el.root.offsetParent !== null) return;   // the panel already shows it
    el.toast.innerHTML = '<b>' + esc(f.name) + '</b> scored ' + nice(f.score) +
      '<span>' + esc(mapLabel(f.map)) + ' &middot; ' + esc(modeLabel(f.mode)) + '</span>';
    el.toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.toast.classList.remove('show'); }, 4200);
  }

  /* ---- the live stream --------------------------------------------------- */

  function connect(base) {
    if (stream || !global.EventSource) return;
    stream = new EventSource(base.replace(/\/$/, '') + '/api/live');
    stream.addEventListener('open', function () { setStatus(true); });
    stream.addEventListener('error', function () { setStatus(false); });   // retries by itself
    stream.addEventListener('hello', function (e) {
      const d = JSON.parse(e.data);
      feed = d.recent || [];
      setOnline(d.online);
      setStatus(true);
      refresh();
    });
    stream.addEventListener('online', function (e) { setOnline(JSON.parse(e.data).online); });
    stream.addEventListener('score', function (e) {
      const f = JSON.parse(e.data);
      feed.unshift(f);
      feed = feed.slice(0, 12);
      paintFeed();
      toast(f);
      if (f.map === scope.map && f.mode === scope.mode && f.pb) {
        flashName = f.name;
        refresh();
      }
      if (global.Leaderboard && Leaderboard.isOpen()) Leaderboard.refresh();
    });
  }

  function setOnline(n) {
    if (!el.online) return;
    n = Number(n) || 0;
    el.online.textContent = n + (n === 1 ? ' playing' : ' playing');
  }

  /* ---- public ------------------------------------------------------------ */

  const LiveBoard = {
    init: function () {
      el = {
        root: document.getElementById('live'),
        list: document.getElementById('live-list'),
        you: document.getElementById('live-you'),
        pill: document.getElementById('live-pill'),
        pillText: document.getElementById('live-state'),
        map: document.getElementById('live-map'),
        mode: document.getElementById('live-mode'),
        feed: document.getElementById('live-feed'),
        feedWrap: document.getElementById('live-feed-wrap'),
        online: document.getElementById('live-online'),
        toast: document.getElementById('live-toast'),
        full: document.getElementById('live-full')
      };
      if (el.you) {
        el.you.addEventListener('click', function (e) {
          if (e.target.closest('[data-act="signin"]') && global.Leaderboard) Leaderboard.open();
        });
      }
      if (el.full && global.Leaderboard) {
        el.full.addEventListener('click', function () { Leaderboard.open(); });
      }
      setStatus(false);
      // keep the "2m ago" labels honest
      setInterval(paintFeed, 30000);
    },

    /** Called once Leaderboard knows whether there is a server. */
    connect: function (base) {
      if (base) connect(base);
      else setStatus(false);
      if (!pollTimer && base) pollTimer = setInterval(function () { if (!live) refresh(); }, FALLBACK_POLL);
      refresh();
    },

    setScope: function (map, mode, mapName, modeName) {
      const changed = map !== scope.map || mode !== scope.mode;
      scope = { map: map, mode: mode, mapName: mapName, modeName: modeName };
      if (el.map) el.map.textContent = mapName || mapLabel(map);
      if (el.mode) el.mode.textContent = modeName || modeLabel(mode);
      if (changed) { rows = []; paint(); }
      return refresh();
    },

    /** The score of the run in progress; `active` is false between runs. */
    setRun: function (score, active) {
      const was = run.active;
      active = !!active;
      if (score === run.score && active === run.active) return;
      run = { score: score, active: active };
      // mid-run the score changes on every pellet; if the NOW row has not
      // changed place, just update its number instead of rebuilding the table
      const at = runSlot();
      const rowEl = el.list && el.list.querySelector('li[data-key="__run"]');
      if (was && active && rowEl && at === lastRunAt) {
        rowEl.querySelector('.sc').innerHTML = scoreHtml(score);
        paintYou();
        return;
      }
      lastRunAt = at;
      paint();
      if (was && !active) setTimeout(refresh, 600);  // the finished run is being saved
    },

    refresh: refresh,
    repaint: paint
  };

  global.LiveBoard = LiveBoard;
})(window);
