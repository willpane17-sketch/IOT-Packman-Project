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

  const SHOWN = 500;               // everyone; the list scrolls
  const FALLBACK_POLL = 15000;     // in case the live stream is blocked
  const FEED_SHOWN = 4;

  let el = {};
  let scope = { map: null, mode: null, mapName: '', modeName: '' };
  let rows = [];
  let best = null;                 // the all-time record, any map and mode
  let total = 0;
  let run = { score: 0, active: false };
  let stream = null;
  let live = false;
  let feed = [];
  let pollTimer = null;
  let flashName = null;
  let toastTimer = null;
  let lastRunAt = -2;
  let onlineSet = new Set();
  let liveRuns = new Map();       // name -> run in progress, from everyone
  let runInfo = {};               // this game's map, mode, level and lives
  let sentAt = 0;
  let sendTimer = null;
  let beatTimer = null;
  let streamName = null;          // who the open stream says is watching
  let streamBase = null;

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
    // best-anywhere for each player gives the all-time record and head count
    Accounts.table().then(function (all) {
      all = all || [];
      total = all.length;
      const top = all[0];
      best = top && top.score ? top : null;
      paintRecord();
    }).catch(function () { /* offline */ });
    return Accounts.table(scope.map, scope.mode).then(function (r) {
      // everyone who has an account is on the board; players with no run
      // here yet sit underneath the ranked ones until they post a score
      rows = (r || []).slice();
      rows.sort(function (a, b) {
        return (b.score - a.score) ||
          (onlineSet.has(b.name) - onlineSet.has(a.name)) || a.name.localeCompare(b.name);
      });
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
      // mid-run, your NOW row already stands for you
      if (showRun && mine && r.name === mine && !r.score) return;
      if (i === runAt) items.push({ run: true });
      items.push({ row: r, rank: i + 1 });
    });
    if (showRun && runAt === top.length) items.push({ run: true });

    const before = snapshot();
    if (!items.length) {
      el.list.innerHTML = '<li class="live-empty"><b>Nobody here yet</b>' +
        '<span>Sign in to join the board</span></li>';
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
        if (it.rank <= 3 && r.score) cls.push('top' + it.rank);
        if (mine && r.name === mine) cls.push('is-me');
        if (flashName && r.name === flashName) cls.push('flash');
        if (rank > SHOWN) cls.push('pushed');
        if (!r.score) cls.push('unranked');
        const dot = liveRuns.has(r.name) && r.name !== mine ? '<i class="tag-live">Live</i>'
          : onlineSet.has(r.name) ? '<i class="on" title="Online now"></i>' : '';
        return '<li class="' + cls.join(' ') + '" data-key="' + esc(r.name) + '">' +
          '<span class="rk">' + (r.score ? rank : '&ndash;') + '</span>' +
          '<span class="nm">' + dot + esc(r.name) + '</span>' +
          '<span class="sc">' + (r.score ? scoreHtml(r.score) : '<span class="z">no run yet</span>') +
          '</span></li>';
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
      const above = rows.filter(function (r) { return r.score > 0 && r.score >= run.score && r.name !== mine; });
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
    if (idx === -1 || !rows[idx].score) {
      el.you.innerHTML = '<span class="you-sub">You\'re on the board &middot; ' + esc(mine) + '</span>' +
        '<span class="you-big">Play a run to get ranked</span>';
    } else {
      el.you.innerHTML = '<span class="you-sub">Your best &middot; ' + esc(mine) + '</span>' +
        '<span class="you-big"><b>#' + (idx + 1) + '</b> &nbsp;' + nice(rows[idx].score) + '</span>';
    }
    el.you.className = 'live-you';
  }

  function paintRecord() {
    if (el.count) el.count.textContent = total ? total + (total === 1 ? ' player' : ' players') : '';
    if (!el.record) return;
    if (!best) { el.record.hidden = true; return; }
    el.record.hidden = false;
    const where = String(best.where || '').split('|');
    el.record.innerHTML = '<span class="rec-label">All-time best</span>' +
      '<span class="rec-main"><span class="rec-nm">' + esc(best.name) + '</span>' +
      '<span class="rec-sc">' + nice(best.score) + '</span></span>' +
      (where[0] ? '<span class="rec-where">' + esc(mapLabel(where[0])) + ' &middot; ' +
        esc(modeLabel(where[1])) + '</span>' : '');
  }

  function paintFeed() {
    if (!el.feed) return;
    const items = feed.slice(0, FEED_SHOWN);
    el.feedWrap.hidden = !live || !items.length;
    el.feed.innerHTML = items.map(function (f) {
      if (f.type === 'join') {
        return '<li><span class="f-nm">' + esc(f.name) + '</span><i class="tag join">New</i>' +
          '<span class="f-sc">joined</span><span class="f-where">New player on the board</span>' +
          '<span class="f-at">' + ago(f.at) + '</span></li>';
      }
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

  function runToast(r) {
    if (!el.toast) return;
    if (el.root && el.root.offsetParent !== null) return;
    el.toast.innerHTML = '<b>' + esc(r.name) + '</b> started a run' +
      '<span>' + esc(mapLabel(r.map)) + ' &middot; ' + esc(modeLabel(r.mode)) + '</span>';
    el.toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.toast.classList.remove('show'); }, 3000);
  }

  function joinToast(f) {
    if (!el.toast) return;
    if (el.root && el.root.offsetParent !== null) return;
    el.toast.innerHTML = '<b>' + esc(f.name) + '</b> ' +
      (f.type === 'join' ? 'joined the leaderboard' : 'is playing') + '<span>Live board</span>';
    el.toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.toast.classList.remove('show'); }, 3500);
  }


  /* ---- this game's run, shared live --------------------------------------- */

  function postRun(body) {
    if (!streamBase || !me()) return;
    body.name = me();
    fetch(streamBase.replace(/\/$/, '') + '/api/run', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      keepalive: true
    }).catch(function () { /* the next beat will try again */ });
  }

  function sendRun() {
    clearTimeout(sendTimer);
    sendTimer = null;
    sentAt = Date.now();
    postRun({ score: run.score, map: runInfo.map, mode: runInfo.mode,
      level: runInfo.level, levels: runInfo.levels, lives: runInfo.lives });
  }

  /** At most about one report a second, however fast the pellets go. */
  function queueRun() {
    if (sendTimer) return;
    const wait = Math.max(0, 900 - (Date.now() - sentAt));
    sendTimer = setTimeout(sendRun, wait);
  }

  /* ---- everyone's runs in progress ----------------------------------------- */

  function hearts(n) {
    n = Math.max(0, n || 0);
    return n > 4 ? '&#9829;&times;' + n : '&#9829;'.repeat(n);
  }

  function paintRuns() {
    if (!el.runs) return;
    const list = Array.from(liveRuns.values()).sort(function (a, b) { return b.score - a.score; });
    el.runsWrap.hidden = !list.length;
    if (el.runsCount) el.runsCount.textContent = list.length;
    const mine = me();
    const keep = {};
    list.forEach(function (r) {
      keep[r.name] = true;
      let card = el.runs.querySelector('[data-run="' + CSS.escape(r.name) + '"]');
      if (!card) {
        card = document.createElement('li');
        card.className = 'run-card' + (r.name === mine ? ' is-me' : '');
        card.dataset.run = r.name;
        card.innerHTML = '<span class="rc-top"><i class="rc-dot"></i><span class="rc-nm"></span>' +
          '<span class="rc-sc">0</span></span><span class="rc-meta"></span>';
        card.querySelector('.rc-nm').textContent = r.name === mine ? r.name + ' (you)' : r.name;
        card._shown = r.score;
        el.runs.appendChild(card);
      }
      card.querySelector('.rc-meta').innerHTML = esc(mapLabel(r.map)) + ' &middot; ' +
        esc(modeLabel(r.mode)) + ' &middot; Lv ' + (r.level || 1) +
        (r.levels ? '/' + r.levels : '') + '<span class="rc-lives">' + hearts(r.lives) + '</span>';
      tween(card, r.score);
    });
    el.runs.querySelectorAll('[data-run]').forEach(function (c) {
      if (!keep[c.dataset.run]) c.remove();
    });
    // highest score first - only move cards when the order really changed,
    // since moving one replays its fade-in
    const now = Array.from(el.runs.children).map(function (c) { return c.dataset.run; });
    const want = list.map(function (r) { return r.name; });
    if (now.join('\n') !== want.join('\n')) {
      want.forEach(function (n) {
        el.runs.appendChild(el.runs.querySelector('[data-run="' + CSS.escape(n) + '"]'));
      });
    }
  }

  /** Count the shown score up to the latest one, so it ticks like the HUD. */
  function tween(card, target) {
    const out = card.querySelector('.rc-sc');
    if (reduced() || target < card._shown) { card._shown = target; out.textContent = nice(target); return; }
    const from = card._shown;
    const t0 = performance.now();
    cancelAnimationFrame(card._raf);
    (function step(now) {
      const k = Math.min(1, (now - t0) / 800);
      card._shown = Math.round(from + (target - from) * k);
      out.textContent = nice(card._shown);
      if (k < 1) card._raf = requestAnimationFrame(step);
    })(t0);
  }

  /* ---- the live stream --------------------------------------------------- */

  function connect(base) {
    if (!global.EventSource) return;
    streamBase = base;
    const name = me();
    if (stream && name === streamName) return;
    if (stream) stream.close();
    streamName = name;
    stream = new EventSource(base.replace(/\/$/, '') + '/api/live' +
      (name ? '?name=' + encodeURIComponent(name) : ''));
    stream.addEventListener('open', function () { setStatus(true); });
    stream.addEventListener('error', function () { setStatus(false); });   // retries by itself
    stream.addEventListener('hello', function (e) {
      const d = JSON.parse(e.data);
      liveRuns = new Map((d.runs || []).map(function (r) { return [r.name, r]; }));
      paintRuns();
      feed = d.recent || [];
      setOnline(d.online, d.players);
      setStatus(true);
      refresh();
    });
    stream.addEventListener('online', function (e) {
      const d = JSON.parse(e.data);
      setOnline(d.online, d.players);
      paint();
    });
    // someone signed in or made an account: put them on the board now
    stream.addEventListener('player', function (e) {
      const f = JSON.parse(e.data);
      if (f.type === 'join') { feed.unshift(f); feed = feed.slice(0, 12); paintFeed(); }
      if (f.name !== me()) {
        flashName = f.name;
        joinToast(f);
      }
      refresh();
      if (global.Leaderboard && Leaderboard.isOpen()) Leaderboard.refresh();
    });
    stream.addEventListener('run', function (e) {
      const r = JSON.parse(e.data);
      const isNew = !liveRuns.has(r.name);
      if (r.ended) liveRuns.delete(r.name);
      else liveRuns.set(r.name, r);
      paintRuns();
      if (isNew && !r.ended && r.name !== me()) runToast(r);
      // rows in the table show a LIVE tag for anyone mid-run
      if (isNew || r.ended) paint();
    });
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

  function setOnline(n, players) {
    if (players) onlineSet = new Set(players);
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
        full: document.getElementById('live-full'),
        record: document.getElementById('live-record'),
        runs: document.getElementById('live-runs'),
        runsWrap: document.getElementById('live-runs-wrap'),
        runsCount: document.getElementById('live-runs-count'),
        count: document.getElementById('live-count')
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
    setRun: function (score, active, info) {
      const was = run.active;
      active = !!active;
      if (info) {
        const moved = info.level !== runInfo.level || info.lives !== runInfo.lives;
        runInfo = info;
        if (active && moved) queueRun();
      }
      // tell everyone else: started, scoring, finished
      if (active && !was) {
        sendRun();
        clearInterval(beatTimer);
        beatTimer = setInterval(sendRun, 5000);     // still here, even when idle
      } else if (active && score !== run.score) {
        queueRun();
      } else if (!active && was) {
        clearInterval(beatTimer);
        clearTimeout(sendTimer);
        sendTimer = null;
        postRun({ ended: true });
      }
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
    /** Sign-in changed (or might have): re-announce who is watching. */
    repaint: function () {
      if (streamBase && me() !== streamName) connect(streamBase);
      refresh();
      paint();
    }
  };

  global.LiveBoard = LiveBoard;
})(window);
