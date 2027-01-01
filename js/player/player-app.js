// ============================================================
// PLAYER APP — the player's own surface, not the DM's with bits removed
// ============================================================
// The old player view was the DM workspace with panels subtracted: floating
// draggable windows, DM tools with the DM parts hidden, and sharing measured
// in panels. Most of its machinery existed to fight that mismatch — an
// at-most-one-panel invariant on phones, a rotate-back ratchet, a placement
// bug that opened the Combat Tracker 77% underneath the battle map.
//
// This replaces it with one screen and a tab bar. Three things follow from
// that and are worth stating up front:
//
//  1. IT KNOWS WHO YOU ARE. You pick your character once. That is the change
//     everything else hangs off — "your turn" instead of "Ogre's turn", your
//     own HP as the home screen, your death saves when you are down.
//  2. YOUR CHARACTER IS ALWAYS THERE. It needs no sharing from the DM,
//     because it is yours. Only the shared tabs wait on them.
//  3. READ-ONLY BY CONSTRUCTION. These are the player's own renderers, so
//     there was never a mutating control to remember to hide — which is how
//     a player ended up with HP steppers and a map Rotate button before.
//
// The DM's sharing control is unchanged: the 👁 on a window title bar still
// writes state.sharedPanels. It is simply read here as "what information may
// this player see" rather than "which windows may they open".

const PA_ME_KEY = 'skt-me-v1';

// Which PC this browser is. Stored beside the existing presence identity
// rather than in a new key, because it IS the same answer to a slightly
// bigger question — the app already knew "which browser", now it knows
// "which character".
function paMe(){
  try { return JSON.parse(localStorage.getItem(PA_ME_KEY) || 'null') || {}; }
  catch(e){ return {}; }
}
function paSetPc(id){
  const me = paMe();
  me.pcId = id;
  if (!me.id) me.id = 'u_' + (typeof uid === 'function' ? uid() : Math.random().toString(36).slice(2));
  const pc = (state.party || []).find(p => p.id === id);
  if (pc) me.name = pc.name;
  try { localStorage.setItem(PA_ME_KEY, JSON.stringify(me)); } catch(e){}
}
function paPc(){
  const id = paMe().pcId;
  return id ? (state.party || []).find(p => p.id === id) || null : null;
}
// The combatant slot for your character, when the fight includes you.
function paCombatant(){
  const pc = paPc();
  return pc ? (state.combatants || []).find(c => c.isPC && c.id === pc.id) || null : null;
}

const paShared = () => new Set(typeof sktCanonShared === 'function' ? sktCanonShared(state.sharedPanels) : (state.sharedPanels || []));
const paEsc = s => (typeof esc === 'function' ? esc(s) : String(s == null ? '' : s));

// Monster numbers follow the DM's own show / conceal / hide setting, read
// through the Combat Tracker so a second surface can't disagree with the
// first about what has been hidden.
function paStatsMode(){
  const C = panelDefs.combat;
  // Fail CLOSED. The combat panel is loaded in the player view today, so this
  // fallback does not fire — but it guards an information-hiding control, and
  // 'show' as the default meant "if I cannot find out what the DM hid, reveal
  // everything". A lighter player bundle later would start leaking exact
  // monster HP with nothing failing to signal it. 'hide' is the answer that is
  // wrong in a way somebody notices and asks about.
  return (C && typeof C._statsMode === 'function') ? C._statsMode() : 'hide';
}
function paHpText(c){
  if (c.isPC || paStatsMode() === 'show') return `${c.hp}/${c.hpMax}`;
  if (paStatsMode() === 'conceal'){
    const C = panelDefs.combat;
    return (C && typeof C._hpTier === 'function') ? C._hpTier(c) : '';
  }
  return '';
}

// ─── Shell ───────────────────────────────────────────────────────────────────
// Tabs are gated by what the DM has shared, except "You", which is yours.
const PA_TABS = [
  { id:'you',   label:'You',   icon:'i-shield', always:true },
  { id:'map',   label:'Map',   icon:'i-map',    needs:'battlemap' },
  { id:'party', label:'Party', icon:'i-user',   needs:'party' },
  // Always there: every player keeps their own notes here. What the DM has
  // shared appears alongside only when the Notes panel is shared as well.
  { id:'notes', label:'Notes', icon:'i-note',   always:true },
  // Loot is fully interactive for players, deliberately. The party's haul is
  // the party's business — claiming an item, splitting coin and adding what
  // they picked up is bookkeeping the DM should not have to relay. The panel
  // mounts unrestricted, which is also why it needs no player-mode branches of
  // its own.
  { id:'loot',  label:'Loot',  icon:'i-chest',  needs:'loot'  },
  // The date and the sky. Both are things the party can simply see, and
  // both were previously DM-only for no stated reason — the keys were not
  // even synced, so the DM's own second device disagreed about the date.
  //
  // Read-only over here: the controls are hidden by the .pa-mount rules,
  // and realtime.js refuses to push either key from a player device, so a
  // phone cannot rewind the clock even if something did reach a handler.
  // One tab, the World window as the DM has it: the date and the clock with
  // the weather beside them. They were two tabs, Time and Sky, each a
  // single small card.
  { id:'world', label:'World', icon:'i-cloud',  needs:'world' },
  // Phones only. The floating toolbar is hidden on a phone (main.css), and
  // everything in it a player can use lives here instead: search, settings,
  // sync status, the campaign, and the way back to the DM view.
  // The game log: its own tab on a wide screen; on a phone, More → Game log.
  { id:'log',   label:'Log',   icon:'i-dice',   when: () => !paIsPhone() },
  { id:'msg',   label:'Messages', icon:'i-chat', when: () => !paIsPhone() && !!paPc() },
  { id:'quests', label:'Quests', icon:'i-flag', when: () => !paIsPhone() && typeof sktQuestsForPlayers === 'function' && sktQuestsForPlayers().length > 0 },
  { id:'factions', label:'Factions', icon:'i-crest', when: () => !paIsPhone() && typeof sktFactionsForPlayers === 'function' && sktFactionsForPlayers().length > 0 },
  { id:'more',  label:'More',  icon:'i-dots',   always:true, phoneOnly:true },
];

// The same gate the phone layout uses in main.css — one definition of
// "phone", or the tab and the hidden toolbar could disagree.
const PA_PHONE_Q = '(max-width: 900px) and (pointer: coarse)';
function paIsPhone(){ try { return matchMedia(PA_PHONE_Q).matches; } catch(e){ return false; } }
let paTab = 'you';
// The tab this device was on, back after a reload — a TV on the map went
// back to "Which one are you?" every time the page reloaded (a new version,
// a dropped connection). Restored once it's there: the shared tabs arrive
// with the sync, a moment after the page loads.
const PA_TAB_KEY = 'skt-pa-tab-v1';
let paWantTab = null;
try { paWantTab = localStorage.getItem(PA_TAB_KEY); } catch(e){}
function paKeepTab(){ paWantTab = null; try { localStorage.setItem(PA_TAB_KEY, paTab); } catch(e){} }

// What the player view can actually surface, kept next to the tab list so the
// two cannot drift. The DM's per-window "Share with player view" menu reads
// this: without it, every one of the seventeen panels offered to be shared and
// only these did anything. Sharing Loot or Shop set a flag, showed the eye
// icon, synced the list to every device — and produced nothing on the player's
// screen, with no way to tell that from a bug.
//
// `combat` has no tab of its own but drives the turn strip and the monster-stat
// reveal, so sharing it is meaningful.
const PA_SHAREABLE = new Set(PA_TABS.filter(t => t.needs).map(t => t.needs).concat(['combat']));

function paVisibleTabs(){
  const sh = paShared();
  const phone = paIsPhone();
  return PA_TABS.filter(t => (t.always || sh.has(t.needs) || (t.when && t.when())) && (!t.phoneOnly || phone));
}

function initPlayerApp(){
  const app = document.getElementById('app');
  if (!app) return;
  document.body.classList.add('player-app');
  // Keep the floating toolbar: search is genuinely useful to a player looking
  // up a spell mid-turn, and settings carries the font-scale slider.
  const keep = document.getElementById('float-toolbar');
  app.innerHTML = '';
  if (keep) app.appendChild(keep);
  const shell = document.createElement('div');
  shell.className = 'pa';
  shell.innerHTML = `
    <div class="pa-turn" id="pa-turn"></div>
    <div class="pa-prompt" id="pa-prompt" hidden></div>
    <main class="pa-screen" id="pa-screen"></main>
    <div class="pa-roll" id="pa-roll" role="status" aria-live="polite"></div>
    <nav class="pa-tabs" id="pa-tabs"></nav>`;
  app.appendChild(shell);

  shell.addEventListener('click', paOnClick);
  shell.addEventListener('change', paOnChange);
  paInitMore();
  paInitBack();
  paRender();
  paOnHandouts();
  paOnRollRequest();
}

// ─── "Everyone, roll…" ───────────────────────────────────────────────────────
// One pop-up for whatever the DM asks the table to roll at once
// (js/features/roll-requests.js): initiative, a saving throw, an ability or
// skill check — and for a short rest, the hit-dice screen. Roll here, with
// advantage or disadvantage, or type the total off real dice. The DC shows
// only if the DM ticked it, and then the phone says at once whether the roll
// made it. Initiative also goes straight onto this character's combatant, so
// the tracker fills in without the DM's window relaying it.
const PA_ABS = { STR: 'Strength', DEX: 'Dexterity', CON: 'Constitution',
                 INT: 'Intelligence', WIS: 'Wisdom', CHA: 'Charisma' };
function paRollReq(){ return typeof sktRollReq === 'function' ? sktRollReq() : null; }
function paInitBonus(pcId){
  const p = (state.party || []).find(x => x.id === pcId);
  if (p && typeof p.init === 'number') return p.init;
  const c = (state.combatants || []).find(x => x.id === pcId);
  return c && typeof c.initBonus === 'number' ? c.initBonus : 0;
}
// The character's own bonus for a save, from the same place the DM's
// tracker reads it, so the two never disagree.
function paSaveBonus(pcId, ab){
  const C = (typeof panelDefs !== 'undefined') && panelDefs.combat;
  if (C && typeof C.saveBonus === 'function'){
    try { return C.saveBonus({ isPC: true, id: pcId }, ab) || 0; } catch(e){}
  }
  const pc = (state.party || []).find(p => p.id === pcId) || {};
  const k = String(ab || '').slice(0, 3).toLowerCase();
  let v = pc.sheet && pc.sheet.saves ? pc.sheet.saves[k] : null;
  if (typeof v === 'string') v = parseInt(v, 10);
  if (typeof v === 'number' && !isNaN(v)) return v;
  const sc = pc.abilities && pc.abilities[k];
  return typeof sc === 'number' ? Math.floor((sc - 10) / 2) : 0;
}
// A check: the skill's modifier off the sheet, or the bare ability modifier.
// In Wild Shape, on the beast's STR, DEX and CON (utils.js sktWildStats).
function paCheckBonus(pcId, ab, skill){
  const pc = (state.party || []).find(p => p.id === pcId) || {};
  const W = typeof sktWildStats === 'function' ? sktWildStats(pc) : null;
  const sk = pc.sheet && pc.sheet.skills;
  if (skill && sk && typeof sk[skill] === 'number') return W ? W.skill(skill, sk[skill]) : sk[skill];
  const k = String(ab || '').slice(0, 3).toLowerCase();
  const sc = (W ? W.ab : pc.abilities || {})[k];
  return typeof sc === 'number' ? Math.floor((sc - 10) / 2) : 0;
}
function paRollBonus(r, me){
  if (r.kind === 'init') return paInitBonus(me);
  if (r.kind === 'save') return paSaveBonus(me, r.ab);
  return paCheckBonus(me, r.ab, r.skill);
}
function paRollAsked(r, me){
  return !!(r && !r.closed && me && Array.isArray(r.pcs) && r.pcs.includes(me)
    && !(r.answers && r.answers[me] && r.answers[me].rid === r.id)
    && Date.now() - (r.askedAt || 0) < (typeof SKT_RR_FRESH !== 'undefined' ? SKT_RR_FRESH : 1200000));
}
function paOnRollRequest(){
  if (!document.body.classList.contains('player-app')) return;
  const r = paRollReq(), me = paMe().pcId;
  const cur = document.getElementById('pa-roll-req');
  if (!paRollAsked(r, me)){
    if (cur) cur.remove();
    // A rest the DM finished (or called off) closes the hit-dice screen too.
    const rest = document.getElementById('pa-rest');
    if (rest && rest.dataset.rid && (!r || r.id !== rest.dataset.rid || r.closed)) rest.remove();
    return;
  }
  // A short rest is the hit-dice screen, not a roll.
  if (r.kind === 'rest'){
    const rest = document.getElementById('pa-rest');
    if (!rest || rest.dataset.rid !== r.id) paOpenShortRest(r);
    return;
  }
  if (cur && cur.dataset.rid === r.id) return;          // already up for this one
  if (cur) cur.remove();
  const pc = (state.party || []).find(x => x.id === me) || {};
  const bonus = paRollBonus(r, me);
  const sign = n => (n >= 0 ? '+' : '') + n;
  // Surprised (2024): initiative at disadvantage — "Roll for me" rolls it so.
  const surprised = r.kind === 'init' && Array.isArray(r.surprised) && r.surprised.includes(me);
  // Fey Ancestry and the like: advantage on this save when it's against
  // what the feature names. Against being charmed and the DM's request is
  // "Charmed" or Hypnotic Pattern: "Roll for me" rolls with it; otherwise
  // it's said, for the player to tap Adv. The card rolled it straight.
  const svAdv = r.kind === 'save' && typeof csSaveAdvFits === 'function' ? csSaveAdvFits(paPc() || pc, String(r.ab || '').slice(0, 3).toLowerCase(), r.name) : [];
  const svFit = svAdv.find(x => x.fits);
  const title = r.kind === 'init' ? '⚔ Roll initiative!'
    : r.kind === 'save' ? '🛡 ' + (PA_ABS[r.ab] || r.ab) + ' saving throw!'
    : '🎲 ' + (typeof sktRollTitle === 'function' ? sktRollTitle(r) : 'Check') + '!';
  const ov = document.createElement('div');
  ov.id = 'pa-roll-req'; ov.className = 'pa-init'; ov.dataset.rid = r.id; ov.dataset.kind = r.kind;
  ov.innerHTML = '<div class="pa-init-card" role="dialog" aria-modal="true" aria-label="' + paEsc(title) + '">'
    + '<div class="pa-init-l">' + paEsc(title) + '</div>'
    + '<div class="pa-init-who">' + paEsc(pc.name || 'Your character') + ' · bonus <b>' + sign(bonus) + '</b>'
    +   (r.showDc && r.dc ? ' · beat <b>' + r.dc + '</b>' : '')
    +   (r.name ? '<span class="pa-save-src">' + paEsc(r.name) + '</span>' : '') + '</div>'
    + (surprised ? '<div class="pa-init-who pa-surprised">😲 You’re surprised — roll with disadvantage</div>' : '')
    + svAdv.map(x => '<div class="pa-init-who pa-save-adv">' + paEsc((x.m.src ? x.m.src + ': ' : '') + x.m.text) + (x.fits ? ' — “Roll for me” rolls with it' : ' — if this is that, tap Adv') + '</div>').join('')
    + '<div class="pa-init-roll">'
    +   '<button class="btn primary" data-pa-rr="roll">🎲 Roll for me</button>'
    +   '<button class="btn" data-pa-rr="adv" title="Advantage">🎲🎲 Adv</button>'
    +   '<button class="btn" data-pa-rr="dis" title="Disadvantage">🎲🎲 Dis</button>'
    + '</div>'
    + '<div class="pa-init-dice" id="pa-rr-dice"></div>'
    + '<div id="pa-rr-res"></div>'
    + '<label class="pa-init-type">Or type your total <input id="pa-rr-val" type="number" inputmode="numeric" placeholder="e.g. 17"></label>'
    + '<button class="btn primary pa-init-send" data-pa-rr="send" disabled>Send</button>'
    + '</div>';
  const val = ov.querySelector('#pa-rr-val'), send = ov.querySelector('[data-pa-rr="send"]');
  const dice = ov.querySelector('#pa-rr-dice');
  const verdict = total => (r.showDc && r.dc) ? (total >= r.dc ? ' — made it' : ' — missed it') : '';
  // A save or check missed, the DC shown: what might still turn it — a
  // bard's die, a Luck Point, Tactical Mind, Psi-Bolstered Knack — rolled
  // here, or the number a real die showed typed in. Each was a button on
  // the sheet that added nothing to the roll.
  const ab3 = String(r.ab || '').slice(0, 3).toLowerCase();
  let row = null;
  const offer = () => {
    const box = ov.querySelector('#pa-rr-res'), C = panelDefs.combat;
    box.innerHTML = '';
    if (!row || row.passed || !C || typeof C._rescueButtons !== 'function') return;
    const btns = C._rescueButtons(paCombatant() || { id: me, isPC: true }, row, ab3, r.dc, 'data-pa-rr="res"');
    if (btns) box.innerHTML = '<div class="pa-init-who">Still:</div><div class="pa-init-roll pa-cs-res">' + btns + '</div>'
      + '<label class="pa-init-type">Rolled the die yourself? Type it <input id="pa-rr-die" type="number" inputmode="numeric" placeholder="e.g. 3"></label>';
  };
  const rowFor = (total, nat, adv) => (r.kind === 'save' || r.kind === 'check') && r.showDc && r.dc
    ? Object.assign({ total, nat, passed: total >= r.dc, detail: '', used: [] }, r.kind === 'check' ? { check: r.skill || '' } : {}, adv ? { adv: true } : {}) : null;
  val.addEventListener('input', () => { send.disabled = val.value === ''; dice.textContent = ''; const v = parseInt(val.value, 10); row = isNaN(v) ? null : rowFor(v, v - bonus); offer(); });
  ov.addEventListener('click', e => {
    const b = e.target.closest('[data-pa-rr]'); if (!b) return;
    const act = b.dataset.paRr;
    if (act === 'res'){
      const C = panelDefs.combat; if (!row || !C) return;
      const cmb = paCombatant() || { id: me, isPC: true };
      const typed = parseInt((ov.querySelector('#pa-rr-die') || {}).value, 10);
      const line = C._rollRescue(cmb, row, ab3, r.dc, b.dataset.r, typed > 0 ? typed : undefined); if (!line) return;
      C._spendRescues(cmb, row); save();
      val.value = String(row.total); send.disabled = false;
      dice.textContent = (dice.textContent ? dice.textContent + ' · ' : '') + line;
      offer();
      return;
    }
    if (act === 'roll' || act === 'adv' || act === 'dis'){
      const how = act === 'roll' && surprised ? 'dis' : act === 'roll' && svFit ? 'adv' : act;
      // By the sheet's own rules, as a tap on the sheet rolls: a condition's
      // disadvantage (Poisoned on a check), exhaustion, Bless's d4, Lucky,
      // Reliable Talent. "Roll for me" was a bare d20 and the bonus.
      const ab3 = String(r.ab || '').slice(0, 3).toLowerCase();
      const kind = r.kind === 'init' ? 'init' : r.kind === 'save' ? 'save:' + ab3 : r.skill ? 'check:' + r.skill : 'abcheck:' + ab3;
      const x = paRollD20(paPc() || pc, bonus, kind, how === 'roll' ? 'normal' : how);
      // (an automatic failure — a paralysed character's Dexterity save — sends a 0)
      const total = x.autoFail ? 0 : x.total;
      val.value = String(total); send.disabled = false;
      dice.textContent = (x.b == null ? 'd20 (' + x.a + ')' : '2d20 (' + x.a + ', ' + x.b + ') keep ' + x.nat)
        + ' ' + sign(x.mod) + ' = ' + total + (x.autoFail ? ' — ' + x.autoFail + ': fails' : '') + (x.why ? ' · ' + x.why : '')
        + (act === 'roll' && svFit ? ' · advantage: ' + (svFit.m.src || 'a feature') : '') + verdict(total);
      row = x.autoFail ? null : rowFor(total, x.nat, x.mode === 'adv'); offer();
    } else if (act === 'send' && val.value !== ''){
      paAnswerRoll(parseInt(val.value, 10));
    }
  });
  document.body.appendChild(ov);
  try { navigator.vibrate && navigator.vibrate([120, 60, 120]); } catch(e){}
}
// This character's answer: a number, or for a rest, done.
function paAnswerRoll(v, done){
  const r = paRollReq(), me = paMe().pcId;
  if (!r || r.closed || !me || (!done && isNaN(v))) return false;
  r.answers = r.answers || {};
  r.answers[me] = done ? { done: true, rid: r.id, at: Date.now() } : { v, rid: r.id, at: Date.now() };
  saveJson(typeof SKT_RR_KEY !== 'undefined' ? SKT_RR_KEY : 'skt-rollreq-v1', r, 'roll request');
  if (!done && typeof sktLogAdd === 'function'){
    const pc = paPc();
    sktLogAdd({ who: pc ? pc.name : 'Player', pcId: me, from: 'player', kind: 'request',
                label: typeof sktRollTitle === 'function' ? sktRollTitle(r) : 'Roll', total: v, text: String(v) + ' (asked for)' });
  }
  if (r.kind === 'init'){
    const c = (state.combatants || []).find(x => x.id === me && x.isPC);
    if (c){ c.initiative = v; save(); }
  }
  document.getElementById('pa-roll-req')?.remove();
  if (typeof showToast === 'function' && !done){
    showToast(r.kind === 'init' ? 'Sent — initiative ' + v
      : 'Sent — ' + v + (r.showDc && r.dc ? ' vs DC ' + r.dc + (v >= r.dc ? ': made it' : ': missed it') : ''));
  }
  paRender();
  return true;
}
// The names other code and older pages call.
const paOnInitRequest = paOnRollRequest, paOnSaveRequest = paOnRollRequest;

// ─── Handouts ────────────────────────────────────────────────────────────────
// What the DM sent (js/panels/handouts.js), filtered to this phone: everyone's,
// plus any addressed to this phone's character. A handout pops up full screen
// when it arrives or is shown again — once per showing, remembered on this
// device — and stays in Notes, under "From the DM". One that was shown long
// before this phone joined waits there rather than popping up out of nowhere.
const PA_HO_SEEN = 'skt-ho-seen-v1';
const PA_HO_FRESH = 15 * 60 * 1000;
function paMyHandouts(){
  let d = null;
  try { d = JSON.parse(localStorage.getItem('skt-handouts-v1') || 'null'); } catch(e){}
  const me = paMe().pcId;
  return (d && Array.isArray(d.list) ? d.list : [])
    .filter(h => h && (h.to === 'all' || (Array.isArray(h.to) && me && h.to.includes(me))));
}
function paHoSeen(){ try { return JSON.parse(localStorage.getItem(PA_HO_SEEN) || '{}') || {}; } catch(e){ return {}; } }
function paOnHandouts(){
  if (!document.body.classList.contains('player-app')) return;
  const seen = paHoSeen();
  const fresh = paMyHandouts().filter(h => (h.shownAt || 0) > (seen[h.id] || 0) && Date.now() - (h.shownAt || 0) < PA_HO_FRESH);
  paRender();
  if (fresh.length) paShowHandout(fresh[0].id, true);
}
function paHandoutBody(h){
  return (typeof sktHoImgTag === 'function' ? sktHoImgTag(h, 'pa-ho-img') : (h.img ? '<img class="pa-ho-img" src="' + h.img + '" alt="">' : ''))
    + (h.text ? '<div class="pa-ho-text">' + paEsc(h.text).replace(/\n/g, '<br>') + '</div>' : '');
}
function paShowHandout(id, arriving){
  const h = paMyHandouts().find(x => x.id === id); if (!h) return;
  document.getElementById('pa-handout')?.remove();
  const ov = document.createElement('div');
  ov.id = 'pa-handout'; ov.className = 'pa-handout';
  ov.innerHTML = '<div class="pa-ho-card" role="dialog" aria-modal="true" aria-label="Handout">'
    + '<div class="pa-ho-head">' + (arriving ? '<span class="pa-ho-new">' + (h.whisper ? 'For you alone' : 'New handout') + '</span>' : '')
    + '<b>' + paEsc(h.title || 'Handout') + '</b></div>'
    + '<div class="pa-ho-body">' + paHandoutBody(h) + '</div>'
    + '<button class="btn primary pa-ho-close">Close</button></div>';
  const close = () => {
    const seen = paHoSeen(); seen[h.id] = h.shownAt || Date.now();
    try { localStorage.setItem(PA_HO_SEEN, JSON.stringify(seen)); } catch(e){}
    ov.remove();
  };
  ov.querySelector('.pa-ho-close').addEventListener('click', close);
  if (typeof sktHoFillImgs === 'function') sktHoFillImgs(ov);
  ov.addEventListener('click', e => { if (e.target === ov) close(); });
  document.body.appendChild(ov);
  if (arriving){ try { navigator.vibrate && navigator.vibrate(120); } catch(e){} }
}

// ─── The phone's More tab ────────────────────────────────────────────────────
// Search is the REAL search box, not a copy: it lives inside the floating
// toolbar, so while searching the toolbar comes back as a full-width strip
// holding only the box and a Done button (body.pa-searching, main.css). A
// second search UI built here would drift from the first the day either
// changed.
function paInitMore(){
  try { matchMedia(PA_PHONE_Q).addEventListener('change', () => paRender()); } catch(e){}
  const bar = document.getElementById('float-toolbar');
  // The bar's width, for the sheet's header to keep clear of it (main.css,
  // --toolbar-w): on a wide screen it sat over Print and Export. The DM's
  // window manager measures it; nothing did here. 0 when it's hidden (a phone).
  if (bar && typeof ResizeObserver === 'function' && !bar._paMeasured){
    bar._paMeasured = true;
    const pub = () => { const r = bar.getBoundingClientRect(); document.documentElement.style.setProperty('--toolbar-w', (r.width && r.height ? Math.ceil(r.width) : 0) + 'px'); };
    new ResizeObserver(pub).observe(bar); pub();
  }
  if (bar && !document.getElementById('pa-search-close')){
    const done = document.createElement('button');
    done.id = 'pa-search-close';
    done.className = 'btn';
    done.textContent = 'Done';
    done.addEventListener('click', () => { if (typeof closeSearch === 'function') closeSearch(); paEndSearch(); });
    bar.appendChild(done);
  }
  // However the search closes — Done, Escape, a tap outside it — leave
  // search mode with it, or the strip would sit over the screen empty.
  const wrap = document.getElementById('search-wrap');
  if (wrap && typeof MutationObserver === 'function'){
    new MutationObserver(() => { if (!wrap.classList.contains('open')) paEndSearch(); })
      .observe(wrap, { attributes: true, attributeFilter: ['class'] });
  }
  // Keep the Sync row live while it is on screen.
  const sync = document.getElementById('sync-status');
  if (sync && typeof MutationObserver === 'function'){
    new MutationObserver(() => {
      const row = document.getElementById('pa-more-sync');
      if (row) row.innerHTML = sync.innerHTML;
    }).observe(sync, { childList: true, subtree: true, characterData: true, attributes: true });
  }
}
// ─── The phone's Back button ─────────────────────────────────────────────────
// Back used to leave the player view for whatever page came before it — the
// DM view, on a phone that switched over. Now one extra history entry sits on
// top while the app is open, and Back first undoes what's on screen: a
// handout, the devices list, search, an open feature, then the tabs visited
// (and the You tab); only with nothing left does it leave. A roll or a save
// waiting for an answer keeps the phone where it is.
let paTabTrail = [];
function paInitBack(){
  if (paInitBack.done) return; paInitBack.done = true;
  try { history.replaceState({ pa: 'base' }, ''); history.pushState({ pa: 'guard' }, ''); } catch(e){ return; }
  window.addEventListener('popstate', () => {
    if (!document.body.classList.contains('player-app')) return;
    if (paBackStep()){ try { history.pushState({ pa: 'guard' }, ''); } catch(e){} return; }
    history.back();
  });
}
// One step back inside the app; false when there's nothing left to undo.
function paBackStep(){
  const btn = document.querySelector('#pa-handout .pa-ho-close, #pa-devices [data-dev="close"]');
  if (btn){ btn.click(); return true; }
  if (document.getElementById('pa-roll-req') || document.getElementById('pa-conc-save') || document.getElementById('pa-rest')) return true;
  if (document.body.classList.contains('pa-searching')){ const d = document.getElementById('pa-search-close'); if (d) d.click(); else paEndSearch(); return true; }
  if (paTab === 'more' && paMoreSub){ paMoreSub = null; paRenderScreen(); return true; }
  while (paTabTrail.length){
    const t = paTabTrail.pop();
    if (t !== paTab && paVisibleTabs().some(x => x.id === t)){ paTab = t; paKeepTab(); paRender(); return true; }
  }
  if (paTab !== 'you'){ paTab = 'you'; paKeepTab(); paRender(); return true; }
  return false;
}
function paStartSearch(){
  document.body.classList.add('pa-searching');
  if (typeof openSearch === 'function') openSearch();
  setTimeout(() => document.getElementById('search-input')?.focus(), 60);
}
function paEndSearch(){ document.body.classList.remove('pa-searching'); if (typeof _updatePlayerViewportVars === 'function') _updatePlayerViewportVars(); }

function paMoreWho(){
  const pc = paPc(); if (!pc) return '';
  return `<button class="pa-more-row" data-pa-swap="1">${typeof ICO === 'function' ? ICO('i-user') : ''}<span class="pa-more-text"><span class="pa-more-title">Playing ${paEsc(pc.name)}</span><span class="pa-more-sub">Change to a different character</span></span></button>`;
}
// More → Game log: everyone's rolls and a dice roller (js/panels/game-log.js).
// A screen inside More rather than a tab of its own — the tab bar is full.
let paMoreSub = null;
function paLogScreen(asTab){
  const entries = typeof sktLogEntries === 'function' ? sktLogEntries() : [];
  return '<div class="pa-card pa-log"><div class="pa-log-h">' + (asTab ? '' : '<button class="btn small" data-pa-logback>‹ More</button>') + '<h3>Game log</h3></div>'
    + (typeof sktLogRollerHtml === 'function' ? sktLogRollerHtml(false) : '')
    + '<div class="glog-list pa-log-list" role="log" aria-live="polite">' + (typeof sktLogHtml === 'function' ? sktLogHtml(entries) : '') + '</div></div>';
}
function paWireLog(el){
  el.querySelector('[data-pa-logback]')?.addEventListener('click', () => { paMoreSub = null; paRenderScreen(); });
  if (typeof sktLogWireRoller === 'function') sktLogWireRoller(el);
  const l = el.querySelector('.pa-log-list'); if (l) l.scrollTop = l.scrollHeight;
}
// A roll landed (here or from another device): redraw the log screen if it's
// showing, keeping whatever is half-typed in the roller.
function paOnGameLog(){
  if (!document.body.classList.contains('player-app') || !(paTab === 'log' || (paTab === 'more' && paMoreSub === 'log'))) return;
  const el = document.getElementById('pa-screen'); if (!el) return;
  const inp = el.querySelector('[data-glog-input]'), v = inp ? inp.value : '', f = inp && document.activeElement === inp;
  const l = el.querySelector('.pa-log-list'), atBottom = !l || l.scrollHeight - l.scrollTop - l.clientHeight < 40, y = l ? l.scrollTop : 0;
  paRenderScreen();
  const inp2 = el.querySelector('[data-glog-input]'); if (inp2){ inp2.value = v; if (f) inp2.focus(); }
  const l2 = el.querySelector('.pa-log-list'); if (l2 && !atBottom) l2.scrollTop = y;
}
// More → Quests (a tab of its own on a wide screen, once the DM has shown
// one). Read-only: the DM keeps them (js/panels/quests.js).
function paQuestScreen(asTab){
  return '<div class="pa-card pa-quests"><div class="pa-log-h">' + (asTab ? '' : '<button class="btn small" data-pa-logback>‹ More</button>') + '<h3>Quests</h3></div>'
    + (typeof sktQuestListHtml === 'function' ? sktQuestListHtml(sktQuestsForPlayers()) : '') + '</div>';
}
function paWireQuests(el){
  el.querySelector('[data-pa-logback]')?.addEventListener('click', () => { paMoreSub = null; paRenderScreen(); });
}
// The DM showed a quest, finished one or ticked off a step: say so wherever
// the player is, and redraw what shows quests.
function paOnQuests(){
  if (!document.body.classList.contains('player-app') || typeof sktQuestNews !== 'function') return;
  const news = sktQuestNews();
  if (news.length){
    try { navigator.vibrate && navigator.vibrate(60); } catch(e){}
    if (typeof showToast === 'function') showToast('⚑ ' + news[0] + (news.length > 1 ? ' (+' + (news.length - 1) + ' more)' : ''), { alert: true });
  }
  const tabs = paVisibleTabs();
  if (!tabs.some(t => t.id === paTab)){ paRender(); return; }
  if (paTab === 'quests' || (paTab === 'more' && (paMoreSub === 'quests' || !paMoreSub))){
    const el = document.getElementById('pa-screen'), y = el ? el.scrollTop : 0;
    const open = el ? !!el.querySelector('.qst-past[open]') : false;
    paRenderScreen();
    if (el){ const d = el.querySelector('.qst-past'); if (d && open) d.open = true; el.scrollTop = y; }
  }
  paRenderTabs(tabs);
}
// More → Factions (a tab of its own on a wide screen, once the DM has shown
// one): the party's standing with each, and what changed it.
function paFactionScreen(asTab){
  return '<div class="pa-card pa-factions"><div class="pa-log-h">' + (asTab ? '' : '<button class="btn small" data-pa-logback>‹ More</button>') + '<h3>Factions</h3></div>'
    + (typeof sktFactionListHtml === 'function' ? sktFactionListHtml(sktFactionsForPlayers()) : '') + '</div>';
}
function paOnFactions(){
  if (!document.body.classList.contains('player-app') || typeof sktFactionNews !== 'function') return;
  const news = sktFactionNews();
  if (news.length){
    try { navigator.vibrate && navigator.vibrate(60); } catch(e){}
    if (typeof showToast === 'function') showToast('⚜ ' + news[0] + (news.length > 1 ? ' (+' + (news.length - 1) + ' more)' : ''), { alert: true });
  }
  const tabs = paVisibleTabs();
  if (!tabs.some(t => t.id === paTab)){ paRender(); return; }
  if (paTab === 'factions' || (paTab === 'more' && (paMoreSub === 'factions' || !paMoreSub))){
    const el = document.getElementById('pa-screen'), y = el ? el.scrollTop : 0;
    paRenderScreen(); if (el) el.scrollTop = y;
  }
  paRenderTabs(tabs);
}
// More → Message the DM (a tab of its own on a wide screen). The DM's reply
// pops up wherever the player is (js/panels/messages.js).
function paMsgScreen(asTab){
  const pc = paPc();
  if (!pc) return '<div class="pa-card"><p>Pick your character first.</p></div>';
  return '<div class="pa-card pa-msg"><div class="pa-log-h">' + (asTab ? '' : '<button class="btn small" data-pa-logback>‹ More</button>') + '<h3>Message the DM</h3></div>'
    + '<div class="msg-thread pa-msg-thread">' + (typeof sktMsgThreadHtml === 'function' ? sktMsgThreadHtml(pc.id, pc.id) : '') + '</div>'
    + (typeof sktMsgComposeHtml === 'function' ? sktMsgComposeHtml('Only the DM sees this…') : '') + '</div>';
}
function paWireMsg(el){
  el.querySelector('[data-pa-logback]')?.addEventListener('click', () => { paMoreSub = null; paRenderScreen(); });
  if (typeof sktMsgWire === 'function') sktMsgWire(el, 'dm', () => paOnMessages([]));
  const th = el.querySelector('.pa-msg-thread'); if (th) th.scrollTop = th.scrollHeight;
  const pc = paPc(); if (pc && typeof sktMsgMarkRead === 'function') sktMsgMarkRead(pc.id);
}
function paMsgOpen(){ return paTab === 'msg' || (paTab === 'more' && paMoreSub === 'msg'); }
// New messages (or one just sent): the DM's reply pops up unless the
// conversation is already on screen; the screen redraws, keeping what's typed.
function paOnMessages(fresh){
  if (!document.body.classList.contains('player-app')) return;
  if (fresh && fresh.length && !paMsgOpen()){
    try { navigator.vibrate && navigator.vibrate([80, 50, 80]); } catch(e){}
    if (typeof showToast === 'function') showToast('✉ The DM: ' + fresh[fresh.length - 1].text.slice(0, 90), { alert: true });
  }
  const el = document.getElementById('pa-screen');
  if (el && (paMsgOpen() || (paTab === 'more' && !paMoreSub))){
    const inp = el.querySelector('[data-msg-input]'), v = inp ? inp.value : '', f = inp && document.activeElement === inp;
    paRenderScreen();
    const i2 = el.querySelector('[data-msg-input]'); if (i2){ i2.value = v; if (f) i2.focus(); }
  }
  paRenderTabs(paVisibleTabs());
}
function paMoreScreen(){
  const camp = (typeof sktActiveCampaignName === 'function') ? sktActiveCampaignName() : '';
  const sync = document.getElementById('sync-status');
  const back = document.getElementById('player-view-btn');
  const ico = id => (typeof ICO === 'function') ? ICO(id) : '';
  const row = (act, icon, title, sub) =>
    '<button class="pa-more-row" data-more="' + act + '">' + ico(icon)
    + '<span class="pa-more-text"><span class="pa-more-title">' + title + '</span>'
    + (sub ? '<span class="pa-more-sub">' + sub + '</span>' : '') + '</span></button>';
  const lastRoll = typeof sktLogEntries === 'function' ? sktLogEntries().slice(-1)[0] : null;
  return '<div class="pa-card pa-more">' + paMoreWho()
    + (paPc() ? row('msg', 'i-chat', 'Message the DM' + (typeof sktMsgUnread === 'function' && sktMsgUnread().length ? ' <span class="msg-dot">' + sktMsgUnread().length + '</span>' : ''), 'Only the DM sees it') : '')
    + (() => { const qs = typeof sktQuestsForPlayers === 'function' ? sktQuestsForPlayers() : [], on = qs.filter(q => q.status === 'active');
        return row('quests', 'i-flag', 'Quests', on.length ? paEsc(on.length + ' on · ' + (on[0].title || 'Untitled quest')) : qs.length ? 'None on right now' : 'None yet'); })()
    + (() => { const fs = typeof sktFactionsForPlayers === 'function' ? sktFactionsForPlayers() : [];
        return fs.length ? row('factions', 'i-crest', 'Factions', paEsc(fs.slice(0, 2).map(f => f.name + ': ' + sktStandingName(f.standing)).join(' · ') + (fs.length > 2 ? ' …' : ''))) : ''; })()
    + row('log', 'i-dice', 'Game log', lastRoll ? paEsc((lastRoll.who || '') + ' — ' + (lastRoll.label || 'Roll') + ': ' + lastRoll.total) : 'Everyone’s rolls, and a dice roller')
    + row('search', 'i-search', 'Search', 'Spells, monsters, items, rules')
    + row('settings', 'i-gear', 'Settings', 'Text size, theme and display')
    + '<div class="pa-more-row pa-more-static">' + ico('i-cloud')
    +   '<span class="pa-more-text"><span class="pa-more-title">Sync</span>'
    +   '<span class="pa-more-sub" id="pa-more-sync">' + (sync ? sync.innerHTML : '') + '</span></span></div>'
    // Who else is here, and whether their screen agrees with this one. A
    // player seeing "DM · quiet" knows the table has a problem before anyone
    // says "wait, did my move go through?"
    + '<button class="pa-more-row" data-more="devices">' + ico('i-monitor')
    +   '<span class="pa-more-text"><span class="pa-more-title">Who&#8217;s connected</span>'
    +   '<span class="pa-more-sub" id="pa-more-devices">'
    +     (typeof sktPresenceRows === 'function' ? (() => { const r = sktPresenceRows();
            return r.length + (r.length === 1 ? ' device' : ' devices') + (sktPresenceTrouble() ? ' · one is behind' : ''); })() : 'Checking…')
    +   '</span></span></button>'
    // Which campaign, shown but not switchable: the link decides it, and a
    // switcher here would let a player wander into another group's table.
    + (camp ? '<div class="pa-more-row pa-more-static">' + ico('i-folder')
      + '<span class="pa-more-text"><span class="pa-more-title">Campaign</span>'
      + '<span class="pa-more-sub">' + paEsc(camp) + '</span></span></div>' : '')
    + (back ? row('dm', 'i-monitor', 'Back to DM view', 'Switches this device to the DM screen') : '')
    + '</div>';
}
function paWireMore(el){
  el.querySelectorAll('[data-more]').forEach(b => b.addEventListener('click', () => {
    const act = b.dataset.more;
    if (act === 'log'){ paMoreSub = 'log'; paRenderScreen(); }
    else if (act === 'msg'){ paMoreSub = 'msg'; paRenderScreen(); paRenderTabs(paVisibleTabs()); }
    else if (act === 'quests'){ paMoreSub = 'quests'; paRenderScreen(); }
    else if (act === 'factions'){ paMoreSub = 'factions'; paRenderScreen(); }
    else if (act === 'search') paStartSearch();
    // Opened directly rather than by poking the hidden gear: the gear toggles
    // on mousedown, and a toggle would close a drawer that is already open.
    else if (act === 'settings') document.getElementById('settings-drawer')?.classList.add('open');
    else if (act === 'dm') document.getElementById('player-view-btn')?.click();
    else if (act === 'devices' && typeof paShowDevices === 'function') paShowDevices();
  }));
}

// One entry point for every redraw, called by realtime and by local edits.
// Cheap enough to run whole: the player screen is one column of small parts.
function paRender(){
  if (!document.body.classList.contains('player-app')) return;
  const tabs = paVisibleTabs();
  if (paWantTab && tabs.some(t => t.id === paWantTab)){ paTab = paWantTab; paWantTab = null; }
  if (!tabs.some(t => t.id === paTab)) paTab = 'you';
  paRenderTurn();
  paRenderPrompt();
  paLevelReadyNote();
  paRenderTabs(tabs);
  paRenderScreen();
  paCheckConc();
}

// ─── The reaction prompt ─────────────────────────────────────────────────────
// The one thing this app can do that a shared screen can't: the DM swings, and
// the question "do you want to spend your reaction?" arrives on the phone of
// the person whose reaction it is, with the cost and the effect already worked
// out. They answer; the DM's screen applies it.
//
// It takes over the screen deliberately. This is the one moment in a fight
// where the table is waiting on THIS player, and a chip somewhere would be
// missed.
const PA_PROMPT_MAX_AGE = 5 * 60 * 1000;

function paMyOffers(){
  const p = state.prompt;
  const meId = paMe().pcId;
  if (!p || !meId || p.answer) return null;
  // A prompt whose DM has gone away must not sit on a phone forever.
  if (p.ts && Date.now() - p.ts > PA_PROMPT_MAX_AGE) return null;
  const mine = (p.offers || []).filter(o => o.pcId === meId);
  return mine.length ? { p, mine } : null;
}

// The DM gave the party a level: once per level, a heads-up that opens the
// level-up. The sheet itself carries the notice until it's taken.
function paLevelReadyNote(){
  const pc = paPc(); if (!pc) return;
  const to = +pc.levelTo || 0, lvl = pc.level || 1;
  if (!(to > lvl) || lvl >= 20) return;
  const key = 'skt-lvl-told-' + pc.id;
  let told = 0; try { told = +localStorage.getItem(key) || 0; } catch(e){}
  if (told >= to) return;
  try { localStorage.setItem(key, String(to)); } catch(e){}
  if (typeof navigator !== 'undefined' && navigator.vibrate) try { navigator.vibrate([120, 60, 120]); } catch(e){}
  if (typeof showToast === 'function') showToast('Level ' + (lvl + 1) + ' is ready' + (pc.build ? '' : ' — see the top of your sheet'), !pc.build ? { alert: true } : { alert: true, action: { label: 'Level up', run: () => { const i = paMyIdx(); if (i >= 0 && typeof openCharBuilder === 'function') openCharBuilder({ idx: i, levelup: true }); } } });
}
function paRenderPrompt(){
  const host = document.getElementById('pa-prompt');
  if (!host) return;
  const got = paMyOffers();
  if (!got || paDismissed === (state.prompt && state.prompt.id)){ host.innerHTML = ''; host.hidden = true; return; }
  const { p, mine } = got;
  const others = (p.offers || []).map(o => o.who).filter((v, i, a) => a.indexOf(v) === i && v !== mine[0].who);
  host.hidden = false;
  host.innerHTML = `<div class="pa-prompt-in">
    <div class="pa-prompt-what">
      <span class="pa-prompt-l">Reaction?</span>
      <span class="pa-prompt-line"><b>${paEsc(p.attacker)}</b>'s ${paEsc(p.label)}
        ${p.target.name ? `hits <b>${paEsc(p.target.name)}</b>` : ''}
        for <b>${p.dmgText ? paEsc(p.dmgText) : p.dmg + ' ' + paEsc(p.type || 'damage')}</b></span>
    </div>
    ${mine.map((o, i) => `
      <button class="pa-prompt-b" data-pa-react="${i}">
        <span class="pa-prompt-n">${paEsc(o.name)}</span>
        ${o.preview ? `<span class="pa-prompt-p">${paEsc(o.preview)}</span>` : ''}
        ${o.cost ? `<span class="pa-prompt-c">${paEsc(o.cost)}</span>` : ''}
        ${o.ft ? `<span class="pa-prompt-c">${o.ft} ft away</span>` : ''}
      </button>`).join('')}
    <button class="pa-prompt-pass" data-pa-pass="1">Pass</button>
    ${others.length ? `<div class="pa-prompt-else">${paEsc(others.join(' and '))} can also answer —
      whoever gets there first resolves it.</div>` : ''}
  </div>`;
}

// Passing hides it here only. Somebody else may still want to answer, so it
// would be wrong for one player's "no" to take the question off everyone.
let paDismissed = null;

function paAnswerPrompt(i){
  const got = paMyOffers(); if (!got) return;
  const o = got.mine[i]; if (!o) return;
  // First write wins. If two phones answer at once one of them loses the
  // race, which is the same thing that happens when two people shout.
  state.prompt = { ...got.p, answer: { pcId:o.pcId, who:o.who, key:o.key, at: Date.now() } };
  save();
  const box = document.getElementById('pa-prompt');
  if (box) box.innerHTML = `<div class="pa-prompt-in sent">
    <span class="pa-prompt-l">Sent</span>
    <span class="pa-prompt-line">${paEsc(o.name)} — over to the DM.</span></div>`;
}

function paRenderTabs(tabs){
  const el = document.getElementById('pa-tabs'); if (!el) return;
  const unread = (typeof sktMsgUnread === 'function' && !paMsgOpen()) ? sktMsgUnread().length : 0;
  el.innerHTML = tabs.map(t =>
    `<button class="pa-tab ${t.id === paTab ? 'on' : ''}" data-pa-tab="${t.id}">
       ${typeof ICO === 'function' ? ICO(t.icon) : ''}<span>${t.label}</span>${unread && (t.id === 'msg' || (t.id === 'more' && !tabs.some(x => x.id === 'msg'))) ? '<i class="pa-tab-dot" aria-label="' + unread + ' new"></i>' : ''}
     </button>`).join('');
}

// ─── The turn strip ──────────────────────────────────────────────────────────
// Whose turn it is and how many until yours — the question a player asks all
// evening. Only when the DM has shared the order.
function paRenderTurn(){
  const el = document.getElementById('pa-turn'); if (!el) return;
  // A creature the DM has hidden on the map isn't in the players' order:
  // its name in the strip gave the ambush away. On its turn the strip says
  // only that it's the DM's.
  // (The map's tokens as synced — the map panel holds them only while the
  // Map tab is open, and the strip shows on every tab.)
  const B = typeof panelDefs !== 'undefined' && panelDefs.battlemap;
  let toks = null;
  if (B && B._body && Array.isArray(B._tokens)) toks = B._tokens;
  else { try { toks = (JSON.parse(localStorage.getItem('skt-battlemap-v1') || '{}') || {}).tokens; } catch(e){} }
  const hid = new Set((Array.isArray(toks) ? toks : []).filter(t => t && t.hidden && t.cid).map(t => t.cid));
  const all = state.combatants || [];
  const list = all.filter(c => !hid.has(c.id));
  if (!paShared().has('combat') || !list.length){ el.innerHTML = ''; el.hidden = true; paTurnAlert(null, false, null); return; }
  el.hidden = false;
  paFollowTurn();
  const meC = paCombatant();
  const activeId = state.activeCombatantId;
  const i = all.findIndex(c => c.id === activeId);
  const curAll = all[i] || all[0];
  const dmTurn = !!(curAll && hid.has(curAll.id));
  const cur = dmTurn ? null : curAll;
  const mine = !!(meC && cur && cur.id === meC.id);
  // Turns until yours, counting round the order — the number a player is
  // actually computing in their head while they wait (the turns they can see).
  // (Not the fallen: the tracker passes over a monster at 0 HP, and they were
  // counted — "9 turns until you" with three of them dead in the order.)
  const C = typeof panelDefs !== 'undefined' && panelDefs.combat;
  const noTurn = c => !!(C && typeof C._noTurn === 'function' && C._noTurn(c));
  let until = null;
  if (meC && !mine && i >= 0){
    let n = 0;
    for (let k = 1; k <= all.length; k++){ const c = all[(i + k) % all.length]; if (c.id === meC.id){ until = n + 1; break; } if (!hid.has(c.id) && !noTurn(c)) n++; }
  }
  const pips = list.map(c => {
    const hp = paHpText(c);
    const isMe = !!(meC && c.id === meC.id);
    return `<span class="pa-pip${c.id === activeId ? ' cur' : ''}${(c.hp || 0) <= 0 ? ' down' : ''}${isMe ? ' me' : ''}${c.isPC ? ' pc' : ''}">`
      + `<b>${paEsc(c.name)}</b>${hp ? `<i>${paEsc(hp)}</i>` : ''}</span>`;
  }).join('');
  // Another day's fight the DM hasn't ended: one quiet line, not the turn and
  // everyone's HP across the top of the phone all week. Back at its next change.
  const old = sktFightStale();
  el.classList.toggle('mine', mine && !old);
  if (old){
    paTurnAlert(curAll, false, null); el._turnK = null;
    el.innerHTML = `<div class="pa-turn-head"><span class="pa-until">Fight paused · last played ${paEsc(sktFightDay(old))}</span></div>`;
    return;
  }
  paTurnAlert(curAll, mine, until);   // (its id only: whose turn it is changes, so "you're up next" still comes)
  // The strip is rebuilt on every redraw, which put it back at the start: on
  // a fight of ten, whoever's turn it was sat off to the right. On a new turn
  // it scrolls to them; otherwise it stays where the player left it.
  const strip0 = el.querySelector('.pa-strip'), keepX = strip0 ? strip0.scrollLeft : 0;
  const turnK = (state.combatRound || 1) + ':' + (cur ? cur.id : '');
  el.innerHTML = `
    <div class="pa-turn-head">
      <span class="pa-round">Round ${state.combatRound || 1}</span>
      ${mine
        ? `<span class="pa-now mine">Your turn</span>`
        : dmTurn ? `<span class="pa-now">The DM’s turn</span>` : `<span class="pa-now"><b>${paEsc(cur ? cur.name : '—')}</b>'s turn</span>`}
      ${until != null && until > 0 ? `<span class="pa-until">${until} turn${until === 1 ? '' : 's'} until you</span>` : ''}
    </div>
    <div class="pa-strip">${pips}</div>`;
  const strip = el.querySelector('.pa-strip'), pip = strip && strip.querySelector('.pa-pip.cur');
  if (!strip) return;
  if (el._turnK !== turnK && pip){
    el._turnK = turnK;
    strip.scrollLeft += pip.getBoundingClientRect().left - strip.getBoundingClientRect().left - 12;
  } else strip.scrollLeft = keepX;
}

// ─── "Your turn" / "you're up next" ──────────────────────────────────────────
// "Your turn" in the strip is easy to miss on a phone lying face-up on the
// table. So when the turn ARRIVES — the moment it changes to you, not on every
// redraw while it stays yours — the phone buzzes and a banner takes the
// screen. One turn earlier, a smaller heads-up so the player can think
// before they're asked.
//
// Keyed on round + whose turn, so a redraw from an HP change mid-turn never
// re-fires it. The first render only records the key: a reload during your
// turn has nothing to announce, and the strip already says so.
let paTurnKey = null;
function paTurnAlert(cur, mine, until){
  // '' for no fight, so a fight STARTING on your turn still announces itself.
  const key = cur ? (state.combatRound || 1) + ':' + cur.id : '';
  if (key === paTurnKey) return;
  const first = paTurnKey === null;
  paTurnKey = key;
  if (first || !key){ paHideTurnBanner(); return; }
  const buzz = p => { try { navigator.vibrate && navigator.vibrate(p); } catch(e){} };
  if (mine){
    buzz([220, 90, 220]);
    paShowTurnBanner();
    // Your token, under your finger: centred, and big enough to grab.
    if (paTab === 'map') paCenterOnMe(true, true);
  } else {
    paHideTurnBanner();
    if (until === 1){
      buzz(90);
      if (typeof showToast === 'function') showToast("You're up next", { alert: true });
    }
  }
}
// The banner sits in the middle of the screen, which is exactly where the map
// has just centred your token. It used to be a button that swallowed the
// first touch, so reaching for your token closed the banner and nothing
// else: you waited, or tapped twice. Now any touch closes it AND goes
// through to whatever it was aimed at.
let paBannerTimer = null;
function paBannerTouch(){ paHideTurnBanner(); }
function paShowTurnBanner(){
  paHideTurnBanner();
  const pc = paPc();
  const b = document.createElement('div');
  b.id = 'pa-turn-alert';
  b.className = 'pa-turn-alert';
  b.setAttribute('role', 'alert');
  b.innerHTML = '<span class="pa-turn-alert-l">Your turn</span>'
    + (pc ? '<span class="pa-turn-alert-n">' + paEsc(pc.name) + '</span>' : '')
    + '<span class="pa-turn-alert-h">Tap anywhere to close</span>';
  document.body.appendChild(b);
  document.addEventListener('pointerdown', paBannerTouch, true);
  document.addEventListener('keydown', paBannerTouch, true);
  paBannerTimer = setTimeout(paHideTurnBanner, 6000);
}
function paHideTurnBanner(){
  clearTimeout(paBannerTimer);
  document.removeEventListener('pointerdown', paBannerTouch, true);
  document.removeEventListener('keydown', paBannerTouch, true);
  document.getElementById('pa-turn-alert')?.remove();
}

// ─── Screens ─────────────────────────────────────────────────────────────────
// ─── You: the character sheet, open ──────────────────────────────────────────
// The player's home screen is their full sheet — the same one the DM opens
// from a party card, open in place with nothing to close. A player looks at
// their own sheet nearly all evening; it was one tap away, behind a button at
// the bottom of a summary screen that repeated half of it. What the phone
// adds sits on top of it: the turn card in a fight, the roll card, the
// concentration save, the reaction prompt.
function paSheetHere(el){ return el.querySelector('.pa-sheet #cs-root'); }
let paSheetStale = false;
// What the phone's sheet shows, in one string: this character, their place in
// the fight and whose turn it is (the action bar reads it), the settings, and
// whether the rules and item data have loaded.
// Every change anywhere at the table — another player's HP, a roll, the DM
// moving the turn — calls paRender; the sheet is only rebuilt when this
// differs. Rebuilding it for each of those made the phone flicker all fight.
let paSheetSig = '';
function paSheetSigOf(pc){
  const c = (state.combatants || []).find(x => x.id === pc.id);
  return [JSON.stringify(pc), c ? JSON.stringify(c) : '', String(state.activeCombatantId), String(sktFightStale()), String(state.combatRound), JSON.stringify(state.settings || {}),
          typeof _5eLoaded !== 'undefined' && _5eLoaded ? 1 : 0, CS && CS.R ? 1 : 0, CS && CS.gear ? 1 : 0, CS && CS.magic ? 1 : 0].join('\u0001');
}
function paRenderSheet(el){
  const pc = paPc();
  if (!pc){ paUnmountCurrent(el); el.innerHTML = paPickerScreen(); return; }
  const root = paSheetHere(el);
  if (root && typeof CS !== 'undefined' && CS && CS.embed && CS.id === pc.id){
    const sig = paSheetSigOf(pc);
    if (sig === paSheetSig) return;
    paSheetSig = sig;
    // Not while they're typing in it: a redraw from a sync would take the
    // half-typed number and the focus with it. It catches up on blur.
    const a = document.activeElement;
    if (a && root.contains(a) && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)){
      if (!paSheetStale){ paSheetStale = true; a.addEventListener('blur', () => { paSheetStale = false; if (paTab === 'you') setTimeout(() => { try { csRender(); } catch(e){} }, 0); }, { once: true }); }
      return;
    }
    csRender(); return;
  }
  paUnmountCurrent(el);
  el.innerHTML = '<div class="pa-sheet"></div>';
  paSheetSig = '';
  if (typeof openCharSheet === 'function') openCharSheet(pc.id, { host: el.firstChild });
  else el.innerHTML = '<div class="pa-card"><div class="pa-empty">The character sheet couldn&#8217;t load.</div></div>';
}

// What's half-typed on the screen survives a redraw: the DM changing someone's
// hit points redraws every phone, and a player mid-way through a note, a
// message to the DM or a roll lost the text and the keyboard (sktKeepTyping
// puts the text, the caret and the focus back on the same field).
function paRenderScreen(){
  return typeof sktKeepTyping === 'function' ? sktKeepTyping(_paRenderScreen) : _paRenderScreen();
}
function _paRenderScreen(){
  const el = document.getElementById('pa-screen'); if (!el) return;
  el.classList.toggle('pa-screen-sheet', paTab === 'you' && !!paPc());
  if (paTab === 'you'){ paRenderSheet(el); return; }
  // Panels that are mounted into the screen keep their DOM between renders —
  // remounting the battle map on every HP tick would throw away its scroll,
  // its zoom and its canvases.
  const mount = el.querySelector('.pa-mount');
  if (mount && mount.dataset.paMount === paTab){
    paRefreshMount(paTab);
    if (paTab === 'map' && !el.querySelector('.pa-draw')) paAddDrawBar(el);
    return;
  }
  // Tear the outgoing panel down before wiping its DOM. This shell never
  // called unmount() at all, so leaving the Map tab left the battle map
  // panel believing it was still on screen: _body pointed at a detached
  // node, its ResizeObserver kept firing, its document mouseup listener and
  // its undo key handler stayed bound, and every visit added another set.
  //
  // The stale _body is the part that misleads other code — _reloadPanel and
  // applyMapState both use it to decide the panel is visible, so an incoming
  // map change was being applied and painted into nothing.
  paUnmountCurrent(el);
  el.innerHTML = '';
  if (paTab === 'more' && paMoreSub === 'log'){ el.innerHTML = paLogScreen(); paWireLog(el); return; }
  if (paTab === 'log')   { el.innerHTML = paLogScreen(true); paWireLog(el); return; }
  if (paTab === 'more' && paMoreSub === 'msg'){ el.innerHTML = paMsgScreen(); paWireMsg(el); return; }
  if (paTab === 'msg')   { el.innerHTML = paMsgScreen(true); paWireMsg(el); return; }
  if (paTab === 'more' && paMoreSub === 'quests'){ el.innerHTML = paQuestScreen(); paWireQuests(el); return; }
  if (paTab === 'quests'){ el.innerHTML = paQuestScreen(true); paWireQuests(el); return; }
  if (paTab === 'more' && paMoreSub === 'factions'){ el.innerHTML = paFactionScreen(); paWireQuests(el); return; }
  if (paTab === 'factions'){ el.innerHTML = paFactionScreen(true); paWireQuests(el); return; }
  if (paTab === 'more')  { el.innerHTML = paMoreScreen(); paWireMore(el); return; }
  if (paTab === 'party') { el.innerHTML = paPartyScreen(); return; }
  if (paTab === 'map')   { paMountPanel(el, 'battlemap'); return; }
  if (paTab === 'notes') { paMountPanel(el, 'notes');     return; }
  if (paTab === 'loot')  { paMountPanel(el, 'loot');      return; }
  if (paTab === 'world') { paMountPanel(el, 'world');     return; }
}

// The map and the notes are the DM panels, mounted whole. Not rewritten:
// the map carries fog, the background image, rotation, scale and its own live
// sync, and a second renderer would be a second set of those to keep right.
// Its editing toolbar is hidden by CSS in this shell — see .pa-mount rules.
// The inverse of paMountPanel. Reads which panel is mounted off the DOM
// rather than a variable, so it stays right even if a render is missed.
function paUnmountCurrent(host){
  if (host.querySelector('.pa-sheet') && typeof CS !== 'undefined' && CS && CS.embed && typeof csClose === 'function') csClose();
  const box = host.querySelector('.pa-mount');
  if (!box) return;
  if (box.dataset.paMount === 'map' && paMapObs){ paMapObs.disconnect(); paMapObs = null; }
  const tab = box.dataset.paMount;
  const id = tab === 'map' ? 'battlemap' : tab === 'notes' ? 'notes'
           : tab === 'loot' ? 'loot' : tab === 'world' ? 'world' : null;
  const def = id && panelDefs[id];
  if (!def) return;
  try { if (typeof def.unmount === 'function') def.unmount(); } catch(e){}
  // unmount() is supposed to clear this; make sure, because everything
  // downstream treats a set _body as "on screen".
  def._body = null;
}

// ─── The map: where am I? ────────────────────────────────────────────────────
// The Map tab opens on your own token, and keeps it in view when it moves —
// the DM dragging it, or you. Only when it MOVES: pan away to look at
// something and the map stays where you put it until your token goes
// somewhere. "Me" in the bar brings you back.
let paMapObs = null, paMapLast = null;
// Until the player first touches the map, it keeps settling on them: the
// map's picture arrives after the tab opens and the view refits to it, which
// left their token off to one side (or off the screen) of a map that had
// centred on it a moment before.
// (and the DM putting up another map is an opening too: it arrives fitted
// whole, the token tiny again)
let paMapHeld = false, paMapOpened = 0, paMapPath = null;
// How far (screen px) your token sits from the middle of the map's view.
function paMyOffset(){
  const t = paMyToken(); if (!t) return null;
  const host = document.getElementById('pa-screen');
  const sc = host && host.querySelector('.pa-mount #map-scroll');
  const el = host && host.querySelector('.pa-mount .map-token[data-tid="' + CSS.escape(String(t.id)) + '"]');
  if (!el || !sc) return null;
  const r = el.getBoundingClientRect(), s = sc.getBoundingClientRect();
  return Math.hypot(r.left + r.width / 2 - s.left - s.width / 2, r.top + r.height / 2 - s.top - s.height / 2);
}
function paMyToken(){
  const pc = paPc(), B = panelDefs.battlemap;
  if (!pc || !B || !Array.isArray(B._tokens)) return null;
  return B._tokens.find(t => t.cid === pc.id) || B._tokens.find(t => t.isPC && t.label === pc.name) || null;
}
// zoomIn: on a big map fitted to a phone a square can be a few pixels, and
// the finger-sized tap targets of neighbouring tokens cover each other —
// reaching for your token picks up the one beside it. "Me" and the start of
// your turn zoom in until a square is big enough to put a finger on. Only
// in: a player who has zoomed in further keeps their zoom.
const PA_MIN_SQUARE = 32;
// A map square on the screen, in px (Infinity with no map to measure).
function paSquarePx(){ const B = panelDefs.battlemap; if (!B || typeof B._screenScale !== 'function' || typeof B._csScreen !== 'function') return Infinity; const v = B._csScreen() * B._screenScale(); return v > 0 ? v : Infinity; }
function paCenterOnMe(smooth, zoomIn){
  const t = paMyToken(); if (!t) return false;
  return paCenterOnToken(t, smooth, zoomIn);
}
// A screen with no character of its own — the table's TV — keeps whoever's
// turn it is in view: when the turn passes, the map goes to them. Not to a
// creature the players can't see (hidden by the DM, under the fog), which
// would give it away.
let paFollowKey = null;
function paFollowTurn(){
  if (paPc() || paTab !== 'map') return;
  const B = panelDefs.battlemap; if (!B || !B._body) return;
  const id = state.activeCombatantId, key = (state.combatRound || 1) + ':' + id;
  if (!id || key === paFollowKey) return;
  paFollowKey = key;
  const c = (state.combatants || []).find(x => x.id === id); if (!c) return;
  const t = typeof sktTokenForCombatant === 'function' ? sktTokenForCombatant(B._tokens || [], c) : null;
  if (!t || t.hidden || (typeof B._shownToPlayers === 'function' && !B._shownToPlayers(t))) return;
  setTimeout(() => paCenterOnToken(t, true), 60);
}
function paCenterOnToken(t, smooth, zoomIn){
  if (!t) return false;
  const host = document.getElementById('pa-screen');
  const sc = host && host.querySelector('.pa-mount #map-scroll');
  const B = panelDefs.battlemap;
  if (zoomIn && sc && B && typeof B._screenScale === 'function'){
    const sq = B._csScreen() * B._screenScale();
    if (sq > 0 && sq < PA_MIN_SQUARE){
      B._applyViewScale((B._viewScale || 1) * PA_MIN_SQUARE / sq);
      B._isFitted = false; B._saveViewState();
      smooth = false;
    }
  }
  const el = host && host.querySelector('.pa-mount .map-token[data-tid="' + CSS.escape(String(t.id)) + '"]');
  if (!el || !sc) return false;
  const r = el.getBoundingClientRect(), s = sc.getBoundingClientRect();
  sc.scrollTo({ left: sc.scrollLeft + (r.left + r.width / 2) - (s.left + s.width / 2),
                top: sc.scrollTop + (r.top + r.height / 2) - (s.top + s.height / 2), behavior: smooth ? 'smooth' : 'auto' });
  if (t === paMyToken()) paMapLast = t.x + ',' + t.y;
  return true;
}
function paWatchMap(host){
  if (paMapObs) paMapObs.disconnect();
  paMapLast = null; paMapHeld = false; paMapOpened = Date.now(); paMapPath = (panelDefs.battlemap || {})._bgMapPath || null;
  const box = host.querySelector('.pa-mount'); if (!box || typeof MutationObserver !== 'function') return;
  const held = () => { paMapHeld = true; };
  ['touchstart', 'mousedown', 'wheel'].forEach(ev => box.addEventListener(ev, held, { passive: true, capture: true }));
  let pend = null;
  paMapObs = new MutationObserver(() => {
    clearTimeout(pend);
    pend = setTimeout(() => {
      if (paTab !== 'map') return;
      const t = paMyToken(); if (!t) return;
      // Another map: settle on them again, as at opening.
      const path = (panelDefs.battlemap || {})._bgMapPath || null;
      if (path !== paMapPath){ paMapPath = path; paMapLast = null; paMapHeld = false; paMapOpened = Date.now(); }
      // Your token arrived after the map opened (the DM just placed it): the
      // bar gets its Me button.
      if (!document.querySelector('[data-pa-me]')){ document.querySelector('#pa-screen .pa-draw')?.remove(); paAddDrawBar(document.getElementById('pa-screen')); }
      const k = t.x + ',' + t.y;
      // Opening (until the player touches the map): onto them at a square
      // a finger can use, as Me does — a whole map fitted to a phone left
      // their token about 20 px across, with nothing to centre on. Moving
      // later only follows, at the zoom they have.
      const settling = !paMapHeld && Date.now() - paMapOpened < 15000;
      if (k !== paMapLast) paCenterOnMe(paMapLast != null, paMapLast == null && settling);
      // (or the map fitted itself to the phone after that first centring:
      // the 60 ms one found 93 px squares, the fit then made them 14.5, and
      // Kael opened his turn on nine tokens a fingertip wide)
      else if (settling && ((paMyOffset() || 0) > 8 || paSquarePx() < PA_MIN_SQUARE)) paCenterOnMe(false, true);
    }, 120);
  });
  paMapObs.observe(box, { subtree: true, childList: true, attributes: true, attributeFilter: ['style'] });
  // Once the stage has its size (the map image sets it).
  setTimeout(() => { if (paTab === 'map') paCenterOnMe(false, true); }, 60);
}

function paMountPanel(host, id){
  const def = panelDefs[id];
  const box = document.createElement('div');
  box.className = 'pa-mount';
  box.dataset.paMount = paTab;
  host.appendChild(box);
  if (!def){ box.innerHTML = '<div class="pa-empty">Not available.</div>'; return; }
  try { def.mount(box); } catch(e){ box.innerHTML = '<div class="pa-empty">Could not load.</div>'; }
  if (id === 'battlemap'){ paAddDrawBar(host); paWatchMap(host); }
}

// ─── Drawing on the map ──────────────────────────────────────────────────────
// Players draw on the map — marking a route, circling the thing they want to
// investigate, sketching the room as they picture it. That is table
// conversation, not DM authority, so it stays.
//
// It is a small bar of our own rather than the DM's toolbar unhidden, because
// that toolbar also carries rotate, scale, fog, grid alignment and the token
// controls. Three buttons, driven by the panel's own actions so the drawing,
// the undo stack and the sync are all the ones that already work.
const PA_DRAW = [
  { act:'tool-draw',  icon:'i-pencil', label:'Draw',  tool:'draw'  },
  { act:'tool-erase', icon:'i-trash',  label:'Erase', tool:'erase' },
  { act:'tool-ruler', icon:'i-ruler',  label:'Ruler', tool:'ruler' },
  // A spell's area, laid on the map by the player casting it — where the
  // fireball goes is theirs to show. Their own areas only: the DM's stay put.
  { act:'tool-area',  icon:'i-burst',  label:'Area',  tool:'area'  },
  // How high their character is flying (the Fly spell, wings, a broom).
  // ("Height" on the button: under its icon on a phone there's room for a word)
  { act:'height',     icon:'i-up',     label:'Height & light', short:'Height', mine:true },
  { act:'undo',       icon:'i-undo',   label:'Undo'                },
];
let paHeightOpen = false;
// An emanation is laid by pressing the creature it comes from.
const PA_AREA_SHAPES = [['circle', 'Sphere'], ['cyl', 'Cylinder'], ['cone', 'Cone'], ['line', 'Line'], ['cube', 'Cube'], ['aura', 'Emanation']];
// Shape, size and (a line's) width of the next area: kept on the panel, and
// in its own (hidden) toolbar controls, which the area tool reads.
function paAreaSet(shape, dSize, dWidth){
  const B = panelDefs.battlemap; if (!B) return;
  B._pendArea = null;   // (one of their own choosing, not the spell's)
  if (shape) B._tplShape = shape;
  if (dSize) B._tplSize = Math.max(5, Math.min(300, (+B._tplSize || 20) + dSize));
  if (dWidth && B._tplShape === 'cyl') B._tplHeight = Math.max(5, Math.min(300, (+B._tplHeight || 40) + dWidth));
  else if (dWidth) B._tplWidth = Math.max(5, Math.min(60, (+B._tplWidth || 5) + dWidth));
  const hh = document.querySelector('.pa-mount #tpl-height'); if (hh) hh.value = B._tplHeight || 40;
  const sel = document.querySelector('.pa-mount #tpl-shape'), sz = document.querySelector('.pa-mount #tpl-size'), wd = document.querySelector('.pa-mount #tpl-width');
  if (sel) sel.value = B._tplShape;
  if (sz) sz.value = B._tplSize;
  if (wd) wd.value = B._tplWidth || 5;
  const host = document.getElementById('pa-screen');
  const old = host && host.querySelector('.pa-draw');
  if (old) old.remove();
  if (host) paAddDrawBar(host);
}
// A class as a name: "rogue" is how it's stored.
function paClsName(c){ return String(c || '').replace(/\b\w/g, ch => ch.toUpperCase()); }
function paAddDrawBar(host){
  const B = panelDefs.battlemap;
  const bar = document.createElement('div');
  bar.className = 'pa-draw';
  const myTok = paMyToken();
  if (!myTok) paHeightOpen = false;
  bar.innerHTML = (myTok ? `<button class="pa-draw-b" data-pa-me="1">${typeof ICO === 'function' ? ICO('i-target') : ''}<span>Me</span></button>` : '') + PA_DRAW.filter(d => !d.mine || myTok).map(d =>
    `<button class="pa-draw-b ${(d.tool && B && B._tool === d.tool) || (d.act === 'height' && paHeightOpen) ? 'on' : ''}" data-pa-draw="${d.act}" title="${d.label}" aria-label="${d.label}">
       ${typeof ICO === 'function' ? ICO(d.icon) : ''}<span>${d.short || d.label}</span>
     </button>`).join('');
  // With the pencil on, its widths sit just above the bar: a dot each, drawn
  // the size and colour the line will be.
  if (B && B._tool === 'draw'){
    const sizes = document.createElement('div');
    sizes.className = 'pa-draw-sizes';
    sizes.setAttribute('role', 'group');
    sizes.setAttribute('aria-label', 'Line width');
    sizes.innerHTML = PA_DRAW_SIZES.map(s =>
      `<button class="pa-draw-sz ${B._drawSize === s.v ? 'on' : ''}" data-pa-size="${s.v}" aria-label="${s.label}" aria-pressed="${B._drawSize === s.v}" title="${s.label}">
         <i style="width:${s.dot}px;height:${s.dot}px;background:${B._drawColor || '#ff4040'}"></i>
       </button>`).join('');
    bar.appendChild(sizes);
  }
  // Height open: up and down 5 ft at a time.
  if (paHeightOpen && myTok && B){
    const hc = document.createElement('div');
    hc.className = 'pa-draw-sizes pa-area-ctl pa-height-ctl';
    hc.setAttribute('role', 'group');
    hc.setAttribute('aria-label', 'Height');
    hc.innerHTML = '<div class="pa-area-row"><span class="pa-area-l">Height</span>'
      + '<button class="pa-area-b" data-pa-draw="elev-down" aria-label="5 ft lower">−</button>'
      + '<b class="pa-area-ft pa-elev-v">' + (B._elevText(myTok) || 'ground') + '</b>'
      + '<button class="pa-area-b" data-pa-draw="elev-up" aria-label="5 ft higher">+</button></div>'
      // …and the light they carry: a torch lit, a Light cantrip on the shield.
      + '<div class="pa-area-row"><span class="pa-area-l">Light</span><select class="pa-light-sel" data-pa-light aria-label="Light you carry">'
      + (typeof SKT_LIGHTS !== 'undefined' ? SKT_LIGHTS : []).map(l => '<option value="' + l[0] + '"' + ((myTok.lt ? (SKT_LIGHTS.find(x => x[2] === +myTok.lt.b && x[3] === +myTok.lt.d) || ['torch'])[0] : 'none') === l[0] ? ' selected' : '') + '>' + l[1] + '</option>').join('')
      + '</select></div>';
    bar.appendChild(hc);
  }
  // With the area tool on: its shape, and its size in feet.
  if (B && B._tool === 'area'){
    const ctl = document.createElement('div');
    ctl.className = 'pa-draw-sizes pa-area-ctl';
    ctl.setAttribute('role', 'group');
    ctl.setAttribute('aria-label', 'Area shape and size');
    const cur = B._tplShape || 'circle', ft = +B._tplSize || 20, wd = +B._tplWidth || 5;
    const pa = B._pendArea;
    // (a spell just cast: what to do with it, not shapes to pick from)
    if (pa) ctl.innerHTML = '<div class="pa-area-row"><span class="pa-area-l">' + csE(pa.spell) + ': tap where it ' + (pa.self ? 'points' : 'goes') + '</span></div><div class="pa-area-row"><button class="pa-area-b" data-pa-draw="tool-area">Cancel</button></div>';
    // Two rows: five shapes don't fit a phone beside the size.
    else ctl.innerHTML = '<div class="pa-area-row">' + PA_AREA_SHAPES.map(([v, l]) => `<button class="pa-area-b ${cur === v ? 'on' : ''}" data-pa-shape="${v}" aria-pressed="${cur === v}">${l}</button>`).join('') + '</div>'
      + `<div class="pa-area-row"><button class="pa-area-b" data-pa-asize="-5" aria-label="5 ft smaller">−</button><b class="pa-area-ft">${ft} ft</b><button class="pa-area-b" data-pa-asize="5" aria-label="5 ft bigger">+</button>`
      + (cur === 'line' ? `<span class="pa-area-l">width</span><button class="pa-area-b" data-pa-awidth="-5" aria-label="5 ft narrower">−</button><b class="pa-area-ft pa-area-w">${wd} ft</b><button class="pa-area-b" data-pa-awidth="5" aria-label="5 ft wider">+</button>` : '')
      + (cur === 'cyl' ? `<span class="pa-area-l">high</span><button class="pa-area-b" data-pa-awidth="-5" aria-label="5 ft lower">−</button><b class="pa-area-ft pa-area-w">${+B._tplHeight || 40} ft</b><button class="pa-area-b" data-pa-awidth="5" aria-label="5 ft higher">+</button>` : '')
      + (cur === 'aura' ? '<span class="pa-area-l">press a creature</span>' : '')
      + '</div>';
    bar.appendChild(ctl);
  }
  host.appendChild(bar);
}
const PA_DRAW_SIZES = [
  { v: 2,  label: 'Thin',   dot: 4  },
  { v: 4,  label: 'Medium', dot: 7  },
  { v: 8,  label: 'Thick',  dot: 11 },
  { v: 16, label: 'Huge',   dot: 17 },
];
function paDrawSize(v){
  const B = panelDefs.battlemap; if (!B || typeof B._setDrawSize !== 'function') return;
  B._setDrawSize(v);
  const host = document.getElementById('pa-screen');
  const old = host && host.querySelector('.pa-draw');
  if (old) old.remove();
  if (host) paAddDrawBar(host);
}
function paDraw(act){
  const B = panelDefs.battlemap; if (!B) return;
  if (act === 'height' || act === 'elev-up' || act === 'elev-down'){
    const me = paMyToken();
    if (act === 'height'){ paHeightOpen = !paHeightOpen; if (paHeightOpen && B._tool){ B._tool = ''; try { B._render(); } catch(e){} } }
    else if (me) B._setElev(me, (+me.elev || 0) + (act === 'elev-up' ? 5 : -5));
    const host = document.getElementById('pa-screen'), old = host && host.querySelector('.pa-draw');
    if (old) old.remove();
    if (host) paAddDrawBar(host);
    return;
  }
  paHeightOpen = false;
  // Straight through the panel's own toolbar handler, so a player's stroke is
  // the same object the DM's is and lands in the same undo stack.
  const btn = document.querySelector('.pa-mount [data-mact="' + act + '"]');
  if (btn){ btn.click(); }
  else if (act.startsWith('tool-')){
    const t = act.slice(5);
    B._tool = B._tool === t ? '' : t;
    try { B._render(); } catch(e){}
  } else if (typeof B._undo === 'function'){ try { B._undo(); } catch(e){} }
  // The panel re-rendered its own DOM; put our bar back on top of it.
  const host = document.getElementById('pa-screen');
  const old = host && host.querySelector('.pa-draw');
  if (old) old.remove();
  if (host) paAddDrawBar(host);
}
// The map tools' bar, drawn again over a map that was.
function paDrawBarAgain(){
  const host = document.getElementById('pa-screen'), old = host && host.querySelector('.pa-draw');
  if (old) old.remove();
  if (host && paTab === 'map') paAddDrawBar(host);
}
// A spell just cast: over to the map, its area ready to lay.
function paLayArea(a){
  const B = panelDefs.battlemap, me = paPc(); if (!B || !me) return;
  if (paTab !== 'map'){ paTabTrail.push(paTab); paTab = 'map'; paKeepTab(); paRender(); }
  let n = 0;
  const go = () => { if (!B._body || !document.querySelector('.pa-mount #map-stage')){ if (n++ < 40) setTimeout(go, 100); return; } B._spellAreaStart(a, me.id); paDrawBarAgain(); };
  go();
}
let paRefreshT = null;
function paRefreshMount(tab){
  const id = tab === 'map' ? 'battlemap' : tab === 'notes' ? 'notes'
           : tab === 'world' ? 'world' : null;
  if (!id) return;
  const def = panelDefs[id];
  // Not under a finger. A redraw while the player dragged their token (the
  // rules data arriving, the DM changing someone's hit points) rebuilt the
  // map and the dragged token with it: the move was lost. It waits till
  // the drag, stroke or brush is done — as the map's own sync already did.
  if (def && typeof def._gestureBusy === 'function' && def._gestureBusy()){
    clearTimeout(paRefreshT);
    paRefreshT = setTimeout(() => { if (paTab === tab) paRefreshMount(tab); }, 150);
    return;
  }
  try { def && def._render && def._render(); } catch(e){}
}

// ─── What a condition does ────────────────────────────────────────────────────
// The rules entry for a condition, from the same 5e data the search uses; the
// sheet's condition chips open it (char-sheet.js).
// The DM's own label may carry a level or a note ("Exhaustion 2",
// "Frightened (dragon)"), so the lookup tries the leading words.
function paConditionEntry(name){
  if (typeof _5eData === 'undefined' || !Array.isArray(_5eData)) return null;
  const words = String(name || '').toLowerCase().replace(/\(.*?\)/g, ' ').replace(/[^a-z ]+/g, ' ').trim().split(/\s+/).filter(Boolean);
  for (let n = words.length; n > 0; n--){
    const want = words.slice(0, n).join(' ');
    const hits = _5eData.filter(d => (d.cat === 'condition' || d.cat === 'disease' || d.cat === 'status')
                                  && String(d.name).toLowerCase() === want);
    if (hits.length){
      // The 2024 rules when both printings are loaded.
      return hits.find(d => /XPHB|2024/.test(String(d._source || ''))) || hits[0];
    }
  }
  return null;
}

// A lowered maximum: the bar is measured against the NORMAL maximum and the
// part taken away shows as a striped end (the Party tab's hit point bars).
function paBarW(rec, pct){
  const g = (typeof sktHpBarParts === 'function') ? sktHpBarParts(rec || {}) : null;
  return (g && g.loss) ? g.pct : pct;
}
function paLostSeg(rec){
  const g = (typeof sktHpBarParts === 'function') ? sktHpBarParts(rec || {}) : null;
  return (g && g.loss) ? '<b class="pa-hp-lost" style="width:' + g.lostPct + '%"></b>' : '';
}

// ─── The player's own bookkeeping ─────────────────────────────────────────────
// Which party slot is this phone's character, and a small buzz when a tap
// writes to it. The writes go to the character's own party record — the sync
// merges it field by field, so a player and the DM changing it at the same
// moment both land.
function paMyIdx(){ const id = paMe().pcId; return id ? (state.party || []).findIndex(p => p.id === id) : -1; }
function paTick(){ try { navigator.vibrate && navigator.vibrate(12); } catch(e){} }
// Short rest: spend hit dice one at a time (the party sheet's own roll, so
// the house ruling on minimum healing is the same everywhere), then finish
// the rest — short-rest resources and Pact Magic come back, concentration
// and rage end, exactly as the DM's party short rest does.
// Who else is at the table, from a phone. Same list the DM sees, same
// Resync button — if the DM's laptop is the one that drifted, the player
// holding the phone can fix it without anyone getting up.
function paShowDevices(){
  document.getElementById('pa-devices')?.remove();
  if (typeof sktPresenceListHtml !== 'function') return;
  const ov = document.createElement('div');
  ov.id = 'pa-devices'; ov.className = 'pa-handout';
  const paint = () => {
    ov.innerHTML = '<div class="pa-ho-card" role="dialog" aria-modal="true" aria-label="Who is connected">'
      + '<div class="pa-ho-head"><b>Who&#8217;s connected</b></div>'
      + '<div class="pa-ho-body">' + sktPresenceListHtml() + '</div>'
      + '<div class="pa-rest-btns"><button class="btn" data-dev="close">Close</button></div></div>';
  };
  const t = setInterval(paint, 4000);
  ov.addEventListener('click', e => {
    if (e.target.closest('[data-dev="close"]') || e.target === ov){ clearInterval(t); ov.remove(); }
    else if (e.target.closest('[data-pres-resync]')) setTimeout(paint, 50);
  });
  paint();
  document.body.appendChild(ov);
}

function paOpenShortRest(req){
  const i = paMyIdx(); if (i < 0) return;
  document.getElementById('pa-rest')?.remove();
  const P = panelDefs.party;
  const ov = document.createElement('div');
  ov.id = 'pa-rest'; ov.className = 'pa-handout';
  // Opened by the DM's party short rest: finishing it tells the DM this
  // character is done, and the DM finishing the rest closes this screen.
  if (req && req.id) ov.dataset.rid = req.id;
  const log = [];
  const paint = () => {
    const pc = state.party[paMyIdx()]; if (!pc) return ov.remove();
    const hd = pc.hitDice || { current: 0, max: 0 };
    const con = (pc.abilities && typeof pc.abilities.con === 'number') ? Math.floor((pc.abilities.con - 10) / 2) : 0;
    ov.innerHTML = '<div class="pa-ho-card pa-rest-card" role="dialog" aria-modal="true" aria-label="Short rest">'
      + '<div class="pa-ho-head"><b>💤 Short rest</b></div>'
      + '<div class="pa-ho-body">'
      +   '<div class="pa-rest-hp">HP <b>' + pc.hp + '</b> / ' + pc.hpMax + ' · Hit dice <b>' + (hd.current || 0) + '/' + hd.max + '</b> ' + paEsc(typeof sktHdLabel === 'function' ? sktHdLabel(pc) : (hd.dieType || 'd8'))
      +   ' · CON ' + (con >= 0 ? '+' : '') + con + '</div>'
      // A multiclass character picks the size: one button per die left.
      +   ((P && typeof sktHdPools === 'function' && sktHdPools(pc).length > 1)
            ? sktHdPools(pc).map(p => '<button class="btn primary pa-rest-spend" data-rest="spend" data-die="' + paEsc(p.die) + '"' + (p.current > 0 && pc.hp < pc.hpMax ? '' : ' disabled') + '>🎲 Spend a ' + paEsc(p.die) + ' <span class="pa-dim">(' + p.current + ' left)</span></button>').join('')
            : '<button class="btn primary pa-rest-spend" data-rest="spend"' + ((hd.current || 0) > 0 && pc.hp < pc.hpMax ? '' : ' disabled') + '>🎲 Spend a hit die</button>')
      // A real die: type what it showed, then Spend (it was the app's roll only).
      +   ((hd.current || 0) > 0 && pc.hp < pc.hpMax ? '<label class="pa-init-type">Rolled it yourself? Type it, then Spend <input data-rest-val type="number" min="1" inputmode="numeric" placeholder="e.g. 5"></label>' : '')
      +   (log.length ? '<div class="pa-rest-log">' + log.map(l => '<div>' + l + '</div>').join('') + '</div>' : '')
      + '</div>'
      + '<div class="pa-rest-btns"><button class="btn" data-rest="cancel">Not now</button>'
      + '<button class="btn primary" data-rest="finish">Finish the short rest</button></div></div>';
  };
  ov.addEventListener('click', e => {
    const b = e.target.closest('[data-rest]'); if (!b) return;
    const idx = paMyIdx(); if (idx < 0) return ov.remove();
    if (b.dataset.rest === 'spend' && P && typeof P._rollHitDie === 'function'){
      const typed = parseInt((ov.querySelector('[data-rest-val]') || {}).value, 10);
      const r = P._rollHitDie(idx, typed >= 1 ? typed : null, b.dataset.die || null);
      if (r) log.push(paEsc('d' + r.sides + ' (' + r.roll + ') ' + (r.conMod >= 0 ? '+' : '') + r.conMod + ' = ' + r.heal + ' HP'));
      paTick(); paint(); paRenderScreen();
    } else if (b.dataset.rest === 'finish'){
      if (P && typeof P._shortRestOne === 'function'){ P._shortRestOne(state.party[idx], idx); save(); }
      if (ov.dataset.rid) paAnswerRoll(0, true);
      ov.remove(); paRenderScreen();
      if (typeof showToast === 'function') showToast('💤 Short rest done');
    } else if (b.dataset.rest === 'cancel') ov.remove();
  });
  paint();
  document.body.appendChild(ov);
}


// First run: pick who you are. Also reachable later via Change, because a
// shared tablet passed round the table is one device and several players.
function paPickerScreen(){
  // sktPlayerParty, not state.party: a rival is stored in the same array
  // and would otherwise appear here with its hit points on every phone.
  const list = sktPlayerParty();
  // A player can make their own character here; it joins the party like
  // any other and this phone becomes that character.
  const build = typeof openCharBuilder === 'function'
    ? '<button class="btn primary pa-build" data-pa-build="new">' + (typeof ICO === 'function' ? ICO('i-user') : '') + ' Build a new character</button>' : '';
  if (!list.length && typeof sktAwaitingSync !== 'undefined' && sktAwaitingSync){
    return `<div class="pa-card pa-connecting">${typeof emptyState === 'function' ? emptyState({
      icon:'i-turn', title:'Connecting to your table…',
      hint:'The party appears here in a moment.' }) : 'Connecting…'}</div>`;
  }
  if (!list.length){
    return `<div class="pa-card">${typeof emptyState === 'function' ? emptyState({
      icon:'i-heart', title:'No party yet',
      hint:'Once the DM has added characters, pick yours here — or build one.' }) : 'No party yet.'}${build}</div>`;
  }
  return `<div class="pa-card">
    <h3 class="pa-pick-h">Which one are you?</h3>
    <p class="pa-pick-p">Kept on this device. Everything else on this screen follows from it —
      whose turn it is, your HP, your reactions.</p>
    <div class="pa-pick">${list.map(p => `
      <button class="pa-pick-b" data-pa-pick="${paEsc(p.id)}">
        <span class="pa-avatar sm">${paFace(p)}</span>
        <span class="pa-pick-n">${paEsc(p.name)}</span>
        <span class="pa-pick-s">${paEsc([paClsName(p.cls), p.level ? 'Level ' + p.level : ''].filter(Boolean).join(' · '))}</span>
      </button>`).join('')}</div>
    ${build}
  </div>`;
}

// ─── Party ───────────────────────────────────────────────────────────────────
// Collapsed it answers the question a player asks at a glance — who is hurt.
// Expanded it is the rest of the character sheet, because the other half of
// what a player asks is "what can you actually do?" and the alternative is
// leaning over to read somebody else's phone.
const PA_ABIL = [['str','STR'],['dex','DEX'],['con','CON'],['int','INT'],['wis','WIS'],['cha','CHA']];
const PA_SKILLS = {
  acrobatics:'Acrobatics', animalHandling:'Animal Handling', arcana:'Arcana',
  athletics:'Athletics', deception:'Deception', history:'History', insight:'Insight',
  intimidation:'Intimidation', investigation:'Investigation', medicine:'Medicine',
  nature:'Nature', perception:'Perception', performance:'Performance',
  persuasion:'Persuasion', religion:'Religion', sleightOfHand:'Sleight of Hand',
  stealth:'Stealth', survival:'Survival',
};
// (a number, or one kept as text with its sign — the sheet keeps a spell
// attack as "+7", and that came out "++7")
const paSign = n => { const v = parseInt(n, 10); return isNaN(v) ? String(n) : (v >= 0 ? '+' : '') + v; };
const paMod = v => (typeof v === 'number' ? Math.floor((v - 10) / 2) : null);

// Which sheets are open, by character id. Kept in memory, not stored: a
// glance at somebody else's sheet is not a preference.
const paOpenMates = new Set();

// Everything a player might reasonably want off another character's sheet,
// read-only, and each block skipped entirely when there is nothing in it —
// a hand-entered character with no imported skills shows no skills section
// rather than eighteen dashes.
function paSheetDetail(p){
  const sh = p.sheet || {};
  const ab = p.abilities || {};
  const bits = [];
  if (p.spd) bits.push(`Speed ${p.spd} ft`);
  if (sh.passivePerception || p.pp) bits.push(`Passive Perception ${sh.passivePerception || p.pp}`);
  if (sh.profBonus) bits.push(`Proficiency ${paSign(sh.profBonus)}`);
  if (sh.spellSaveDc) bits.push(`Spell save DC ${sh.spellSaveDc}`);
  if (sh.spellAtkBonus) bits.push(`Spell attack ${paSign(sh.spellAtkBonus)}`);
  if (p.hitDice) bits.push(`Hit dice ${p.hitDice.current}/${p.hitDice.max}${p.hitDice.dieType || ''}`);
  if (sh.size && sh.size !== 'Medium') bits.push(sh.size);
  if (sh.details && sh.details.alignment) bits.push(sh.details.alignment);
  // The purse as the sheet keeps it: gold, and the rest (silver, platinum)
  // that "0 gp" left out.
  if (typeof p.gold === 'number' || p.coins){ const c = Object.assign({ pp: 0, ep: 0, sp: 0, cp: 0 }, p.coins || {}, { gp: +p.gold || 0 });
    bits.push(['pp', 'gp', 'ep', 'sp', 'cp'].filter(k => +c[k]).map(k => (+c[k]).toLocaleString() + ' ' + k).join(' ') || '0 gp'); }

  const abils = PA_ABIL.filter(([k]) => typeof ab[k] === 'number').map(([k, l]) =>
    `<div class="pa-ab"><span class="pa-ab-l">${l}</span><span class="pa-ab-v">${ab[k]}</span>
      <span class="pa-ab-m">${paSign(paMod(ab[k]))}</span></div>`).join('');

  const saves = Object.keys(sh.saves || {}).filter(k => typeof sh.saves[k] === 'number')
    .map(k => `<span class="pa-kv"><b>${k.toUpperCase()}</b> ${paSign(sh.saves[k])}</span>`).join('');

  const skills = Object.keys(sh.skills || {}).filter(k => typeof sh.skills[k] === 'number')
    .sort((a, b) => (PA_SKILLS[a] || a).localeCompare(PA_SKILLS[b] || b))
    .map(k => `<span class="pa-kv"><b>${paEsc(PA_SKILLS[k] || k)}</b> ${paSign(sh.skills[k])}</span>`).join('');

  // One store for slots — resource pools named "Spell Slots L1" are migrated
  // into sheet.spellSlots on load, so there is nothing to de-duplicate here.
  const res = (p.resources || []).map(r =>
    `<span class="pa-kv"><b>${paEsc(r.name)}</b> ${r.current}/${r.max}</span>`).join('');
  const slots = sh.spellSlots ? Object.keys(sh.spellSlots).map(n => parseInt(n))
    .filter(n => n >= 1 && (sh.spellSlots[n].total || 0) > 0).sort((a, b) => a - b)
    .map(l => { const s = sh.spellSlots[l];
      return `<span class="pa-kv"><b>Slots L${l}</b> ${(s.total || 0) - (s.expended || 0)}/${s.total || 0}</span>`;
    }).join('') : '';

  const atks = (Array.isArray(sh.attacks) ? sh.attacks : []).filter(a => a && a.name).map(a =>
    `<div class="pa-mate-atk"><b>${paEsc(a.name)}</b>
      <span>${paEsc(a.atkBonus || '')}${a.atkBonus && a.damage ? ' · ' : ''}${paEsc(typeof sktSpellTyped === 'function' ? sktSpellTyped(p, a, a.damage) : a.damage || '')}</span></div>`).join('');

  const spells = (Array.isArray(sh.spells) ? sh.spells : [])
    .map(s => `<span class="pa-chip">${paEsc(s)}</span>`).join('');
  // A wizard's book holds more than is prepared today.
  const book = (Array.isArray(sh.spellbook) ? sh.spellbook : []).filter(s => !(sh.spells || []).includes(s))
    .map(s => `<span class="pa-chip dim">${paEsc(s)}</span>`).join('');
  // Who they are, from the builder's Details step.
  const det = sh.details || {};
  const about = [['appearance', 'Appearance'], ['personality', 'Personality'], ['ideals', 'Ideals'], ['bonds', 'Bonds'], ['flaws', 'Flaws'], ['backstory', 'Backstory']]
    .filter(([k]) => det[k]).map(([k, l]) => `<div class="pa-about"><b>${l}</b><div>${paEsc(det[k]).replace(/\n/g, '<br>')}</div></div>`).join('');
  const feats = (Array.isArray(p.feats) ? p.feats : [])
    .map(f => `<span class="pa-chip">${paEsc(f)}</span>`).join('');

  const sec = (title, body) => body ? `<div class="pa-mate-sec"><h5>${title}</h5><div class="pa-kvs">${body}</div></div>` : '';
  const any = bits.length || abils || saves || skills || res || slots || atks || spells || feats;
  if (!any) return `<div class="pa-mate-body"><div class="pa-mate-none">
    Nothing on this sheet yet — the DM fills these in on the party card, or a
    character-sheet PDF import brings them across.</div></div>`;
  return `<div class="pa-mate-body">
    ${typeof openCharSheet === 'function' ? `<button class="btn pa-mate-sheet" data-pa-sheet="${paEsc(p.id)}">📜 Open the whole sheet</button>` : ''}
    ${bits.length ? `<div class="pa-mate-line">${bits.map(paEsc).join(' · ')}</div>` : ''}
    ${abils ? `<div class="pa-abs">${abils}</div>` : ''}
    ${sec('Saving throws', saves)}
    ${sec('Skills', skills)}
    ${sec('Resources', res + slots)}
    ${atks ? `<div class="pa-mate-sec"><h5>Attacks</h5>${atks}</div>` : ''}
    ${sec('Feats', feats)}
    ${sec('Spells', spells)}
    ${sec('Also in the spellbook', book)}
    ${about ? `<div class="pa-mate-sec"><h5>About</h5>${about}</div>` : ''}
  </div>`;
}

function paPartyScreen(){
  // A rival is not one of the players, so it is not on the list of who you
  // might be.
  const list = sktPlayerParty();
  const meId = paMe().pcId;
  if (!list.length) return `<div class="pa-card"><div class="pa-empty">No party yet.</div></div>`;
  return `<div class="pa-card">${list.map(p => {
    const c = (state.combatants || []).find(x => x.isPC && x.id === p.id);
    const hp = c ? c.hp : p.hp, hpMax = c ? c.hpMax : p.hpMax;
    const pct = hpMax ? Math.max(0, (hp / hpMax) * 100) : 0;
    const col = pct <= 0 ? '#5a3a3a' : pct < 35 ? 'var(--danger)' : pct < 75 ? 'var(--warning)' : 'var(--success)';
    // Out of a fight a character's conditions are on the character, not a
    // combatant: a poisoned friend showed nothing here. Exhaustion too.
    const cl = [...new Set([...(Array.isArray(p.conditions) ? p.conditions : []), ...(c && Array.isArray(c.conditions) ? c.conditions : [])])];
    const exh = Math.max(+p.exhaustion || 0, +(c && c.exhaustion) || 0);
    const conds = cl.map(x => `<span class="pa-cond sm">${paEsc(x)}</span>`).join('') + (exh ? `<span class="pa-cond sm">Exhaustion ${exh}</span>` : '');
    const open = paOpenMates.has(p.id);
    const sub = [paClsName(p.cls), p.subclass, p.level ? 'Level ' + p.level : '', p.away ? 'away from the party' : ''].filter(Boolean).join(' · ');
    return `<div class="pa-mate${p.id === meId ? ' me' : ''}${p.away ? ' away' : ''}${open ? ' open' : ''}">
      <button class="pa-mate-head" data-pa-mate="${paEsc(p.id)}" aria-expanded="${open}">
        <span class="pa-mate-row">
          <span class="pa-caret">${open ? '▾' : '▸'}</span>
          <span class="pa-mate-n">${paEsc(p.name)}${p.id === meId ? ' <i>you</i>' : ''}</span>
          <span class="pa-mate-hp">${hp}/${hpMax}</span>
          <span class="pa-mate-ac">AC ${sktAcOf(p) ?? '–'}</span>
        </span>
        <span class="pa-hp-bar sm"><i style="width:${paBarW(c || p, pct)}%;background:${col}"></i>${paLostSeg(c || p)}</span>
        ${sub ? `<span class="pa-mate-sub">${paEsc(sub)}</span>` : ''}
      </button>
      ${conds ? `<div class="pa-conds sm">${conds}</div>` : ''}
      ${open ? paSheetDetail(p) : ''}
    </div>`;
  }).join('')}</div>`;
}

// ─── The roll card ───────────────────────────────────────────────────────────
// A result floats just above the tab bar, wherever the screen is scrolled.
// It sat at the bottom of the You screen: tap an attack near the top and
// the answer landed a screen and a half below, under Features — and any
// redraw (an HP change from the DM, a sync) wiped it. It lives in the shell
// now, outside every redraw; a tap or twelve seconds puts it away.
let paRollTimer = null;
function paShowRoll(html){
  const box = document.getElementById('pa-roll'); if (!box) return;
  const tabs = document.getElementById('pa-tabs');
  const top = tabs && tabs.offsetParent ? tabs.getBoundingClientRect().top : innerHeight;
  box.style.bottom = Math.max(10, innerHeight - top + 10) + 'px';
  box.innerHTML = html;
  if (typeof sktDiceAnimate === 'function') sktDiceAnimate(box);
  clearTimeout(paRollTimer);
  paRollTimer = setTimeout(paHideRoll, 12000);
}
function paHideRoll(){
  clearTimeout(paRollTimer);
  const box = document.getElementById('pa-roll'); if (box) box.innerHTML = '';
}

// ─── A d20 with the sheet's rules ────────────────────────────────────────────
// The full sheet's own effects, so a check here and a check there agree:
// conditions and exhaustion (csRollEffects), the dice a state adds (Bless's
// d4), a halfling's Lucky and a rogue's Reliable Talent. `pick` is the
// player's own advantage or disadvantage; both together cancel.
function paRollD20(pc, mod, kind, pick){
  const fx = typeof csRollEffects === 'function' ? csRollEffects(pc, kind) : { adv: [], dis: [], bonus: 0, autoFail: '' };
  const up = pick === 'adv' || fx.adv.length > 0, down = pick === 'dis' || fx.dis.length > 0;
  const mode = up && !down ? 'adv' : down && !up ? 'dis' : 'normal';
  const sh = pc.sheet || {}, feats = sh.featureList || [];
  const lucky = feats.some(f => (f.name === 'Lucky' || f.name === 'Luck') && f.from === 'species');
  let rerolled = false;
  const die = () => { const x = sktD(20); if (lucky && x === 1){ rerolled = true; return sktD(20); } return x; };
  const a = die(), b = mode === 'normal' ? null : die();
  let nat = b == null ? a : mode === 'adv' ? Math.max(a, b) : Math.min(a, b);
  const sk = /^check:/.test(kind) ? kind.slice(6) : '';
  let reliable = null;
  if (sk && feats.some(f => f.name === 'Reliable Talent' && !f.info) && (typeof csSkillProf === 'function' ? csSkillProf(sh, sk) : (sh.skillProf || {})[sk]) && nat < 10){ reliable = nat; nat = 10; }
  const tags = typeof csRollTags === 'function' ? csRollTags(kind) : [kind];
  const extra = (sh.rollDice || []).filter(x => (x.on || []).some(t => tags.includes(t))).map(x => ({ label: x.label, die: x.die, n: sktD(x.die) }));
  if (fx.bane) extra.push({ label: 'Bane', die: 4, n: -sktD(4) });
  const m = (+mod || 0) + (fx.bonus || 0);
  const total = nat + m + extra.reduce((s, x) => s + x.n, 0);
  const why = [extra.map(x => x.label + (x.n < 0 ? ' −' + -x.n : ' +' + x.n)).join(', '),
    fx.adv.length ? 'advantage: ' + fx.adv.join(', ') : '', fx.dis.length ? 'disadvantage: ' + fx.dis.join(', ') : '',
    fx.bonus ? (fx.slow ? (fx.bonus + 2 ? 'exhaustion ' + (fx.bonus + 2) + ', ' : '') + 'slowed −2' : 'exhaustion ' + fx.bonus) : '', rerolled ? 'Lucky: rerolled a 1' : '', reliable != null ? 'Reliable Talent: ' + reliable + ' counts as 10' : '']
    .filter(Boolean).join(' · ');
  return { a, b, nat, mode, mod: m, total, why, autoFail: fx.autoFail || '', crit: nat === 20, fumble: nat === 1 };
}
function paD20Html(label, r, extraHtml){
  const dice = r.b == null ? 'd20 ' + r.a : '2d20 ' + r.a + ', ' + r.b + ' (' + r.mode + ')';
  return `<div class="pa-roll-in${r.autoFail ? ' fumble' : r.crit ? ' crit' : r.fumble ? ' fumble' : ''}">
    ${typeof sktDieHtml === 'function' ? sktDieHtml(20, r.nat, r.crit ? 'crit' : r.fumble ? 'fumble' : '') : ''}
    <span class="pa-roll-l">${paEsc(label)}</span>
    <span class="pa-roll-hit">${r.autoFail ? 'Fails' : r.total}</span>
    <span class="pa-roll-d">${paEsc(dice)} ${r.mod >= 0 ? '+ ' + r.mod : '− ' + Math.abs(r.mod)}</span>
    ${r.why || r.autoFail ? `<span class="pa-roll-why">${paEsc(r.autoFail ? r.autoFail + ' — automatic failure' : r.why)}</span>` : ''}
    ${extraHtml || ''}</div>`;
}

// ─── A save's modifier ─────────────────────────────────────────────────────
// The sheet's own save bonus, else the ability modifier plus proficiency.
// The concentration save uses it.
function paAbMod(pc, k){ const v = (pc.abilities || {})[k]; return typeof v === 'number' ? Math.floor((v - 10) / 2) : 0; }
function paSaveMod(pc, k){
  const sh = pc.sheet || {};
  if (sh.saves && sh.saves[k] != null && !isNaN(parseInt(sh.saves[k], 10))) return parseInt(sh.saves[k], 10);
  return paAbMod(pc, k) + ((sh.saveProf || []).includes(k) ? (sh.profBonus || 2) : 0);
}
// A character's face on the phone: their picture or their species' portrait,
// else the first letter of their name.
function paFace(pc){
  const ic = typeof sktPcIcon === 'function' ? sktPcIcon(pc) : '';
  return /^(data:image\/|img\/|https?:\/\/)/.test(ic) && typeof renderIcon === 'function' ? renderIcon(ic, pc.name) : paEsc(String(pc.name || '?').trim().charAt(0).toUpperCase());
}

// ─── Concentration saves ─────────────────────────────────────────────────────
// Hurt while concentrating: the damage code leaves a check on the character
// (DC and spell; see combat.js and party.js) and this phone asks for the
// roll — the DM's screen only ever toasted a reminder. Made it: the spell
// holds. Missed: it ends, here and on the DM's tracker. Real dice: type it.
const PA_CONC_FRESH = 10 * 60 * 1000;
function paCheckConc(){
  const pc = paPc(), cc = pc && pc.concCheck;
  const cur = document.getElementById('pa-conc-save');
  // A result on screen stays until OK, unless a new hit asks again.
  if (cur && cur.dataset.done){ if (cc && pc.concentration && cc.id !== cur.dataset.id) cur.remove(); else return; }
  if (!cc || !pc.concentration || Date.now() - (cc.at || 0) > PA_CONC_FRESH){ if (cur) cur.remove(); return; }
  if (cur && cur.dataset.id === cc.id) return;
  if (cur) cur.remove();
  const mod = paSaveMod(pc, 'con') + (+(pc.sheet || {}).concBonus || 0);
  const ov = document.createElement('div');
  ov.id = 'pa-conc-save'; ov.className = 'pa-init'; ov.dataset.id = cc.id;
  ov.innerHTML = `<div class="pa-init-card" role="dialog" aria-modal="true" aria-label="Concentration save">
    <div class="pa-init-l">🌀 Concentration save</div>
    <div class="pa-init-who">Hit while concentrating on <b>${paEsc(cc.spell || pc.concentration)}</b> · CON <b>${mod >= 0 ? '+' + mod : mod}</b> · beat <b>${cc.dc}</b></div>
    <div class="pa-init-roll">
      <button class="btn primary" data-pa-cs="roll">🎲 Roll</button>
      <button class="btn" data-pa-cs="adv">🎲🎲 Adv</button>
      <button class="btn" data-pa-cs="dis">🎲🎲 Dis</button>
    </div>
    <div class="pa-init-dice" id="pa-cs-out"></div>
    <label class="pa-init-type">Or type your total <input id="pa-cs-val" type="number" inputmode="numeric" placeholder="e.g. 14"></label>
    <button class="btn primary pa-init-send" data-pa-cs="send">Check</button>
  </div>`;
  ov.addEventListener('click', e => {
    const b = e.target.closest('[data-pa-cs]'); if (!b) return;
    const act = b.dataset.paCs;
    if (act === 'ok'){ ov.remove(); return; }
    // A die that might still hold it (Aberrant Dragonmark, a bard's die, a
    // Luck Point…): rolled here, or the number a real die showed typed in.
    if (act === 'res'){
      const row = ov._row, me = paPc(), C = panelDefs.combat; if (!row || !me || !C) return;
      const cmb = paCombatant() || { id: me.id, isPC: true };
      const typed = parseInt((ov.querySelector('#pa-cs-die') || {}).value, 10);
      const line = C._rollRescue(cmb, row, 'con', cc.dc, b.dataset.r, typed > 0 ? typed : undefined); if (!line) return;
      C._spendRescues(cmb, row);
      return paResolveConc(cc.id, row.passed, `<div class="pa-init-who">${paEsc(line)}</div>`, row.total, row);
    }
    if (act === 'end'){ const row = ov._row; return paResolveConc(cc.id, false, '', row ? row.total : -99); }
    let total = null, r = null;
    if (act === 'send'){ const v = parseInt(ov.querySelector('#pa-cs-val').value, 10); if (isNaN(v)) return; total = v; }
    else { r = paRollD20(paPc() || pc, mod, 'conc', act === 'roll' ? 'normal' : act); total = r.autoFail ? -99 : r.total; }
    const row = total > -99 ? { total, nat: r ? r.nat : total - mod, passed: total >= cc.dc, detail: '', used: [] } : null;
    paResolveConc(cc.id, total >= cc.dc, r ? paD20Html('Concentration · DC ' + cc.dc, r) : '', total, row);
  });
  document.body.appendChild(ov);
  try { navigator.vibrate && navigator.vibrate([90, 50, 90]); } catch(e){}
}
function paResolveConc(id, made, rollHtml, total, row){
  const i = paMyIdx(); if (i < 0) return;
  const pc = state.party[i]; if (!pc.concCheck || pc.concCheck.id !== id) return;
  const spell = pc.concCheck.spell || pc.concentration;
  // Failed, with something left that might still hold it: asked first.
  const C = panelDefs.combat, cmb = paCombatant() || { id: pc.id, isPC: true }, ov0 = document.getElementById('pa-conc-save');
  if (!made && row && ov0 && C && typeof C._saveRescues === 'function' && C._saveRescues(cmb, row, 'con', pc.concCheck.dc).some(x => x.ok)){
    save();
    ov0._row = row;
    ov0.querySelector('.pa-init-card').innerHTML = `<div class="pa-init-l">🌀 ${paEsc(spell)} — ${row.total} vs DC ${pc.concCheck.dc}: failed</div>`
      + (rollHtml || '')
      + `<div class="pa-init-who">Still:</div><div class="pa-init-roll pa-cs-res">${C._rescueButtons(cmb, row, 'con', pc.concCheck.dc, 'data-pa-cs="res"')}</div>`
      + `<label class="pa-init-type">Rolled the die yourself? Type it <input id="pa-cs-die" type="number" inputmode="numeric" placeholder="e.g. 3"></label>`
      + `<button class="btn pa-init-send" data-pa-cs="end">Let ${paEsc(spell)} end</button>`;
    paRender();
    return;
  }
  state.party[i] = Object.assign({}, pc, { concCheck: null }, made ? {} : { concentration: null });
  if (typeof sktKeepRoll === 'function') sktKeepRoll(state.party[i], (total > -99 ? total : 'fail') + ' — ' + (made ? 'keeps ' : 'loses ') + spell, { label: 'Concentration', total });
  save();
  try { panelDefs.combat && panelDefs.combat._render && panelDefs.combat._render(); } catch(e){}
  const ov = document.getElementById('pa-conc-save');
  if (ov) ov.dataset.done = '1';
  if (ov) ov.querySelector('.pa-init-card').innerHTML = `<div class="pa-init-l">${made ? '🌀 ' + paEsc(spell) + ' holds' : '💨 ' + paEsc(spell) + ' ends'}</div>`
    + (rollHtml || `<div class="pa-init-who">You rolled ${total}.</div>`)
    + `<button class="btn primary pa-init-send" data-pa-cs="ok">OK</button>`;
  paRender();
}

// ─── Your turn: action, bonus action, reaction ───────────────────────────────
// The same three flags the DM's Turn View keeps on the combatant (and the
// Combat Tracker resets at the start of each turn), so a tick here is a tick
// there. Marked for you when you attack, cast or use a feature; tap one to
// set it right by hand.
function paIsMyTurn(){ const c = paCombatant(); return !!(c && state.activeCombatantId === c.id); }
const PA_ECON = { action: 'actionUsed', bonus: 'bonusUsed', reaction: 'reactionUsed' };
// "Bonus action", "1 bonus", "Reaction", "Action" — whatever the source says.
function paActKind(t){
  t = String(t || '').toLowerCase();
  return /bonus/.test(t) ? 'bonus' : /reaction/.test(t) ? 'reaction' : /\baction\b/.test(t) ? 'action' : '';
}
// Only in a fight; the action and bonus action only on your own turn (a
// reaction is any time). Returns whether anything changed.
function paMarkEcon(kind){
  const c = paCombatant(), k = PA_ECON[kind];
  if (!c || !k || c[k]) return false;
  if (kind !== 'reaction' && !paIsMyTurn()) return false;
  c[k] = true;
  return true;
}
// Table / Act / React: what the phone's sheet shows in a fight. It follows
// the turn — on yours, what you can do with it (attacks, actions, bonus
// actions, the spells cast with them); on anyone else's, what you can do back
// (reactions, saving throws, an opportunity attack); Table is the whole
// sheet. A tap picks another until the turn moves on. Out of a fight: the
// whole sheet, no bar.
let paPlayPick = null;   // { mode, key }
function paPlayKey(){ return String(state.activeCombatantId) + ':' + String(state.combatRound || 0); }
function paInFight(){ return !!(paCombatant() && paShared().has('combat') && (state.combatants || []).length && !sktFightStale()); }
function paPlayMode(){
  if (!paInFight()) return 'table';
  if (paPlayPick && paPlayPick.key === paPlayKey()) return paPlayPick.mode;
  return paIsMyTurn() ? 'act' : 'react';
}
// A tab tapped in Act or React: the whole sheet, until the turn moves on.
function paPlayTable(){ paPlayPick = { mode: 'table', key: paPlayKey() }; }
function paEconHtml(){
  const c = paCombatant();
  if (!paInFight()) return '';
  const b = (k, label) => `<button class="pa-econ-b${c[k] ? ' used' : ''}" data-pa-econ="${k}" aria-pressed="${!!c[k]}">`
    + `<span class="pa-econ-m" aria-hidden="true">${c[k] ? '✓' : ''}</span>${label}</button>`;
  const m = paPlayMode();
  const seg = '<span class="cb-seg pa-play" role="group" aria-label="What the sheet shows">' + [['table', 'Table'], ['act', 'Act'], ['react', 'React']]
    .map(([k, l]) => `<button class="${m === k ? 'on' : ''}" data-pa-play="${k}" aria-pressed="${m === k}">${l}</button>`).join('') + '</span>';
  // Stunned, paralyzed, asleep: no action, bonus action or reaction to spend.
  const me = (state.party || []).find(p => p.id === c.id) || {};
  const out = [...(c.conditions || []), ...(me.conditions || [])].map(x => (/^[A-Za-z]+/.exec(String(x)) || [''])[0].toLowerCase())
    .find(x => ['incapacitated', 'paralyzed', 'petrified', 'stunned', 'unconscious'].includes(x));
  const outL = out ? `<span class="pa-play-l pa-out">${out[0].toUpperCase() + out.slice(1)}: no ${paIsMyTurn() ? 'actions' : 'reactions'}</span>` : '';
  if (paIsMyTurn()) return `<div class="pa-play-bar">${seg}<span class="pa-play-l mine">Your turn</span></div>` + (out ? `<div class="pa-econ mine">${outL}</div>` : `<div class="pa-econ mine"><div class="pa-econ-row">${b('actionUsed', 'Action')}${b('bonusUsed', 'Bonus')}${b('reactionUsed', 'Reaction')}</div></div>`);
  if (out) return `<div class="pa-play-bar">${seg}<div class="pa-econ">${outL}</div></div>`;
  return `<div class="pa-play-bar">${seg}<div class="pa-econ"><div class="pa-econ-row">${b('reactionUsed', c.reactionUsed ? 'Reaction used' : 'Reaction ready')}</div></div></div>`;
}
function paToggleEcon(k){
  const c = paCombatant(); if (!c || !Object.values(PA_ECON).includes(k)) return;
  c[k] = !c[k]; save(); paTick(); paRenderScreen();
}


function paOnClick(e){
  if (e.target.closest('[data-pa-me]')){ paCenterOnMe(true, true); return; }
  // (a tap on the card puts it away — but not the one asking what the die showed:
  // tapping its box to type made the question vanish)
  if (e.target.closest('#pa-roll')){ if (!e.target.closest('.cs-ask')) paHideRoll(); return; }
  const ec = e.target.closest('[data-pa-econ]');
  if (ec){ paToggleEcon(ec.dataset.paEcon); return; }
  const pl = e.target.closest('[data-pa-play]');
  if (pl){ paPlayPick = { mode: pl.dataset.paPlay, key: paPlayKey() }; paTick(); if (typeof csRender === 'function') csRender(); return; }
  const ho = e.target.closest('[data-pa-ho]');
  if (ho){ paShowHandout(ho.dataset.paHo, false); return; }
  const tab = e.target.closest('[data-pa-tab]');
  if (tab){ if (tab.dataset.paTab !== paTab){ paTabTrail.push(paTab); paTabTrail = paTabTrail.slice(-12); } paTab = tab.dataset.paTab; paKeepTab(); paMoreSub = null; paRender(); return; }
  const pick = e.target.closest('[data-pa-pick]');
  if (pick){ paSetPc(pick.dataset.paPick); paRender(); return; }
  // The picker lives on the You tab: from More (or anywhere) go there, or
  // "Change character" just emptied the current tab and showed nothing.
  if (e.target.closest('[data-pa-swap]')){ paSetPc(null); if (paTab !== 'you'){ paTabTrail.push(paTab); paTab = 'you'; } paRender(); return; }
  if (e.target.closest('[data-pa-build="new"]') && typeof openCharBuilder === 'function'){
    openCharBuilder({ welcome: true, onDone: rec => { if (rec && rec.id){ paSetPc(rec.id); paTab = 'you'; paRender(); } } });
    return;
  }
  const sheetBtn = e.target.closest('[data-pa-sheet]');
  if (sheetBtn && typeof openCharSheet === 'function'){ openCharSheet(sheetBtn.dataset.paSheet); return; }
  const mate = e.target.closest('[data-pa-mate]');
  if (mate){
    const id = mate.dataset.paMate;
    if (paOpenMates.has(id)) paOpenMates.delete(id); else paOpenMates.add(id);
    paRenderScreen(); return;
  }
  const drawSz = e.target.closest('[data-pa-size]');
  if (drawSz){ paDrawSize(+drawSz.dataset.paSize); return; }
  const ashape = e.target.closest('[data-pa-shape]');
  if (ashape){ paAreaSet(ashape.dataset.paShape, 0); return; }
  const asize = e.target.closest('[data-pa-asize]');
  if (asize){ paAreaSet(null, +asize.dataset.paAsize); return; }
  const awidth = e.target.closest('[data-pa-awidth]');
  if (awidth){ paAreaSet(null, 0, +awidth.dataset.paAwidth); return; }
  const draw = e.target.closest('[data-pa-draw]');
  if (draw){ paDraw(draw.dataset.paDraw); return; }
  const react = e.target.closest('[data-pa-react]');
  if (react){ paAnswerPrompt(+react.dataset.paReact); return; }
  if (e.target.closest('[data-pa-pass]')){
    paDismissed = state.prompt && state.prompt.id;
    paRenderPrompt(); return;
  }
}
function paOnChange(e){
  // The light their character carries (the Height control's second row).
  const ls = e && e.target && e.target.closest && e.target.closest('[data-pa-light]');
  if (ls){
    const B = panelDefs.battlemap, me = paMyToken();
    if (B && me && typeof B._setTokenLight === 'function') B._setTokenLight(me, ls.value);
    const host = document.getElementById('pa-screen'), old = host && host.querySelector('.pa-draw');
    if (old) old.remove();
    if (host) paAddDrawBar(host);
  }
  /* other inputs are read on use */
}
