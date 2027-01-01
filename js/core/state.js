// ============================================================
// STATE & PERSISTENCE
// ============================================================
// Legacy combined blob (party+combat+shop+settings in ONE key). Read once
// for migration, never written again — syncing it as a unit meant any HP
// tick shipped the whole workspace and any two same-window edits anywhere
// in it counted as a "conflict". Split keys shrink both problems.
const LEGACY_SAVE_KEY='skt-workspace-v1';
const PARTY_KEY='skt-party-v1';
const COMBAT_KEY='skt-combat-v1';
const SHOP_KEY='skt-shop-v1';
const SETTINGS_KEY='skt-settings-v1';
// Per-device half of state.settings. skt-settings-v1 syncs, and it was
// carrying display preferences as well as campaign ones — so the font
// scale set on a 27" monitor was applied to every phone at the table.
// Verified: applyFontScale writes an inline zoom on document.body, which
// beats the player shell's own stylesheet value, so the DM's preference
// resized the players’ screens.
//
// The test for this list is "does it change what this screen looks like,
// or what is true in the campaign". Currency, prices, health tiers, hidden
// sources and the like stay shared; how big the text is does not.
const VIEW_PREFS_KEY='skt-view-prefs-v1';
const VIEW_PREF_FIELDS=['fontScale','uiHide','snapWindows','partyCompact',
  'partyCardWidth','combatCompact','combatHpBar','combatGroupSimilar'];
function _splitViewPrefs(all){
  const shared={...all}, mine={};
  VIEW_PREF_FIELDS.forEach(k=>{ if(k in shared){ mine[k]=shared[k]; delete shared[k]; } });
  return {shared,mine};
}
const LAYOUT_KEY='skt-layout-v1';
const SHARED_PANELS_KEY='skt-shared-panels-v1';
// A reaction the DM is holding open, pushed to the players who could answer
// it. Its own key so it syncs on its own — a prompt is raised and cleared
// several times a round and has no business riding along with combat state.
const PROMPT_KEY='skt-prompt-v1';

const state={
  party:JSON.parse(JSON.stringify(DEFAULT_PARTY)),
  combatants:[],
  combatRound:0,
  activeCombatantId:null,
  shop:null,
  // Deep clone (like DEFAULT_PARTY above) — a shallow spread shared the
  // nested objects (shopFilters, uiHide, healthTiers, …) with the constant,
  // so editing e.g. a shop filter corrupted the defaults themselves and
  // "Reset to Defaults" couldn't restore them.
  settings:JSON.parse(JSON.stringify(DEFAULT_SETTINGS)),
  searchState:{category:'all',query:'',focused:-1,detail:null},
  // The open reaction prompt, or null. Written by the DM's Turn View,
  // answered by a player's phone. See turnview._publishPrompt.
  prompt:null,
  // Panel ids the DM has opted to share with the player view. Synced through
  // Firebase as its own key so toggling share doesn't push the whole workspace.
  sharedPanels:[],
};

let layout=JSON.parse(JSON.stringify(DEFAULT_LAYOUT));

// save() serializes all four domains — callers don't declare what changed,
// and the writes are cheap. The realtime layer skips setItem calls whose
// value is byte-identical to what's stored, so only the domain(s) that
// actually changed get marked dirty and pushed to Firebase.
function save(){
  // A character whose on/off states changed (Rage, concentration, a sheet
  // toggle) gets its numbers worked out again before they're stored.
  if (typeof sktStatesSyncAll === 'function'){ try { sktStatesSyncAll(); } catch(e){} }
  try{
    localStorage.setItem(PARTY_KEY,JSON.stringify(state.party));
    localStorage.setItem(COMBAT_KEY,JSON.stringify({combatants:state.combatants,combatRound:state.combatRound,activeCombatantId:state.activeCombatantId}));
    localStorage.setItem(SHOP_KEY,JSON.stringify(state.shop));
    const _sp=_splitViewPrefs(state.settings);
    localStorage.setItem(SETTINGS_KEY,JSON.stringify(_sp.shared));
    localStorage.setItem(VIEW_PREFS_KEY,JSON.stringify(_sp.mine));
    localStorage.setItem(PROMPT_KEY,JSON.stringify(state.prompt||null));
  }catch(e){
    // Don't swallow: a full quota here means party/combat changes are being
    // silently discarded while the session looks fine.
    if (typeof warnStorageFailure === 'function') warnStorageFailure('party & combat', e);
  }
  // The Turn View is driven entirely by the combat tracker, so it has to
  // notice when that changes. Hooked HERE rather than in combat's _render for
  // two reasons: that returns early when the combat panel is closed, so adding
  // a monster from search would never reach it; and every path that changes a
  // combatant ends up in save() anyway. The panel does its own cheap
  // signature check and only redraws when something it displays moved.
  // Generalised from a hard-coded call to the old Attack Runner once the Turn
  // View needed the same hook — both were driven entirely by the tracker, and
  // a list of two names here would have become a list of names to forget to
  // add the third to.
  // Give every combatant a token before the panels above redraw, so the Turn
  // View's map has something to centre on for a creature added a moment ago.
  // Same reasoning as the loop below for the placement: every path that adds
  // or removes a combatant ends in save(), and the reconciler no-ops unless
  // the roster itself changed.
  if (typeof sktEnsureCombatTokens === 'function'){
    try { sktEnsureCombatTokens(); } catch(e){}
    try { sktSweepSpellAreas(); } catch(e){}
  }
  if (typeof panelDefs !== 'undefined'){
    for (const id in panelDefs){
      const d = panelDefs[id];
      if (d && typeof d._syncFromCombat === 'function'){
        try { d._syncFromCombat(); } catch(e){}
      }
    }
  }
}

// Re-read ONE domain from localStorage into `state`. Used at boot (via
// load) and by realtime.js when that domain's key arrives from Firebase —
// a party update no longer re-parses combat/shop/settings.
// Fights saved with the double-numbering bug ("hill giant 1 1", baseName
// "hill giant 1"): put the group name back to the creature's name and keep
// the card's own number — unless that name is already taken.
function _tidyGroupNames(){
  const list = state.combatants || [];
  list.forEach((c, i) => {
    if (!c || c.isPC || !c.baseName) return;
    const b = String(c.baseName).match(/^(.*\S)\s+\d+$/); if (!b) return;
    const name = String(c.name || '');
    if (name.indexOf(c.baseName + ' ') !== 0) return;
    const n = name.slice(c.baseName.length + 1); if (!/^\d+$/.test(n)) return;
    const fixed = b[1] + ' ' + n;
    if (list.some((o, j) => j !== i && o && o.name === fixed)) return;
    list[i] = { ...c, baseName: b[1], name: fixed };
  });
}
// `opts.remote`: an update from another device. Its record is the newer, and
// the other half (the party card or the combat card) comes in its own update;
// pulling one into line with the other here put back a value the other device
// had already moved on from, in memory only — measured: a phone held Zoey at
// 24 HP with 0 in its storage, the party update having landed before the
// combat one that took her out of the fight, and its next save would have
// pushed the 24 back as a heal.
function loadDomain(domain, opts){
  const remote = !!(opts && opts.remote);
  try{
    if(domain==='party'){
      const r=localStorage.getItem(PARTY_KEY);
      // Drop null/non-object entries on the way in. A single null in the array
      // is not a character anyone can lose, but it takes the whole panel down:
      // _pruneTransientState maps p.id over every member on every render, so
      // the party screen throws before it draws. Filtering here rather than at
      // that one call site fixes every consumer at once — there are dozens
      // that assume a member is an object.
      if(r){const a=JSON.parse(r);if(Array.isArray(a))state.party=a.filter(p=>p&&typeof p==='object');}
      migratePartySpellSlots();
      migratePartyResourceAliases();
      migratePartyHpManual();
      migratePartyDetailTraits();
      migratePartyEdition();
      // (worked out by this build's rules, in memory: see sktStatesSyncAll)
      if (typeof sktStatesSyncAll === 'function'){ try { sktStatesSyncAll({ quiet: true }); } catch(e){} }
      if (!remote) reconcilePcHp();
    }else if(domain==='combat'){
      const r=localStorage.getItem(COMBAT_KEY);
      if(r){const d=JSON.parse(r)||{};if(Array.isArray(d.combatants))state.combatants=d.combatants.filter(c=>c&&typeof c==='object');if(typeof d.combatRound==='number')state.combatRound=d.combatRound;state.activeCombatantId=d.activeCombatantId??null;}
      if (!remote) reconcilePcHp();
      _tidyGroupNames();
    }else if(domain==='shop'){
      const r=localStorage.getItem(SHOP_KEY);
      if(r)state.shop=JSON.parse(r);
    }else if(domain==='prompt'){
      const r=localStorage.getItem(PROMPT_KEY);
      state.prompt=r?JSON.parse(r):null;
    }else if(domain==='settings'){
      const r=localStorage.getItem(SETTINGS_KEY);
      if(r){const s=JSON.parse(r);if(s&&typeof s==='object'){
        // Drop any view prefs still present in the shared record. Campaigns
        // saved before the split have them, and an incoming sync from a
        // device on an older build still sends them.
        state.settings={...state.settings,..._splitViewPrefs(s).shared};
      }}
      // This device has the last word on how it looks.
      try{const v=localStorage.getItem(VIEW_PREFS_KEY);
        if(v){const p=JSON.parse(v);if(p&&typeof p==='object')state.settings={...state.settings,...p};}
      }catch(e){}
    }
  }catch(e){}
}
// ── One number, two records ─────────────────────────────────────────────────
// A PC in a fight has hit points in TWO places: the party slot and the
// combatant. Every edit path is supposed to mirror to the other one, and a
// live campaign was found where two of five had drifted — Zoey read 50 on her
// party card and 32 in the tracker, Creambak 44 and 26 — with no way to tell
// which was right by looking.
//
// So the drift is resolved by a rule instead of by hoping every call site
// remembers: WHILE A PC IS IN THE FIGHT, THE COMBATANT WINS. Not arbitrary —
// the tracker is where damage lands blow by blow, and every party-side edit
// already writes through syncPartyToCombat() first, so a legitimate party
// edit reaches the combatant and then comes back here unchanged. The only
// value this can discard is one written by a path that skipped the mirror,
// which is the bug itself; now it corrects visibly instead of leaving two
// panels quietly disagreeing for the rest of the campaign.
//
// In memory only. Writing here would push a party update back out during a
// remote apply, and the correction persists on the next ordinary save anyway.
let _pcHpWarned = false;
function reconcilePcHp(){
  if (!Array.isArray(state.party) || !Array.isArray(state.combatants)) return;
  const fixed = [];
  state.combatants.forEach(c => {
    if (!c || !c.isPC) return;
    const pi = (typeof _findPartyMemberForCombatant === 'function')
      ? _findPartyMemberForCombatant(c)
      : state.party.findIndex(p => p.id === c.id);
    if (pi < 0) return;
    const p = state.party[pi];
    if (p.hp === c.hp && p.hpMax === c.hpMax) return;
    if (p.hp !== c.hp) fixed.push(`${p.name} ${p.hp}→${c.hp}`);
    state.party[pi] = { ...p, hp: c.hp, hpMax: c.hpMax };
  });
  // Say it once per session. Silently rewriting a character's hit points is
  // exactly the kind of thing a DM should get to see happen.
  if (fixed.length && !_pcHpWarned){
    _pcHpWarned = true;
    if (typeof showToast === 'function'){
      showToast('HP synced from the tracker — ' + fixed.join(', '));
    }
  }
}

// ── One home for spell slots ────────────────────────────────────────────────
// They used to live in two places: a generic resource pool named "Spell Slots
// L1", and sheet.spellSlots. A character could carry both, with different
// numbers, and the party screen printed the same slot twice saying 4/4 and
// 3/4.
//
// sheet.spellSlots wins, and not by preference — it is the one with the
// behaviour. It has the clickable pip row in the Spells tab, it is what a PDF
// import fills, it carries the warlock pact-slot refresh on a short rest, and
// it is what a LONG REST restores. Slots kept as a resource pool were never
// given back by a rest at all.
//
// Where both exist the pool wins the number, because the pool is the one the
// Turn View has been spending from. Runs on every party load rather than once:
// another device still on the old build can push the old shape back at any
// time, and the pass is idempotent.
// Same shape as the spell-slot migration below: one pool that ended up under
// two names, showing twice on the party card and spendable twice. The monk's
// Ki Points is the 2024 rules' Focus Points, and the PDF importer derived the
// old name while this app's class template used the new one.
//
// Runs on every party load, not once, for the reason the slot migration gives:
// another device on an older build can push the old shape back at any time,
// and the pass is idempotent.
// A built character whose maximum is entered by hand keeps it in the build
// (build.hp.manual), and every recompute reads it from there. The party
// card's Max HP box wrote only the sheet's number, so the two drifted —
// Zindle's sheet said 53, his build 39 — and the next recompute (a toggle,
// an edit) would have dropped him to 39. The sheet's number is the one the
// table has been using: the build follows it. Not while a drain has lowered
// the maximum (hpMaxNormal): that number is meant to differ.
// A character read from a PDF before the import kept its edition: worked
// out from the feature list it saved (sktPdfEdition), once.
function migratePartyEdition(){
  if (typeof sktPdfEdition !== 'function') return;
  (state.party || []).forEach(p => {
    if (!p || p.build || p.rules) return;
    const ed = sktPdfEdition(p.sheet && p.sheet.bio && p.sheet.bio.features);
    if (ed) p.rules = ed;
  });
}
function migratePartyHpManual(){
  (state.party || []).forEach(p => {
    const hp = p && p.build && p.build.hp;
    if (!hp || hp.method !== 'manual' || typeof p.hpMaxNormal === 'number') return;
    const max = +p.hpMax - (typeof sktBuffSum === 'function' ? sktBuffSum(p.id).hp : 0);   // (not a buff's, which ends)
    if (max > 0 && max !== +hp.manual) p.build.hp = Object.assign({}, hp, { manual: max });
  });
}
// A sheet read from a PDF saved its personality traits as details.traits;
// the sheet, the builder and the printout read details.personality, so they
// showed an empty box.
function migratePartyDetailTraits(){
  (state.party || []).forEach(p => {
    [p && p.build && p.build.details, p && p.sheet && p.sheet.details].forEach(d => {
      if (!d || typeof d.traits !== 'string') return;
      if (!d.personality && d.traits) d.personality = d.traits;
      delete d.traits;
    });
  });
}
function migratePartyResourceAliases(){
  if (typeof sktMergeResources !== 'function') return;
  (state.party || []).forEach(p => {
    if (!p || !Array.isArray(p.resources) || !p.resources.length) return;
    const merged = sktMergeResources(p.resources);
    if (merged.length !== p.resources.length
        || merged.some((r, i) => r.name !== p.resources[i].name)){
      p.resources = merged;
    }
  });
}

function migratePartySpellSlots(){
  const SLOT = /^Spell Slots L(\d)$/;
  (state.party || []).forEach(p => {
    if (!Array.isArray(p.resources) || !p.resources.some(r => SLOT.test(r.name || ''))) return;
    const sheet = { ...(p.sheet || {}) };
    const slots = { ...(sheet.spellSlots || {}) };
    p.resources = p.resources.filter(r => {
      const m = SLOT.exec(r.name || '');
      if (!m) return true;
      const lvl = +m[1];
      const total = Math.max(0, r.max || 0);
      slots[lvl] = { total, expended: Math.max(0, total - Math.max(0, r.current || 0)) };
      return false;
    });
    sheet.spellSlots = slots;
    p.sheet = sheet;
  });
}

function saveLayout(){
  try{localStorage.setItem(LAYOUT_KEY,JSON.stringify(layout))}catch(e){}
  // Mirror into the active workspace. Hooking it here rather than at each
  // caller is the same reasoning as _saveMap capturing undo: there are a dozen
  // places that move, resize, open or close a window and every one of them
  // ends here, so anything else would guarantee a missed one. No-op until
  // workspaces.js has initialised, and in the player view where it never does.
  if (typeof wsCommitLayout === 'function') wsCommitLayout();
}
// True while a device that syncs, and has never held a party, waits for the
// table's first answer. It used to show the app's five demo characters for
// those seconds — the DM's real names, but the wrong numbers — on every new
// phone. Cleared by realtime.js when the party arrives (or turns out to be
// empty), and after a timeout so an offline device isn't left waiting.
let sktAwaitingSync = false;
function sktSyncArrived(){
  if (!sktAwaitingSync) return;
  sktAwaitingSync = false;
  try { if (typeof panelDefs !== 'undefined' && panelDefs.party && panelDefs.party._body) panelDefs.party._render(); } catch(e){}
  try { if (typeof paRender === 'function' && document.body.classList.contains('player-app')) paRender(); } catch(e){}
}
function load(){
  try{
    const hasSplit=[PARTY_KEY,COMBAT_KEY,SHOP_KEY,SETTINGS_KEY].some(k=>localStorage.getItem(k)!=null);
    const legacy=localStorage.getItem(LEGACY_SAVE_KEY);
    if(!hasSplit&&legacy){
      // One-time migration: split the combined blob into per-domain keys.
      // The legacy key is left in place (read-only) as a rollback snapshot;
      // it's no longer written or synced.
      const d=JSON.parse(legacy);
      if(Array.isArray(d.party))state.party=d.party;
      if(Array.isArray(d.combatants))state.combatants=d.combatants;
      if(typeof d.combatRound==='number')state.combatRound=d.combatRound;
      state.activeCombatantId=d.activeCombatantId??null;
      state.shop=d.shop??null;
      if(d.settings)state.settings={...state.settings,...d.settings};
      save(); // seed the split keys (and, via the sync layer, Firebase)
    }else{
      loadDomain('party');loadDomain('combat');loadDomain('shop');loadDomain('settings');loadDomain('prompt');
      if(localStorage.getItem(PARTY_KEY)==null&&typeof sktSyncExpected==='function'&&sktSyncExpected()){
        state.party=[];sktAwaitingSync=true;setTimeout(sktSyncArrived,15000);
      }
      // The combined blob was kept as a rollback snapshot of the one-time
      // split above. That split is long done; the copy only grew stale and
      // sat in every browser's storage (21 KB in a live campaign). Gone once
      // the split keys are in use — the migration path above still has it on
      // a device that has never split.
      if(hasSplit&&legacy){try{localStorage.removeItem(LEGACY_SAVE_KEY);}catch(e){}}
    }
    const lr=localStorage.getItem(LAYOUT_KEY);
    if(lr)layout=sktMigrateLayout({...layout,...JSON.parse(lr)});
    const sr=localStorage.getItem(SHARED_PANELS_KEY);
    if(sr){const arr=JSON.parse(sr);if(Array.isArray(arr))state.sharedPanels=sktCanonShared(arr);}
  }catch(e){}
}
// Time and Weather were shared separately; the player view now has one World
// tab for both, so sharing either of the old ones shares World.
function sktCanonShared(arr){
  const out = [];
  (arr || []).forEach(id => { const h = id === 'time' || id === 'weather' ? 'world' : id; if (!out.includes(h)) out.push(h); });
  return out;
}
function saveSharedPanels(){try{localStorage.setItem(SHARED_PANELS_KEY,JSON.stringify(state.sharedPanels||[]))}catch(e){}}
function togglePanelShare(id){
  if(!state.sharedPanels)state.sharedPanels=[];
  const i=state.sharedPanels.indexOf(id);
  if(i>=0)state.sharedPanels.splice(i,1);
  else state.sharedPanels.push(id);
  saveSharedPanels();
}
