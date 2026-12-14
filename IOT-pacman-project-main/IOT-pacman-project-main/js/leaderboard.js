/* ==========================================================================
   leaderboard.js - the sign-in gate and the score table it shows.

   Drives the HTML overlay rather than the canvas, so names and passcodes are
   typed into real inputs with a real keyboard, and styles it to match the
   arcade shell. Talks to Accounts for everything to do with who is playing.

   With a server configured (see LEADERBOARD.md) the table is shared and live.
   Without one it is this machine's own table, which is all an offline copy
   of the game can honestly offer.
   ========================================================================== */
(function (global) {
  'use strict';

  const POLL = 8000;               // how often a shared board refreshes
  const SHOWN = 500;              // everyone who has an account

  let el = {};
  let busy = false;
  let pollTimer = null;
  let scope = { map: null, mode: null };
  let onReady = null;

  /* ---- optional server ------------------------------------------------ */

  const LOCAL_LABEL = 'This machine only · see LEADERBOARD.md to share one';
  let backendLabel = LOCAL_LABEL;
  let backendBase = null;          // where the live stream is, when shared

  // Hosted accounts always belong to the origin serving the game.
  function resolveBackend() {
    if (location.protocol === 'http:' || location.protocol === 'https:') {
      backendBase = location.origin;
      backendLabel = 'Shared board';
      Accounts.useRemote(makeRemote(backendBase));
    }
    return Promise.resolve();
  }

  function makeRemote(base) {
    function call(path, body) {
      return fetch(base.replace(/\/$/, '') + path, {
        method: body ? 'POST' : 'GET',
        headers: body ? { 'Content-Type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined
      }).then(function (r) { return r.json(); })
        .catch(function () { return { ok: false, error: 'CANNOT REACH THE SERVER' }; });
    }
    return {
      signUp: function (name, pass) { return call('/api/register', { name: name, pass: pass }); },
      signIn: function (name, pass) { return call('/api/login', { name: name, pass: pass }); },
      submit: function (name, score, map, mode, won) {
        return call('/api/score', { name: name, score: score, map: map, mode: mode, won: !!won });
      },
      table: function (map, mode) {
        const q = map && mode ? '?map=' + encodeURIComponent(map) + '&mode=' + encodeURIComponent(mode) : '';
        return call('/api/leaderboard' + q).then(function (r) {
          return (r && r.rows) || [];
        });
      }
    };
  }

  /* ---- rendering ------------------------------------------------------ */

  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function paint(rows) {
    if (!el.list) return;
    const me = Accounts.current();
    const live = rows.slice(0, SHOWN);
    if (!live.length) {
      el.list.innerHTML = '<li class="empty">Nobody yet &mdash; sign in to join</li>';
      return;
    }
    el.list.innerHTML = live.map(function (r, i) {
      const mine = me && r.name === me.name ? ' class="me"' : '';
      return '<li' + mine + '><span class="pos">' + (r.score ? i + 1 : '-') +
        '</span><span class="nm">' + esc(r.name) +
        '</span><span class="sc">' + (r.score ? String(r.score).padStart(6, '0') : '------') +
        '</span></li>';
    }).join('');
  }

  function refresh() {
    if (!Accounts) return Promise.resolve();
    return Accounts.table(scope.map, scope.mode).then(paint).catch(function () { /* offline */ });
  }

  function setScope(map, mode, label) {
    scope = { map: map, mode: mode };
    if (el.scopeLabel) el.scopeLabel.textContent = label ? '· ' + label : '';
    return refresh();
  }

  /* ---- the gate ------------------------------------------------------- */

  function fail(msg) {
    if (el.error) el.error.textContent = msg || '';
  }

  function lock(on) {
    busy = on;
    [el.signIn, el.signUp, el.guest].forEach(function (b) { if (b) b.disabled = on; });
  }

  function finish() {
    if (el.gate) el.gate.hidden = true;
    stopPolling();
    updateWho();
    if (onReady) { const f = onReady; onReady = null; f(); }
  }

  function handle(promise) {
    lock(true);
    fail('');
    promise.then(function (r) {
      lock(false);
      if (r && r.ok) {
        el.pass.value = '';
        if (!Accounts.isRemote()) { finish(); return; }
        return restoreSession().then(function (ok) {
          if (ok) finish();
          else fail('SESSION UNAVAILABLE - ALLOW COOKIES AND SIGN IN');
        });
      }
      fail((r && r.error) || 'THAT DID NOT WORK');
    }).catch(function () {
      lock(false);
      fail('SOMETHING WENT WRONG - TRY AGAIN');
    });
  }

  function startPolling() {
    stopPolling();
    if (!Accounts.isRemote()) return;              // a local table cannot change
    pollTimer = setInterval(refresh, POLL);
  }

  function stopPolling() {
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
  }

  function updateWho() {
    if (!el.who) return;
    const me = Accounts.current();
    el.who.hidden = false;
    el.who.textContent = me ? me.name : 'Guest · sign in';
    el.who.title = me ? 'Signed in as ' + me.name + ' - manage account' : 'Click to sign in';
    if (global.LiveBoard) LiveBoard.repaint();
  }

  // Read legacy quick-join keys only for migration.
  const QUICK = 'tt-burger-quick';          // { name: key } made on this device
  

  function quickKeys() {
    try { return JSON.parse(localStorage.getItem(QUICK) || '{}') || {}; } catch (e) { return {}; }
  }
  let best = {};
  let noticeTimer;
  function notice(message, failure) {
    const box = document.getElementById('save-status');
    clearTimeout(noticeTimer);
    box.textContent = message;
    box.hidden = false;
    noticeTimer = setTimeout(() => { box.hidden = true; }, failure ? 9000 : 3200);
  }
  function syncBest() {
    window.dispatchEvent(new Event('burger-account'));
  }
  async function restoreSession() {
    const response = await fetch('/api/session', { cache: 'no-store' });
    if (!response.ok) throw new Error('Account service unavailable');
    const session = await response.json();
    if (session.ok) {
      Accounts._enter(session.name);
      best = session.best;
    } else {
      Accounts.signOut();
      best = {};
    }
    syncBest();
    return session.ok;
  }

  function signInOrClaim(name, pass) {
    name = String(name || '').trim();
    return Accounts.signIn(name, pass).then(function (r) {
      const key = quickKeys()[name];
      if (r.ok || !key || !backendBase || String(pass).length < 4) return r;
      return fetch(backendBase.replace(/\/$/, '') + '/api/passcode', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: name, pass: key, next: pass })
      }).then(function (x) { return x.json(); }).then(function (c) {
        if (!c.ok) return r;
        const all = quickKeys();
        delete all[name];                 // it has a real passcode now
        try { localStorage.setItem(QUICK, JSON.stringify(all)); } catch (e) { /* */ }
        return Accounts.signIn(name, pass);
      }).catch(function () { return r; });
    });
  }

  const Leaderboard = {
    /** Wire up the overlay. `ready` runs once the player is through it. */
    init: function (ready) {
      el = {
        gate: document.getElementById('gate'),
        form: document.getElementById('gate-form'),
        name: document.getElementById('gate-name'),
        pass: document.getElementById('gate-pass'),
        error: document.getElementById('gate-error'),
        signIn: document.getElementById('gate-in'),
        signUp: document.getElementById('gate-new'),
        guest: document.getElementById('gate-guest'),
        list: document.getElementById('gate-board-list'),
        scopeLabel: document.getElementById('gate-board-scope'),
        where: document.getElementById('gate-where'),
        who: document.getElementById('who'),
        boardBtn: document.getElementById('board-btn')
      };
      onReady = ready || null;

      if (el.form) {
        el.form.addEventListener('submit', function (e) {
          e.preventDefault();
          if (busy) return;
          handle(signInOrClaim(el.name.value, el.pass.value));
        });
      }
      if (el.signUp) {
        el.signUp.addEventListener('click', function () {
          if (busy) return;
          handle(Accounts.signUp(el.name.value, el.pass.value));
        });
      }
      if (el.guest) {
        el.guest.addEventListener('click', function () {
          if (!Accounts.current()) Accounts.playAsGuest();
          finish();
        });
      }
      if (el.who) {
        el.who.addEventListener('click', function () {
          Leaderboard.open();
        });
      }
      if (el.boardBtn) {
        el.boardBtn.addEventListener('click', function () { Leaderboard.open(); });
      }
      if (el.gate) {
        el.gate.addEventListener('mousedown', function (e) {
          if (e.target === el.gate) Leaderboard.close();      // click the backdrop
        });
      }
      document.addEventListener('keydown', function (e) {
        if (e.key === 'Escape' && Leaderboard.isOpen()) {
          e.preventDefault();
          Leaderboard.close();
        }
      });

      document.getElementById('logout').onclick = async function () {
        try {
          if (Accounts.isRemote()) {
            const res = await fetch('/api/logout', { method: 'POST' });
            if (!res.ok || !(await res.json()).ok) throw new Error();
          }
          Accounts.signOut();
          best = {};
          syncBest();
          updateWho();
          Leaderboard.open();
        } catch { notice('Sign out failed. Please retry.', true); }
      };
      return resolveBackend().then(async function () {
        let signedIn = false;
        if (Accounts.isRemote()) {
          try { signedIn = await restoreSession(); }
          catch { notice('Cannot load your account. Reconnect and reload.', true); }
        } else signedIn = !!Accounts.restore();
        finish();
        if (el.where) el.where.textContent = backendLabel;
        if (global.LiveBoard) LiveBoard.connect(backendBase);
        if (!signedIn) Leaderboard.open();
      });
    },

    personalBest: function (map, mode) {
      return Accounts.isRemote() && Accounts.current() ? best[map + '|' + mode] || 0 : null;
    },

    open: function () {
      const signed = !!Accounts.current();
      el.form.hidden = signed;
      document.getElementById('logout').hidden = !signed;
      el.guest.textContent = signed ? 'Back to game' : 'Play as guest (no shared scores)';
      el.gate.querySelector('.gate-sub').textContent = signed
        ? 'Signed in as ' + Accounts.current().name
        : 'Sign in to restore your scores. New here? Enter a name and passcode and select Create account.';
      if (!el.gate) return;
      el.gate.hidden = false;
      fail('');
      if (el.pass) el.pass.value = '';
      const me = Accounts.current();
      if (me && el.name) el.name.value = me.name;
      refresh();
      startPolling();
      if (el.name && !el.name.value) el.name.focus();
      else if (el.pass) el.pass.focus();
    },

    close: function () {
      if (el.gate) el.gate.hidden = true;
      stopPolling();
      updateWho();
    },

    isOpen: function () {
      return !!(el.gate && !el.gate.hidden);
    },

    setScope: setScope,
    refresh: refresh,

    /** Called when a run ends. */
    submit: function (score, map, mode, won) {
      const player = Accounts.current();
      if (!player) return Promise.resolve({ ok: false });
      return Accounts.submit(score, map, mode, won).then(function (r) {
        if (player !== Accounts.current()) return r;
        if (!r.ok) {
          notice('Score not saved. ' + (r.error || 'Check your connection.'), true);
          return r;
        }
        const slot = map + '|' + mode;
        best[slot] = Math.max(best[slot] || 0, r.best || score);
        notice(r.pb ? 'New personal best saved' : 'Run saved');
        syncBest();
        refresh();
        if (global.LiveBoard) LiveBoard.refresh();
        return r;
      });
    },

    who: function () {
      const me = Accounts.current();
      return me ? me.name : null;
    },

    updateWho: updateWho
  };

  global.Leaderboard = Leaderboard;
})(window);
