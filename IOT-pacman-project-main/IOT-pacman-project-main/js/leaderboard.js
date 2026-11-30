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

  function serverUrl() {
    // ?server=http://host:port on the URL, or a value saved from last time
    try {
      const q = new URLSearchParams(location.search).get('server');
      if (q) { localStorage.setItem('tt-burger-server', q); return q; }
      return localStorage.getItem('tt-burger-server');
    } catch (e) { return null; }
  }

  /**
   * Work out where scores live. An explicit ?server= wins. Otherwise, if the
   * page came over http it may have been served by server.js itself, so ask:
   * a real answer means the board is shared, anything else means this machine
   * only - which is also what an offline file:// copy always gets.
   */
  function resolveBackend() {
    const explicit = serverUrl();
    if (explicit) {
      Accounts.useRemote(makeRemote(explicit));
      backendBase = explicit;
      backendLabel = 'Shared board · ' + explicit;
      return Promise.resolve();
    }
    if (location.protocol !== 'http:' && location.protocol !== 'https:') {
      backendLabel = LOCAL_LABEL;
      return Promise.resolve();
    }
    return fetch('api/leaderboard')
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) {
        if (j && j.ok) {
          Accounts.useRemote(makeRemote(location.origin));
          backendBase = location.origin;
          backendLabel = 'Shared board · ' + location.origin;
        } else {
          backendLabel = LOCAL_LABEL;
        }
      })
      .catch(function () { backendLabel = LOCAL_LABEL; });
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
      if (r && r.ok) { finish(); return; }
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
    el.who.title = me ? 'Signed in as ' + me.name + ' - click to sign out' : 'Click to sign in';
    if (global.LiveBoard) LiveBoard.repaint();
  }

  /* ---- quick join ------------------------------------------------------- */
  /* Opening the shared link asks for a name and nothing else. Behind the
     scenes it makes a normal account whose passcode is a random key kept in
     this browser, so the player is on the board the moment they type a name
     and is still them next time they open the link on this device. */

  const QUICK = 'tt-burger-quick';          // { name: key } made on this device
  const SKIP = 'tt-burger-join-skip';

  function quickKeys() {
    try { return JSON.parse(localStorage.getItem(QUICK) || '{}') || {}; } catch (e) { return {}; }
  }
  function saveKey(name, key) {
    const all = quickKeys();
    all[name] = key;
    try { localStorage.setItem(QUICK, JSON.stringify(all)); } catch (e) { /* no store */ }
  }
  function newKey() {
    const b = new Uint8Array(16);
    crypto.getRandomValues(b);
    return Array.from(b, function (x) { return x.toString(16).padStart(2, '0'); }).join('');
  }

  function joinFail(msg) { if (el.joinError) el.joinError.textContent = msg || ''; }

  function showJoin(note) {
    if (!el.join) return;
    el.join.hidden = false;
    joinFail('');
    if (el.joinNote) el.joinNote.textContent = note || '';
    setTimeout(function () { if (el.joinName) el.joinName.focus(); }, 50);
  }

  function hideJoin() { if (el.join) el.join.hidden = true; }

  function quickJoin(name) {
    name = String(name || '').trim();
    const mine = quickKeys()[name];
    // made on this device before? then it is a sign-in, not a new account
    const attempt = mine
      ? Accounts.signIn(name, mine).then(function (r) {
        return r.ok ? r : Accounts.signUp(name, mine);   // the board was reset
      })
      : (function () {
        const key = newKey();
        return Accounts.signUp(name, key).then(function (r) {
          if (r.ok) saveKey(name, key);
          return r;
        });
      })();
    return attempt.then(function (r) {
      if (r && !r.ok && /TAKEN/.test(r.error || '')) {
        r.error = 'THAT NAME IS TAKEN - TRY ANOTHER';
      }
      return r;
    });
  }

  /**
   * The free server forgets everyone when it restarts. A player who joined
   * with a name is quietly put back; anyone else is asked to join again.
   */
  function checkSession() {
    const me = Accounts.current();
    if (!me) return Promise.resolve(false);
    const key = quickKeys()[me.name];
    if (key) {
      return quickJoin(me.name).then(function (r) {
        if (r.ok) return true;
        Accounts.signOut();
        return false;
      });
    }
    return Accounts.table().then(function (rows) {
      if (rows.some(function (r) { return r.name === me.name; })) return true;
      Accounts.signOut();
      return false;
    }).catch(function () { return true; });
  }

  /**
   * Sign in. If that fails but this browser joined with that name (so it
   * holds the name's hidden key), the typed passcode becomes the name's
   * passcode from now on, and the player is signed in with it.
   */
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
        join: document.getElementById('join'),
        joinForm: document.getElementById('join-form'),
        joinName: document.getElementById('join-name'),
        joinError: document.getElementById('join-error'),
        joinNote: document.getElementById('join-note'),
        joinGo: document.getElementById('join-go'),
        joinSignIn: document.getElementById('join-signin'),
        joinGuest: document.getElementById('join-guest'),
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
          Accounts.playAsGuest();
          finish();
        });
      }
      if (el.who) {
        el.who.addEventListener('click', function () {
          if (Accounts.current()) Accounts.signOut();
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
        if (e.key === 'Escape' && el.join && !el.join.hidden) {
          e.preventDefault();
          if (el.joinGuest) el.joinGuest.click();
          return;
        }
        if (e.key === 'Escape' && Leaderboard.isOpen()) {
          e.preventDefault();
          Leaderboard.close();
        }
      });

      if (el.joinForm) {
        el.joinForm.addEventListener('submit', function (e) {
          e.preventDefault();
          if (busy) return;
          busy = true;
          el.joinGo.disabled = true;
          joinFail('');
          quickJoin(el.joinName.value).then(function (r) {
            busy = false;
            el.joinGo.disabled = false;
            if (r && r.ok) { hideJoin(); finish(); return; }
            joinFail((r && r.error) || 'THAT DID NOT WORK');
          }).catch(function () {
            busy = false;
            el.joinGo.disabled = false;
            joinFail('CANNOT REACH THE SERVER - TRY AGAIN');
          });
        });
      }
      if (el.joinSignIn) {
        el.joinSignIn.addEventListener('click', function () { hideJoin(); Leaderboard.open(); });
      }
      if (el.joinGuest) {
        el.joinGuest.addEventListener('click', function () {
          try { sessionStorage.setItem(SKIP, '1'); } catch (e) { /* */ }
          hideJoin();
        });
      }

      // The game is never held behind this. A first-time player lands on the
      // menu and can press Play; signing in is a button, not a gate, so the
      // leaderboard stays entirely optional.
      Accounts.restore();
      finish();
      return resolveBackend().then(function () {
        // a saved sign-in could only be checked against this browser before
        // the server was found; now it is known, pick the session back up
        if (Accounts.isRemote() && !Accounts.current()) Accounts.restore();
        if (el.where) el.where.textContent = backendLabel;
        if (!Accounts.isRemote()) {
          updateWho();
          if (global.LiveBoard) LiveBoard.connect(null);
          return;
        }
        // on the shared link: make sure this player is really on the board,
        // and ask anyone who is not for a name straight away
        const had = !!Accounts.current();
        return checkSession().then(function (ok) {
          updateWho();
          if (global.LiveBoard) LiveBoard.connect(backendBase);
          let skipped = false;
          try { skipped = sessionStorage.getItem(SKIP) === '1'; } catch (e) { /* */ }
          if (!ok && (had || !skipped)) {
            showJoin(had ? 'The board was reset - join again to get back on it' : '');
          }
        });
      });
    },

    open: function () {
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
      return !!((el.gate && !el.gate.hidden) || (el.join && !el.join.hidden));
    },

    setScope: setScope,
    refresh: refresh,

    /** Called when a run ends. */
    submit: function (score, map, mode, won) {
      if (!Accounts.current()) return Promise.resolve({ ok: false });
      return Accounts.submit(score, map, mode, won).then(function (r) {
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
