// ============================================================
// REALTIME SYNC — Firebase Realtime Database
// ============================================================
//
// SETUP (one-time, takes ~5 minutes):
//   1. Go to https://console.firebase.google.com
//   2. Click "Add project" → give it any name → Continue
//   3. In the left sidebar: Build → Realtime Database → Create database
//      → Choose a region → Start in TEST MODE → Enable
//   4. In the left sidebar: Project Settings (gear icon) → Your apps
//      → Click the </> (web) button → Register app → copy the firebaseConfig object
//   5. Paste the 7 values from that config into FIREBASE_CONFIG below
//   6. Done — host the folder online and share the URL
//
// ⚠ The REPLACE_ME values below will prevent sync until you fill them in.
//   The app still works fully offline with localStorage while config is missing.
//

const firebaseConfig = {
  apiKey: "AIzaSyA0gavae4qacYehTJiouwVzmeVvqFnIPSk",
  authDomain: "dnd-campaign-92c87.firebaseapp.com",
  databaseURL: "https://dnd-campaign-92c87-default-rtdb.firebaseio.com",
  projectId: "dnd-campaign-92c87",
  storageBucket: "dnd-campaign-92c87.firebasestorage.app",
  messagingSenderId: "358879445671",
  appId: "1:358879445671:web:4e285602117f566af1d182"
};

// localStorage keys to sync across all connected clients.
// skt-layout-v1 is intentionally excluded — each user manages their own panel positions.
const SKT_SYNC_KEYS = [
  // The old combined 'skt-workspace-v1' blob is split into per-domain keys:
  // an HP tick now ships ~1KB of combat state instead of the whole
  // workspace, and edits in different domains can never conflict.
  'skt-party-v1',      // party tracker characters
  'skt-combat-v1',     // combat tracker (combatants, round, active turn)
  'skt-shop-v1',       // shop inventory
  'skt-settings-v1',   // shared campaign settings
  'skt-battlemap-v1',  // battle map tokens & fog
  'skt-enc-v1',        // encounter builder
  'skt-loot-v1',       // loot tracker
  'skt-notes-v2',      // session notes — per-note entity nodes (see below).
  // Notes were originally excluded ("payloads can be 200KB+ per push") and
  // rode on Dropbox polling instead. The entity layer removes that concern:
  // only the note being edited pushes, so Firebase now carries notes too and
  // Dropbox is demoted to a write-through backup (no polling, no pull).
  'skt-npcs-v2',       // NPC library
  'skt-bestiary-v1',   // bestiary
  'skt-shared-panels-v1',  // which panels the DM is sharing with players
  'skt-prompt-v1',         // the open reaction prompt, DM → players → DM
  'skt-books-hidden-v1',   // hidden-books filter — propagates to every tab
                           // so the DM's curated source list affects every
                           // player's search / shop / encounter dropdowns too
  // The in-game calendar and the sky. Both were already in the backup list —
  // the code has always treated them as campaign data — but not in this one,
  // so a DM with a laptop and a tablet had two different dates and two
  // different weathers, and the players could see neither. Nothing anywhere
  // explained the omission; it reads as an oversight rather than a decision.
  'skt-time-v1',       // in-game date and time
  'skt-weather-v2',    // current conditions + history
  'skt-handouts-v1',  // pictures and notes the DM sends to the players' phones
  'skt-rollreq-v1',   // "everyone, roll…" — initiative, a save, a check or a
                      // short rest (js/features/roll-requests.js). Answers are
                      // one field per character, so two phones answering at
                      // once merge instead of one overwriting the other.
  'skt-gamelog-v1',   // the table's rolls, in order (js/panels/game-log.js)
  'skt-messages-v1',  // players ↔ DM, privately (js/panels/messages.js)
  'skt-quests-v1',    // the party's quests, kept by the DM (js/panels/quests.js)
  'skt-factions-v1',  // the party's standing with factions, kept by the DM (js/panels/factions.js)
  'skt-homebrew-v1',  // the DM's own monsters, items and spells (js/panels/homebrew.js)
  'skt-battlemap-saved-v1',   // the DM's saved maps (Map ▾ → Save current as…):
                              // kept on the one device that saved them, so a
                              // second DM screen had none. DM screens only
                              // (_DM_PRIVATE_KEYS), merged by sktMergeSavedMaps.
  'skt-adventures-hidden-v1', // same idea for hidden adventures (LMoP, SKT,
                              // ToA, …). Adventure IDs match `_source` tags
                              // on items / monsters from those modules.
];

// Record a handled-but-unexpected failure into the diagnostics log
// (Settings → Diagnostics) without changing behaviour: no toast, no rethrow.
//
// The sync layer used to swallow these into bare `catch(e){}`. That's the
// right *behaviour* — one corrupt node must not abort a whole assemble — but
// it left no trace, so "a combatant vanished" or "sync just stopped" was
// unfalsifiable after the fact. Self-contained and null-guarded so a missing
// errors.js can never turn a swallowed error into a thrown one.
function _diag(what, e) {
  try { if (window.sktErrors) sktErrors.report('realtime:' + what, e); } catch(_){}
}

// Firebase keys cannot contain hyphens or dots — convert to underscores
function _toFbKey(lsKey) { return lsKey.replace(/[-\.]/g, '_'); }
// Campaign-scoped. Everything below asks for a path rather than spelling
// one, so two campaigns can be live at once without touching each other.
function _root(){ return (typeof sktFbRoot === 'function') ? sktFbRoot() : 'skt'; }
function _baseOf(spec){ return _root() + '/' + spec.base; }
function _wholePath(k){ return _root() + '/' + _toFbKey(k); }

let _remoteUpdate = false;        // true while applying remote changes → prevents echo writes
let _pushTimer    = null;         // debounce handle for outgoing writes
let _fbDb         = null;         // Firebase database reference
const _dirtyKeys  = new Set();    // sync keys that have changed since last flush
// Echo-suppression registry. Each value is a {pushed: Map<value, count>}
// — a multiset of values we've pushed since the last echo for them came
// back. Tracking only the LATEST push (the old single-string design) loses
// the suppression key whenever a second flush overwrites it before the
// first echo arrives, leading to silent data loss (the older echo gets
// applied and clobbers the newer local value). The multiset matches each
// inbound echo to whichever value it carries, regardless of how many
// flushes have piled up in flight.
const _justWrote  = {};

// Which panels to refresh when a particular sync key changes. Avoids re-rendering
// the whole world when a single subsystem updates.
const _PANELS_FOR_KEY = {
  // party and combat cross-refresh: combat cards mirror PC hp/ac, and party
  // cards show the "in combat" badge.
  'skt-party-v1':    ['party', 'combat'],
  'skt-handouts-v1': ['handouts'],
  'skt-rollreq-v1':  ['combat'],
  'skt-combat-v1':   ['combat', 'party'],
  'skt-shop-v1':     ['shop'],
  'skt-settings-v1': ['combat', 'party', 'shop'],      // display modes, hp bars, filters
  'skt-battlemap-v1': ['battlemap'],
  'skt-enc-v1':       ['encounter'],
  'skt-loot-v1':      ['loot'],
  // 'skt-notes-v2' deliberately omitted — notes sync via Dropbox/local FS.
  'skt-npcs-v2':      ['npclib'],
  'skt-bestiary-v1':  ['bestiary'],
  'skt-time-v1':      ['time'],
  'skt-weather-v2':   ['weather'],
  // skt-shared-panels-v1 has no per-panel render — it's dispatched manually
  // in _applyRemoteKey so the player view can mount/unmount whole panels.
};

// ─── Entity-level sync (sync redesign, step 2) ───────────────────────────────
// Combat and the battlemap sync as SMALL PER-ENTITY Firebase nodes under a
// v2 subtree instead of one whole-key string:
//
//   skt/combat_v2/meta            {round, activeId, order:[ids]}
//   skt/combat_v2/items/{id}      one combatant each
//   skt/battlemap_v2/meta         grid/scale/rotation/… scalars
//   skt/battlemap_v2/tokens/{id}  one token each
//   skt/battlemap_v2/fog|fogStrokes
//   skt/battlemap_v2/drawings/{id}  one pencil stroke or area each
//
// Locally NOTHING changes — panels still read/write the same localStorage
// keys; explode() splits the stored JSON into nodes on push and assemble()
// rebuilds it on receive. What it buys:
//   • an HP tick ships ~200 bytes (that combatant) instead of the whole key;
//   • edits to DIFFERENT combatants/tokens from two devices MERGE at the
//     entity level instead of last-write-wins clobbering the loser;
//   • same-entity races stay LWW — acceptable for this app, and no worse
//     than before.
// ─── Portraits ────────────────────────────────────────────────────────────────
// A character's portrait is a picture in the party record (icon: a data URL).
// Party records sync whole, one per character, so every hit, heal and spent
// slot re-sent the picture to every device — 4.5 KB of a 6.8 KB record in a
// live campaign. On the way to the server the picture is swapped for an id
// and stored once on its own node (the one map uploads use); on the way back
// it is put back from this device's copy, or fetched once. Everything that
// draws a portrait goes on reading p.icon and never knows.
const _PORTRAIT_MIN = 1000;              // smaller than this rides along: an emoji, a short path
const _portraitMem = {};                 // id -> data URL, this session
const _portraitState = {};               // id -> 'pending' | 'ok' | 'fail'
const _portraitFetching = {};
function _hashStr(s){ let h = 5381; for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0; return (h >>> 0).toString(36); }
function _portraitId(rec){ return 'pi_' + String(rec.id || 'x').replace(/[^\w-]/g, '') + '_' + _hashStr(rec.icon); }
// The record as it goes to the server.
function _portraitOut(rec){
  if (!rec || typeof rec.icon !== 'string' || rec.icon.indexOf('data:') !== 0 || rec.icon.length < _PORTRAIT_MIN) return rec;
  const id = _portraitId(rec);
  if (_portraitState[id] === 'fail') return rec;             // couldn't store it on its own: inline, as before
  _portraitMem[id] = rec.icon;
  if (!_portraitState[id]){
    _portraitState[id] = 'pending';
    const put = (typeof window.sktMapBlobPut === 'function') ? window.sktMapBlobPut(id, rec.icon) : Promise.resolve(false);
    put.then(ok => { _portraitState[id] = ok ? 'ok' : 'fail'; });
  }
  return { ...rec, icon: null, iconBlob: id };
}
// The record as it comes back: the picture from memory, from this device's
// own copy of the party, or fetched.
function _portraitIn(rec){
  if (!rec || !rec.iconBlob || rec.icon) return rec;
  const id = rec.iconBlob;
  if (!_portraitState[id]) _portraitState[id] = 'ok';       // it's on the server — no need to send it again
  let url = _portraitMem[id];
  if (!url){
    try {
      const mine = (JSON.parse(localStorage.getItem('skt-party-v1') || '[]') || []).find(p => p && p.id === rec.id);
      if (mine && mine.icon && mine.iconBlob === id) url = mine.icon;
    } catch(e){}
  }
  if (url){ _portraitMem[id] = url; return { ...rec, icon: url }; }
  _portraitFetch(id);
  return rec;
}
function _portraitFetch(id, tries){
  if (_portraitFetching[id] || typeof window.sktMapBlobGet !== 'function') return;
  _portraitFetching[id] = true;
  const go = n => window.sktMapBlobGet(id).catch(() => null).then(url => {
    if (!url){
      // The record can land a moment before its picture does.
      if (n > 0) setTimeout(() => go(n - 1), 2000); else delete _portraitFetching[id];
      return;
    }
    _portraitMem[id] = url; delete _portraitFetching[id];
    try {
      const arr = JSON.parse(localStorage.getItem('skt-party-v1') || '[]') || [];
      let hit = false;
      arr.forEach(p => { if (p && p.iconBlob === id && !p.icon){ p.icon = url; hit = true; } });
      if (!hit) return;
      _remoteUpdate = true;
      try { localStorage.setItem('skt-party-v1', JSON.stringify(arr)); } finally { _remoteUpdate = false; }
      loadDomain('party', { remote: true }); ['party', 'combat'].forEach(_reloadPanel);
      if (typeof panelDefs !== 'undefined' && panelDefs.battlemap && panelDefs.battlemap._syncFromCombat) panelDefs.battlemap._syncFromCombat();
      if (typeof paRender === 'function') paRender();
    } catch(e){ _diag('portrait', e); }
  });
  go(tries == null ? 4 : tries);
}

const _ENTITY_KEYS = {
  'skt-combat-v1': {
    base: 'combat_v2',   // relative to sktFbRoot()
    legacyNode: 'skt/skt_combat_v1',   // step-1 whole-key node, migration fallback
    explode(s){
      const d = JSON.parse(s) || {};
      const list = Array.isArray(d.combatants) ? d.combatants : [];
      const ids = _entityNodeIds(list);
      const nodes = { meta: JSON.stringify({
        combatRound: d.combatRound || 0,
        activeCombatantId: d.activeCombatantId ?? null,
        order: ids,
      }) };
      list.forEach((c, i) => { nodes['items/' + ids[i]] = JSON.stringify(c); });
      return nodes;
    },
    assemble(nodes){
      let meta = {}; try { meta = JSON.parse(nodes.meta || '{}') || {}; } catch(e){ _diag('combat meta', e); }
      const items = {};
      Object.keys(nodes).forEach(n => {
        if (!n.startsWith('items/')) return;
        // Keyed by NODE NAME, not a re-derived c.id — those agree only while
        // ids are unique, which is the assumption _entityNodeIds exists to stop
        // relying on.
        try { const c = JSON.parse(nodes[n]); if (c) items[n.slice(6)] = c; } catch(e){ _diag('combat node ' + n, e); }
      });
      const combatants = [], used = new Set();
      (Array.isArray(meta.order) ? meta.order : []).forEach(id => {
        if (items[id]){ combatants.push(items[id]); used.add(id); }
      });
      Object.keys(items).forEach(id => { if (!used.has(id)) combatants.push(items[id]); });
      return JSON.stringify({ combatants, combatRound: meta.combatRound || 0, activeCombatantId: meta.activeCombatantId ?? null });
    },
    recordOpts(n){ return n.indexOf('items/') === 0 ? _REC_HP : null; },
    // The player view's turn bar is not a panel, so _reloadPanel can't reach
    // it — and it is the one surface a player watches between their turns.
    postApply(){
      loadDomain('combat', { remote: true });
      if (typeof sktNoteRemoteCombat === 'function') sktNoteRemoteCombat();
      ['combat','party'].forEach(_reloadPanel);
      if (typeof paRender === 'function') paRender();
    },
  },
  // Party is a bare array of characters with stable string ids, so this split
  // is simpler than combat's — the only shared state is the display order.
  //
  // It is also the one that was most worth doing. Party is 15KB of five
  // records that the DM and the players both edit constantly, and as a single
  // blob two people touching DIFFERENT characters inside the 300ms window
  // produced a conflict whose two buttons were "lose their edit" and "lose
  // mine" — knock Zoey to 9 while a player heals Namroc to 19 and the correct
  // answer, both, was not on offer. Per-character nodes make that collision
  // a merge instead of a question.
  'skt-party-v1': {
    base: 'party_v2',   // relative to sktFbRoot()
    legacyNode: 'skt/skt_party_v1',   // whole-key node written by older clients
    explode(s){
      const parsed = JSON.parse(s);
      const arr = Array.isArray(parsed) ? parsed : [];
      const ids = _entityNodeIds(arr);
      const nodes = { meta: JSON.stringify({ order: ids }) };
      arr.forEach((c, i) => { nodes['items/' + ids[i]] = JSON.stringify(_portraitOut(c)); });
      return nodes;
    },
    assemble(nodes){
      let meta = {}; try { meta = JSON.parse(nodes.meta || '{}') || {}; } catch(e){ _diag('party meta', e); }
      // Keyed by NODE NAME, not by a re-derived c.id. They agree whenever the
      // record has an id, and when it doesn't this still round-trips instead
      // of dropping the character on the floor.
      const items = {};
      Object.keys(nodes).forEach(n => {
        if (!n.startsWith('items/')) return;
        try { const c = JSON.parse(nodes[n]); if (c) items[n.slice(6)] = _portraitIn(c); } catch(e){ _diag('party node ' + n, e); }
      });
      const out = [], used = new Set();
      (Array.isArray(meta.order) ? meta.order : []).forEach(id => {
        if (items[id]){ out.push(items[id]); used.add(id); }
      });
      // Anything the server has that `order` doesn't mention — a character
      // added by a client whose meta push hasn't landed yet — still appears.
      Object.keys(items).forEach(id => { if (!used.has(id)) out.push(items[id]); });
      return JSON.stringify(out);
    },
    recordOpts(n){ return n.indexOf('items/') === 0 ? _REC_HP : null; },
    postApply(){
      loadDomain('party', { remote: true }); ['party', 'combat'].forEach(_reloadPanel);
      if (typeof panelDefs !== 'undefined' && panelDefs.battlemap && panelDefs.battlemap._syncFromCombat) panelDefs.battlemap._syncFromCombat();
      // A phone's cast spell or damage roll comes on the party record: the
      // Turn View redraws only if what it shows changed (its signature).
      if (typeof panelDefs !== 'undefined' && panelDefs.turnview && panelDefs.turnview._syncFromCombat){ try { panelDefs.turnview._syncFromCombat(); } catch(e){ _diag('turnview', e); } }
      if (typeof paRender === 'function') paRender();
    },
  },
  'skt-battlemap-v1': {
    base: 'battlemap_v2',   // relative to sktFbRoot()
    legacyNode: 'skt/skt_battlemap_v1',
    recordOpts(n){ return n.indexOf('tokens/') === 0 ? _REC_TOKEN : null; },
    explode(s){
      const d = JSON.parse(s) || {};
      const nodes = {};
      const toks = Array.isArray(d.tokens) ? d.tokens : [];
      const tokIds = _entityNodeIds(toks);
      toks.forEach((t, ti) => {
        nodes['tokens/' + tokIds[ti]] = JSON.stringify(t);
      });
      nodes.fog        = JSON.stringify(d.fog ?? null);
      nodes.fogStrokes = JSON.stringify(d.fogStrokes || []);
      Object.assign(nodes, _drawNodes(Array.isArray(d.drawings) ? d.drawings : []));
      const meta = {...d};
      delete meta.tokens; delete meta.fog; delete meta.fogStrokes; delete meta.drawings;
      // The tokens' order is their stacking order: a monster dropped on a
      // character sits on top. Without it, every other device rebuilt the
      // list in Firebase's key order, so the DM and the phones stacked
      // overlapping tokens differently. Kept in meta, which only the DM writes
      // — the same as the only side that can create tokens.
      meta.tokenOrder = tokIds;
      nodes.meta = JSON.stringify(meta);
      return nodes;
    },
    assemble(nodes){
      let meta = {}; try { meta = JSON.parse(nodes.meta || '{}') || {}; } catch(e){ _diag('battlemap meta', e); }
      const byId = {};
      Object.keys(nodes).forEach(n => {
        if (!n.startsWith('tokens/')) return;
        try { const t = JSON.parse(nodes[n]); if (t) byId[n.slice(7)] = t; } catch(e){ _diag('battlemap node ' + n, e); }
      });
      // In the DM's order; anything it doesn't mention (an older client's
      // write) after, as before.
      const tokens = [], used = new Set();
      (Array.isArray(meta.tokenOrder) ? meta.tokenOrder : []).forEach(id => { if (byId[id] && !used.has(id)){ tokens.push(byId[id]); used.add(id); } });
      Object.keys(byId).forEach(id => { if (!used.has(id)) tokens.push(byId[id]); });
      delete meta.tokenOrder;
      const parse = (n, fb) => { try { return nodes[n] != null ? JSON.parse(nodes[n]) : fb; } catch(e){ return fb; } };
      return JSON.stringify({ ...meta, tokens, fog: parse('fog', null), fogStrokes: parse('fogStrokes', []), drawings: _drawList(nodes) });
    },
    // Both sides of a merge in the format this device writes, so a server
    // still holding the one-string drawings compares stroke for stroke with
    // a device that writes them one by one (and the other way round).
    normalize(nodes){
      const legacy = nodes.drawings != null, per = Object.keys(nodes).some(_isDrawNode);
      if (_drawPerStroke ? !legacy : !per) return nodes;
      const out = {};
      Object.keys(nodes).forEach(n => { if (n !== 'drawings' && !_isDrawNode(n)) out[n] = nodes[n]; });
      return Object.assign(out, _drawNodes(_drawList(nodes)));
    },
    // Strokes one by one on the server means its rules allow it.
    onServer(nodes){ if (!_drawPerStroke && Object.keys(nodes).some(_isDrawNode)) _drawPerStroke = true; },
    // Rules from before strokes had their own entries refuse them: write the
    // one string, as before, for the rest of this visit.
    denied(err, paths){
      if (!_drawPerStroke || !paths.some(p => p.indexOf('/drawings/') > 0)) return false;
      if (!/permission.denied/i.test(String((err && (err.code || err.message)) || ''))) return false;
      _drawPerStroke = false;
      console.warn('[realtime] The database rules predate one entry per stroke; drawings sync as one string until they are republished (firebase-rules.json).');
      return true;
    },
    postApply(){
      _reloadPanel('battlemap');
      // The Turn View draws its own copy of the map, and _reloadPanel is not
      // enough to reach it: that returns immediately when the battle map panel
      // is not mounted, which is the normal case — the Turn View is the panel
      // a DM keeps open, and the battle map is the one they open when needed.
      // So an incoming grid change, a resized cell or a new Align offset
      // updated localStorage and nothing redrew, and the Turn View kept the
      // old grid until the battle map was opened and its own save path fired
      // the notify. Reported exactly that way: "the grid syncs for the turn
      // view only when I open the battle map."
      //
      // _notifyMapChanged does not touch the battle map's own DOM, so it is
      // safe to call with that panel closed, and each consumer's _syncFromMap
      // guards on its own _body.
      const bm = (typeof panelDefs !== 'undefined') && panelDefs.battlemap;
      if (bm && typeof bm._notifyMapChanged === 'function'){
        try { bm._notifyMapChanged(); } catch(e){ _diag('notify map consumers', e); }
      }
      if (typeof paRender === 'function') paRender();
    },
    // Three-way union for the nodes that are append-mostly lists rather than
    // single objects. Strokes are opaque and carry no ids, so identity is the
    // stroke itself — two people cannot draw a byte-identical freehand, and
    // if they somehow did, one of the two is redundant anyway.
    //
    // Deletions are honoured, which is why this needs the base and not just
    // the two sides: a stroke present in the base that one side has dropped
    // was erased on purpose, and a plain union would resurrect it on the next
    // sync — the classic undo that will not stay undone.
    mergeNode(name, base, mine, theirs){
      // Strokes with entries of their own need none of this: two strokes are
      // two entries. It remains for fog strokes, and for drawings while the
      // rules still want them as one string.
      if (name !== 'drawings' && name !== 'fogStrokes') return undefined;
      const arr = v => {
        try { const a = JSON.parse(v || '[]'); return Array.isArray(a) ? a : []; }
        catch(e){ return []; }
      };
      const key = o => JSON.stringify(o);
      const B = new Set(arr(base).map(key));
      const mineA = arr(mine), theirsA = arr(theirs);
      const M = new Set(mineA.map(key)), T = new Set(theirsA.map(key));
      const out = [];
      // Ours first, in our order: anything we still have that they have not
      // deleted since the base.
      mineA.forEach(o => { const q = key(o); if (T.has(q) || !B.has(q)) out.push(o); });
      // Then theirs that we have never seen, or that we have not deleted.
      theirsA.forEach(o => { const q = key(o); if (!M.has(q) && !B.has(q)) out.push(o); });
      return JSON.stringify(out);
    },
    // The only nodes a PLAYER view may write. Mirrors what the battle map
    // panel accepts from a player over BroadcastChannel, so the two routes
    // can't drift: pencil strokes, and moves of tokens that ALREADY EXIST on
    // the server. A token id absent from `prev` would be a creation, which a
    // player isn't allowed to make — the panel-side merge drops unknown ids
    // for the same reason. `meta`, `fog` and `fogStrokes` are DM-only.
    //
    // One creation is allowed: the player's OWN character, when it isn't on
    // the map yet. The phone offers "add yourself" and its token used to stay
    // on that phone alone — the DM and the other players never saw it.
    playerWritable(node, prev, next){
      if (node === 'drawings' || _isDrawNode(node)) return true;
      if (node.indexOf('tokens/') !== 0) return false;
      // An existing token: only the player's own, a companion or summon of
      // theirs, or one they drag along in a grapple (sktPlayerMayMoveToken).
      // Any token was writable, whole — a phone could hide or rename a monster.
      if (node in prev){
        let was = null; try { was = JSON.parse(prev[node]); } catch(e){}
        if (typeof sktMayDragToken !== 'function') return true;
        if (!sktMayDragToken(was, { sync: true })) return false;
        if (typeof sktPlayerMayMoveToken !== 'function' || sktPlayerMayMoveToken(was, { sync: true })) return true;
        // Someone else's, moved under "Anyone can move any token": the move
        // and nothing else — where it stands, and this turn's feet and Take
        // back. A phone could otherwise rename, hide or delete a monster.
        let now = null; try { now = JSON.parse(next); } catch(e){}
        if (!was || !now || typeof now !== 'object') return false;
        const MOVE = { x: 1, y: 1, mv: 1, mvBack: 1 };
        return Object.keys(Object.assign({}, was, now)).every(k => MOVE[k] || JSON.stringify(was[k]) === JSON.stringify(now[k]));
      }
      const me = typeof paPc === 'function' ? paPc() : null;
      let t = null; try { t = JSON.parse(next); } catch(e){}
      if (!me || !t || !t.isPC || t.label !== me.name) return false;
      return !Object.keys(prev).some(n => { if (n.indexOf('tokens/') !== 0) return false; try { const o = JSON.parse(prev[n]); return o && o.isPC && o.label === me.name; } catch(e){ return false; } });
    },
    // A player may rub out a stroke, as they always could when the strokes
    // were one string they rewrote whole. Only a stroke's own entry: the old
    // string, which a migrating phone leaves behind, is removed by the write
    // that replaces it.
    playerDeletable(node){ return _isDrawNode(node); },
    // Don't apply under a gesture: a token drag, a pencil stroke or a fog
    // brush. Only the drag was covered, so an update landing mid-stroke
    // replaced the drawings array the stroke was being appended to — the
    // stroke stayed on the drawer's screen and was never saved or sent.
    holdOff(){ const d = (typeof panelDefs !== 'undefined') && panelDefs.battlemap;
      return !!(d && d._body && (typeof d._gestureBusy === 'function' ? d._gestureBusy() : d._drag)); },
  },
  'skt-notes-v2': {
    base: 'notes_v3',   // relative to sktFbRoot()
    legacyNode: null,  // notes never had a whole-key Firebase node
    // A player writes ONLY notes that belong to their own character, and
    // nothing else of the DM's. Before any restriction a player was a full
    // writer: whatever their phone's localStorage held was exploded and
    // pushed, and the deletion sweep in _flushEntity removed any note the
    // phone had not heard of yet — the hazard the battle map is guarded
    // against above.
    //
    // Ownership is judged on BOTH sides of the write. The new value must be
    // the player's, and so must the old one: stamping your own name on the
    // id of one of the DM's notes is refused, because the note already there
    // is not yours. meta (the order and the author legend) stays DM-only;
    // assemble() appends notes it does not know the order of, so a player's
    // new note still appears for the DM.
    playerWritable(node, prev, next){
      const me = _myPcId();
      if (!me || node.indexOf('items/') !== 0) return false;
      const was = _noteOf(prev[node]), now = _noteOf(next);
      if (!now) return false;
      // The shared "Player notes" folder: any player may create it, once. If
      // it already exists — the DM may have renamed it — it is left alone.
      if (now.id === PLAYER_NOTES_ROOT) return !was && now.type === 'folder';
      if (was && was.owner !== me) return false;
      return now.owner === me;
    },
    // Deleting is allowed only for the player's own note AND only one they
    // deleted in this session (sktMarkNoteDeleted). "Missing from my copy" is
    // never enough on its own — that is exactly how a stale phone would
    // delete things.
    playerDeletable(node, prev){
      const me = _myPcId();
      const was = _noteOf(prev[node]);
      return !!(me && was && was.owner === me && _playerNoteDeletes.has(was.id));
    },
    explode(s){
      const d = JSON.parse(s) || {};
      const items = Array.isArray(d.items) ? d.items : [];
      const ids = _entityNodeIds(items);
      const nodes = { meta: JSON.stringify({
        order: ids,
        authors: d.authors || {},
      }) };
      items.forEach((it, i) => { nodes['items/' + ids[i]] = JSON.stringify(it); });
      return nodes;
    },
    assemble(nodes){
      let meta = {}; try { meta = JSON.parse(nodes.meta || '{}') || {}; } catch(e){ _diag('notes meta', e); }
      const map = {};
      Object.keys(nodes).forEach(n => {
        if (!n.startsWith('items/')) return;
        try { const it = JSON.parse(nodes[n]); if (it) map[n.slice(6)] = it; } catch(e){ _diag('notes node ' + n, e); }
      });
      const items = [], used = new Set();
      (Array.isArray(meta.order) ? meta.order : []).forEach(id => {
        if (map[id]){ items.push(map[id]); used.add(id); }
      });
      Object.keys(map).forEach(id => { if (!used.has(id)) items.push(map[id]); });
      // selectedId is per-device UI state — keep whatever THIS device had,
      // falling back to the first file if the selection was deleted remotely.
      let selectedId = null;
      try { selectedId = (JSON.parse(localStorage.getItem('skt-notes-v2') || '{}')).selectedId ?? null; } catch(e){ _diag('notes selectedId', e); }
      if (selectedId && !items.find(i => i.id === selectedId)) selectedId = null;
      if (!selectedId) selectedId = (items.find(i => i.type === 'file') || {}).id || null;
      return JSON.stringify({ items, selectedId, authors: meta.authors || {} });
    },
    postApply(){ _reloadPanel('notes'); if (typeof paRender === 'function') paRender(); },
    // Never re-render under the user's cursor mid-edit; the next event or
    // the focus-refresh reconciles once they're done typing.
    // Only while the panel is actually MOUNTED. A flag left set by a panel
    // that is no longer on screen cannot be cleared by anything the user
    // does, so requiring _body as well turns a permanent stall into a
    // temporary one whatever else goes wrong upstream.
    holdOff(){ const d = (typeof panelDefs !== 'undefined') && panelDefs.notes; return !!(d && d._body && d._editing); },
  },
};
function _fbSafeId(id){ return String(id).replace(/[.#$\/\[\]]/g, '_'); }

// ── Battle map drawings: one entry per stroke ───────────────────────────────
// The strokes used to be one string, every stroke on the map, so finishing
// any stroke re-sent all of them to every device: the 100th stroke cost a
// hundred times the first, and the rules' 1 MB cap on that string (~800
// strokes) refused the next one without a word. Now each stroke is an entry
// of its own, drawings/<id>, the way tokens are, and costs the same whatever
// else is on the map. Two people drawing at once are two entries, not a race
// for one string.
//
// A stroke's id comes from the stroke itself, so every device names the same
// stroke the same way without agreeing on anything: when it was begun (which
// keeps the drawing order), and a hash of its points. Strokes from before
// this carry no time; they are numbered in their order instead, ahead of
// every timed one. An area (sphere, cone...) moves, so it keeps its own id.
//
// Rules from before this refuse the entries. Until they are republished a
// device finds out on its first write (denied, above) and writes the one
// string as before, so nothing breaks in between.
let _drawPerStroke = true;
function _isDrawNode(n){ return n.indexOf('drawings/') === 0; }
function _hashFnv(s){ let h = 0x811c9dc5; for (let i = 0; i < s.length; i++){ h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0).toString(36); }
function _drawNodeIds(list){
  let old = 0;
  return _entityNodeIds(list, s => {
    if (s && s.k === 'tpl' && s.id) return 'a_' + s.id;
    const j = JSON.stringify(s), at = s && +s.at > 0 ? Math.floor(+s.at) : 0;
    const when = at ? at.toString(36).padStart(9, '0') : '00' + (old++).toString(36).padStart(7, '0');
    return when + '_' + _hashStr(j) + _hashFnv(j);
  });
}
// The nodes for a list of strokes, in whichever format this device writes.
function _drawNodes(list){
  if (!_drawPerStroke) return { drawings: JSON.stringify(list) };
  const out = {}, ids = _drawNodeIds(list);
  list.forEach((s, i) => { out['drawings/' + ids[i]] = JSON.stringify(s); });
  return out;
}
// The list back from either format, in drawing order.
function _drawList(nodes){
  let out = [];
  if (nodes.drawings != null){ try { const a = JSON.parse(nodes.drawings); if (Array.isArray(a)) out = a; } catch(e){ _diag('drawings', e); } }
  Object.keys(nodes).filter(_isDrawNode).sort().forEach(n => {
    try { const s = JSON.parse(nodes[n]); if (s) out.push(s); } catch(e){ _diag('drawing ' + n, e); }
  });
  return out;
}

// ── Player notes ────────────────────────────────────────────────────────────
// Each character's notes live in the DM's notes tree, under one shared folder
// with a folder per character, stamped with owner = that character's id.
const PLAYER_NOTES_ROOT = 'pn_root';
function _noteOf(raw){ try { return raw ? JSON.parse(raw) : null; } catch(e){ return null; } }
// Which character this browser is — the player app's own record of it.
function _myPcId(){
  try { return (JSON.parse(localStorage.getItem('skt-me-v1') || 'null') || {}).pcId || null; }
  catch(e){ return null; }
}
const _playerNoteDeletes = new Set();
window.sktMarkNoteDeleted = function(id){ if (id) _playerNoteDeletes.add(String(id)); };
window.SKT_PLAYER_NOTES_ROOT = PLAYER_NOTES_ROOT;
// Node names for one exploded list, guaranteed distinct.
//
// Every path that CREATES a record assigns a unique id, but this layer does
// not control what arrives: a restore, an import or a hand-edited backup can
// carry two records with the same id, and one with none at all. Both collapse
// onto a single Firebase node, and the damage is quiet — the second write wins
// and assemble() then hands the SAME record back once per entry in `order`, so
// the count still looks right while one creature's hp has become another's.
// Measured before fixing: three combatants in, two nodes out, and the first
// Zoey came back as a copy of the second.
//
// Only a repeat is renamed, so ordinary data produces byte-identical node
// names to before this existed and nothing re-pushes.
function _entityNodeIds(list, idOf){
  const seen = Object.create(null);
  return (list || []).map((item, i) => {
    const raw = idOf ? idOf(item, i) : (item && item.id);
    const base = _fbSafeId(raw != null ? raw : ('idx_' + i));
    const n = (seen[base] = (seen[base] || 0) + 1);
    return n === 1 ? base : base + '__dup' + n;
  });
}
// Last known SERVER state per entity key: {nodeName: jsonString}. Flush
// diffs against it (only changed nodes go out); receive compares against it
// (identical snapshot = our own echo / no-op → skip).
const _entityCache = {};
// Snapshots that arrived mid-gesture, newest per key (see _applyEntitySnapshot).
const _heldSnaps = {};
// What the server held when each write still in flight was sent. Firebase
// shows a write here at once and, if the server refuses it, plays the old
// state back BEFORE saying so: applied as news, that put the old state into
// this device's storage, and the retry then sent the old state on, and the
// refused change was lost. A snapshot identical to it has nothing new in it.
const _entityPending = {};
function _sameNodes(a, b){ const ka = Object.keys(a); return ka.length === Object.keys(b).length && ka.every(n => a[n] === b[n]); }
let _holdTimer = null;
function _retryHeldSnaps(){
  _holdTimer = null;
  Object.keys(_heldSnaps).forEach(k => {
    const spec = _ENTITY_KEYS[k];
    if (spec && spec.holdOff && spec.holdOff()) return;   // still mid-gesture
    const v = _heldSnaps[k];
    delete _heldSnaps[k];
    try { _applyEntitySnapshot(k, v); } catch(e){ _diag('apply held ' + k, e); }
  });
  if (Object.keys(_heldSnaps).length) _holdTimer = setTimeout(_retryHeldSnaps, 50);
}
function _flattenEntitySnap(val){
  const out = {};
  if (!val || typeof val !== 'object') return out;
  Object.keys(val).forEach(k1 => {
    const v = val[k1];
    if (v && typeof v === 'object'){
      Object.keys(v).forEach(k2 => { out[k1 + '/' + k2] = typeof v[k2] === 'string' ? v[k2] : JSON.stringify(v[k2]); });
    } else {
      out[k1] = typeof v === 'string' ? v : JSON.stringify(v);
    }
  });
  return out;
}

// Returns a promise resolving true once the push lands, false if it didn't
// (or if there was nothing to do). Callers that just want fire-and-forget
// can ignore it; the backup restore awaits it, because it must not reload
// the page until the server actually holds the restored data.
// Read at call time, never cached: body.player-mode is added by
// initPlayerView() long after this file parses.
// Whether this client may SEED an empty campaign — publish its own local
// copy as the campaign's state because the server has none.
//
// Only a DM view. Seeding has been here since the v1 to v2 entity move,
// where an empty subtree meant "nobody has upgraded yet" and any client
// filling it was an improvement. Campaigns changed what an empty tree
// means: after the move to skt/c/<id> it is empty for EVERYONE at once, so
// the first device to open decides what the campaign is. A phone carrying
// a week-old copy would make that copy the table's.
//
// A player with no server data now waits rather than asserting. The DM
// opening the workspace once fills it, which is how a session starts.
function _maySeedEmpty(){ return !_isPlayerMode(); }

function _isPlayerMode(){
  try { return document.body.classList.contains('player-mode'); } catch(e){ return false; }
}

function _flushEntityKey(k){
  if (!_fbDb) return Promise.resolve(false);
  const spec = _ENTITY_KEYS[k];
  const local = localStorage.getItem(k);
  // Key deliberately emptied or removed (backup restore clearing state the
  // file doesn't contain). Returning early here would leave every exploded
  // node sitting on the server, and the next load would pull the deleted
  // data straight back. Drop the whole subtree instead.
  if (local == null || local === ''){
    _entityCache[k] = {};
    return _fbDb.ref(_baseOf(spec)).remove()
      .then(() => { delete _retryCounts[k]; return true; })
      .catch(err => { console.warn('[realtime] Entity clear failed for ' + k, err); return false; });
  }
  let nodes;
  try { nodes = spec.explode(local); } catch(e){ return Promise.resolve(false); }
  const prev = _entityCache[k] || {};
  const updates = {};
  // A player view is a RESTRICTED writer. The battle map panel already limits
  // what it accepts FROM a player (token positions and pencil strokes, nothing
  // else) but that guard lives on the receiving end, and Firebase bypasses it
  // entirely: whatever a player's localStorage holds gets exploded and pushed
  // like any other client's. So a phone that was momentarily behind would push
  // its stale `meta` — one node holding the map path, grid, cols/rows and
  // scale — over everyone's, and the deletion sweep below would drop
  // `tokens/<id>` for any token the phone hadn't heard about yet. Intermittent,
  // and exactly as destructive as it sounds.
  //
  // Enforce the same allowlist here, where the write actually happens.
  const restrict = (spec.playerWritable && _isPlayerMode()) ? spec.playerWritable : null;
  // What this client will believe the server holds afterwards. Built from prev
  // rather than assigning `nodes` wholesale, because a filtered-out node was
  // NOT pushed and must stay diffable — claiming otherwise would make the next
  // legitimate change to it look unchanged and silently skip it. With no
  // filter this is byte-identical to `nodes`.
  const applied = {...prev};
  // Records that already exist on the server go out as transactions rather
  // than plain writes, so the merge runs against what the server holds at
  // that instant (see _mergeRecordStr). New nodes, deletions and everything
  // else stay in the one multi-path update.
  const txs = [];
  Object.keys(nodes).forEach(n => {
    if (prev[n] === nodes[n]) return;
    // The new value is passed too: whether a player may write a note depends
    // on whose note it is, which only the content says.
    if (restrict && !restrict(n, prev, nodes[n])) return;
    const ro = (prev[n] != null && spec.recordOpts) ? spec.recordOpts(n) : null;
    if (ro) txs.push({ n, base: prev[n], mine: nodes[n], ro });
    else updates[_baseOf(spec) + '/' + n] = nodes[n];
    applied[n] = nodes[n];
  });
  Object.keys(prev).forEach(n => {
    if (n in nodes) return;
    // A player never deletes. Their absent node means "I don't know about it",
    // not "remove it" — only the DM can actually remove anything. The one
    // exception is a domain that says otherwise for a specific node: a
    // player's OWN note, which they deleted on purpose (see notes below).
    if (restrict && !(spec.playerDeletable && spec.playerDeletable(n, prev))) return;
    updates[_baseOf(spec) + '/' + n] = null;
    delete applied[n];
  });
  // A node that turns into a folder of nodes, or back (the drawings moving to
  // one entry per stroke): deleting the old one in the same update as writing
  // the new is refused outright, since one path contains the other. The write
  // replaces it anyway, so the deletion goes.
  const upPaths = Object.keys(updates);
  upPaths.forEach(p => {
    if (updates[p] !== null) return;
    if (upPaths.some(q => q !== p && updates[q] !== null && (q.indexOf(p + '/') === 0 || p.indexOf(q + '/') === 0))) delete updates[p];
  });
  if (!Object.keys(updates).length && !txs.length) return Promise.resolve(true);
  // Optimistic cache update — the echo snapshot must match the cache so it
  // gets recognized and skipped. Rolled back on failure so a retry re-diffs.
  // A transaction that had to merge lands as a value different from this,
  // and the listener applies it like any other update.
  _entityCache[k] = applied;
  _entityPending[k] = prev;
  const jobs = [];
  if (Object.keys(updates).length) jobs.push(_fbDb.ref().update(updates));
  txs.forEach(t => jobs.push(_fbDb.ref(_baseOf(spec) + '/' + t.n).transaction(cur => {
    // Gone from the server: someone removed it. Don't bring it back.
    if (cur == null) return undefined;
    if (typeof cur !== 'string') cur = JSON.stringify(cur);
    if (cur === t.base || cur === t.mine) return t.mine;
    return _mergeRecordStr(t.base, t.mine, cur, t.ro);
  })));
  return Promise.all(jobs).then(() => {
    delete _retryCounts[k];
    if (_entityPending[k] === prev) delete _entityPending[k];
    return true;
  }).catch(err => {
    _entityCache[k] = prev;
    if (_entityPending[k] === prev) delete _entityPending[k];
    // Refused for a format the rules don't know yet: say it the old way.
    if (spec.denied && spec.denied(err, Object.keys(updates))) return _flushEntityKey(k);
    const n = (_retryCounts[k] || 0) + 1;
    _retryCounts[k] = n;
    if (n <= _MAX_RETRIES){
      _dirtyKeys.add(k);
      const delay = Math.min(5000, 300 * Math.pow(2, n - 1)) + Math.random() * 300;
      setTimeout(_flushDirtyKeys, delay);
      console.warn('[realtime] Entity push failed for ' + k + ' (retry ' + n + '/' + _MAX_RETRIES + ')', err);
    } else {
      console.error('[realtime] Entity push gave up for ' + k, err);
      delete _retryCounts[k];
      if (typeof showToast === 'function') showToast('Live sync failed — your last change may not have reached other players');
    }
    return false;
  });
}

function _applyEntitySnapshot(k, snapVal){
  const spec = _ENTITY_KEYS[k];
  const serverNodes = _flattenEntitySnap(snapVal);
  if (spec.onServer) spec.onServer(serverNodes);
  const prevCache = _entityCache[k] || {};
  const sNames = Object.keys(serverNodes);
  if (sNames.length === Object.keys(prevCache).length && sNames.every(n => serverNodes[n] === prevCache[n])){
    return; // echo of our own push, or no-op
  }
  if (_entityPending[k] && _sameNodes(serverNodes, _entityPending[k])) return;   // a refused write played back
  // Per-key hold-off: don't apply while the user is mid-gesture (dragging a
  // token, drawing, painting fog) — replacing the map under a gesture loses
  // it. The snapshot used to be DROPPED here on the promise that "the next
  // event or the focus refresh reconciles", and neither was reliable: nothing
  // may change again for minutes, and the focus refresh read the wrong path
  // for every entity key. Whatever the other device did stayed missing on
  // this screen. Now the newest held snapshot is applied the moment the
  // gesture ends — within 50ms, so before this device's own 300ms push, which
  // means the push carries the merged result instead of overwriting theirs.
  if (spec.holdOff && spec.holdOff()){
    _heldSnaps[k] = snapVal;
    if (!_holdTimer) _holdTimer = setTimeout(_retryHeldSnaps, 50);
    return;
  }
  // A newer snapshot supersedes any held one.
  delete _heldSnaps[k];
  // Entity-level merge: keep OUR locally-pending entity changes (dirty key,
  // not yet flushed), take the server's version of everything else. This is
  // the step-2 payoff — a peer's goblin damage and our token move both land.
  const norm = spec.normalize || (x => x);
  let merged = norm({...serverNodes});
  if (_dirtyKeys.has(k)){
    try {
      const localNodes = spec.explode(localStorage.getItem(k) || 'null');
      const baseNodes = norm(prevCache);
      new Set([...Object.keys(localNodes), ...Object.keys(baseNodes)]).forEach(n => {
        const base = baseNodes[n], mine = localNodes[n], theirs = merged[n];   // read before this n is written
        if (mine === base) return;                 // we did not touch this node
        // Both sides changed the same node. Taking ours wholesale is right
        // for a token — one object, one owner, last write wins — and wrong
        // for a list several people append to at once. The battle map
        // drawings are one array in one node and both the DM and the players
        // write it, so two people drawing at the same moment meant whoever
        // pushed last erased the other one strokes.
        if (theirs !== base && typeof spec.mergeNode === 'function'){
          try {
            const m = spec.mergeNode(n, base, mine, theirs);
            if (m !== undefined){ merged[n] = m; return; }
          } catch(e){ _diag('merge node ' + k + '/' + n, e); }
        }
        // A record (one character, one creature, one token) both sides
        // changed: field by field, counters combined. See _mergeRecordStr.
        const ro = spec.recordOpts ? spec.recordOpts(n) : null;
        if (ro && theirs !== base && base !== undefined && mine !== undefined && theirs !== undefined){
          merged[n] = _mergeRecordStr(base, mine, theirs, ro);
          return;
        }
        if (mine === undefined) delete merged[n];
        else merged[n] = mine;
      });
    } catch(e){ _diag('entity merge ' + k, e); }
  }
  _entityCache[k] = serverNodes;
  // (a phone that stops concentrating: nothing is saved here, so no spell's
  // area was taken off)
  if (typeof sktSweepSoon === 'function') sktSweepSoon(400);
  let assembled;
  // A throw here silently discards the ENTIRE remote update for this key —
  // the most consequential swallow in the file, and previously invisible.
  try { assembled = spec.assemble(merged); } catch(e){ _diag('assemble ' + k, e); return; }
  if (assembled === localStorage.getItem(k)){
    // Nothing to WRITE — but that does not mean nothing to DRAW. Two windows
    // of one browser share localStorage: when the DM window changes HP, the
    // player window on the TV finds the new value already stored by the time
    // Firebase delivers it. Returning here left that window showing the old
    // HP, the old token position, the old turn — measured: HP 61 -> 54 in the
    // other window, still 61 here, with postApply never run. The server
    // differed from what this window had last seen (the echo check above
    // passed), so this window has not drawn it yet. Draw it.
    spec.postApply();
    return;
  }
  _remoteUpdate = true;
  try { localStorage.setItem(k, assembled); } finally { _remoteUpdate = false; }
  spec.postApply();
}

// ─── Intercept localStorage writes ────────────────────────────────────────────
// Any panel that calls localStorage.setItem('skt-*', ...) marks that key dirty
// and schedules a debounced push of only the dirty keys.
function _patchLocalStorage() {
  const _orig = Storage.prototype.setItem;
  Storage.prototype.setItem = function(key, value) {
    // No-op writes (byte-identical value) neither store nor mark dirty.
    // save() serializes all four state domains on every call — this check
    // is what makes only the domain(s) that actually CHANGED sync out.
    if (SKT_SYNC_KEYS.includes(key) && this.getItem(key) === String(value)) return;
    _orig.call(this, key, value);
    if (!_remoteUpdate && SKT_SYNC_KEYS.includes(key) && _fbDb) {
      _dirtyKeys.add(key);
      clearTimeout(_pushTimer);
      _pushTimer = setTimeout(_flushDirtyKeys, 300);
    }
  };
}

// Push only the keys that changed. Originally used a single multi-path
// `update()` call but at least one Firebase configuration delivers the
// child-path `on('value')` listener inconsistently when the change comes
// from a multi-path update. Per-key `set()` is one extra HTTP round-trip
// per dirty key but reliably wakes each path's listener.
// Retry state keyed by sync key. Tracks how many attempts have been made
// for each in-flight push so we don't loop forever on a persistent failure
// (auth expired, server unreachable). Capped at MAX_RETRIES — after that
// the key sits dirty again and the next user write re-enqueues it.
const _retryCounts = {};
const _MAX_RETRIES = 4;
// Returns a promise resolving to an array of per-key booleans (true = the
// value reached the server). Fire-and-forget callers ignore it.
// Whole keys only a DM authors. The entity layer expresses this per-node
// with playerWritable; this is the same rule for the keys that sync whole,
// and until now no whole key was both DM-authored and mounted in the player
// view, so there was nothing to express it against.
const _DM_ONLY_KEYS = new Set(['skt-time-v1', 'skt-weather-v2', 'skt-handouts-v1', 'skt-quests-v1', 'skt-factions-v1', 'skt-homebrew-v1']);
// Keys a player's device never needs and must not hold: the DM's own plans.
// Every device listened to every key, so the encounters being built — and
// their notes ("the kraken priest stays in the water") — sat in each
// player's phone's storage (measured: both phones had them within 6 s).
// No phone panel shows them. A phone neither listens for these nor sends
// them; a second DM screen still gets them.
// The saved maps too: a phone has no use for them, and they are the DM's
// (hidden monsters, maps not reached yet, names like "the ambush").
const _DM_PRIVATE_KEYS = new Set(['skt-enc-v1', 'skt-battlemap-saved-v1']);
function _notForThisDevice(k){ return _DM_PRIVATE_KEYS.has(k) && _isPlayerMode(); }

// Push one whole key; resolves to the value the server ended up holding.
//
// A plain set() was last-writer-wins. The three-way merge below only runs
// when another device's update lands while ours is still unsent, so two
// devices that had BOTH already pushed simply overwrote each other — two
// players answering the same roll request at the same moment lost one answer
// every time (measured: 3 of 3, two real browsers on Firebase). A transaction
// merges at write time instead: Firebase hands us what the server holds, and
// if someone changed it since our base we merge their change with ours, the
// same merge that runs on receive. Atomic keys keep a plain set — merging
// them field by field is the wrong answer (see _ATOMIC_KEYS).
function _pushWholeKey(k, val){
  const ref = _fbDb.ref(_wholePath(k));
  if (val == null || _ATOMIC_KEYS.has(k) || typeof ref.transaction !== 'function'){
    return ref.set(val != null ? val : null).then(() => val);
  }
  // The base is what the server held when we made our change — taken now,
  // not read on each pass. Another device's write arriving mid-push moves
  // _lastServer onto THEIR value, and a retry that compared against it saw
  // "unchanged since base" and wrote our stale copy over their answer.
  const base = _lastServer[k];
  return ref.transaction(cur => {
    if (cur != null && typeof cur !== 'string'){ try { cur = JSON.stringify(cur); } catch(e){ return val; } }
    // Null on the first pass is the SDK's empty cache, not the server: write
    // ours, and Firebase re-runs this with the real value if it differs.
    if (cur == null || cur === val || cur === base) return val;
    return _mergeJsonStr(base, val, cur, k);
  }, null, false).then(r => {
    if (!r || !r.committed) throw new Error('transaction not committed');
    const v = r.snapshot ? r.snapshot.val() : val;
    return v == null ? null : (typeof v === 'string' ? v : JSON.stringify(v));
  });
}

// One write at a time per whole key. A second change sent while the first was
// still on its way took as its base what the server held BEFORE the first, so
// the merge counted the first change again: on a slow connection, 100 gp,
// spend 10, then two coppers came out 70 gp 3 cp (measured, Firebase, 0.7 s
// answers). The next waits for the answer, and starts from what it says. The
// split keys don't need this: their base moves the moment they push.
const _wholeInFlight = new Set();
function _flushDirtyKeys() {
  if (!_fbDb || _dirtyKeys.size === 0) return Promise.resolve([]);
  const keys = Array.from(_dirtyKeys);
  _dirtyKeys.clear();
  return Promise.all(keys.map(k => {
    // Entity keys diff per-node and multi-path update() instead of pushing
    // the whole string.
    if (_ENTITY_KEYS[k]) return _flushEntityKey(k);
    // A player device holds these because it displays them, not because it
    // may change them. Without this its copy is pushed back like any other
    // client, so a phone that was briefly behind would rewind the table
    // clock. The panels are read-only over there, but a stale local copy
    // does not need a click to be pushed.
    if (_DM_ONLY_KEYS.has(k) && _isPlayerMode()) return Promise.resolve(true);
    if (_notForThisDevice(k)) return Promise.resolve(true);
    if (_wholeInFlight.has(k)){ _dirtyKeys.add(k); return Promise.resolve(true); }
    const val = localStorage.getItem(k);
    _wholeInFlight.add(k);
    // Remember exactly what we pushed so the listener can drop the one echo
    // that comes back to us. (Don't use a `localStorage===fbVal` check for
    // this — same-browser tabs share localStorage, which would falsely
    // suppress legitimate cross-tab updates.)
    //
    // Multiset: increment a counter per (key, value) pair. When the echo
    // for that exact value lands, we decrement; only when the counter hits
    // zero do we delete the entry. Two rapid flushes for the same key with
    // DIFFERENT values both get tracked; each echo matches the one it
    // carries. (The old single-string design overwrote the entry on the
    // second flush, causing the first echo to slip through and clobber
    // the second flush's value — silent data loss.)
    const norm = val != null ? val : '__null__';
    if (!_justWrote[k]) _justWrote[k] = new Map();
    _justWrote[k].set(norm, (_justWrote[k].get(norm) || 0) + 1);
    return _pushWholeKey(k, val).then(committed => {
      // Success — clear retry counter so a future failure starts fresh.
      delete _retryCounts[k];
      _lastServer[k] = committed;   // the server now holds this; base for next merge
      // The server took a merge of ours and someone else's, not our bytes —
      // or took ours while another device's write, landing mid-push, had
      // already replaced our copy on this screen (and our echo would then be
      // swallowed as our own, leaving this device on their value). Either
      // way: drop the echo we were expecting and show what the server holds.
      // Firebase raises no event when a merge equals what the node had.
      if (committed !== val || localStorage.getItem(k) !== committed){
        const pend = _justWrote[k];
        if (pend){
          const c = pend.get(norm) || 0;
          if (c > 1) pend.set(norm, c - 1);
          else { pend.delete(norm); if (pend.size === 0) delete _justWrote[k]; }
        }
        if (localStorage.getItem(k) !== committed) _applyRemoteKey(k, committed);
      }
      return true;
    }).catch((err) => {
      // The push never landed, so no echo is coming for it — take the entry
      // back out of the echo multiset. Left in, it suppresses a LATER
      // legitimate update that happens to carry the same bytes, and that is
      // a real desync rather than a wasted entry: push V, fail, edit locally
      // to X, then another device sets it back to V — we drop their update
      // as our own echo and sit on X while the table is on V. A retry
      // re-registers it, so the bookkeeping stays honest either way.
      const pend = _justWrote[k];
      if (pend){
        const c = pend.get(norm) || 0;
        if (c > 1) pend.set(norm, c - 1);
        else { pend.delete(norm); if (pend.size === 0) delete _justWrote[k]; }
      }
      // Re-mark the key dirty + bump retry counter so the next debounce tick
      // (300ms) tries again. After _MAX_RETRIES attempts give up silently
      // rather than spinning. The next user edit re-enqueues it.
      const n = (_retryCounts[k] || 0) + 1;
      _retryCounts[k] = n;
      if (n <= _MAX_RETRIES){
        _dirtyKeys.add(k);
        // Exponential-ish backoff: 300ms × 2^(n-1) capped at 5s, plus up to
        // 300ms of random jitter so multiple tabs hitting the same outage
        // don't all retry in lockstep and re-trigger it together.
        const delay = Math.min(5000, 300 * Math.pow(2, n - 1)) + Math.random() * 300;
        setTimeout(_flushDirtyKeys, delay);
        console.warn('[realtime] Push failed for ' + k + ' (retry ' + n + '/' + _MAX_RETRIES + ' in ' + Math.round(delay) + 'ms)', err);
      } else {
        console.error('[realtime] Push gave up for ' + k + ' after ' + _MAX_RETRIES + ' retries', err);
        delete _retryCounts[k];
        if (typeof showToast === 'function') showToast('Live sync failed — your last change may not have reached other players');
      }
      return false;
    }).finally(() => {
      _wholeInFlight.delete(k);
      // what changed meanwhile goes now, from the base the answer gave
      if (_dirtyKeys.has(k)){ clearTimeout(_pushTimer); _pushTimer = setTimeout(_flushDirtyKeys, 30); }
    });
  }));
}

// ─── Apply one incoming remote key ────────────────────────────────────────────
// Called per-listener when a single sync key changes on the server. Only the
// panels that depend on that key get refreshed.
// ============================================================
// THREE-WAY MERGE for whole-key JSON domains
// ============================================================
// Entity-split keys merge per record because _applyEntitySnapshot has a base
// to diff against (_entityCache). The whole-key domains had no base, so the
// only thing the code could do when both sides changed was ask the user which
// copy to throw away — and for the collision that actually happens (two people
// editing different parts of the same blob) neither answer was right.
//
// _lastServer gives those keys the same base, so they can merge instead of
// asking. Structural, not textual: recurse objects per field, match records by
// id, treat scalar arrays as sets.
const _lastServer = {};   // key -> last value we know the server held

// Keys whose value is ONE indivisible fact. Field-wise merging is not just
// unnecessary for these, it is wrong: it can assemble a record that neither
// side ever held.
//
// skt-prompt-v1 is the whole of it today. A reaction prompt is one question
// and one answer, bound together. The DM rolls a second attack, which clears
// the prompt and publishes p2, at the moment a player taps their answer to
// p1 — merge the two and `id` comes from the server (p2, it changed) while
// `answer` comes from us (the server's is still null, so ours looks like the
// only edit). The result is question p2 carrying p1's answer, and the DM's
// staleness guard cannot see it: it compares p.id against _promptId, and the
// id says p2. It would spend the wrong character's reaction against an attack
// aimed at somebody else.
//
// skt-shop-v1 is the same argument with a different surface. A shop is one
// GENERATED thing — name, keeper, tone, aesthetic, quirks and stock all come
// out of a single roll — so a regeneration replaces all of it at once. Merging
// it field-wise mixes two shops, and here it does so badly: a shop may
// legitimately stock two "Splint Armor", duplicate keys make the inventory
// unkeyable, and an array the merge cannot key resolves wholesale to the
// remote copy. So a regenerated shop keeps its new keeper and name while
// silently reverting to the OLD stock. Measured on the live shop, not
// theorised: 18 items, "Splint Armor" twice.
//
// Atomic keys take the remote value whole, which is what both keys did before
// merging existed. Add a key here when its fields are only meaningful
// together.
//
// Known and left alone: skt-settings-v1.healthTiers is six anonymous records,
// so it degrades the same way — but only when BOTH sides edit it (otherwise
// base===mine or base===theirs short-circuits first), it is one sub-array of
// an otherwise well-merging key, and two people retuning health tiers at the
// same instant is not a thing that happens.
// skt-time-v1 is one instant expressed as six numbers. Field-merging it
// takes the hour from one device and the day from another and produces a
// moment neither device ever held — and unlike a mixed-up shop, nothing
// downstream can tell. skt-weather-v2 is the same shape of problem: a rolled
// result whose fields only describe one sky together.
const _ATOMIC_KEYS = new Set(['skt-prompt-v1', 'skt-shop-v1',
                              'skt-time-v1', 'skt-weather-v2']);

function _idOf(o){
  if (!o || typeof o !== 'object' || Array.isArray(o)) return null;
  if (o.id != null) return 'id:' + o.id;
  if (o.name != null) return 'name:' + o.name;
  return null;
}
function _isPlainObj(v){ return v !== null && typeof v === 'object' && !Array.isArray(v); }
// An array we can merge element-wise: every entry is a record with a stable
// identity. Mixed or anonymous arrays (settings.healthTiers) fail this and
// fall back to whole-value resolution, which is the honest answer for them.
// The same record on both sides, a counter moved the same way on each: two
// changes, not one seen twice — each player claimed one of five potions, and
// three are left, not four. As the coins already were: both spend 10, 20 is
// gone. (The whole value is never merged with itself: both write paths stop
// first when the two sides are the same, so only a record inside a list that
// otherwise differs gets here.)
function _bothCounted(base, mine, baseKnown, opts){
  if (!baseKnown || !opts || !opts.delta || !_isPlainObj(base) || !_isPlainObj(mine)) return false;
  for (const k of opts.delta) if (typeof base[k] === 'number' && typeof mine[k] === 'number' && base[k] !== mine[k]) return true;
  return false;
}
function _keyedArray(a){
  if (!Array.isArray(a) || !a.length) return null;
  const ids = a.map(_idOf);
  if (ids.some(x => x == null) || new Set(ids).size !== ids.length) return null;
  return ids;
}
function _allScalars(a){
  return Array.isArray(a) && a.every(v => v === null || typeof v !== 'object');
}
const _eq = (a, b) => JSON.stringify(a === undefined ? null : a) === JSON.stringify(b === undefined ? null : b);

// Returns the merged value.
//
// `baseKnown` decides who wins a leaf both sides genuinely changed, and it has
// to be THEIRS whenever we can tell. "Mine wins" is symmetric — both clients
// keep their own copy, and since a merge that keeps something of ours re-marks
// the key dirty, both re-push on every exchange and never converge. Two tabs
// sat on gp 20 and gp 30 will trade writes forever. Preferring the remote value
// is the one answer both sides compute identically: it converges in a single
// exchange, and because the result then equals what the server already holds,
// neither side pushes at all.
//
// The exception is a base we never had (first sync of the session, edits made
// offline). There we cannot tell what either side changed, and defaulting to
// theirs would throw the local work away — so mine wins. That is a one-shot:
// applying the update records a base, so the next exchange resolves normally.
// `opts` carries the RECORD rules (see _mergeRecordStr) down the recursion;
// whole-key merges pass nothing and behave exactly as before.
function _merge3(base, mine, theirs, baseKnown, opts){
  if (_eq(mine, theirs) && !_bothCounted(base, mine, baseKnown, opts)) return theirs;
  if (baseKnown){
    if (_eq(base, mine))   return theirs;   // we didn't touch it
    if (_eq(base, theirs)) return mine;     // they didn't touch it
  }

  // Both sides changed. Try to push the decision down a level.
  if (_isPlainObj(mine) && _isPlainObj(theirs)){
    const b = _isPlainObj(base) ? base : {};
    const out = {};
    const keys = new Set([...Object.keys(b), ...Object.keys(mine), ...Object.keys(theirs)]);
    // Fields that only mean something together (a token's x and y): whoever
    // changed the group supplies all of it, so a creature is never put at
    // one person's x and another's y.
    const grouped = new Set();
    ((opts && opts.groups) || []).forEach(g => {
      if (!g.some(k => keys.has(k))) return;
      const chM = g.some(k => !_eq(b[k], mine[k])), chT = g.some(k => !_eq(b[k], theirs[k]));
      const from = (chM && chT) ? (opts.tie === 'mine' ? mine : theirs) : chM ? mine : theirs;
      g.forEach(k => { grouped.add(k); if (k in from) out[k] = from[k]; });
    });
    keys.forEach(k => {
      if (grouped.has(k)) return;
      const inB = k in b, inM = k in mine, inT = k in theirs;
      if (inB && !inM) return;             // I deleted the field
      if (inB && !inT) return;             // they deleted it
      if (!inM) { out[k] = theirs[k]; return; }
      if (!inT) { out[k] = mine[k];   return; }
      // A counter both sides moved (HP, temp HP): apply BOTH changes. Writing
      // either side's final number throws the other side's change away — 30
      // HP, the DM hits for 10 while the player heals 5, and the result was
      // 20 or 35 depending on whose write landed last. It is 25.
      if (opts && opts.delta && opts.delta.has(k) && inB
          && typeof b[k] === 'number' && typeof mine[k] === 'number' && typeof theirs[k] === 'number'
          && !_eq(b[k], mine[k]) && !_eq(b[k], theirs[k])){
        let v = theirs[k] + (mine[k] - b[k]);
        // Never below zero, and never above max HP unless a side was already
        // over it (Aid, Heroes' Feast) — two heals must not overfill.
        if (k === 'hp' && typeof mine.hpMax === 'number'){
          v = Math.min(v, Math.max(mine.hpMax, mine[k], theirs[k]));
        }
        out[k] = Math.max(0, v);
        return;
      }
      out[k] = _merge3(b[k], mine[k], theirs[k], baseKnown, opts);
    });
    return out;
  }

  const mIds = _keyedArray(mine), tIds = _keyedArray(theirs);
  if (mIds && tIds){
    const bIds = _keyedArray(base) || [];
    const bAt = {}, mAt = {}, tAt = {};
    bIds.forEach((id, i) => bAt[id] = base[i]);
    mIds.forEach((id, i) => mAt[id] = mine[i]);
    tIds.forEach((id, i) => tAt[id] = theirs[i]);
    const out = [], seen = new Set();
    // Their order is the spine; records only I have are appended. Keeps a
    // reorder on either side from scrambling the list.
    tIds.forEach(id => {
      seen.add(id);
      const inB = id in bAt, inM = id in mAt;
      if (inB && !inM) return;             // I deleted this record
      out.push(inM ? _merge3(bAt[id], mAt[id], tAt[id], baseKnown, opts) : tAt[id]);
    });
    mIds.forEach(id => {
      if (seen.has(id)) return;
      if (id in bAt) return;               // they deleted it
      out.push(mAt[id]);                   // I added it
    });
    return out;
  }

  if (_allScalars(mine) && _allScalars(theirs)){
    // Set semantics — this is what the hidden-source lists and the shared
    // panel list actually are. Two people hiding different books both stick.
    const b = _allScalars(base) ? base : [];
    const bs = new Set(b), ms = new Set(mine), ts = new Set(theirs);
    const keep = v => (bs.has(v) ? (ms.has(v) && ts.has(v)) : (ms.has(v) || ts.has(v)));
    const out = [];
    theirs.forEach(v => { if (keep(v) && !out.includes(v)) out.push(v); });
    mine.forEach(v => { if (keep(v) && !out.includes(v)) out.push(v); });
    return out;
  }

  // Shapes disagree, an array with no stable identity, or two scalars that
  // both moved. Deterministic tiebreak — see baseKnown above. A record merge
  // asks for MINE: it runs either at write time (mine is the later write) or
  // inside our own unsent window (mine is the newer action), and the entity
  // layer converges without the tiebreak's help — see _mergeRecordStr.
  if (opts && opts.tie === 'mine') return mine;
  return baseKnown ? theirs : mine;
}

// ── Record merge (combatants, characters, tokens) ────────────────────────────
// Each of these syncs as ONE node holding the whole record, and both sides of
// a collision used to resolve to one side's whole record: the DM damages Zoey
// while her player marks a condition, and one of the two was gone. Merged
// field by field instead, with counters combined as changes.
//
// Used in two places: when a remote update lands inside our unsent window
// (_applyEntitySnapshot), and at WRITE time inside a Firebase transaction
// (_flushEntityKey), against whatever the server holds at that instant — the
// case the first cannot see, when the other device's write reached the server
// after our last snapshot but before ours.
//
// No convergence loop: the transaction writes the merged value itself, and a
// receive-side merge leaves the key dirty so the result is pushed and the
// other device takes it as a plain update.
const _REC_HP = { delta: new Set(['hp', 'tempHp']), tie: 'mine' };
// (a token's feet walked this turn come with the move that walked them)
// (…and the moves it can take back)
const _REC_TOKEN = { groups: [['x', 'y', 'mv', 'mvBack']], tie: 'mine' };
function _mergeRecordStr(baseStr, mineStr, theirsStr, opts){
  let base, mine, theirs;
  try { base = JSON.parse(baseStr); mine = JSON.parse(mineStr); theirs = JSON.parse(theirsStr); }
  catch(e){ return mineStr; }
  if (!_isPlainObj(base) || !_isPlainObj(mine) || !_isPlainObj(theirs)) return mineStr;
  try { return JSON.stringify(_merge3(base, mine, theirs, true, opts)); }
  catch(e){ _diag('record merge', e); return mineStr; }
}

// String wrapper. Any parse failure falls back to the remote value: the server
// copy is the one every other client already has, so converging on it beats
// keeping unparseable local bytes.
// Whole keys whose fields are counters: both sides' changes are applied, as
// a combatant's hit points are. The party's coins: the DM adds 50 gp while a
// player spends 10, and one of the two was lost (100 → 90, not 140). And a
// loot item's quantity: the DM sells one of three potions while a player
// uses two — none left, where one side's change used to be lost (1 left).
const _WHOLE_MERGE = { 'skt-loot-v1': { delta: new Set(['cp', 'sp', 'ep', 'gp', 'pp', 'qty']) } };
// The saved maps, two devices' lists made one. Each device kept its own, so
// the server's copy arriving would have replaced a list the server had never
// seen — a laptop's saved maps gone the first time a second screen synced.
// So: every map either side has, the newer copy of one both have; a map
// deleted anywhere (`gone`: id → when) stays deleted, and isn't brought back
// by a device that still had it. Newest first, at most 40, as the library
// keeps them; the same answer from either side, so the two settle at once.
const SKT_SAVED_MAPS_MAX = 40, SKT_SAVED_GONE_MAX = 300, SKT_SAVED_BYTES_MAX = 1900000;
function sktMergeSavedMaps(aStr, bStr){
  const read = s => { try { const d = s ? JSON.parse(s) : null; return { saved: Array.isArray(d && d.saved) ? d.saved : [], gone: (d && d.gone && typeof d.gone === 'object' && !Array.isArray(d.gone)) ? d.gone : {} }; } catch(e){ return { saved: [], gone: {} }; } };
  const A = read(aStr), B = read(bStr);
  const gone = {};
  [A.gone, B.gone].forEach(g => Object.keys(g).forEach(id => { const t = +g[id] || 0; if (!(id in gone) || t > gone[id]) gone[id] = t; }));
  const by = new Map();
  A.saved.concat(B.saved).forEach(m => {
    if (!m || !m.id || gone[m.id] != null) return;
    const o = by.get(m.id);
    if (!o || (+m.ts || 0) > (+o.ts || 0)) by.set(m.id, m);
  });
  const saved = [...by.values()].sort((p, q) => ((+q.ts || 0) - (+p.ts || 0)) || String(p.id).localeCompare(String(q.id)));
  // (over the cap, or too big for one database value: the oldest go, and are gone everywhere)
  while (saved.length > SKT_SAVED_MAPS_MAX || (saved.length > 1 && JSON.stringify(saved).length > SKT_SAVED_BYTES_MAX)){
    const x = saved.pop(); gone[x.id] = Date.now();
  }
  const ids = Object.keys(gone).sort((p, q) => (gone[q] - gone[p]) || p.localeCompare(q)).slice(0, SKT_SAVED_GONE_MAX);
  const g2 = {}; ids.sort().forEach(id => { g2[id] = gone[id]; });
  return JSON.stringify({ saved, gone: g2 });
}
window.sktMergeSavedMaps = sktMergeSavedMaps;
function _mergeJsonStr(baseStr, mineStr, theirsStr, key){
  let mine, theirs, base;
  try { mine = JSON.parse(mineStr); theirs = JSON.parse(theirsStr); }
  catch(e){ return theirsStr; }
  let baseKnown = false;
  try { if (baseStr != null){ base = JSON.parse(baseStr); baseKnown = true; } } catch(e){ baseKnown = false; }
  try { return JSON.stringify(_merge3(base, mine, theirs, baseKnown, key ? _WHOLE_MERGE[key] : undefined)); }
  catch(e){ return theirsStr; }
}

function _applyRemoteKey(key, fbVal) {
  // Defensive: some Firebase configurations auto-decode JSON-looking strings
  // into objects. Re-stringify so the rest of the pipeline always sees a string.
  if (fbVal == null) return;
  if (typeof fbVal !== 'string'){
    try { fbVal = JSON.stringify(fbVal); }
    catch(e){ return; }
  }
  // Echo suppression: if this echo matches a value we recently pushed,
  // drop exactly that one fire. Anything else (cross-tab write, edit from
  // a different client, manual Firebase Console edit) always processes —
  // we can't rely on "localStorage === fbVal" because same-browser tabs
  // share localStorage and that would suppress legitimate updates.
  //
  // Multiset lookup: decrement the counter for this exact value; if zero,
  // remove the entry. Anything still left after this represents in-flight
  // echoes for OTHER values we've also pushed since.
  const pending = _justWrote[key];
  if (pending){
    const norm = fbVal != null ? fbVal : '__null__';
    const count = pending.get(norm) || 0;
    if (count > 0){
      if (count === 1) pending.delete(norm);
      else             pending.set(norm, count - 1);
      if (pending.size === 0) delete _justWrote[key];
      return;
    }
  }

  // Conflict detection: if the local copy is "dirty" (queued for the next
  // flush) AND differs from the incoming remote value, both sides have
  //
  // Only the whole-key domains get here at all. Every entity-split key
  // (combat, battle map, notes, party) is routed to _applyEntitySnapshot by
  // both the live listener and the focus refresh, and merges per record.
  //
  // The battle-map name check below is therefore unreachable today. It is
  // kept as a backstop because that key is the one where getting this wrong
  // does the most damage: both sides write it on every token drag and fog
  // stroke, so the 300ms dirty window is hit constantly during play.
  //
  // Both sides changed this key inside that window. There is no need to ask
  // which copy to keep — with _lastServer as the base we can work out what
  // each side actually did and apply both. If the merge contributes anything
  // of ours, the key stays dirty so the result propagates and the other
  // client converges on it; if it comes out identical to the server's copy we
  // had nothing to add, and the flag is cleared (below) so we don't push bytes
  // the node already holds.
  let applyVal = fbVal, mergedOurs = false;
  if (key === 'skt-battlemap-saved-v1'){
    const localVal = localStorage.getItem(key);
    if (localVal != null && localVal !== fbVal){
      applyVal = sktMergeSavedMaps(localVal, fbVal);
      mergedOurs = (applyVal !== fbVal);
    }
  } else if (_dirtyKeys.has(key) && key !== 'skt-battlemap-v1' && !_ATOMIC_KEYS.has(key)){
    const localVal = localStorage.getItem(key);
    if (localVal != null && localVal !== fbVal){
      applyVal = _mergeJsonStr(_lastServer[key], localVal, fbVal, key);
      mergedOurs = (applyVal !== fbVal);
    }
  }

  // try/finally, like the other two sites. This one was bare, and the flag it
  // sets gates the dirty-marking hook in _patchLocalStorage — so a throw here
  // leaves _remoteUpdate stuck true and NOTHING this client does is ever
  // marked dirty again. Not notes, not combat, not the map: every local
  // change stops reaching the table, silently, for the rest of the session.
  // setItem throwing is not hypothetical either; quota is the realistic case
  // and this app already carries warnStorageFailure because it happens.
  _remoteUpdate = true;
  try {
    localStorage.setItem(key, applyVal);
  } catch(e){
    _diag('apply ' + key, e);
    if (typeof warnStorageFailure === 'function') warnStorageFailure('incoming ' + key, e);
    return;                       // finally still clears the flag
  } finally {
    _remoteUpdate = false;
  }

  // localStorage now byte-matches what the server holds, so a queued push for
  // this key has nothing left to send, so clear the dirty flag.
  //
  // Leaving it set is not merely a wasted write. The flush pushes bytes the
  // node already holds, Firebase raises no value event for an unchanged set,
  // so nothing ever consumes the _justWrote entry that push registered. That
  // entry then swallows the next genuine remote update carrying those same
  // bytes: the table goes V -> W -> V and this device applies W, drops the
  // return to V as its own echo, and sits on W for the rest of the session.
  //
  // Reachable whenever a remote value lands inside the 300ms dirty window
  // holding what we were about to send — two people making the same change,
  // or the DM window and the player window on one machine, which share
  // localStorage and both push.
  // Base for the next merge is what the SERVER holds, not what we just wrote.
  _lastServer[key] = fbVal;

  if (mergedOurs){
    // The merge kept something of ours, so the server's copy is now stale.
    // Push the result rather than leaving the two sides different.
    _dirtyKeys.add(key);
    clearTimeout(_pushTimer);
    _pushTimer = setTimeout(_flushDirtyKeys, 100);
  } else {
    _dirtyKeys.delete(key);
  }

  // The split state keys back the global `state` object — re-read just the
  // domain that changed (a party update no longer re-parses combat/shop/
  // settings, and vice versa).
  const _STATE_DOMAINS = {'skt-party-v1':'party','skt-combat-v1':'combat','skt-shop-v1':'shop','skt-settings-v1':'settings','skt-prompt-v1':'prompt'};
  if (_STATE_DOMAINS[key]) loadDomain(_STATE_DOMAINS[key], { remote: true });

  // A reaction prompt travels both ways: the DM raises it, a player answers
  // it, the DM applies the answer. Both ends are told the moment it changes.
  if (key === 'skt-prompt-v1'){
    if (typeof paRender === 'function') paRender();
    try { panelDefs.turnview && panelDefs.turnview._onPromptChange(); } catch(e){ _diag('prompt', e); }
    return;
  }

  // Shared-panels list is its own little world — apply it to the player tab
  // by mounting/unmounting panels, and refresh the DM tab's share toggles.
  if (key === 'skt-shared-panels-v1'){
    try { state.sharedPanels = sktCanonShared(JSON.parse(fbVal) || []); } catch(_){ state.sharedPanels = []; }
    if (typeof _applySharedPanelsToPlayerView === 'function' && document.body.classList.contains('player-mode')){
      _applySharedPanelsToPlayerView();
    }
    // DM tab: nothing to refresh here. Share state moved into the window ⋯
    // menu, which reads state.sharedPanels live each time it opens — the old
    // code probed for a [data-wact="share"] head button that no longer exists.
    return;
  }

  // Hidden-books filter — refresh the global cache that shop / search /
  // bestiary / encounter all read from, and re-render the Books panel if
  // it's mounted so the user sees the new state immediately.
  if (key === 'skt-books-hidden-v1'){
    try {
      const arr = JSON.parse(applyVal) || [];
      if (typeof window.SKT_HIDDEN_SOURCES_REBUILD === 'function') window.SKT_HIDDEN_SOURCES_REBUILD();
      const def = panelDefs && panelDefs.books;
      if (def){
        def._hiddenBooks = new Set(arr);
        if (def._body) def._render();
      }
    } catch(e){ _diag('apply hidden books', e); }
    return;
  }
  // Same handling for hidden adventures.
  if (key === 'skt-adventures-hidden-v1'){
    try {
      const arr = JSON.parse(applyVal) || [];
      if (typeof window.SKT_HIDDEN_SOURCES_REBUILD === 'function') window.SKT_HIDDEN_SOURCES_REBUILD();
      const def = panelDefs && panelDefs.adventures;
      if (def){
        def._hiddenAdventures = new Set(arr);
        if (def._body) def._render();
      }
    } catch(e){ _diag('apply hidden adventures', e); }
    return;
  }

  // A roll request: the phone pops it up (or takes it down), and the DM's
  // screen fills in the answers.
  if (key === 'skt-rollreq-v1'){
    if (typeof paOnRollRequest === 'function'){ try { paOnRollRequest(); } catch(e){ _diag('roll request', e); } }
    if (typeof sktOnRollAnswers === 'function'){ try { sktOnRollAnswers(); } catch(e){ _diag('roll answers', e); } }
  }
  // The game log: the window, the dock badge and the phone's log screen.
  if (key === 'skt-gamelog-v1' && typeof sktLogChanged === 'function'){
    try { sktLogChanged(); } catch(e){ _diag('game log', e); }
  }
  if (key === 'skt-messages-v1' && typeof sktMsgChanged === 'function'){
    try { sktMsgChanged(false); } catch(e){ _diag('messages', e); }
  }
  if (key === 'skt-battlemap-saved-v1' && typeof sktSavedMapsChanged === 'function'){
    try { sktSavedMapsChanged(); } catch(e){ _diag('saved maps', e); }
  }
  if (key === 'skt-quests-v1' && typeof sktQuestsChanged === 'function'){
    try { _sktKeep(() => sktQuestsChanged()); } catch(e){ _diag('quests', e); }
  }
  if (key === 'skt-factions-v1' && typeof sktFactionsChanged === 'function'){
    try { _sktKeep(() => sktFactionsChanged()); } catch(e){ _diag('factions', e); }
  }
  if (key === 'skt-homebrew-v1' && typeof sktHomebrewApply === 'function'){
    try { _sktKeep(() => sktHomebrewApply()); } catch(e){ _diag('homebrew', e); }
  }
  // A handout reaching a phone pops up there (player-app.js).
  if (key === 'skt-handouts-v1' && typeof paOnHandouts === 'function'){
    try { paOnHandouts(); } catch(e){ _diag('handouts', e); }
  }

  const panels = _PANELS_FOR_KEY[key] || [];
  panels.forEach(id => _reloadPanel(id));
  // The temperature follows the clock: the DM's hour moving on warms or
  // cools it here too (only redrawn — the weather itself is the DM's).
  if (key === 'skt-time-v1'){ const W = panelDefs && panelDefs.weather; if (W && W._body && W._data && typeof W._render === 'function'){ try { _sktKeep(() => W._render()); } catch(e){ _diag('weather', e); } } }
  if (key === 'skt-loot-v1'){
    // A closed Loot window kept its old copy and showed it on the next open.
    const L = panelDefs && panelDefs.loot; if (L && !L._body) L._loot = null;
    // The sheet's Inventory tab lists each character's share of it.
    if (typeof CS !== 'undefined' && CS && typeof csRender === 'function'){ try { _sktKeep(() => csRender()); } catch(e){ _diag('sheet loot', e); } }
  }
}

// What's being typed survives the redraw (utils.js sktKeepTyping).
function _sktKeep(fn){ return typeof sktKeepTyping === 'function' ? sktKeepTyping(fn) : fn(); }
// Per-panel reload. Panels that cache data into their own property need a
// remount; panels that read straight from `state` just need a re-render.
function _reloadPanel(id) {
  const def = panelDefs[id];
  // The time and the weather keep their own copy, open or closed: another
  // DM screen's change never showed, and a rest here advanced the clock from
  // the old copy and wrote it back over the newer one.
  if (def && (id === 'time' || id === 'weather')) def._data = null;
  if (!def || !def._body) return;
  // (the Loot window keeps its own field, and follows a row that moved:
  // put back by position, the text landed in the row that took its place)
  if (id !== 'battlemap' && id !== 'loot') return _sktKeep(() => _reloadPanelNow(id, def));
  return _reloadPanelNow(id, def);
}
function _reloadPanelNow(id, def) {

  if (id === 'battlemap') {
    // One applier, shared with the same-browser BroadcastChannel route (see
    // battlemap.applyMapState). This block used to be a second, independent
    // copy of the same logic and the two drifted apart repeatedly — the
    // cross-device path silently missed gridType, fogStrokes, the align
    // offsets, scale and rotation for a long time, and later the BC path was
    // the one missing a geometry check. Whatever the panel learns to handle,
    // both routes now get for free.
    try {
      def.applyMapState(JSON.parse(localStorage.getItem('skt-battlemap-v1') || '{}'),
                        { source: 'firebase' });
    } catch(e) { _diag('apply battlemap', e); }
    return;
  }

  // Cached-into-property panels: clear the cache, re-mount.
  const resets = {
    npclib:    () => { def._npcs = null; },
    loot:      () => { def._loot = null; },
    notes:     () => { def._data = null; },
    bestiary:  () => { def._data = null; },
    encounter: () => { /* mount() always re-reads */ },
    time:      () => {},
    weather:   () => {},
  };
  if (resets[id]) {
    resets[id]();
    def.mount(def._body);
    return;
  }

  // Plain re-render (panels that read from global `state`).
  def._render?.();
}

// ─── Sync indicator ───────────────────────────────────────────────────────────
function _setSyncStatus(state) {
  const el = document.getElementById('sync-status');
  if (!el) return;
  if (state === 'live') {
    el.innerHTML = '<span class="sync-dot live"></span><span>Live</span>';
    el.title = 'Connected — changes sync in real time';
  } else if (state === 'offline') {
    el.innerHTML = '<span class="sync-dot offline"></span><span>Offline</span>';
    el.title = 'No connection — changes saved locally';
  } else {
    el.innerHTML = '<span class="sync-dot"></span><span>Connecting…</span>';
    el.title = '';
  }
  // The chip is rewritten whole on every connection change, so the device
  // count has to be put back each time.
  if (typeof sktPresenceDecorate === 'function') sktPresenceDecorate(el);
}

// ─── Entry point ─────────────────────────────────────────────────────────────

// Local-only escape hatch: `?nosync=1` runs the whole app against localStorage
// and never opens a Firebase connection. It sticks for the tab via
// sessionStorage so in-app navigation (player view, pop-outs) can't silently
// reconnect after the param falls off the URL.
//
// This exists because there was previously NO way to open the app without
// joining the live campaign — and a throwaway browser profile doing exactly
// that once pushed an empty battlemap over the real one. Any local
// development, screenshot, or debugging session should use this.
// `?nosync=0` clears the flag again.
function _syncDisabled() {
  try {
    const q = new URLSearchParams(location.search).get('nosync');
    if (q === '0' || q === 'false') { sessionStorage.removeItem('skt-nosync'); return false; }
    if (q != null && q !== '') sessionStorage.setItem('skt-nosync', '1');
    return sessionStorage.getItem('skt-nosync') === '1';
  } catch(e) {
    // sessionStorage can throw in hardened/private modes — fall back to the
    // URL alone rather than failing open into a live connection.
    return /[?&]nosync=(?!0|false)/.test(location.search);
  }
}

function initRealtime() {
  if (_syncDisabled()) {
    _setSyncStatus('offline');
    console.info('[SKT] nosync — local-only mode, Firebase never contacted. Reload with ?nosync=0 to rejoin the campaign.');
    return;
  }

  // Skip if config hasn't been filled in yet
  if (firebaseConfig.apiKey === 'REPLACE_ME') {
    _setSyncStatus('offline');
    console.info('[SKT] Firebase not configured — running in local-only mode.\nSee js/sync/realtime.js for setup instructions.');
    return;
  }

  // Skip on file:// (Firebase requires http/https)
  if (location.protocol === 'file:') {
    _setSyncStatus('offline');
    console.info('[SKT] Running from file:// — open via a web server for real-time sync.');
    return;
  }

  // The Firebase libraries are fetched here rather than by <script> tags. As
  // tags they sat in front of every one of the app's own scripts, and a
  // deferred script waits for the one before it: a slow or blocked
  // gstatic.com (a VPN, a browser's ad blocker) kept the whole app from
  // starting — no dock, no windows, no error. Now the app starts, the sync
  // dot says "Connecting…", and sync begins when they arrive.
  _setSyncStatus('connecting');
  _rtLoadSdk().then(_rtConnect, err => {
    console.warn('[SKT] the Firebase libraries did not load (' + ((err && err.message) || err) + ') — running offline. Reload to try again.');
    _setSyncStatus('offline');
  });
}

const _RT_SDK = 'https://www.gstatic.com/firebasejs/10.12.2/';
function _rtScript(src){
  return new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = src; s.async = false;
    s.onload = () => res();
    s.onerror = () => rej(new Error('could not load ' + src.split('/').pop()));
    document.head.appendChild(s);
  });
}
// The app library first; the database and auth ones both build on it. Given
// up on after 20 seconds (offline then, until a reload).
function _rtLoadSdk(){
  if (window.firebase && firebase.database && firebase.auth) return Promise.resolve();
  const load = _rtScript(_RT_SDK + 'firebase-app-compat.js')
    .then(() => Promise.all([_rtScript(_RT_SDK + 'firebase-database-compat.js'), _rtScript(_RT_SDK + 'firebase-auth-compat.js')]));
  const late = new Promise((_, rej) => setTimeout(() => rej(new Error('timed out')), 20000));
  return Promise.race([load, late]);
}

function _rtConnect(){
  try {
    // Avoid duplicate init if module is re-loaded
    if (!firebase.apps.length) firebase.initializeApp(firebaseConfig);
    _fbDb = firebase.database();
  } catch(e) {
    console.error('[SKT] Firebase init failed:', e);
    _setSyncStatus('offline');
    return;
  }

  // Anonymous auth (sync redesign step 4). Once the database rules require
  // `auth != null` (see firebase-rules.json), only clients that sign in here
  // can read or write — someone who merely scraped the public config out of
  // this file gets permission-denied. Sign-in failure is NON-fatal: we fall
  // through and run unauthenticated so existing deployments keep working
  // until the Anonymous provider is enabled in the console. Do NOT flip the
  // rules until every device runs this code and the provider is on.
  if (firebase.auth){
    // Start listeners from onAuthStateChanged, NOT from the signInAnonymously
    // promise. Resolving that promise only means `currentUser` is populated —
    // the Realtime Database's websocket may not have been handed the token
    // yet. Listeners attached in that window are rejected with
    // permission_denied, and Firebase NEVER retries a revoked listener, so
    // sync stays dead for the whole page life. onAuthStateChanged fires after
    // the token has propagated. (_startRealtime is idempotent.)
    firebase.auth().onAuthStateChanged(user => {
      if (!user) return;
      console.info('[SKT] signed in anonymously (uid ' + user.uid + ')');
      _startRealtime();
    });
    firebase.auth().signInAnonymously().catch(err => {
      console.warn('[SKT] anonymous sign-in failed (' + (err && err.code) + ') — running unauthenticated. '
        + 'Enable Authentication → Sign-in method → Anonymous in the Firebase console to complete the lockdown.');
      _startRealtime();   // unauthenticated fallback, for pre-lockdown setups
    });
  } else {
    console.warn('[SKT] firebase-auth SDK not loaded — running unauthenticated.');
    _startRealtime();
  }
}

let _realtimeStarted = false;
// Resolves once _startRealtime has run — after sign-in, when reads and writes
// stop being rejected. Anything that needs the database at page load should
// wait on this rather than on a timer: before it, the rules answer
// permission_denied. Never resolves when sync is off, which is correct —
// there is nothing to wait for.
let _rtReadyResolve;
const _rtReady = new Promise(res => { _rtReadyResolve = res; });
window.sktRealtimeReady = function(){ return _rtReady; };
function _startRealtime() {
  if (_realtimeStarted) return; // auth callback + fallback can both land here
  _realtimeStarted = true;
  try { _rtReadyResolve(); } catch(e){}

  _patchLocalStorage();

  // One listener per sync key. A change to one subsystem only re-downloads
  // that subsystem's blob — not the entire dataset. Massive bandwidth win
  // during play, when most edits touch a single key (HP, token positions, etc).
  SKT_SYNC_KEYS.forEach(k => {
    if (_ENTITY_KEYS[k]) return; // handled by the subtree listeners below
    if (_notForThisDevice(k)) return; // the DM's plans: not on a phone
    _attachKeyListener(k);
  });

  // Entity-key subtree listeners.
  Object.keys(_ENTITY_KEYS).forEach(k => _attachEntityListener(k));

  _startRealtimeExtras();
}

// A permission_denied here is FATAL to that listener — Firebase revokes it and
// never retries, so the subsystem silently stops syncing for the rest of the
// page's life. That's exactly what happens if a listener is attached in the
// window between "signed in" and "the database connection has the token", so
// re-attach a couple of times before giving up.
const _listenRetries = {};
function _onListenError(label, path, err, reattach){
  const code = (err && err.code) || '';
  console.error('[SKT] Firebase read error for ' + label + ':', err);
  if (code === 'permission_denied' || code === 'PERMISSION_DENIED'){
    const n = (_listenRetries[label] || 0) + 1;
    _listenRetries[label] = n;
    if (n <= 3){
      const delay = 800 * n;
      console.warn('[SKT] re-attaching listener for ' + label + ' in ' + delay + 'ms (attempt ' + n + '/3)');
      setTimeout(() => { try { reattach(); } catch(e){ _diag('reattach ' + label, e); } }, delay);
      return;
    }
    console.error('[SKT] giving up on ' + label + '. If the database rules require auth, '
      + 'make sure Authentication → Sign-in method → Anonymous is ENABLED in the Firebase console.');
    if (typeof showToast === 'function') showToast('Sync permission denied — check Firebase auth settings');
  }
  _setSyncStatus('offline');
}

function _attachKeyListener(k){
  const path = _wholePath(k);
  _fbDb.ref(path).off();   // drop any revoked listener before re-adding
  _fbDb.ref(path).on('value', snap => {
      if (!snap.exists()){
        // No remote value yet for this key — seed it from local if we have
        // one AND this client may speak for the campaign.
        const local = localStorage.getItem(k);
        if (local != null && _maySeedEmpty()){
          _dirtyKeys.add(k);
          clearTimeout(_pushTimer);
          _pushTimer = setTimeout(_flushDirtyKeys, 100);
        }
        return;
      }
      _applyRemoteKey(k, snap.val());
    }, err => _onListenError(k, path, err, () => _attachKeyListener(k)));
}

// Entity-key subtree listener. The realtime protocol only sends changed
// children over the wire for a subtree value listener, so receive traffic
// is already incremental — we just reassemble locally.
// Whether this page will talk to Firebase at all (state.js asks, at load).
function sktSyncExpected(){
  try { return !_syncDisabled() && firebaseConfig.apiKey !== 'REPLACE_ME'; } catch(e){ return false; }
}

function _attachEntityListener(k){
    const spec = _ENTITY_KEYS[k];
    _fbDb.ref(_baseOf(spec)).off();   // drop any revoked listener before re-adding
    _fbDb.ref(_baseOf(spec)).on('value', snap => {
      // The table has answered: whatever the party is, this device knows it.
      // Cleared before applying, so the redraw that applying does shows it.
      const firstParty = k === 'skt-party-v1' && typeof sktAwaitingSync !== 'undefined' && sktAwaitingSync;
      if (firstParty) sktAwaitingSync = false;
      if (snap.exists()){ _applyEntitySnapshot(k, snap.val()); return; }
      if (firstParty){ sktAwaitingSync = true; sktSyncArrived(); }
      // v2 subtree absent — first client on the new layout. Seed from local
      // if we have data; otherwise fall back to the old whole-key node
      // (written by pre-step-2 clients) and re-push it in v2 form.
      const local = localStorage.getItem(k);
      if (local != null && _maySeedEmpty()){
        _dirtyKeys.add(k);
        clearTimeout(_pushTimer);
        _pushTimer = setTimeout(_flushDirtyKeys, 100);
        return;
      }
      if (!spec.legacyNode) return; // no pre-v2 node ever existed for this key
      // Those nodes are the original tree, from before campaigns existed.
      // Only the campaign that inherited it should ever read them.
      if (typeof sktActiveCampaign === 'function' && sktActiveCampaign() !== 'main') return;
      _fbDb.ref(spec.legacyNode).once('value').then(ls => {
        if (!ls.exists()) return;
        let v = ls.val();
        if (typeof v !== 'string'){ try { v = JSON.stringify(v); } catch(e){ return; } }
        _remoteUpdate = true;
        try { localStorage.setItem(k, v); } finally { _remoteUpdate = false; }
        spec.postApply();
        _dirtyKeys.add(k);
        clearTimeout(_pushTimer);
        _pushTimer = setTimeout(_flushDirtyKeys, 100);
        console.log('[SKT] migrated ' + k + ' from legacy whole-key node into v2 subtree');
      }).catch(()=>{});
    }, err => _onListenError(_baseOf(spec), _baseOf(spec), err, () => _attachEntityListener(k)));
}

// Safety net: when the tab comes back, re-read every sync key once. This
// covers the cases where a long-running on('value') listener missed events
// (background tab throttling, transient connection blips), so the UI never
// sits on stale data after the user comes back to the tab.
//
// Cheap now. Returning to the window fires focus AND visibilitychange, and
// each one used to re-read all nineteen keys and re-apply every whole key
// whether or not it had changed — so alt-tabbing back from a PDF rebuilt the
// NPC Library, the Bestiary and the Loot window from scratch (scroll and all)
// and redrew the tracker twice. Now: once per ten seconds unless forced, and
// a whole key that still holds exactly what this window last had from the
// server is left alone. The per-record keys already skip an unchanged
// snapshot in _applyEntitySnapshot.
const _REFRESH_EVERY_MS = 10000;
let _refreshLast = 0;
function _refreshAll(force, db){
  db = db || _fbDb;
  if (!db) return false;
  const now = Date.now();
  if (!force && now - _refreshLast < _REFRESH_EVERY_MS) return false;
  _refreshLast = now;
  SKT_SYNC_KEYS.forEach(k => {
    if (_ENTITY_KEYS[k]){
      // _baseOf, not .base: .base is RELATIVE ('battlemap_v2'), so this read
      // the database root instead of skt/c/<campaign>/battlemap_v2 and found
      // nothing. The safety net never ran for the map, combat, party or
      // notes — the four that change most during play.
      db.ref(_baseOf(_ENTITY_KEYS[k])).once('value').then(snap => {
        if (snap.exists()) _applyEntitySnapshot(k, snap.val());
      }).catch(()=>{});
      return;
    }
    if (_notForThisDevice(k)) return;
    db.ref(_wholePath(k)).once('value').then(snap => {
      if (!snap.exists()) return;
      let v = snap.val();
      if (typeof v !== 'string'){ try { v = JSON.stringify(v); } catch(e){ return; } }
      if (v === _lastServer[k]) return;        // nothing new since we last heard
      _applyRemoteKey(k, v);
    }).catch(()=>{});
  });
  return true;
}

// Everything that only needs to happen once per page, after listeners exist.
function _startRealtimeExtras() {
  // Track connection state for the status indicator. Firebase queues writes
  // automatically while offline and flushes them on reconnect — no manual
  // re-push needed here.
  _fbDb.ref('.info/connected').on('value', snap => {
    _setSyncStatus(snap.val() ? 'live' : 'offline');
    // onDisconnect handlers are spent once they fire; re-arm after reconnect.
    if (!snap.val()) _liveArmed.clear();
  });
  // Server clock, so live ticks from different devices compare fairly.
  _fbDb.ref('.info/serverTimeOffset').on('value', snap => { _serverOffset = +snap.val() || 0; });
  // Presence attaches HERE, not when the page boots: a listener added before
  // anonymous sign-in completes is rejected with permission_denied, and
  // Firebase never retries a revoked listener — the same trap the key
  // listeners above are started from onAuthStateChanged to avoid.
  if (typeof sktPresenceOnline === 'function') sktPresenceOnline();

  // A phone that slept can come back with a connection that only LOOKS open:
  // the socket died with the radio, nothing has noticed yet, and every change
  // made in the meantime sits in Firebase's outgoing queue until a keepalive
  // times out. Back after more than a few seconds away, drop the connection
  // and open a fresh one; queued writes survive goOffline and go out on
  // reconnect, and every listener re-syncs.
  let _hiddenAt = 0;
  const _reconnect = () => { try { _fbDb.goOffline(); _fbDb.goOnline(); } catch(e){ _diag('reconnect', e); } };
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden'){ _hiddenAt = Date.now(); return; }
    const away = _hiddenAt && Date.now() - _hiddenAt > 15000;
    if (away) _reconnect();
    _hiddenAt = 0;
    _refreshAll(away);           // a real absence always re-checks
  });
  window.addEventListener('focus', () => _refreshAll(false));
  // Pull everything again on demand. The presence strip offers this as
  // "Resync" on a device that has drifted, and the device itself runs it
  // when another device asks — a reload with nothing lost.
  window.realtimeRefreshAll = () => _refreshAll(true);
  window.addEventListener('online', () => { _reconnect(); _refreshAll(true); });

  // Legacy-blob migration, Firebase side. load() migrates a LOCAL
  // 'skt-workspace-v1' blob into the split keys, but a client with a fresh
  // profile (new device, cleared storage) has no local blob — and if no
  // device has migrated yet, Firebase only has the legacy node, which new
  // code no longer listens to. Without this, such a client boots showing
  // DEFAULTS and its first edit would seed default data over the campaign.
  // Pull the legacy node once, stage it locally, and let load() do the
  // same split-and-seed it does for a local blob.
  //
  // The "already migrated?" test is LOCAL, so it runs BEFORE the network read
  // rather than after it. It used to sit inside the .then(), which meant every
  // client downloaded the ~24 KB legacy blob on every single load and then
  // threw it away — about a third of this app's total Firebase download, for
  // a migration that finished long ago.
  //
  // It is still re-tested after the read, and that is not redundant: on a
  // genuinely fresh profile the key listeners may deliver real data while this
  // request is in flight, and if they do, their (newer) data must win over the
  // legacy blob.
  const SPLIT = ['skt-party-v1','skt-combat-v1','skt-shop-v1','skt-settings-v1'];
  const _migrated = () => SPLIT.some(k => localStorage.getItem(k) != null);
  if (_migrated()) return;   // nothing to do — and nothing to download
  _fbDb.ref(_wholePath('skt-workspace-v1')).once('value').then(snap => {
    if (!snap.exists()) return;
    if (_migrated()) return; // a listener beat us to it while in flight
    let val = snap.val();
    if (typeof val !== 'string'){ try { val = JSON.stringify(val); } catch(e){ return; } }
    try {
      localStorage.setItem('skt-workspace-v1', val); // not a sync key anymore — no push
      load();                                        // splits + seeds the new keys
      ['party','combat','shop'].forEach(_reloadPanel);
      console.log('[SKT] migrated legacy workspace blob from Firebase into split keys');
    } catch(e){ console.warn('[SKT] legacy blob migration failed', e); }
  }).catch(()=>{});
}

// ─── Live ephemeral channels ─────────────────────────────────────────────────
// Bypass the localStorage-mirrored sync queue for high-frequency, transient
// data (e.g. an in-progress pencil stroke being broadcast at ~10fps). These
// writes hit Firebase directly and are NOT persisted in localStorage — they're
// meant to be overwritten or cleared a moment later. A connected client uses
// `listen(path, cb)` to subscribe and `push(path, val)` / `clear(path)` to
// emit. No-ops gracefully when Firebase isn't configured.
// Expose a "force flush" hook for the Settings drawer's "Sync now" button.
// Returns true if Firebase is configured and a flush ran (even if there was
// nothing to flush); false otherwise so the UI can tell the user "no sync
// configured" instead of pretending it worked.
// ─── Uploaded map images ──────────────────────────────────────────────────
//
// An uploaded map used to live in the panel's in-memory _mapBgImage and
// nowhere else, with bgMapPath set to null — so the players received "no
// map" and their screens went blank while the DM looked at the new one.
//
// The image cannot ride in skt-battlemap-v1 itself. That key is rewritten on
// every token drag and fog stroke, and it is the app's busiest sync path;
// putting a megabyte of picture in it would push that megabyte again on
// every nudge of a goblin. So it gets its own node, written once and read on
// demand.
//
// One image at a time, by design. set() on the parent replaces the whole
// node, so the previous upload is removed in the same write rather than
// accumulating in the database forever. That matches what uploads already
// do — they have never survived a saved-map snapshot either.
// Per campaign, like everything else: _root() already carries the id.
const _BLOB_BASE_REL = 'mapblob_v1';
function _blobBase(){ return _root() + '/' + _BLOB_BASE_REL; }

// Resolves true on success. Never throws: the caller falls back to the
// old device-only behaviour, which is worse but still works.
//
// Writes ONE child. This used to set() the parent — replacing the whole node,
// so a campaign could hold exactly one uploaded map, ever. That was fine
// while only the map on screen needed one, and it quietly broke saved maps:
// save a map built on an upload, upload anything else, and the saved map
// came back with tokens and fog on an empty background. Cleaning up uploads
// nobody wants is now the battle map's job, done deliberately (_retireBlob),
// instead of as a side effect of every upload.
// Whether a picture can be stored on its own node right now (connected).
window.sktMapBlobReady = function(){ return !!_fbDb && !!_realtimeStarted; };

window.sktMapBlobPut = function(id, dataUrl){
  if (!_fbDb) return Promise.resolve(false);
  return _fbDb.ref(_blobBase() + '/' + id).set(String(dataUrl))
    .then(() => true)
    .catch(err => { _diag('map blob put', err); return false; });
};

window.sktMapBlobDelete = function(id){
  if (!_fbDb || !id) return Promise.resolve(false);
  return _fbDb.ref(_blobBase() + '/' + id).remove()
    .then(() => true)
    .catch(err => { _diag('map blob delete', err); return false; });
};

// Which uploads the saved maps depend on, shared by every DM device:
// { <savedMapId>: <blobId> }. Saved maps are local to each device, so no one
// device can tell from its own library whether an upload is still wanted by
// another. This is the one place that can.
//
// Keyed by saved-map id rather than counted. Setting or removing an entry is
// idempotent, so a retry or a lost write cannot drift the way a counter
// would. Stored as a single JSON string so it falls under the existing
// $wholeKey rule — there is no new rule to publish.
//
// Resolves to the map AFTER `fn` has changed it, or null if it could not be
// read at all. Callers treat null as UNKNOWN and delete nothing: a leaked
// upload costs some storage, a wrongly deleted one costs somebody's map.
const _BLOB_REFS_REL = 'mapblob_refs_v1';
window.sktMapBlobRefs = function(fn){
  if (!_fbDb || !_realtimeStarted) return Promise.resolve(null);
  return _fbDb.ref(_root() + '/' + _BLOB_REFS_REL).transaction(cur => {
    let m = {};
    try { m = cur ? JSON.parse(cur) : {}; } catch(e){ m = {}; }
    if (!m || typeof m !== 'object' || Array.isArray(m)) m = {};
    if (typeof fn === 'function') fn(m);
    return JSON.stringify(m);
  }).then(r => {
    if (!r || !r.committed) return null;
    try { return JSON.parse(r.snapshot.val() || '{}'); } catch(e){ return null; }
  }).catch(err => { _diag('map blob refs', err); return null; });
};

// Resolves to the data URL, or null when the node is gone — which is a real
// case, not a failure: a device that reconnects after the DM has uploaded
// twice is asking for an id that no longer exists.
//
// A READ ERROR REJECTS. It used to resolve null too, which was harmless while
// nothing remembered the answer. The battle map now caches "gone" so it stops
// asking — and caching a dropped connection as "gone" would hide a map that
// is perfectly fine until the page is reloaded.
window.sktMapBlobGet = function(id){
  // Not connected yet: wait until it is. Answering null here said "gone" —
  // and the battle map keeps "gone" (it never asks again), so a DM screen
  // reloaded with an uploaded map on it asked before sign-in had finished
  // and stayed blank: "no longer on the server", with the picture right there.
  if (!_realtimeStarted){
    if (typeof sktSyncExpected === 'function' && !sktSyncExpected()) return Promise.resolve(null);
    return _rtReady.then(() => window.sktMapBlobGet(id));
  }
  if (!_fbDb) return Promise.resolve(null);
  return _fbDb.ref(_blobBase() + '/' + id).once('value')
    .then(snap => {
      const v = snap.val();
      if (v) return v;
      // A map uploaded BEFORE campaigns shipped is still at the pre-campaign
      // path. Every other domain got a legacyNode fallback for that move; the
      // blobs did not, so the map path travelled into skt/c/main with the rest
      // of battlemap_v2 while the bytes it points at stayed behind. Only the
      // campaign that inherited the original tree may look there.
      //
      // NOT exercised by the suite: it needs a live database handle and a node
      // that is absent at one path and present at another. It can only ever
      // turn a null into a hit, so the worst case is today's behaviour.
      if (typeof sktActiveCampaign === 'function' && sktActiveCampaign() !== 'main') return null;
      return _fbDb.ref('skt/' + _BLOB_BASE_REL + '/' + id).once('value')
        .then(ls => ls.val() || null);
    })
    .catch(err => { _diag('map blob get', err); throw err; });
};
// Read-only access to an entity spec, for the self test.
//
// The merge rules are the least testable and most consequential code in
// this file — they decide whose work survives when two people change the
// same thing — and they were reachable only by driving two live clients.
// A stroke-losing merge shipped for exactly that reason.
window.sktEntitySpec = function(key){ return _ENTITY_KEYS[key] || null; };

window.realtimeFlush = function(){
  if (!_fbDb) return false;
  try { _flushDirtyKeys(); } catch(e){ return false; }
  return true;
};

// Flush now and RESOLVE ONLY ONCE THE SERVER HAS IT. Used by the backup
// restore, which must not reload the page until the restored data is on the
// server — otherwise the listeners come up on the next load, read the old
// pre-restore state, and apply it over everything, wiping the restore with
// no error shown anywhere.
//
// Resolves: 'published' (everything landed) · 'partial' (some key failed and
// is queued for retry) · 'offline' (no Firebase configured) · 'timeout'
// (still in flight after timeoutMs — the caller should warn rather than
// assume either outcome).
window.realtimeFlushAndWait = function(timeoutMs){
  if (!_fbDb) return Promise.resolve('offline');
  // The setItem hook debounces by 300ms; jump the queue so we're waiting on
  // the real write rather than on the timer.
  clearTimeout(_pushTimer);
  let settled = false;
  const flushed = Promise.resolve()
    .then(() => _flushDirtyKeys())
    .then(results => {
      settled = true;
      return (results || []).every(Boolean) ? 'published' : 'partial';
    })
    .catch(() => { settled = true; return 'partial'; });
  const timer = new Promise(res => setTimeout(() => res(settled ? null : 'timeout'),
                                              timeoutMs || 8000));
  return Promise.race([flushed, timer]).then(r => r || flushed);
};

// Transient channels — a stroke being drawn, a token mid-drag. Campaign
// scoped like everything else: these used to sit at the database root, so
// two live campaigns would have shown each other their drawings.
function _livePath(name){ return _root() + '/live/' + name; }

// A live node is cleared by its sender when the gesture ends. A sender that
// vanishes mid-gesture (phone locks, tab closes, Wi-Fi drops) never sends the
// clear, and the node used to stay forever: every screen — and every reload —
// painted that half stroke or that mid-drag token position, and the eraser
// could not touch it because it was never a real drawing. Three defences:
//   • the server removes the node itself when the sender disconnects;
//   • a value older than LIVE_STALE_MS is ignored, and cleared, on arrival;
//   • a receiver that hears nothing new for LIVE_STALE_MS treats it as ended.
const LIVE_STALE_MS = 8000;
let _serverOffset = 0;
const _liveArmed = new Set();
function _serverNow(){ return Date.now() + _serverOffset; }
function _liveAge(val){ return (val && typeof val.ts === 'number') ? _serverNow() - val.ts : 0; }

window.realtimeLive = {
  LIVE_STALE_MS,
  serverNow: _serverNow,
  isStale(val){ return _liveAge(val) > LIVE_STALE_MS; },
  push(path, value){
    if (!_fbDb) return;
    try {
      const ref = _fbDb.ref(_livePath(path));
      if (value && typeof value === 'object') value = { ...value, ts: _serverNow() };
      if (!_liveArmed.has(path)){
        _liveArmed.add(path);
        try { ref.onDisconnect().remove().catch(() => _liveArmed.delete(path)); } catch(e){ _liveArmed.delete(path); }
      }
      ref.set(value).catch(()=>{});
    } catch(e){}
  },
  // Add children to a live node rather than replace it: a stroke being drawn
  // sends each tick's new points as one more child, not the whole line again.
  patch(path, fields){
    if (!_fbDb) return;
    try { _fbDb.ref(_livePath(path)).update({ ...fields, ts: _serverNow() }).catch(()=>{}); } catch(e){}
  },
  clear(path){
    if (!_fbDb) return;
    try { _fbDb.ref(_livePath(path)).remove().catch(()=>{}); } catch(e){}
  },
  // callback(val, meta): val null means "nothing in progress". meta.stale is
  // true when that null stands for a gesture whose sender went silent, rather
  // than one that ended normally — a receiver may need to undo what the last
  // tick drew (a token left mid-drag), which it must NOT do on a normal end,
  // when the real position is still a moment away.
  // Every live channel whose name starts with `prefix`, as one map, with
  // none of listen()'s single-value staleness logic.
  //
  // A key range rather than a sub-folder: the published database rules
  // validate live/$chan directly, so presence entries have to BE channels
  // ("presence_<device>") rather than children of one. Listening to the
  // whole live node instead would have delivered every tick of every token
  // drag to every device, which is the opposite of the point.
  //
  // Returns null when there is no database to watch yet, so the caller can
  // tell "attached" from "nothing happened" and try again after sign-in.
  watchPrefix(prefix, callback){
    if (!_fbDb) return null;
    try {
      const q = _fbDb.ref(_root() + '/live').orderByKey()
        .startAt(prefix).endAt(prefix + '');
      const handler = q.on('value', snap => {
        const out = {};
        const all = snap.val() || {};
        Object.keys(all).forEach(k => { if (k.indexOf(prefix) === 0) out[k.slice(prefix.length)] = all[k]; });
        try { callback(out); } catch(e){}
      });
      return () => { try { q.off('value', handler); } catch(e){} };
    } catch(e){ return null; }
  },
  listen(path, callback){
    if (!_fbDb) return () => {};
    try {
      const ref = _fbDb.ref(_livePath(path));
      let quiet = null;
      const fire = (v, meta) => { try { callback(v, meta || {}); } catch(e){} };
      const handler = ref.on('value', snap => {
        clearTimeout(quiet); quiet = null;
        const v = snap.val();
        if (v && _liveAge(v) > LIVE_STALE_MS){
          fire(null, { stale: true });
          try { ref.remove().catch(()=>{}); } catch(e){}   // housekeeping
          return;
        }
        fire(v);
        if (v) quiet = setTimeout(() => { quiet = null; fire(null, { stale: true }); }, LIVE_STALE_MS);
      });
      return () => { clearTimeout(quiet); try { ref.off('value', handler); } catch(e){} };
    } catch(e){ return () => {}; }
  },
};


