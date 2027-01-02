// ============================================================
// THE CHARACTER SHEET
// ============================================================
// A full sheet for one party member, laid out like D&D Beyond's: the numbers
// down the side (abilities, saving throws, skills, senses, proficiencies),
// hit points and the day's state across the top, and tabs for Actions,
// Spells, Inventory, Features & Traits, Background and Notes. The DM opens it
// from a party card; a player from their phone for their own character, and
// read-only for anyone else's.
//
// It edits the party record and saves, like every other panel. A character
// made in the builder is worked out again from its build after a change that
// moves the numbers (preparing a spell, equipping armour, a custom bonus) —
// the same call the builder makes when it saves.

let CS = null;   // { id, tab, mode, readOnly, log, R, open, q }

const CS_TABS = [
  // On a phone the side column becomes the first tab.
  { id: 'abilities', label: 'Abilities & Skills', phone: true },
  { id: 'actions',   label: 'Actions' },
  { id: 'spells',    label: 'Spells' },
  { id: 'inventory', label: 'Inventory' },
  { id: 'features',  label: 'Features & Traits' },
  { id: 'background',label: 'Background' },
  { id: 'notes',     label: 'Notes' },
  { id: 'extras',    label: 'Extras' },
];
const CS_CONDITIONS = ['Blinded', 'Charmed', 'Deafened', 'Frightened', 'Grappled', 'Incapacitated', 'Invisible',
                       'Paralyzed', 'Petrified', 'Poisoned', 'Prone', 'Restrained', 'Stunned', 'Unconscious'];
// A pool whose name doesn't say what it's for. The 2024 Ranger's Favored
// Enemy is free casts of Hunter's Mark, no enemies to pick (that was 2014's,
// which has no pool), and "Favored Enemy 3/3" read like a list left empty.
const CS_RES_HINT = { 'Favored Enemy': 'free casts of Hunter’s Mark' };
const CS_XP = [0, 300, 900, 2700, 6500, 14000, 23000, 34000, 48000, 64000, 85000, 100000, 120000, 140000, 165000, 195000, 225000, 265000, 305000, 355000];
const CS_AB = { str: 'Strength', dex: 'Dexterity', con: 'Constitution', int: 'Intelligence', wis: 'Wisdom', cha: 'Charisma' };
const CS_SKILLS = {
  acrobatics: ['Acrobatics', 'dex'], animal_handling: ['Animal Handling', 'wis'], arcana: ['Arcana', 'int'], athletics: ['Athletics', 'str'],
  deception: ['Deception', 'cha'], history: ['History', 'int'], insight: ['Insight', 'wis'], intimidation: ['Intimidation', 'cha'],
  investigation: ['Investigation', 'int'], medicine: ['Medicine', 'wis'], nature: ['Nature', 'int'], perception: ['Perception', 'wis'],
  performance: ['Performance', 'cha'], persuasion: ['Persuasion', 'cha'], religion: ['Religion', 'int'], sleight_of_hand: ['Sleight of Hand', 'dex'],
  stealth: ['Stealth', 'dex'], survival: ['Survival', 'wis'],
};

// ── Opening and closing ──────────────────────────────────────────────────────
// opts.host: open IN that element rather than over the page — the player
// app's You tab, where the sheet is the screen and there is nothing to close.
function openCharSheet(id, opts){
  opts = opts || {};
  const pc = (state.party || []).find(p => p.id === id); if (!pc) return;
  document.getElementById('cs-root')?.remove();
  const host = opts.host || null;
  // A player may change only their own character.
  const mine = typeof paMe === 'function' ? paMe().pcId === id : true;
  const isPlayer = document.body.classList.contains('player-mode');
  const narrow = window.matchMedia && window.matchMedia('(max-width: 760px)').matches;
  CS = { id, tab: opts.tab || (narrow ? 'abilities' : 'actions'), mode: 'normal', readOnly: isPlayer && !mine, log: [], R: null, open: {}, q: '', embed: !!host };
  const root = document.createElement('div');
  root.id = 'cs-root'; root.className = 'cb cs' + (host ? ' cs-embed' : '');
  if (!host){ root.setAttribute('role', 'dialog'); root.setAttribute('aria-modal', 'true'); }
  root.setAttribute('aria-label', 'Character sheet');
  (host || document.body).appendChild(root);
  root.addEventListener('click', csOnClick);
  root.addEventListener('change', csOnChange);
  root.addEventListener('input', csOnInput);
  csSwipeInit(root);
  if (!host) document.addEventListener('keydown', csOnKey);
  csRender();
  // The rules data, for spell details and for working a built character out
  // again. The sheet draws without it.
  const ed = (pc.build && pc.build.edition) || pc.rules || '2024';
  if (typeof sktRulesLoad === 'function') sktRulesLoad(ed).then(R => { if (CS && CS.id === id){ CS.R = R; csRender(); } }).catch(() => {});
  // The other edition's rules as well: a spell printed in both books offers
  // both versions ("Legacy" for 2014), as D&D Beyond does.
  const other = ed === '2014' ? '2024' : '2014';
  if (typeof sktRulesLoad === 'function') sktRulesLoad(other).then(R => { if (CS && CS.id === id){ CS.R2 = R; csRender(); } }).catch(() => {});
}
function csClose(){
  document.getElementById('cs-root')?.remove();
  document.removeEventListener('keydown', csOnKey);
  CS = null;
  // In the player app the You tab IS a sheet, and there is one CS: a party-
  // mate's sheet opened over it replaced it, and Level up / Edit close it to
  // open the builder. Either way the player's own comes back after.
  if (typeof paRender === 'function' && document.body.classList.contains('player-app')) setTimeout(paRender, 0);
}
function csOnKey(e){ if (e.key === 'Escape' && CS) csClose(); }
function csPc(){ return CS ? (state.party || []).find(p => p.id === CS.id) || null : null; }
function csIdx(){ return CS ? (state.party || []).findIndex(p => p.id === CS.id) : -1; }
function csE(s){ return typeof esc === 'function' ? esc(s) : String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
function csSigned(n){ n = +n || 0; return (n >= 0 ? '+' : '') + n; }
function csMod(score){ return Math.floor(((+score || 10) - 10) / 2); }

// Redraw, keeping the scroll positions (the sheet is long on a phone).
function csRender(){
  const root = document.getElementById('cs-root'); if (!root || !CS) return;
  const pc = csPc(); if (!pc){ csClose(); return; }
  const keep = [...root.querySelectorAll('[data-cs-scroll]')].map(e => [e.dataset.csScroll, e.scrollTop]);
  // The tab row scrolls sideways on a phone, and every redraw put it back at
  // the start — pick Inventory and the row jumped to Abilities, the tab you
  // were on out of sight.
  const tabsX = root.querySelector('.cs-tabs')?.scrollLeft || 0;
  root.style.setProperty('--cs-accent', pc.theme || '');
  root.classList.toggle('themed', !!pc.theme);
  // cs-body is what scrolls on a phone (the side column is a tab there):
  // without its own data-cs-scroll every tap's redraw sent you to the top.
  // A player's phone in a fight: Act or React instead of the tabs (player-app.js).
  const pm = CS.embed && !CS.readOnly && typeof paPlayMode === 'function' ? paPlayMode() : 'table';
  CS.play = pm === 'act' || pm === 'react' ? pm : null;
  root.classList.toggle('cs-playing', !!CS.play);
  root.innerHTML = csHead(pc) + '<div class="cs-body" data-cs-scroll="body"><aside class="cs-side" data-cs-scroll="side">' + csSide(pc) + '</aside>'
    + '<div class="cs-main" data-cs-scroll="main">' + (CS.customize && !CS.readOnly ? csCustomizeHtml(pc) : '')
    + (CS.textOut ? '<div class="cs-textout"><div class="cs-textout-h"><b>Copy this text</b><span class="cb-dim">The browser didn’t allow copying it for you.</span><button class="btn small" data-cs="closetext">Done</button></div>'
      + '<textarea data-cs-textout rows="12" readonly>' + csE(CS.textOut) + '</textarea></div>' : '')
    + (CS.embed && !CS.readOnly && typeof paEconHtml === 'function' ? paEconHtml() : '') + csTop(pc) + csCreaturesStrip(pc)
    // (in Act or React no tab is on: a tap on one is Table, on that tab)
    + '<nav class="cs-tabs">' + CS_TABS.map(t => '<button class="cs-tab' + (t.phone ? ' cs-phone' : '') + (CS.tab === t.id && !CS.play ? ' on' : '') + '" data-cs-tab="' + t.id + '">' + t.label + '</button>').join('') + '</nav>'
    + '<div class="cs-pane">' + (CS.play ? csPlayHtml(pc, CS.play) : (CS_TAB_RENDER[CS.tab] || (() => ''))(pc)) + '</div></div></div>';
  csFitPane(root);   // before the scroll comes back, or a short tab cuts it short
  keep.forEach(([k, t]) => { const e = root.querySelector('[data-cs-scroll="' + k + '"]'); if (e) e.scrollTop = t; });
  const tabs = root.querySelector('.cs-tabs');
  if (tabs){
    tabs.scrollLeft = tabsX;
    // …and the tab you're on is wholly in view.
    const on = tabs.querySelector('.cs-tab.on');
    if (on){
      const l = on.offsetLeft - tabs.offsetLeft, r = l + on.offsetWidth;
      if (l < tabs.scrollLeft + 8) tabs.scrollLeft = Math.max(0, l - 24);
      else if (r > tabs.scrollLeft + tabs.clientWidth - 8) tabs.scrollLeft = r - tabs.clientWidth + 24;
    }
    // A fade at an edge with more tabs past it: on a phone the row ran off
    // the right ("Featu…") with nothing to say it scrolls.
    const edges = () => {
      const more = tabs.scrollWidth - tabs.clientWidth;
      tabs.classList.toggle('more-r', more > 2 && tabs.scrollLeft < more - 2);
      tabs.classList.toggle('more-l', more > 2 && tabs.scrollLeft > 2);
    };
    edges(); tabs.addEventListener('scroll', edges, { passive: true });
  }
}
// On a phone a tab's content is at least as tall as the screen below the tab
// row. A short tab (Spells for a rogue) made the sheet shorter than where you
// were: it snapped up, the tab row dropped to the bottom and the strip left
// to swipe on was a sliver.
function csFitPane(root){
  root = root || document.getElementById('cs-root'); if (!root) return;
  const pane = root.querySelector('.cs-pane'); if (!pane) return;
  if (!csNarrow()){ pane.style.minHeight = ''; return; }
  const body = root.querySelector('.cs-body'), tabs = root.querySelector('.cs-tabs');
  if (body && tabs) pane.style.minHeight = Math.max(0, body.clientHeight - tabs.offsetHeight - 4) + 'px';
}
window.addEventListener('resize', () => { if (typeof CS !== 'undefined' && CS) csFitPane(); });
// The sheet's tabs as shown here — on a phone Abilities is one of them, on a
// wide screen it's the side column instead.
function csVisibleTabs(){
  return [...document.querySelectorAll('#cs-root .cs-tabs .cs-tab')].filter(b => b.offsetParent !== null).map(b => b.dataset.csTab);
}
// Go to a tab, keeping your place in the sheet when you can. On a phone the
// new tab slides in from the side it lies on (from = -1 left, 1 right), the
// way a swipe brings it; `from` 0 means no slide.
const CS_SLIDE_MS = 220;
function csReducedMotion(){ return !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches); }
function csNarrow(){ return !!(window.matchMedia && matchMedia('(max-width: 760px)').matches); }
function csSlideIn(from, dist){
  const pane = document.querySelector('#cs-root .cs-pane'); if (!pane || !from || csReducedMotion()) return;
  pane.style.transition = 'none';
  pane.style.transform = 'translate3d(' + (from * (dist || 48)) + 'px,0,0)';
  pane.style.opacity = '0';
  void pane.offsetWidth;
  pane.style.transition = 'transform ' + CS_SLIDE_MS + 'ms cubic-bezier(.2,.8,.2,1), opacity ' + CS_SLIDE_MS + 'ms ease-out';
  pane.style.transform = 'translate3d(0,0,0)';
  pane.style.opacity = '1';
  const done = () => { pane.style.transition = pane.style.transform = pane.style.opacity = ''; };
  pane.addEventListener('transitionend', done, { once: true }); setTimeout(done, CS_SLIDE_MS + 80);
}
function csGoTab(id, from, dist){
  // From Act or React (a phone in a fight), a tab is the whole sheet again.
  if (CS.play && typeof paPlayTable === 'function'){ paPlayTable(); from = 0; }
  if (from === undefined && csNarrow()){
    const ids = csVisibleTabs(), a = ids.indexOf(CS.tab), b = ids.indexOf(id);
    from = a >= 0 && b >= 0 && a !== b ? (b > a ? 1 : -1) : 0;
  }
  CS.tab = id; csRender();
  csSlideIn(from || 0, dist);
  // Measured from the tab's content, not the bar: the bar is sticky, so
  // once scrolled past it reports where it's stuck, not where it sits.
  const body = document.querySelector('#cs-root .cs-body'), tabs = document.querySelector('#cs-root .cs-tabs'), pane = document.querySelector('#cs-root .cs-pane');
  if (body && tabs && pane && body.scrollHeight > body.clientHeight + 4){
    const y = pane.getBoundingClientRect().top - body.getBoundingClientRect().top + body.scrollTop - tabs.offsetHeight;
    if (body.scrollTop > y) body.scrollTop = Math.max(0, y);
  }
}
// Swipe left or right across the sheet to the next or previous tab. Only the
// sheet's own tabs: the phone's You / Map / Party bar is buttons only. Not
// from anything that scrolls sideways itself (the tab row, the spell levels)
// or that takes typing, and only a clearly sideways, quick stroke — a scroll
// that drifts a little must stay a scroll.
function csSwipeInit(root){
  let s = null, g = null;
  // A text field counts only while you're typing in it (a sideways drag
  // there moves the cursor). Otherwise a stroke that happens to start on one
  // — easy on a phone, which snaps a touch to the nearest control — still
  // turns the page.
  const scroller = el => { for (let e = el; e && e !== root; e = e.parentElement){ if (e.matches && e.matches('input, textarea') && (e === document.activeElement || e.tagName === 'TEXTAREA')) return e; const ox = getComputedStyle(e).overflowX; if ((ox === 'auto' || ox === 'scroll') && e.scrollWidth > e.clientWidth + 2) return e; } return null; };
  root.addEventListener('touchstart', e => {
    s = null; g = null;
    if (e.touches.length !== 1 || !CS) return;
    const t = e.target; if (!t.closest || !t.closest('.cs-body')) return;
    const sc = scroller(t);
    // Every sideways stroke in the sheet is watched (g); only one that starts
    // on plain content can turn the page (s).
    g = { x: e.touches[0].clientX, y: e.touches[0].clientY, sc, dir: 0 };
    if (sc || CS.play || t.closest('select, [contenteditable="true"], .cs-tabs')) return;
    s = { x: g.x, y: g.y, at: Date.now() };
  }, { passive: true });
  // Not passive: a sideways stroke the sheet owns, or one that runs past the
  // end of a row or a text field, is stopped here. Left to the browser, phone
  // Chrome reads it as Back — past the app's own history and out of the app.
  // Vertical scrolling and a row's own sideways scrolling are untouched.
  root.addEventListener('touchmove', e => {
    if (!g || e.touches.length !== 1) return;
    const dx = e.touches[0].clientX - g.x, dy = e.touches[0].clientY - g.y;
    if (!g.dir && Math.abs(dx) + Math.abs(dy) > 8) g.dir = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y';
    if (g.dir === 'y'){ if (s && s.drag) settle(); s = null; return; }
    if (g.dir !== 'x' || !e.cancelable) return;
    const sc = g.sc;
    const atEnd = !sc || (dx > 0 ? sc.scrollLeft <= 0 : sc.scrollLeft + sc.clientWidth >= sc.scrollWidth - 1);
    if (atEnd) e.preventDefault();
    // The tab's content follows the finger; past the first or last tab it
    // gives a little and resists.
    if (s && !csReducedMotion()){
      const p = root.querySelector('.cs-pane'); if (!p) return;
      const ids = csVisibleTabs(), i = ids.indexOf(CS.tab), has = !!ids[i + (dx < 0 ? 1 : -1)];
      const x = has ? dx : dx * 0.25;
      if (!s.drag){ s.drag = true; p.style.transition = 'none'; p.style.willChange = 'transform'; }
      p.style.transform = 'translate3d(' + x + 'px,0,0)';
      p.style.opacity = String(1 - Math.min(0.4, Math.abs(x) / (p.offsetWidth || 360) * 0.6));
    }
  }, { passive: false });
  // Back to where it was, smoothly.
  const settle = () => {
    const p = root.querySelector('.cs-pane'); if (!p) return;
    p.style.transition = 'transform 180ms cubic-bezier(.2,.8,.2,1), opacity 180ms ease-out';
    p.style.transform = 'translate3d(0,0,0)'; p.style.opacity = '1';
    const done = () => { p.style.transition = p.style.transform = p.style.opacity = p.style.willChange = ''; };
    p.addEventListener('transitionend', done, { once: true }); setTimeout(done, 260);
  };
  root.addEventListener('touchend', e => {
    g = null;
    if (!s || !CS) return;
    const c = e.changedTouches[0], dx = c.clientX - s.x, dy = c.clientY - s.y, dt = Math.max(1, Date.now() - s.at), dragged = s.drag; s = null;
    const ids = csVisibleTabs(), i = ids.indexOf(CS.tab);
    const next = ids[i + (dx < 0 ? 1 : -1)];
    const p = root.querySelector('.cs-pane'), w = (p && p.offsetWidth) || 360;
    // Far enough (a quarter of the width), or a quick flick.
    const go = i >= 0 && next && Math.abs(dx) >= Math.abs(dy) * 1.5
      && (Math.abs(dx) > Math.min(90, w * 0.25) || (Math.abs(dx) > 40 && Math.abs(dx) / dt > 0.45));
    if (!go){ if (dragged) settle(); return; }
    const dir = dx < 0 ? 1 : -1;   // 1: the next tab comes in from the right
    if (!dragged || csReducedMotion() || !p){ csGoTab(next, csReducedMotion() ? 0 : dir, w * 0.4); return; }
    // Off the way it was going, then the next tab comes in from that side.
    const rest = Math.max(80, Math.min(160, (w - Math.abs(dx)) / 2));
    p.style.transition = 'transform ' + rest + 'ms ease-in, opacity ' + rest + 'ms ease-in';
    p.style.transform = 'translate3d(' + (-dir * w) + 'px,0,0)'; p.style.opacity = '0';
    let fired = false; const fire = () => { if (fired) return; fired = true; if (CS) csGoTab(next, dir, w * 0.35); };
    p.addEventListener('transitionend', fire, { once: true }); setTimeout(fire, rest + 60);
  }, { passive: true });
  root.addEventListener('touchcancel', () => { if (s && s.drag) settle(); s = null; g = null; }, { passive: true });
}
// Save, mirror to the combat card, redraw everything that shows this PC.
function csCommit(){
  const i = csIdx();
  save();
  if (i >= 0 && typeof syncPartyToCombat === 'function') syncPartyToCombat(i);
  try { panelDefs.party && panelDefs.party._render && panelDefs.party._render(); } catch(e){}
  if (typeof paRender === 'function' && document.body.classList.contains('player-mode')) { try { paRender(); } catch(e){} }
  csRender();
}
// For a toggle or a − / + : pressing it again is the undo, so no toast
// offers one (Ctrl+Z still works).
const CS_QUIET = { quiet: true };
function csEdit(label, fn, undoOpts){
  if (CS.readOnly) return;
  const run = () => { const pc = csPc(); if (pc) fn(pc); csCommit(); };
  if (typeof sktUndoable === 'function') sktUndoable(label, run, undoOpts); else run();
}
// A built character worked out again after a change to its build.
async function csRebuild(label, mut, undoOpts){
  if (CS.readOnly) return;
  const pc = csPc(); if (!pc || !pc.build || typeof sktComputeCharacter !== 'function') return;
  const R = CS.R || await sktRulesLoad(pc.build.edition || pc.rules || '2024');
  const run = () => {
    const i = csIdx(); const p = state.party[i]; if (!p) return;
    const b = JSON.parse(JSON.stringify(p.build));
    mut(b);
    const rec = sktComputeCharacter(b, R, p);
    state.party[i] = Object.assign({}, p, rec, { id: p.id, portrait: p.portrait });
    csCommit();
  };
  if (typeof sktUndoable === 'function') sktUndoable(label, run, undoOpts); else run();
}

// ── The header: who, and the day's buttons ───────────────────────────────────
function csClassLine(pc){
  const sh = pc.sheet || {};
  const cl = Array.isArray(sh.classLevels) && sh.classLevels.length > 1
    ? sh.classLevels.map(p => _csTitle(p.cls) + ' ' + p.level).join(' / ')
    : [_csTitle(pc.cls || sh.class || ''), pc.subclass ? '(' + pc.subclass + ')' : '', pc.level ? 'Level ' + pc.level : ''].filter(Boolean).join(' ');
  return [pc.race || sh.race || '', cl].filter(Boolean).join(' · ');
}
// The weapons a character is proficient with, as words: the categories and
// names, and a 2024 rogue's or monk's "Martial weapons with the Finesse or
// Light property" (only "Simple" showed, as if they had none of those).
const CS_WPROP = { F: 'Finesse', L: 'Light', T: 'Thrown', V: 'Versatile', R: 'Reach', H: 'Heavy' };
function csWeaponProfText(pr){
  const list = (Array.isArray(pr.weapons) ? pr.weapons.map(_csTitle) : pr.weapons ? [String(pr.weapons)] : [])
    .concat((pr.weaponRules || []).map(r => _csTitle(r.cat) + ' weapons with the ' + (r.props || []).map(p => CS_WPROP[p] || p).join(' or ') + ' property'));
  return list.join(', ');
}
// (not after an apostrophe: "Carpenter's Tools", not "Carpenter'S")
function _csTitle(s){ s = String(s || ''); return s ? s.replace(/(^|[^\w'’])(\w)/g, (m, p, c) => p + c.toUpperCase()) : ''; }
// The header as a banner: the class's colour, the character's picture (their
// own, or their species' portrait) large behind their name.
function csHeroColor(pc){
  return (typeof panelDefs !== 'undefined' && panelDefs.party && typeof panelDefs.party._classColor === 'function') ? panelDefs.party._classColor(pc) : 'var(--accent)';
}
function csHeroArt(pc){
  const ic = typeof sktPcIcon === 'function' ? sktPcIcon(pc) : '';
  if (!/^(data:image\/|img\/|https?:\/\/)/.test(ic)) return '';
  const url = typeof assetUrl === 'function' ? assetUrl(ic) : ic;
  const f = typeof sktPortraitFocus === 'function' ? sktPortraitFocus(ic) : null;
  // In a clipping box of its own: clipping the whole header instead hid the
  // phone's ⋯ menu, which opens below it.
  return '<div class="cs-hero-clip" aria-hidden="true"><div class="cs-hero-art" style="background-image:url(\'' + String(url).replace(/'/g, '%27') + '\');background-position:'
    + (f ? f.x + '% ' + Math.max(0, f.y - 6) + '%' : '50% 15%') + '"></div></div>';
}
function csHead(pc){
  const icon = typeof renderIcon === 'function' ? renderIcon(typeof sktPcIcon === 'function' ? sktPcIcon(pc) : pc.icon, pc.name) : csE(String(pc.name || '?').charAt(0));
  const ro = CS.readOnly;
  const xpOn = pc.build && pc.build.advancement === 'xp';
  const lvl = pc.level || 1, xp = +pc.xp || 0, next = CS_XP[Math.min(19, lvl)];
  // Ready to level: by experience, or because the DM gave the party a level
  // (party panel → Level up the party, which sets levelTo).
  const granted = lvl < 20 && +pc.levelTo > lvl;
  const ready = (xpOn && lvl < 20 && xp >= next) || granted;
  return '<div class="cb-head cs-head cs-hero" style="--hero:' + csHeroColor(pc) + '">' + csHeroArt(pc) + (ro ? '<span class="cs-avatar">' + icon + '</span>' : '<span class="cs-avatar-wrap"><button class="cs-avatar editable" data-cs="portrait" title="Change the portrait" aria-label="Change the portrait">' + icon + '</button><span class="cs-avatar-edit" aria-hidden="true"><svg class="ico" viewBox="0 0 24 24"><use href="#i-pencil"/></svg></span></span>')
    + '<div class="cs-who"><b class="cb-title">' + csE(pc.name) + '</b><span class="cs-sub">' + csE(csClassLine(pc)) + '</span>'
    + (xpOn ? '<span class="cs-xp' + (ready ? ' ready' : '') + '">XP ' + xp.toLocaleString() + (lvl < 20 ? ' / ' + next.toLocaleString() : '')
      + '<i class="cs-xpbar"><i style="width:' + (lvl < 20 ? Math.min(100, Math.round(100 * (xp - CS_XP[lvl - 1]) / Math.max(1, next - CS_XP[lvl - 1]))) : 100) + '%"></i></i>'
      + (ro ? '' : '<input type="number" min="0" data-cs-xp placeholder="+XP" aria-label="Add experience points"><button class="btn small" data-cs="addxp">Add</button>') + '</span>' : '')
    + '</div>'
    // The buttons as a row on a wide screen; on a phone one ⋯ menu instead.
    + '<div class="cs-headbtns">'
    + (ro ? '' : '<button class="btn" data-cs="short">' + ICO('i-clock') + ' Short rest</button><button class="btn" data-cs="long">' + ICO('i-moon') + ' Long rest</button>')
    + (!ro && pc.build && typeof openCharBuilder === 'function' ? '<button class="btn' + (ready ? ' primary' : '') + '" data-cs="levelup"' + ((pc.build.level || 1) >= 20 ? ' disabled' : '') + '>⬆ Level up</button><button class="btn" data-cs="edit">Edit</button>' : '')
    + (!ro && !pc.foe ? '<button class="btn" data-cs="customize" title="Custom bonuses">' + ICO('i-gear') + ' Customize</button>' : '')
    + (!ro && !pc.build && !pc.foe && typeof openCharBuilder === 'function' ? '<button class="btn" data-cs="convert" title="Fill in the builder\u2019s choices from this sheet, so it can be levelled and edited like one made there">' + ICO('i-refresh') + ' Rebuild in the builder</button>' : '')
    + '<button class="btn" data-cs="print" title="Print the sheet, or save it as a PDF">' + ICO('i-print') + ' Print</button>'
    + '<span class="cs-exwrap"><button class="btn" data-cs="exportmenu" aria-haspopup="true" aria-expanded="' + !!CS.exportOpen + '" title="Save or share the character">' + ICO('i-download') + ' Export ▾</button>'
    + (CS.exportOpen ? '<div class="cs-exmenu" role="menu">'
      + '<button role="menuitem" data-cs="print"><b>PDF character sheet</b><small>Opens the print dialog — choose “Save as PDF”, or print it</small></button>'
      + '<button role="menuitem" data-cs="cards"><b>Spell and item cards</b><small>Playing-card size, nine to a page, to cut out</small></button>'
      + '<button role="menuitem" data-cs="export"><b>Character file (.json)</b><small>To bring the character into another campaign</small></button>'
      + '<button role="menuitem" data-cs="copytext"><b>Copy as text</b><small>The numbers and lists, to paste into a chat or a note</small></button></div>' : '')
    + '</span>' + (CS.embed ? '<button class="btn" data-pa-swap="1" title="Play a different character">⇄ Change character</button>' : '') + '</div>'
    + '<button class="cs-headmore" data-cs="headmenu" aria-haspopup="true" aria-expanded="' + !!CS.headMenu + '" aria-label="Sheet menu">⋯</button>'
    + (CS.embed ? '' : '<button class="cb-x" data-cs="close" aria-label="Close">✕</button>')
    + (CS.headMenu ? csHeadMenuHtml(pc, ready) : '') + '</div>'
    // On a phone Level up is in the ⋯ menu, so the level being ready says so
    // where the player is looking, with the button.
    + (ready && !ro && pc.build && typeof openCharBuilder === 'function' ? '<div class="cs-lvlready" role="status"><span>Level ' + (lvl + 1) + ' is ready' + (granted ? '' : ' — enough experience') + '</span><button class="btn primary small" data-cs="levelup">⬆ Level up</button></div>' : '')
    + (ready && !ro && !pc.build && !pc.foe && typeof openCharBuilder === 'function' ? '<div class="cs-lvlready" role="status"><span>Level ' + (lvl + 1) + ' is ready. This sheet came from a PDF: rebuild it once in the builder, check it, then level up here — or bring in a new PDF.</span><button class="btn primary small" data-cs="convert">Rebuild</button></div>' : '')
    + (!ready ? csTodoNote(pc, ro) : '');
}
// Choices the builder says are still open (a mastery not picked, species
// skills never chosen), with a button to the step that has them. Not while a
// level is waiting: levelling up shows the same things.
function csTodoNote(pc, ro){
  if (ro || !pc.build || !CS.R || typeof cbTodoFor !== 'function' || typeof openCharBuilder !== 'function') return '';
  const t = cbTodoFor(pc.build, CS.R, pc);
  if (!t || !t.length) return '';
  return '<div class="cs-todo-note" role="status"><span>' + t.length + (t.length === 1 ? ' choice' : ' choices') + ' to make: ' + csE(t.map(x => x.what).join(', ')) + '</span>'
    + '<button class="btn small" data-cs="fixtodo" data-step="' + csE(t[0].step) + '">Choose</button></div>';
}
// The phone's sheet menu: everything the header's row of buttons does, as a
// list that opens under the header and closes after a choice.
function csHeadMenuHtml(pc, ready){
  const ro = CS.readOnly, built = !!pc.build;
  const item = (cs, icon, label, extra) => '<button role="menuitem" data-cs="' + cs + '"' + (extra || '') + '><span class="cs-hm-i">' + icon + '</span>' + label + '</button>';
  return '<div class="cs-headmenu" role="menu">'
    + (ro ? '' : item('short', '💤', 'Short rest') + item('long', '🛌', 'Long rest'))
    + (!ro && built && typeof openCharBuilder === 'function' ? item('levelup', '⬆', 'Level up' + (ready ? ' — ready' : ''), (pc.build.level || 1) >= 20 ? ' disabled' : '') + item('edit', '✎', 'Edit') : '')
    + (!ro && !pc.foe ? item('customize', '⚙', 'Customize') : '')
    + (!ro && !built && !pc.foe && typeof openCharBuilder === 'function' ? item('convert', '⇪', 'Rebuild in the character builder') : '')
    + item('print', '🖨', 'PDF / print') + item('cards', '🂠', 'Spell and item cards') + item('export', '⤓', 'Character file') + item('copytext', '📋', 'Copy as text')
    + (CS.embed ? '<button role="menuitem" data-pa-swap="1"><span class="cs-hm-i">⇄</span>Play a different character</button>' : '')
    + '</div>';
}

// Who gave it, as the strip says it: the first name ("Zindle", not
// Zindle "Deathwhistle" Farrago — on a phone the whole name squeezed the
// BARDIC above it to "BA…"). The whole name is in the title.
function csFirstName(n){ return String(n || '').trim().split(/\s+/)[0] || ''; }
// Heroic Inspiration and a Bardic Inspiration die, side by side in one box.
// The bardic half shows the die a bard gave this character (and who); tap it
// to roll it and spend it. Without one it's empty — a bard grants it, from
// their own card or sheet.
function csInspHtml(pc, ro){
  const bd = pc.bardicInspiration ? (typeof pc.bardicInspiration === 'string' ? pc.bardicInspiration : 'd6') : '', held = !bd && !ro ? csBardicHeld() : null;
  return '<div class="cs-box cs-inspbox">'
    + '<button class="cs-insp-h cs-insp' + (pc.inspiration ? ' on' : '') + '" data-cs="insp"' + (ro ? ' disabled' : '') + ' title="Heroic Inspiration' + (pc.inspiration ? ' — tap to spend it' : '') + '"><span>Inspiration</span><b>' + (pc.inspiration ? '✦' : '—') + '</b></button>'
    + (held ? '<button class="cs-insp-h cs-bardic on" data-cs="bardic" title="Bardic Inspiration: the ' + held.n + ' you rolled goes on your next roll — tap when a bard inspires you again"><span>Bardic</span><b>+' + held.n + '</b><i>next roll</i></button></div>'
    : '<button class="cs-insp-h cs-bardic' + (bd ? ' on' : '') + '" data-cs="bardic"' + (ro ? ' disabled' : '') + ' title="' + (bd ? 'Bardic Inspiration ' + bd + (pc.bardicFrom ? ' from ' + csE(pc.bardicFrom) : '') + ' — tap to roll it and use it' : 'Tap when a bard inspires you') + '">'
    + '<span>Bardic</span><b>' + (bd ? csE(bd) : '—') + '</b>' + (bd && pc.bardicFrom ? '<i>' + csE(csFirstName(pc.bardicFrom)) + '</i>' : '') + '</button></div>');
}

// ── Across the top: hit points, defences, the day's state, rolls ─────────────
function csTop(pc){
  const ro = CS.readOnly, sh = pc.sheet || {};
  const hold = typeof sktDeathSaveHolder === 'function' ? sktDeathSaveHolder(pc) : pc;
  const hp = Math.max(0, pc.hp || 0), max = pc.hpMax || 0;
  const pct = max ? Math.max(0, Math.min(100, Math.round(100 * hp / max))) : 0;
  const conds = typeof _csConditions === 'function' ? _csConditions(pc) : [];
  let h = '<div class="cs-top">';
  // Hit points.
  h += '<div class="cs-hp"' + (sh.hpDetail ? ' title="Maximum: ' + csE(sh.hpDetail) + '"' : '') + '><div class="cs-hp-n"><b>' + hp + '</b><span>/ ' + max + '</span>'
    + (pc.tempHp > 0 ? '<i title="Temporary hit points">+' + pc.tempHp + ' temp</i>' : '') + '</div>'
    + (() => {
      // A lowered maximum (a wraith's touch): the bar is measured against the
      // normal maximum with the part taken striped, and it says so in words.
      const g = typeof sktHpBarParts === 'function' ? sktHpBarParts(pc) : null, loss = typeof sktMaxHpLoss === 'function' ? sktMaxHpLoss(pc) : 0;
      return '<div class="cs-hpbar"><i style="width:' + (g && g.loss ? g.pct : pct) + '%"></i>' + (g && g.loss ? '<b class="cs-hp-lost" style="width:' + g.lostPct + '%"></b>' : '') + '</div>'
        + (loss ? '<div class="cs-hp-loss">Max HP lowered by ' + loss + ' until a long rest (normally ' + pc.hpMaxNormal + ')' + (pc.hpMaxNote ? ' — ' + csE(pc.hpMaxNote) : '') + '</div>' : '');
    })()
    + (ro ? '' : '<div class="cs-hp-ctl"><input type="number" min="0" data-cs-amt value="' + (CS.amt || 5) + '" aria-label="Amount">'
      + '<button class="btn" data-cs-hp="-1">Damage</button><button class="btn" data-cs-hp="1">Heal</button><button class="btn" data-cs-hp="temp">Temp</button>'
      + '<select class="cb-sel" data-cs-dtype aria-label="Damage type"><option value="">' + (window.innerWidth < 560 ? 'Type' : 'Damage type') + '</option>' + ['acid', 'bludgeoning', 'cold', 'fire', 'force', 'lightning', 'necrotic', 'piercing', 'poison', 'psychic', 'radiant', 'slashing', 'thunder']
        .map(t => '<option' + (CS.dtype === t ? ' selected' : '') + '>' + t + '</option>').join('') + '</select></div>')
    + '</div>';
  // The boxes D&D Beyond puts along the top.
  const box = (l, v, act, title) => '<' + (act ? 'button data-cs-roll="' + act + '"' : 'div') + ' class="cs-box"' + (title ? ' title="' + csE(title) + '"' : '') + '><span>' + l + '</span><b>' + v + '</b></' + (act ? 'button' : 'div') + '>';
  h += csRestHtml(pc);
  if (CS.conc && pc.concentration && !ro) h += '<div class="cs-conc">Concentration check: <b>CON save DC ' + CS.conc.dc + '</b> to keep ' + csE(CS.conc.spell)
    + ' <button class="btn primary" data-cs="concsave">Roll it</button><button class="btn" data-cs="concok" title="Made the save at the table">Kept it</button><button class="btn" data-cs="dropconc">Drop it</button></div>';
  h += '<div class="cs-boxes">' + box('AC', sktAcOf(pc) ?? '—', null, csWildForm(pc) ? csWildForm(pc).name + '’s AC (your own is ' + (pc.ac ?? '—') + ')' : sh.acDetail || sh.acSource || '')
    + (CS.play ? '' : box('Initiative' + csAdvMark(pc, 'init'), csSigned(csInitOf(pc)), 'init'))
    + (() => { const W = typeof sktWildStats === 'function' ? sktWildStats(pc) : null, sp = W ? W.speeds : pc.speeds;   // (in Wild Shape, the beast's)
        const mode = sp && sp[pc.speedShow] != null ? pc.speedShow : 'walk';
        const all = sp ? Object.keys(CS_MOVES).filter(k => sp[k] != null).map(k => CS_MOVES[k] + ' ' + csSpeed(pc, k) + ' ft').join(', ') : '';
        return box(mode === 'walk' ? 'Speed' : CS_MOVES[mode], csSpeed(pc, mode) + ' ft', null,
          [W ? 'The ' + W.name + '’s' : '', all.includes(',') ? all : '', sktSpeedNow(pc).why ? sktSpeedNow(pc).why + ': ' + (W ? W.speeds.walk : pc.spd ?? 30) + ' ft walking normally' : ''].filter(Boolean).join(' · ')); })()
    + (CS.play ? '' : box('Proficiency', csSigned(sh.profBonus || 2)))
    + csInspHtml(pc, ro) + '</div>';
  h += csStatesHtml(pc);
  // Conditions, exhaustion, concentration, death saves.
  h += '<div class="cs-state">'
    + conds.map(c => '<span class="cs-chip"><button class="cs-chip-n" data-cs-condinfo="' + csE(c) + '" aria-expanded="' + (CS.condOpen === c) + '" title="What ' + csE(c) + ' does">' + csE(c) + '</button>' + (ro ? '' : '<button data-cs-cond="' + csE(c) + '" aria-label="Remove ' + csE(c) + '">×</button>') + '</span>').join('')
    + (ro ? '' : '<select class="cb-sel cs-addcond" data-cs-addcond aria-label="Add a condition"><option value="">+ Condition</option>' + CS_CONDITIONS.filter(c => !conds.includes(c)).map(c => '<option>' + c + '</option>').join('') + '</select>')
    + (CS.play && !(+pc.exhaustion > 0) ? '' : '<span class="cs-exh">' + (+pc.exhaustion > 0 ? '<button class="cs-chip-n" data-cs-condinfo="Exhaustion" aria-expanded="' + (CS.condOpen === 'Exhaustion') + '" title="What exhaustion does">Exhaustion</button> ' : 'Exhaustion ') + (ro ? '' : '<button class="btn small" data-cs-exh="-1" aria-label="Less exhaustion">−</button>') + '<b>' + (+pc.exhaustion || 0) + '</b>' + (ro ? '' : '<button class="btn small" data-cs-exh="1" aria-label="More exhaustion">+</button>') + '</span>')
    + (csEffectLine(pc) ? '<span class="cs-fx">' + csE(csEffectLine(pc)) + '</span>' : '')
    + (pc.rage ? '<span class="cs-chip conc">Raging' + (ro ? '' : '<button data-cs="endrage" aria-label="End the rage">×</button>') + '</span>' + (csHasCleaver(pc) && !(pc.wildshape && pc.wildshape.name) ? csCleaverSel(pc) : '') : '')
    + (pc.wildshape && pc.wildshape.name ? '<span class="cs-chip conc">' + sktFormWord(pc.wildshape) + ': ' + csE(pc.wildshape.name) + (pc.wildshape.tempModel ? '' : ' ' + (pc.wildshape.hp ?? '') + '/' + (pc.wildshape.hpMax ?? '') + ' HP') + (ro || pc.wildshape.poly ? '' : '<button data-cs="endwild" aria-label="End Wild Shape">×</button>') + '</span>' : '')
    + (pc.hitDice && pc.hitDice.max && !CS.play ? '<span class="cs-hd">Hit dice <b>' + Math.max(0, pc.hitDice.current ?? pc.hitDice.max) + '/' + pc.hitDice.max + '</b> ' + csE((pc.sheet && pc.sheet.hitDiceByClass) || pc.hitDice.dieType || '') + '</span>' : '')
    + (pc.concentration ? '<span class="cs-chip conc">Concentrating: ' + csE(pc.concentration) + (ro ? '' : '<button data-cs="dropconc" aria-label="Drop concentration">×</button>') + '</span>' : '')
    + '</div>';
  { const cl = csCondLines(pc), hh = csHeldHtml(pc); if (cl.length || hh) h += '<div class="cs-condfx">' + hh + cl.map(x => '<div><b>' + csE(x.k) + '</b> ' + csE(x.t) + csFreeHtml(pc, x.c) + '</div>').join('') + '</div>'; }
  // "Prone" told you that you were prone; the rule is a tap on the chip.
  const exhOpen = CS.condOpen === 'Exhaustion' && +pc.exhaustion > 0;
  if (CS.condOpen && (conds.includes(CS.condOpen) || exhOpen)){
    const d = typeof paConditionEntry === 'function' ? paConditionEntry(CS.condOpen) : null;
    h += '<div class="cs-conddet"><div class="cs-conddet-h"><b>' + csE(CS.condOpen) + (exhOpen ? ' <span class="cb-dim">Level ' + (+pc.exhaustion) + ' of 6</span>' : '') + '</b><button class="cb-x" data-cs-condinfo="' + csE(CS.condOpen) + '" aria-label="Close">✕</button></div>'
      + (d && typeof renderConditionFull === 'function' ? renderConditionFull(d) : '<p class="cb-dim">' + (typeof _5eLoaded !== 'undefined' && _5eLoaded ? 'No rules entry for this one.' : 'Loading the rules…') + '</p>') + '</div>';
  }
  if (hp <= 0 && max > 0){
    const ds = hold.deathSaves || { success: 0, fail: 0 };
    const pips = (k) => [0, 1, 2].map(n => '<i class="' + ((ds[k] || 0) > n ? 'on' : '') + '"></i>').join('');
    h += '<div class="cs-death">' + (hold.dead ? '<b>Dead</b>' : hold.stable ? '<b>Stable at 0 HP</b>'
      : '<b>Death saves</b><span class="ok">' + pips('success') + '</span><span class="no">' + pips('fail') + '</span>' + (ro ? '' : '<button class="btn primary" data-cs="death">Roll</button>'
        // Rolled at the table: the number on the d20, and the sheet does the rest.
        + '<span class="cs-physical"><span class="cb-dim">or the d20 rolled</span><input type="number" min="1" max="20" inputmode="numeric" data-cs-deathval aria-label="The d20 rolled for the death save"><button class="btn" data-cs="deathset">Record</button></span>')) + '</div>';
  }
  // How a click rolls, and what it rolled.
  h += '<div class="cs-rollbar"><span class="cb-seg cs-mode">' + [['normal', 'Normal'], ['adv', 'Advantage'], ['dis', 'Disadvantage']]
      .map(([k, l]) => '<button class="' + (CS.mode === k ? 'on' : '') + '" data-cs-mode="' + k + '" aria-pressed="' + (CS.mode === k) + '"' + (k === 'normal' ? '' : ' title="' + l + ' on the next roll"') + '>' + l + '</button>').join('') + '</span>'
    + (csVexGet(pc) ? '<span class="cs-vex" title="Vex (weapon mastery): advantage on your next attack roll against the creature you hit, before the end of your next turn">Vex: next attack at advantage, against ' + csE(csVexWho(csVexGet(pc)))
        + (ro ? '' : '<button class="cs-vex-x" data-cs="vexoff" aria-label="Drop Vex (attacking another creature)" title="Drop it: attacking another creature">✕</button>') + '</span>' : '')
    + (ro ? '' : '<button class="btn small cs-owndice' + (csOwnDice() ? ' on' : '') + '" data-cs="owndice" aria-pressed="' + csOwnDice() + '" title="Roll your own dice: a tap asks what the die showed, and the sheet adds the rest">My dice</button>')
    + (!ro && pc.inspiration && CS.log[0] && CS.log[0].kind === 'd20' && !CS.log[0].rerolled ? '<button class="btn small" data-cs="reroll" title="Spend Heroic Inspiration to roll that again">✦ Reroll</button>' : '')
    // Lucky: a Luck Point for another d20, the higher kept. Kael had 3 and
    // nothing on the sheet spent one.
    // A bard's die for the roll just made: rolled into it, the total right
    // (the die on its own said "add it to the roll", and the DM saw the roll
    // without it).
    + (!ro && csBardicDie(pc) && csBardicFits(pc, CS.log[0]) ? '<button class="btn small" data-cs="bardicadd" title="Roll your Bardic Inspiration die' + (pc.bardicFrom ? ' from ' + csE(pc.bardicFrom) : '') + ' and add it to that roll">+ Bardic ' + csE(csBardicDie(pc)) + '</button>' : '')
    + (ro ? '' : csCheckAdds(pc, CS.log[0]).map(x => '<button class="btn small" data-cs-checkadd="' + csE(x.a.name) + '" title="If the ' + (x.save ? 'save' : 'check') + ' failed: ' + (x.dice ? 'roll ' + csE(x.dice) + ' and add it' : 'add ' + x.flat)
        + (x.react ? ', as a Reaction' : '') + (x.pool ? ' (' + csE(sktResLabel(pc, x.a.resource)) + ', ' + x.pool.current + ' left' + (x.onlyIfPass ? '; kept if it still fails' : '') + ')' : '') + '">+ ' + csE(x.a.name) + ' ' + csE(x.dice ? x.dice.replace(/^1d/, 'd') : String(x.flat)) + '</button>').join(''))
    // (Tactical Mind: the use isn't spent if the check still fails)
    + (!ro && CS.log[0] && CS.log[0].giveBack && !CS.log[0].givenBack ? '<button class="btn small ghost" data-cs="checkaddback" title="' + csE(CS.log[0].checkAdd) + ' isn’t spent if the check still fails">Still failed: keep the use</button>' : '')
    + (!ro && csSavageOk(pc, CS.log[0]) ? '<button class="btn small" data-cs="savage" title="Savage Attacker, once a turn: roll the ' + csE(CS.log[0].sav.w) + '’s ' + CS.log[0].sav.n + 'd' + CS.log[0].sav.d + ' again (they came to ' + CS.log[0].sav.old + ') and keep the better">Savage Attacker</button>' : '')
    + (!ro && csDmgAdd(pc, CS.log[0]) ? (x => '<button class="btn small" data-cs="dmgadd" title="' + csE(x.a.name) + ': against a creature larger than you, once a turn — ' + x.n + ' more damage' + (x.left != null ? ' (' + x.left + ' left)' : '') + '">+ ' + csE(x.a.name) + ' ' + x.n + '</button>')(csDmgAdd(pc, CS.log[0])) : '')
    + (!ro && csSaveAdv(pc, CS.log[0]) ? '<button class="btn small" data-cs="saveadv" title="' + csE(csSaveAdv(pc, CS.log[0]).text) + ': if this save is that, roll a second d20 and keep the higher">Advantage: ' + csE(csSaveAdv(pc, CS.log[0]).src || 'feature') + '</button>' : '')
    + (!ro && csLuckOk(pc, CS.log[0]) ? '<button class="btn small" data-cs="luck" title="Spend a Luck Point: roll another d20 and keep the higher">Luck Point (' + csLuckRes(pc).current + ')</button>' : '')
    + (!ro && CS.pending && !CS.embed ? csAskHtml(CS.pending) : '')
    + (CS.log.length > 1 ? '<button class="btn small" data-cs="log">' + (CS.showLog ? 'Hide log' : 'Log') + '</button>' : '')
    + '<span class="cs-last" aria-live="polite">' + (CS.log[0] ? csRollText(CS.log[0]) : '<span class="cb-dim">' + (window.matchMedia && matchMedia('(pointer: coarse)').matches ? 'Tap' : 'Click') + ' a score, save, skill or attack to roll.<span class="cs-keys"> Shift: advantage · Alt: disadvantage.</span></span>') + '</span></div>'
    + (CS.showLog ? '<div class="cs-log">' + CS.log.map(r => '<div>' + csRollText(r) + '</div>').join('') + '</div>' : '');
  return h + '</div>';
}
// The on/off states (Rage, Bladesong, Shield, Bless…), D&D Beyond's
// toggles: each changes the numbers on the sheet while it's on. What the
// ones that are on do is spelled out under them, for a phone with no
// hover.
function csStatesHtml(pc){
  const st = (pc.sheet || {}).states || []; if (!st.length) return '';
  const ro = CS.readOnly;
  const on = st.filter(s => s.on);
  // Someone else's sheet: only what's on. Every toggle, off ones included,
  // under "Active effects" said Ulrick was raging when he wasn't.
  const show = ro ? on : st; if (!show.length) return '';
  // (your own: switches, most of them off. "Active effects" over Barkskin,
  // Guidance and three more, none on, read as all five at work)
  return '<div class="cs-states"><span class="cb-dim">' + (ro ? 'Active effects' : 'Effects: tap one when it’s on') + '</span>' + show.map(s => {
    const res = s.resource ? (pc.resources || []).find(r => r.name === s.resource) : null;
    const tip = s.desc + (s.conc ? ' Concentration.' : '') + (res && !s.on ? ' Uses one ' + s.resource + ' (' + (res.current || 0) + ' left).' : '');
    return '<button class="cs-stbtn' + (s.on ? ' on' : '') + '" data-cs-state="' + csE(s.key) + '" aria-pressed="' + s.on + '" title="' + csE(tip) + '"' + (ro ? ' disabled' : '') + '>'
      + csE(s.label) + (s.conc ? ' <i title="Concentration">C</i>' : '') + '</button>'
      + (s.on && s.options ? '<select class="cb-sel" data-cs-stateopt="' + csE(s.key) + '" aria-label="' + csE(s.label) + ' option"' + (ro ? ' disabled' : '') + '>'
        + s.options.map(o => '<option' + (o === s.value ? ' selected' : '') + '>' + csE(o) + '</option>').join('') + '</select>' : '');
  }).join('') + (on.length ? '<div class="cs-stdesc">' + on.map(s => '<span><b>' + csE(s.label) + (s.options ? ' (' + csE(s.value) + ')' : '') + ':</b> ' + csE(s.desc) + '</span>').join('') + '</div>' : '') + '</div>';
}
// Exhaustion slows: 5 ft a level in 2024; halved at 2 and nothing at 5 in 2014.
const CS_MOVES = { walk: 'Walk', fly: 'Fly', swim: 'Swim', climb: 'Climb', burrow: 'Burrow' };
function csSpeed(pc, mode){ return sktSpeedNow(pc, mode).ft; }
// In words, what the conditions are doing to rolls right now — less what a
// condition's own line under its chip already says (csCondLines).
function csEffectLine(pc){
  const parts = [], told = new Set(csCondLines(pc).map(x => x.k.toLowerCase()));
  const a = csRollEffects(pc, 'attack'), c = csRollEffects(pc, 'check'), s = csRollEffects(pc, 'save:dex');
  const left = l => l.filter(x => !told.has(String(x).toLowerCase()));
  if (left(a.dis).length) parts.push('attacks at disadvantage'); else if (left(a.adv).length && !a.dis.length) parts.push('attacks at advantage');
  if (left(c.dis).length) parts.push('ability checks at disadvantage');
  if (c.bonus) parts.push('d20 tests ' + c.bonus);
  if (s.autoFail && !told.has(String(s.autoFail).toLowerCase())) parts.push('fails STR and DEX saves');
  return parts.join(' · ');
}
// What each condition does, a line under its chip (the whole rule is a tap
// on the chip): those that differ, 2014's first and 2024's second.
const CS_COND_SHORT = {
  Blinded: 'can’t see · your attacks at disadvantage, attacks on you at advantage',
  Charmed: 'can’t attack the charmer · it has advantage on social checks with you',
  Deafened: 'can’t hear',
  Frightened: 'disadvantage on attacks and checks while you can see the source · can’t move closer to it',
  Grappled: ['speed 0', 'speed 0 · disadvantage attacking anyone but the grappler'],
  Incapacitated: ['can’t act or react', 'can’t act or react · concentration ends · can’t speak'],
  Invisible: 'your attacks at advantage, attacks on you at disadvantage',
  Paralyzed: 'can’t act, react or move · fails STR and DEX saves · attacks on you at advantage, a hit from 5 ft is a crit',
  Petrified: 'stone: can’t act, react or move · fails STR and DEX saves · attacks on you at advantage · resistance to all damage',
  Poisoned: 'disadvantage on attacks and ability checks',
  Prone: 'crawl, or half your speed to stand · your attacks at disadvantage · melee on you at advantage, ranged at disadvantage',
  Restrained: 'speed 0 · your attacks and DEX saves at disadvantage, attacks on you at advantage',
  Stunned: ['can’t act, react or move · fails STR and DEX saves · attacks on you at advantage', 'can’t act or react · fails STR and DEX saves · attacks on you at advantage'],
  ...Object.fromEntries(Object.keys(SKT_SPELL_STATES).map(k => [k, SKT_SPELL_STATES[k].line])),
  Unconscious: 'can’t act, react or move · prone · fails STR and DEX saves · attacks on you at advantage, a hit from 5 ft is a crit',
};
// Held by something with a way out (a web, a net, a grapple): the check, by the
// one held, on their own phone. Only the DM had a button for it.
function csFreeWhat(pc, cond){
  const V = typeof panelDefs !== 'undefined' && panelDefs.turnview, co = (state.combatants || []).find(x => x && x.id === pc.id); if (!V || !co || typeof V._freeWhat !== 'function') return null;
  const f = V._freeWhat(co, cond); if (f) return f;
  const gb = /^grappled$/i.test(cond) && co.grappledBy; if (!gb || !+gb.escape) return null;
  const l = [['str', 'athletics', 'Strength (Athletics)'], ['dex', 'acrobatics', 'Dexterity (Acrobatics)']].map(([ab, skill, name]) => ({ ab, skill, name, bonus: V._skillBonus(co, skill, ab) }));
  return { dc: +gb.escape, best: l[1].bonus > l[0].bonus ? l[1] : l[0], say: 'Strength (Athletics) or Dexterity (Acrobatics)' };
}
function csFreeHtml(pc, cond){
  const f = csFreeWhat(pc, cond); if (!f) return '';
  const out = _csConditions(pc).some(c => /^(?:incapacitated|paralyzed|petrified|stunned|unconscious)$/i.test(String(c)));
  return '<div class="cs-free">Your action: a DC ' + f.dc + ' ' + csE(f.say) + ' check. ' + (CS.readOnly || out ? '' : '<button class="btn small" data-cs-breakfree="' + csE(cond) + '">Break free</button>') + '</div>';
}
function csBreakFree(cond, e){
  const pc = csPc(), f = pc && !CS.readOnly && csFreeWhat(pc, cond); if (!f) return;
  csRollD20('Break free: ' + f.best.name, f.best.bonus, e, f.best.skill ? 'check:' + f.best.skill : 'abcheck:' + f.best.ab, x => {
    const C = panelDefs.combat, co = state.combatants.find(y => y.id === pc.id), made = (+x.total || 0) >= f.dc; if (!co) return;
    if (typeof paMarkEcon === 'function' && CS && CS.embed) paMarkEcon('action');
    if (made){
      const gb = /^grappled$/i.test(cond) ? co.grappledBy : null;
      if (gb){ co.grappledBy = null; if (gb.also && (co.conditions || []).includes(gb.also)) C._removeCond(state.combatants.indexOf(co), gb.also); }
      C._removeCond(state.combatants.findIndex(y => y.id === pc.id), cond);
    }
    save(); if (typeof showToast === 'function') showToast(made ? 'Free: no longer ' + cond.toLowerCase() : x.total + ' against DC ' + f.dc + ': still ' + cond.toLowerCase());
  });
  csRender();
}
// On fire, covered in acid, something latched on, swallowed: what it does each
// turn and how it ends, on the phone of whoever has it. Only the DM saw any.
function csHeldHtml(pc){
  const co = (state.combatants || []).find(x => x && x.id === pc.id); if (!co || co.dead) return '';
  const can = !CS.readOnly && (co.hp || 0) > 0 && !_csConditions(pc).some(c => /^(?:incapacitated|paralyzed|petrified|stunned|unconscious)$/i.test(String(c))), cap = s => s.charAt(0).toUpperCase() + s.slice(1), up = { str: 'Strength', dex: 'Dexterity', con: 'Constitution', int: 'Intelligence', wis: 'Wisdom', cha: 'Charisma' };
  const line = (name, what, way, key, how, label) => '<div><b>' + csE(name) + '</b> ' + csE(what) + (way ? '<div class="cs-free">' + csE(way) + (can ? ' <button class="btn small" data-cs-putout="' + csE(how + '|' + key) + '">' + csE(label) + '</button>' : '') + '</div>' : '') + '</div>';
  const out = Object.keys(co.ongoing || {}).filter(k => co.ongoing[k]).map(k => {
    const d = co.ongoing[k], dmg = (d.parts || []).map(p => (String(p.dice) === String(p.avg) ? p.avg : p.dice) + ' ' + (p.type || 'hit points')).join(' + ');
    const what = dmg ? dmg + (d.shot ? ' at the end of your next turn' : d.attach ? ' at the start of each of its turns' : ' at the start of each of your turns') : '', ck = d.check ? 'a DC ' + d.check.dc + ' ' + up[d.check.ab] + ' check' : '';
    if (d.shot) return line(cap(d.label), what);
    return d.attach ? line(cap(d.label), what, 'Your action' + (ck ? ', ' + ck : '') + ': it’s off.', k, ck ? 'check' : 'act', 'Pull it off')
      : d.burning ? line(cap(d.label), what, 'Your action: drop prone and roll, and the fire is out.', k, 'roll', 'Drop & roll')
      : line(cap(d.label), what, 'Your action' + (ck ? ', ' + ck : '') + ': ' + (d.key === 'covered' ? 'it’s off.' : 'the fire is out.'), k, ck ? 'check' : 'act', d.key === 'covered' ? 'Scrape it off' : 'Put it out');
  });
  const s = co.swallowedBy, dots = Object.keys(co.condDots || {}).filter(k => co.condDots[k] && (co.conditions || []).includes(k)).map(k => { const d = co.condDots[k];
    return { k, t: (d.parts || []).map(p => (p.dice || p.avg) + ' ' + (p.type || '')).join(' + ').trim() + ' damage at the ' + (d.at || 'start') + ' of each of ' + (d.whose === 'source' ? 'its' : 'your') + ' turns' }; });
  if (!s) dots.forEach(x => out.push(line('While ' + x.k, x.t)));
  if (s && !s.dead){ const e = s.escape; out.push(line((s.verb === 'trapped' ? 'Trapped in ' : s.verb ? 'Engulfed by ' : 'Swallowed by ') + s.name, dots.map(x => x.t).join(' · '), e ? (e.how === 'check' ? 'Your action, a DC ' + e.dc + ' ' + up[e.ab] + ' check: you’re out.' : 'A DC ' + e.dc + ' ' + up[e.ab] + ' save at the ' + (e.at || 'end') + ' of your turn: you’re out.') : '', 'swallow', e ? e.how : '', e && e.how === 'check' ? 'Get out' : 'Save')); }
  return out.join('');
}
function csPutOut(key, how, e){
  const pc = csPc(), me = () => state.combatants.find(x => x && x.id === pc.id), C = panelDefs.combat, V = panelDefs.turnview; if (!pc || CS.readOnly || !me()) return;
  const sw = key === 'swallow', d = sw ? (me().swallowedBy || {}).escape : (me().ongoing || {})[key]; if (!d) return;
  const end = made => {
    const co = me(); if (!co || (sw ? !co.swallowedBy : !(co.ongoing || {})[key])) return;
    if (how !== 'save' && CS && CS.embed && typeof paMarkEcon === 'function') paMarkEcon('action');
    if (how === 'roll' && !(co.conditions || []).some(k => /^prone$/i.test(k)) && !C._condImmune(co, 'prone')) co.conditions = (co.conditions || []).concat('Prone');
    if (made){ if (sw) C._unswallow(co, 'escaped'); else C._endOngoing(co, key, how === 'roll' ? 'dropped and rolled' : d.attach ? 'pulled off' : d.key === 'covered' ? 'scraped off' : 'put out'); }
    save(); C._render?.(); if (typeof showToast === 'function') showToast(made ? (sw ? 'You’re out' : 'No longer ' + d.label) : sw ? 'Still inside' : 'Still ' + d.label);
    csRender();
  };
  if (how !== 'check' && how !== 'save') return end(true);
  const ck = sw ? d : d.check;
  csRollD20(sw ? 'Get out of ' + me().swallowedBy.name : d.attach ? 'Pull off ' + d.by : 'Put out the fire', how === 'save' ? C.saveBonus(me(), ck.ab) : V._skillBonus(me(), '', ck.ab), e, (how === 'save' ? 'save:' : 'abcheck:') + ck.ab, x => end((+x.total || 0) >= ck.dc));
  csRender();
}
function csCondLines(pc){
  const ed = (pc.build && pc.build.edition) || pc.rules || '2024';
  return _csConditions(pc).map(c => {
    const k = (/^[A-Za-z]+/.exec(String(c)) || [''])[0].replace(/^./, m => m.toUpperCase());
    const t = CS_COND_SHORT[k]; if (!t) return null;
    return { c: String(c), k, t: Array.isArray(t) ? t[ed === '2014' ? 0 : 1] : t };
  }).filter(Boolean);
}
// The short rest panel: hit dice to spend, one at a time, then Finish.
function csRestHtml(pc){
  if (!CS.resting || CS.readOnly) return '';
  const hd = pc.hitDice || { current: 0, max: 0, dieType: 'd8' };
  return '<div class="cs-rest"><h4>Short rest</h4>'
    + '<div>Hit dice <b>' + Math.max(0, hd.current ?? hd.max) + ' / ' + hd.max + '</b> ' + csE(hd.dieType || '') + (pc.sheet && pc.sheet.hitDiceByClass ? ' <span class="cb-dim">(' + csE(pc.sheet.hitDiceByClass) + ')</span>' : '') + ' · HP <b>' + (pc.hp || 0) + ' / ' + (pc.hpMax || 0) + '</b></div>'
    + (CS.resting.rolls.length ? '<div class="cb-dim">Rolled ' + csE(CS.resting.rolls.join(', ')) + ' — healed ' + CS.resting.healed + '</div>' : '')
    + (typeof sktHdPools === 'function' && sktHdPools(pc).filter(p => p.current > 0).length > 1
        ? '<div><label class="cb-dim">Die <select data-cs-restdie>' + sktHdPools(pc).filter(p => p.current > 0).map(p => '<option value="' + csE(p.die) + '">' + csE(p.die) + ' (' + p.current + ' left)</option>').join('') + '</select></label></div>' : '')
    + '<div class="cs-rest-b"><button class="btn" data-cs="restdie"' + ((hd.current || 0) > 0 && (pc.hp || 0) < (pc.hpMax || 0) ? '' : ' disabled') + '>🎲 Spend a hit die</button>'
    + ((hd.current || 0) > 0 && (pc.hp || 0) < (pc.hpMax || 0) ? '<span class="cs-physical"><span class="cb-dim">or the ' + csE(hd.dieType || 'd8') + ' rolled</span><input type="number" min="1" max="' + (parseInt(String(hd.dieType || 'd8').replace('d', ''), 10) || 8) + '" inputmode="numeric" data-cs-restval aria-label="The hit die rolled"><button class="btn" data-cs="restset">Spend it</button></span>' : '')
    + '<button class="btn primary" data-cs="restdone">Finish the rest</button><button class="btn" data-cs="restcancel">Cancel</button></div>'
    + '<div class="cb-dim">Finishing gives back what a short rest restores (Second Wind, Action Surge, Pact Magic…).</div></div>';
}
// A skill's bonus off the sheet. A character built here keys them
// animal_handling; one brought in from a PDF keys them animalHandling — so
// for every imported character Animal Handling and Sleight of Hand showed,
// and rolled, the bare ability modifier.
function csSkillVal(sh, k){
  const s = sh && sh.skills; if (!s) return null;
  if (s[k] != null) return s[k];
  const camel = k.replace(/_([a-z])/g, (m, c) => c.toUpperCase());
  return s[camel] != null ? s[camel] : null;
}
// How proficient in a skill: 0, 0.5, 1 or 2. Keyed as the skill's value is —
// a character built here has sleightOfHand / animalHandling — so the two
// two-word skills showed no proficiency dot on the sheet, Reliable Talent
// didn't steady them, and the printout and text copy dropped them.
function csSkillProf(sh, k){
  const p = sh && sh.skillProf; if (!p) return 0;
  if (p[k] != null) return +p[k] || 0;
  // (either way round: a roll the DM asks for names it sleightOfHand, and an
  // imported sheet keeps sleight_of_hand)
  const camel = k.replace(/_([a-z])/g, (m, c) => c.toUpperCase()), snake = k.replace(/[A-Z]/g, c => '_' + c.toLowerCase());
  return +(p[camel] != null ? p[camel] : p[snake]) || 0;
}
// A passive score: 10 + the skill as the sheet shows it (an imported
// sheet's own Passive Perception box wins), +5 when what's on the character
// gives that check advantage and -5 for disadvantage (Poisoned, Frightened,
// 2014 exhaustion) — the rule for passive checks. null without the numbers.
function sktPassive(pc, k){
  if (!pc || !CS_SKILLS[k]) return null;
  const sh = pc.sheet || {}, ab = pc.abilities || {};
  const v = csSkillVal(sh, k);
  if (v == null && typeof ab[CS_SKILLS[k][1]] !== 'number') return null;
  const base = k === 'perception' && +sh.passivePerception ? +sh.passivePerception : 10 + (v != null ? +v || 0 : csMod(ab[CS_SKILLS[k][1]]));
  const fx = csRollEffects(pc, 'check:' + k);
  const adj = fx.adv.length && !fx.dis.length ? 5 : fx.dis.length && !fx.adv.length ? -5 : 0;
  return { value: base + adj, base, adj, why: adj > 0 ? fx.adv.join(', ') : adj < 0 ? fx.dis.join(', ') : '' };
}
function _csConditions(pc){
  const co = (state.combatants || []).find(x => x.id === pc.id);
  return [...new Set([...(pc.conditions || []), ...((co && co.conditions) || [])])];
}

// An imported character's proficiency marks, read off its numbers (the PDF's
// own marks only came in with later imports): a skill PB over its ability is
// proficient, 2×PB expertise, half PB Jack of All Trades. Saves first take off
// what all six share (a paladin's aura, a cloak) so that doesn't read as
// proficiency in everything.
function csImpProfs(pc){
  const sh = pc.sheet || {}, ab = pc.abilities || {}, pb = +sh.profBonus || 2;
  const skillProf = {};
  Object.keys(CS_SKILLS).forEach(k => {
    const v = parseInt(csSkillVal(sh, k), 10); if (isNaN(v)) return;
    const d = v - csMod(ab[CS_SKILLS[k][1]]);
    const p = d >= 2 * pb ? 2 : d >= pb ? 1 : d > 0 && d >= Math.floor(pb / 2) ? 0.5 : 0;
    if (p) skillProf[k] = p;
  });
  const base = (sh.invBase && sh.invBase.saves) || sh.saves || {}, diff = {};
  Object.keys(CS_AB).forEach(k => { const v = parseInt(base[k], 10); if (!isNaN(v)) diff[k] = v - csMod(ab[k]); });
  const all = Object.values(diff), common = all.length === 6 ? Math.max(0, Math.min(...all)) : 0;
  const saveProf = Object.keys(diff).filter(k => diff[k] - common >= pb);
  return { skillProf, saveProf };
}

// ── Down the side: abilities, saves, skills, senses, proficiencies ───────────
function csSide(pc){
  // In Wild Shape the beast's STR, DEX and CON (utils.js sktWildStats).
  const W = typeof sktWildStats === 'function' ? sktWildStats(pc) : null;
  const sh0 = pc.sheet || {}, ab = W ? W.ab : (pc.abilities || {});
  const ip = !pc.build && (!sh0.skillProf || !sh0.saveProf) ? csImpProfs(pc) : null;
  const sh = ip ? Object.assign({}, sh0, { skillProf: sh0.skillProf || ip.skillProf, saveProf: sh0.saveProf || ip.saveProf }) : sh0;
  const pb = sh.profBonus || 2;
  const own = pc.abilities || {};
  const saveOf0 = k => sh.saves && sh.saves[k] != null ? sh.saves[k] : csMod(own[k]) + ((sh.saveProf || []).includes(k) ? pb : 0);
  const skillOf0 = k => { const v = csSkillVal(sh, k); return v != null ? v : csMod(own[CS_SKILLS[k][1]]); };
  const saveOf = k => W ? W.save(k, saveOf0(k)) : saveOf0(k), skillOf = k => W ? W.skill(k, skillOf0(k)) : skillOf0(k);
  const why = pc.build && CS.R && typeof sktAbilityBreakdown === 'function' ? sktAbilityBreakdown(pc.build, CS.R) : {};
  // Modifier on top, or the score (Settings → Character sheet), as D&D Beyond offers.
  let scoreTop = false; try { scoreTop = localStorage.getItem('skt-ab-display-v1') === 'score'; } catch(e){}
  const wildAb = k => W && W.ab[k] !== own[k];
  let h = (W ? '<div class="cs-wild-stats cb-dim">' + (pc.wildshape.poly ? 'Polymorphed: the ' + csE(W.name) + '’s abilities, saves and skills, until ' + csE(pc.wildshape.poly.byName || 'the caster') + '’s concentration ends or its hit points are gone. No spells or speech.' : 'Wild Shape: the ' + csE(W.name) + '’s Strength, Dexterity and Constitution; your proficiencies, or its bonus where higher.') + '</div>' : '')
    + '<div class="cs-abs' + (scoreTop ? ' cs-abs-score' : '') + '">' + Object.keys(CS_AB).map(k => '<button class="cs-ab' + (wildAb(k) ? ' wild' : '') + '" data-cs-roll="ab:' + k + '" title="' + CS_AB[k] + ' check' + (wildAb(k) ? ' — the ' + csE(W.name) + '’s (yours ' + own[k] + ')' : why[k] ? ' — ' + csE(why[k]) : '') + '">'
    + '<span>' + k.toUpperCase() + '</span>' + (scoreTop ? '<b>' + (ab[k] ?? '—') + '</b><i>' + csSigned(csMod(ab[k])) + '</i>' : '<b>' + csSigned(csMod(ab[k])) + '</b><i>' + (ab[k] ?? '—') + '</i>') + '</button>').join('') + '</div>';
  sktScoreLosses(pc).forEach(x => { h += '<div class="cs-hp-loss">' + csE(SKT_SCORE_NAME[x.ab]) + ' lowered by ' + x.n + ' until a short or long rest' + (pc.build ? '' : ' — take it off its rolls by hand') + '</div>'; });
  h += '<h5>Saving throws</h5><div class="cs-list">' + Object.keys(CS_AB).map(k => '<button class="cs-row" data-cs-roll="save:' + k + '">'
    + '<span class="cs-dot' + ((sh.saveProf || []).includes(k) ? ' on' : '') + '"></span><span>' + CS_AB[k] + csAdvMark(pc, 'save:' + k) + '</span><b>' + csSigned(saveOf(k)) + '</b></button>').join('') + '</div>'
    + ((sh.saveMods || []).length ? '<div class="cs-savemods"><b>Saving throw modifiers</b>' + sh.saveMods.map(m => '<div>' + csE(m.text) + ' <i>— ' + csE(m.src) + '</i></div>').join('') + '</div>' : '');
  h += '<h5>Skills</h5><div class="cs-list">' + Object.keys(CS_SKILLS).map(k => {
    const p = csSkillProf(sh, k);
    const disad = k === 'stealth' && sh.stealthDis;
    return '<button class="cs-row" data-cs-roll="skill:' + k + '"><span class="cs-dot' + (p >= 2 ? ' exp' : p >= 1 ? ' on' : p ? ' half' : '') + '" title="' + (p >= 2 ? 'Expertise' : p >= 1 ? 'Proficient' : p ? 'Half proficiency' : '') + '"></span>'
      + '<span>' + CS_SKILLS[k][0] + ' <i>' + CS_SKILLS[k][1].toUpperCase() + '</i>' + (disad ? ' <i class="cs-dis" title="Disadvantage from armour">D</i>' : '') + csAdvMark(pc, 'check:' + k) + '</span><b>' + csSigned(skillOf(k)) + '</b></button>';
  }).join('') + (pc.customSkills || []).map((s, i) => '<button class="cs-row" data-cs-roll="cskill:' + i + '"><span class="cs-dot' + (s.prof >= 2 ? ' exp' : s.prof >= 1 ? ' on' : s.prof ? ' half' : '') + '"></span>'
      + '<span>' + csE(s.name || 'Custom skill') + ' <i>' + String(s.ab || 'str').toUpperCase() + '</i> <i class="cb-dim" title="A custom skill">custom</i></span><b>' + csSigned(csCustomSkillVal(pc, s)) + '</b></button>').join('') + '</div>';
  const pas = k => 10 + skillOf(k);
  h += '<h5>Senses</h5><div class="cs-kv"><span>Passive Perception</span><b>' + (W ? pas('perception') : sh.passivePerception || pas('perception')) + '</b></div>'
    + '<div class="cs-kv"><span>Passive Investigation</span><b>' + pas('investigation') + '</b></div>'
    + '<div class="cs-kv"><span>Passive Insight</span><b>' + pas('insight') + '</b></div>'
    // (in Wild Shape, what he sees with now: the beast's, by the edition's rule)
    + (W ? '<div class="cs-note cs-wild-senses">' + (() => { const o = typeof sktSenses === 'function' ? sktSenses({ isPC: true, id: pc.id, name: pc.name }) : {};
        const t = ['darkvision', 'blindsight', 'tremorsense', 'truesight'].filter(k => o[k] > 0).map(k => k[0].toUpperCase() + k.slice(1) + ' ' + o[k] + ' ft.').join(', ');
        return 'As the ' + csE(W.name) + ': ' + (t || 'no darkvision'); })() + '</div>'
      : sh.senses ? '<div class="cs-note">' + csE(sh.senses) + '</div>' : '')
    + (pc.build ? '' : csItemSensesHtml(pc));
  const pr = Object.assign({}, csPdfProfs(sh.languages), sh.proficiencies || {});
  const langs = csPdfProfs(sh.languages).languages || sh.languages;
  const line = (l, v) => v && v.length ? '<div class="cs-prof"><b>' + l + '</b> ' + csE(Array.isArray(v) ? v.map(_csTitle).join(', ') : v) + '</div>' : '';
  const fromItems = pc.build ? null : csItemProfs(pc);
  h += '<h5>Proficiencies &amp; languages</h5>' + line('Armor', pr.armor) + line('Weapons', csWeaponProfText(pr)) + line('Tools', pr.tools) + line('Languages', langs)
    + (fromItems ? line('From items', fromItems) : '')
    + (!pr.armor && !pr.weapons && !langs ? '<div class="cb-dim">None recorded.</div>' : '');
  const def = [['Resistant', pc.resistances], ['Immune', pc.immunities], ['Vulnerable', pc.vulnerabilities]].filter(([, v]) => v && v.length);
  if (def.length) h += '<h5>Defenses</h5>' + def.map(([l, v]) => line(l, v)).join('');
  return h;
}

// An "A" where the character rolls with advantage (Rage on Strength saves,
// Feral Instinct on initiative…), with what gives it.
function csAdvMark(pc, kind){
  const tags = csRollTags(kind);
  const by = ((pc.sheet || {}).rollAdv || []).filter(x => (x.on || []).some(t => tags.includes(t))).map(x => x.label);
  return by.length ? ' <i class="cs-adv" title="Advantage: ' + csE(by.join(', ')) + '">A</i>' : '';
}

// ── A character to a file, and back ──────────────────────────────────────────
// The whole party record (and the build, so it can level up) as JSON. The
// portrait goes with it when it is a picture inside the record.
function sktCharacterFile(pc){
  return JSON.stringify({ format: 'skt-character', version: 1, exported: new Date().toISOString(), character: pc }, null, 1);
}
function sktExportCharacter(pc){
  const blob = new Blob([sktCharacterFile(pc)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = String(pc.name || 'character').replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-') + '.json';
  document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  return a.download;
}
// A file from Export (or a bare record) back into the party, as a new member.
function sktImportCharacter(text){
  let data;
  try { data = JSON.parse(text); } catch(e){ throw new Error('That isn’t a character file.'); }
  const pc = data && data.format === 'skt-character' ? data.character : data;
  if (!pc || typeof pc !== 'object' || !pc.name || !(pc.sheet || pc.build)) throw new Error('That file has no character in it.');
  const rec = JSON.parse(JSON.stringify(pc));
  rec.id = (typeof uid === 'function') ? uid() : 'pc_' + Date.now().toString(36);
  delete rec.rolls;
  const run = () => { state.party.push(rec); save(); try { panelDefs.party && panelDefs.party._render && panelDefs.party._render(); } catch(_){} };
  if (typeof sktUndoable === 'function') sktUndoable('Imported ' + rec.name, run); else run();
  return rec;
}

// ── Printing ─────────────────────────────────────────────────────────────────
// The whole sheet on paper (or a PDF from the print dialog).
function csPrint(pc){
  const ro = CS.readOnly;
  CS.readOnly = true;
  let html;
  try {
    // The paper sheet (char-print.js): every feature and spell written out,
    // boxes to keep in pencil, nothing that's a button.
    html = csPrintSheet(pc);
  } finally { CS.readOnly = ro; }
  return csPrintHtml(html);
}
// Put something on paper: it's the only thing the print stylesheet shows,
// and it goes away when the dialog closes. cls: 'cs-print-cards' for cards.
function csPrintHtml(html, cls){
  document.getElementById('cs-print')?.remove();
  const box = document.createElement('div');
  box.id = 'cs-print'; box.className = 'cs cs-print' + (cls ? ' ' + cls : ''); box.innerHTML = html;
  document.body.appendChild(box);
  const done = () => { box.remove(); window.removeEventListener('afterprint', done); };
  window.addEventListener('afterprint', done);
  if (typeof window.print === 'function') window.print();
  return box;
}

// ── Rolling ──────────────────────────────────────────────────────────────────
function csD(n){ return typeof sktD === 'function' ? sktD(n) : 1 + Math.floor(Math.random() * n); }
// What the character's conditions do to a roll, the way D&D Beyond marks
// it: kind is 'check', 'init', 'attack' or 'save:<ability>'. Advantage and
// disadvantage from any number of sources cancel to a straight roll.
// What a roll is, for the states that change some rolls: 'attack',
// 'save', 'save:dex', 'check', 'skill:acrobatics', 'ab:str'…
function csRollTags(kind){
  kind = String(kind || '');
  const t = [kind];
  if (/^attack/.test(kind)) t.push('attack');
  if (/^save:/.test(kind)) t.push('save');
  if (kind === 'conc') t.push('save', 'save:con');
  // A skill as the sheet names it (sleight_of_hand): a roll the DM asks for
  // says sleightOfHand, and so missed what's tagged for the skill and for
  // Dexterity checks (an advantage on them, a penalty).
  if (/^check:/.test(kind)){
    const sk = kind.slice(6).replace(/[A-Z]/g, c => '_' + c.toLowerCase());
    if (sk !== kind.slice(6)) t.push('check:' + sk);
    t.push('check', 'skill:' + sk); if (CS_SKILLS[sk]) t.push('ab:' + CS_SKILLS[sk][1]);
  }
  if (/^abcheck:/.test(kind)) t.push('check', 'ab:' + kind.slice(8));
  return t;
}
function csRollEffects(pc, kind){
  const conds = _csConditions(pc).map(c => String(c).toLowerCase());
  const has = c => conds.some(x => x === c || x.startsWith(c + ' '));
  const ed = (pc.build && pc.build.edition) || pc.rules || '2024';
  const exh = sktRuleOn('exhaustion') ? +pc.exhaustion || 0 : 0;
  const cr = sktRuleOn('condRolls');
  const isCheck = kind === 'check' || kind === 'init' || /^(ab)?check:/.test(kind), isAtk = /^attack/.test(kind), save = /^save:/.test(kind) ? kind.slice(5) : kind === 'conc' ? 'con' : '';
  const skill = /^check:/.test(kind) ? kind.slice(6) : '';
  const adv = [], dis = []; let bonus = 0, autoFail = '';
  if (exh){
    if (ed === '2024') bonus -= 2 * exh;
    else { if (isCheck) dis.push('exhaustion'); if (exh >= 3 && (isAtk || save)) dis.push('exhaustion'); }
  }
  if (cr && has('poisoned') && (isAtk || isCheck)) dis.push('poisoned');
  if (cr && has('frightened') && (isAtk || isCheck)) dis.push('frightened');
  if (cr) ['blinded', 'prone', 'restrained'].forEach(c => { if (has(c) && isAtk) dis.push(c); });
  if (cr && has('restrained') && save === 'dex') dis.push('restrained');
  // (a fire giant's hammer, an ettin's morningstar, Sap: its next attack)
  if (isAtk && sktTagsOf(_csConditions(pc)).dis) dis.push('a hit or a failed save: attacks at disadvantage');
  if (isAtk){ const co = (state.combatants || []).find(x => x && x.id === pc.id); if (co && co.mocked) dis.push(co.mocked.name + '’s ' + (co.mocked.spell || 'mockery')); if (co && co.sapped) dis.push('sapped'); }
  const slow = cr && has('slowed') && save === 'dex'; if (slow) bonus -= 2;
  if (cr && has('haunted') && (isAtk || isCheck)) dis.push('haunted');
  if (cr && has('scalded') && (isAtk || isCheck)) dis.push('scalded');
  if (cr && has('hasted') && save === 'dex') adv.push('hasted');
  if (cr && (save === 'str' || kind === 'abcheck:str' || skill === 'athletics')){ if (has('enlarged')) adv.push('Enlarge'); if (has('reduced')) dis.push('Reduce'); }
  if (cr && has('enfeebled') && (save === 'str' || kind === 'abcheck:str' || skill === 'athletics')) dis.push('enfeebled');
  // (a hit's "Disadvantage on Intelligence saving throws until…": a psychic gray ooze's)
  if (save && typeof sktSaveDisOf === 'function'){ const sd = sktSaveDisOf(_csConditions(pc), save); if (sd){ const co = (state.combatants || []).find(x => x.id === pc.id), tm = co && (co.condTimers || {})[sd]; dis.push(tm && tm.byName ? tm.byName + '’s hit' : sd); } }
  if (cr && has('invisible') && isAtk) adv.push('invisible');
  // 2024: Invisible rolls initiative with advantage, Incapacitated with disadvantage.
  if (cr && kind === 'init' && ed !== '2014'){
    if (has('invisible')) adv.push('invisible');
    if (['incapacitated', 'paralyzed', 'petrified', 'stunned', 'unconscious'].some(has)) dis.push('incapacitated');
  }
  // Armour that's loud (chain mail, plate…): Stealth at disadvantage.
  if (skill === 'stealth' && pc.sheet && pc.sheet.stealthDis) dis.push('armour');
  if (cr && (save === 'str' || save === 'dex')) ['paralyzed', 'stunned', 'petrified', 'unconscious'].forEach(c => { if (has(c) && !autoFail) autoFail = c; });
  // Rage, Haste, Bladesong…
  const tags = csRollTags(kind);
  ((pc.sheet || {}).rollAdv || []).forEach(x => { if ((x.on || []).some(t => tags.includes(t))) adv.push(x.label); });
  // …and what puts one at disadvantage (Reduce).
  ((pc.sheet || {}).rollDis || []).forEach(x => { if ((x.on || []).some(t => tags.includes(t))) dis.push(x.label); });
  return { slow, bane: cr && has('baned') && !!(isAtk || save), adv: [...new Set(adv)], dis: [...new Set(dis)], bonus, autoFail };
}
// Advantage or Disadvantage picked in the roll bar is for the next d20 roll:
// it went back to Normal by hand only, and Kael rolled Acrobatics, Arcana,
// Sleight of Hand, Insight, Athletics, a Dexterity check and Persuasion at
// advantage, one after another. Spent once the roll is in (with My dice, once
// the d20 is typed), the bar showing Normal again.
function csModeOnce(ev){ return !(ev && (ev.shiftKey || ev.altKey)) && !!CS && CS.mode !== 'normal'; }
function csModeSpent(){ if (CS) CS.mode = 'normal'; }
// A line for the next roll's card (a weapon's mastery), used once.
function csTakeRollNote(){ const n = CS.rollNote; CS.rollNote = null; return n || ''; }
// One d20 roll for a character with what's on them counted — conditions,
// exhaustion, Rage, Bless, Lucky, Reliable Talent — whoever rolls it: the
// sheet, or the ⋯ Roll menu on the party card. pick is the advantage asked
// for ('normal', 'adv', 'dis'); table, the number on a d20 rolled at the
// table, which is kept as the roll (a 1 there is the player's to reroll for
// Lucky).
// The reminders worth giving on a save of this ability. A feature that names
// no ability (Fey Ancestry: "to avoid or end the Charmed condition") said so
// on all six: Strength and Dexterity saves too, all session. In the books'
// monsters and spells no Strength save charms, frightens or poisons, and
// charming is Wisdom or Charisma in 230 of 234; so the saves that can do it.
// One about anything else (stunned, magic) stays on all. The sheet lists
// every one, and a save the DM asks for is matched by its name (csSaveAdvFits).
const SKT_COND_SAVES = { charm: ['wis', 'cha', 'int'], frighten: ['wis', 'cha', 'int', 'con'], poison: ['con', 'dex'] };
function sktSaveModsFor(pc, ab){
  return (((pc || {}).sheet || {}).saveMods || []).filter(m => {
    if (!m || !Array.isArray(m.abs)) return false;
    if (m.abs.includes(ab)) return true;
    if (!m.abs.includes('all')) return false;
    const w = String(m.text || '').toLowerCase().match(/charm|poison|frighten|paraly|petrif|stun|blind|deafen|prone|restrain|grappl|disease|exhaust|unconscious|sleep|magic|spell/g) || [];
    return !w.length || w.some(x => !SKT_COND_SAVES[x] || SKT_COND_SAVES[x].includes(ab));
  });
}
function sktRollD20For(pcNow, label, mod, kind, pick, table){
  pcNow = pcNow || {};
  const fromTable = table >= 1 && table <= 20;
  const fx = kind ? csRollEffects(pcNow, kind) : { adv: [], dis: [], bonus: 0, autoFail: '' };
  const up = pick === 'adv' || fx.adv.length > 0, down = pick === 'dis' || fx.dis.length > 0;
  const mode = up && !down ? 'adv' : down && !up ? 'dis' : 'normal';
  const has = n => ((pcNow.sheet || {}).featureList || []).some(f => f.name === n && !f.info);
  // Halfling Lucky: a 1 on the d20 is rolled again (and the new roll kept).
  // (2024 halflings call it Luck.)
  const lucky = ((pcNow.sheet || {}).featureList || []).some(f => (f.name === 'Lucky' || f.name === 'Luck') && f.from === 'species');
  const die = () => { const x = csD(20); return lucky && x === 1 ? (fx._lucky = true, csD(20)) : x; };
  const a = fromTable ? Math.round(table) : die(), b = mode === 'normal' || fromTable ? null : die();
  let nat = b == null ? a : mode === 'adv' ? Math.max(a, b) : Math.min(a, b);
  // Reliable Talent: a proficient ability check treats a roll under 10 as 10.
  const skillKey = /^check:/.test(kind || '') ? kind.slice(6) : '';
  if (skillKey && has('Reliable Talent') && csSkillProf(pcNow.sheet, skillKey) && nat < 10){ fx._reliable = nat; nat = 10; }
  mod = (+mod || 0) + fx.bonus;
  // Dice a state adds (Bless's d4).
  const tags = csRollTags(kind);
  const extra = ((pcNow.sheet || {}).rollDice || []).filter(x => (x.on || []).some(t => tags.includes(t))).map(x => ({ label: x.label, die: x.die, n: csD(x.die) }));
  if (fx.bane) extra.push({ label: 'Bane', die: 4, n: -csD(4) });
  const extraSum = extra.reduce((s, x) => s + x.n, 0);
  const why = [extra.map(x => x.label + ' d' + x.die + ': ' + x.n).join(', '), fx.adv.length ? 'advantage: ' + fx.adv.join(', ') : '', fx.dis.length ? 'disadvantage: ' + fx.dis.join(', ') : '', fx.bonus ? (fx.slow ? (fx.bonus + 2 ? 'exhaustion ' + (fx.bonus + 2) + ', ' : '') + 'slowed −2' : 'exhaustion ' + fx.bonus) : '', fx.autoFail ? fx.autoFail + ' — automatic failure' : '',
               fx._lucky ? 'Lucky: rerolled a 1' : '',
               /^save:/.test(kind || '') ? sktSaveModsFor(pcNow, kind.slice(5)).map(m => 'check: ' + m.text.replace(/^Advantage on /, 'advantage on ') + ' (' + m.src + ')').join('; ') : '', fx._reliable ? 'Reliable Talent: ' + fx._reliable + ' counts as 10' : ''].filter(Boolean).join('; ');
  const r = { kind: 'd20', label, mod: mod - fx.bonus, rolls: b == null ? [a] : [a, b], natural: nat, total: nat + mod + extraSum, mode, crit: nat === 20, fumble: nat === 1, why, autoFail: !!fx.autoFail, kindTag: kind || null };
  if (fromTable) r.table = true;
  return r;
}
// `after(r)` runs once the roll is final: at once, or — rolling your own
// dice — when the number is typed in (see csLog).
// The Lucky feat's points, and whether the last roll can take one: a d20
// rolled straight (with advantage already there's nothing to add, a Luck
// Point's own roll among them; with disadvantage the two cancel).
// The Bardic Inspiration die this character holds ('d8'), or ''.
function csBardicDie(pc){ const b = (pc || {}).bardicInspiration; return b ? (typeof b === 'string' ? b : 'd6') : ''; }
// Whether the bard's die can go on that roll: a d20 roll, or, a Valor
// bard's (Combat Inspiration), the damage of an attack. Once a roll.
function csBardicValor(pc){ const b = (state.party || []).find(x => x && x.name === (pc || {}).bardicFrom); return !!(b && ((b.sheet || {}).featureList || []).some(f => f.name === 'Combat Inspiration')); }
function csBardicFits(pc, last){ return !!(last && !last.bardic && (last.kind === 'd20' || (last.kind === 'dmg' && !last.plain && last.dice != null && csBardicValor(pc)))); }
// The last d20 roll with the bard's die added.
// The bard's die rolled into the last roll, spent once it's in.
function csBardicAdd(pc){
  const last = CS.log[0], die = csBardicDie(pc); if (!die || !csBardicFits(pc, last)) return;
  const sides = parseInt(die.replace(/\D/g, ''), 10) || 6, from = pc.bardicFrom;
  const r = csBardicRoll(last, die, csD(sides), from); r.redo = v => csBardicRoll(last, die, v, from);
  r.askWhat = 'the Bardic ' + die + (from ? ' from ' + from : '') + ' (added to the ' + last.total + ')'; r.askMax = sides;
  csLog(r, () => csEdit('Used Bardic Inspiration', p => { p.bardicInspiration = false; p.bardicFrom = null; }));
}
// A die rolled on its own, waiting for the next roll (csLog): this device's,
// for ten minutes.
function csBardicHeld(){ const h = typeof CS !== 'undefined' && CS && CS.bardicHeld; return h && Date.now() - (h.at || 0) <= 10 * 60 * 1000 ? h : null; }
function csBardicRoll(last, die, n, from){
  return Object.assign({}, last, { label: last.label + ' (+ Bardic)', total: last.total + n, bardic: n, table: false, typed: false,
    ...(last.kind === 'dmg' ? { dice: last.dice + n, detail: (last.detail || '') + ' + Bardic ' + n } : {}),
    why: (last.why ? last.why + '; ' : '') + 'Bardic Inspiration ' + die + (from ? ' from ' + from : '') + ': +' + n });
}
// A check just rolled here, and what adds its die if it failed (Tactical
// Mind: 1d10, a Second Wind use; Psi-Bolstered Knack, with a skill the
// character is proficient in): the DM's check dialog offered them, the
// sheet's own check didn't. Once a roll.
function csCheckAdds(pc, last){
  if (!last || last.kind !== 'd20' || last.checkAdd) return [];
  // A save: what the character's own features add when it fails (Aberrant
  // Dragonmark's 1d4 to a Constitution save, a Reaction). Only the DM's save
  // dialog offered it; Namroc's own save on his phone had no way to use it.
  // Not one that spends a Hit Die, or only against a condition (the sheet
  // doesn't know which); not with the Reaction used, or on an automatic fail.
  const sv = /^save:(\w+)$/.exec(last.kindTag || '');
  if (sv){
    if (last.autoFail || typeof sktSaveAdds !== 'function') return [];
    const c = csVexCombatant(pc), prone = !!c && (c.conditions || []).some(k => /^prone\b/i.test(String(k)));
    return sktSaveAdds(pc, sv[1], null).filter(x => !x.hd && !(x.react && c && c.reactionUsed) && !(x.proneBar && prone)).map(x => Object.assign({}, x, { save: true }));
  }
  if (!/^(check|abcheck):/.test(last.kindTag || '') || typeof sktCheckAdds !== 'function') return [];
  const sk = /^check:/.test(last.kindTag) ? last.kindTag.slice(6) : '';
  return sktCheckAdds(pc, !!sk && csSkillProf(pc.sheet || {}, sk) >= 1);
}
function csCheckAddRoll(last, x, n){
  return Object.assign({}, last, { label: last.label + ' (+ ' + x.a.name + ')', total: last.total + n, checkAdd: x.a.name, giveBack: x.onlyIfPass || undefined, table: false, typed: false,
    why: (last.why ? last.why + '; ' : '') + x.a.name + (x.dice ? ' ' + x.dice : '') + ': +' + n });
}
// A feature that adds to the damage just rolled: Fury of the Small (a
// goblin's, on a creature larger than you) — "the extra damage equals your
// Proficiency Bonus" (2014: "your level"). Its Use spent one and added
// nothing to William's damage. Once a roll; with a use left.
function csDmgAdd(pc, last){
  if (!pc || !last || last.kind !== 'dmg' || last.plain || last.type === 'hit points' || last.dmgAdd || !(last.total > 0)) return null;
  const sh = pc.sheet || {};
  for (const a of sh.activations || []){
    const m = /\bextra damage equals your (proficiency bonus|level)\b/i.exec(String((a && a.desc) || '')); if (!m || csOnceUsed(pc, a.name)) continue;
    const r = a.resource ? (pc.resources || []).find(x => x.name === a.resource) : null;
    if (a.resource && !(r && (+r.current || 0) >= (+a.amount || 1))) continue;
    const n = /level/i.test(m[1]) ? (+pc.level || 0) : (+sh.profBonus || 0); if (!(n > 0)) continue;
    return { a, n, left: r ? +r.current : null };
  }
  return null;
}
function csLuckRes(pc){ return ((pc || {}).resources || []).find(r => r.name === 'Luck Points') || null; }
function csLuckOk(pc, last){ const r = csLuckRes(pc); return !!(r && +r.current > 0 && last && last.kind === 'd20' && last.mode === 'normal' && last.natural != null); }
// The roll again with a second d20 (a number off the table, with My dice),
// the higher kept; what else was in it (Bless's d4, the modifier) unchanged.
function csLuckRoll(last, n2){ return csAdvRoll(last, n2, 'Luck Point'); }
function csAdvRoll(last, n2, what){
  const kept = Math.max(last.natural, n2);
  return Object.assign({}, last, { label: last.label + ' (' + what + ')', rolls: [last.natural, n2], natural: kept, total: last.total + kept - last.natural,
    crit: kept === 20, fumble: kept === 1, mode: 'adv', table: false, typed: false, why: (last.why ? last.why + '; ' : '') + what + ': ' + last.natural + ' and ' + n2 + ', the ' + kept + ' kept' });
}
// Advantage a feature gives a save only sometimes: Fey Ancestry's "against
// being charmed", on four of the party. The save said so in a note and was
// rolled straight. After it, a button for that advantage: a second d20, the
// higher kept (not on a roll at advantage or disadvantage already).
// The same advantages on a save the DM asks for: which of them this one is.
// The request's name (a condition, "Charmed"; a spell, "Hypnotic Pattern",
// and that spell's text) against the feature's words: charmed, poisoned,
// frightened…, or magic and spells for a spell. fits: it is; the rest are
// said, for the player to judge.
function csSaveAdvFits(pc, ab, name){
  const mods = (((pc || {}).sheet || {}).saveMods || []).filter(x => x && /^advantage\b/i.test(x.text || '') && (x.abs || []).some(a => a === 'all' || a === ab));
  if (!mods.length) return [];
  const n = String(name || '').toLowerCase();
  const sp = n && typeof _5eData !== 'undefined' && Array.isArray(_5eData) ? _5eData.find(d => d && d.cat === 'spell' && String(d.name).toLowerCase() === n) : null;
  const hay = n + ' ' + (sp ? String(sp.desc || '').toLowerCase() : '');
  return mods.map(m => {
    const t = String(m.text).toLowerCase();
    const words = t.match(/charm|poison|frighten|paraly|petrif|stun|blind|deafen|prone|restrain|grappl|disease|exhaust/g) || [];
    return { m, fits: !!n && (words.some(w => hay.includes(w)) || (!!sp && /\b(magic|magical|spells?)\b/.test(t))) };
  });
}
function csSaveAdv(pc, last){
  if (!last || last.kind !== 'd20' || last.mode !== 'normal' || last.natural == null || last.autoFail) return null;
  const m = /^save:(\w+)$/.exec(last.kindTag || ''); if (!m) return null;
  return sktSaveModsFor(pc, m[1]).find(x => /^advantage\b/i.test(x.text || '')) || null;
}
function csRollD20(label, mod, ev, kind, after){
  let pick = ev && ev.shiftKey ? 'adv' : ev && ev.altKey ? 'dis' : CS.mode;
  const once = csModeOnce(ev);
  // Vex marked by a hit: this attack at advantage (disadvantage asked for
  // cancels it), spent once the roll is in.
  const vx = CS.atkVex ? csVexGet(csPc()) : null; CS.atkVex = false;
  if (vx) pick = pick === 'dis' ? 'normal' : 'adv';
  const vxNote = vx ? 'Vex: advantage' + (vx.w ? ' (your ' + vx.w + ' hit)' : '') + (pick === 'normal' ? ', cancelled by disadvantage' : '') + ', if this is ' + csVexWho(vx) : '';
  const r = sktRollD20For(csPc(), label, mod, kind, pick);
  if (vx) r.vexd = vx;
  r.pick = pick;
  const econ = CS.atkEcon || 'action'; CS.atkEcon = null;
  const note = [vxNote, csTakeRollNote()].filter(Boolean).join('; '); if (note) r.why = r.why ? r.why + '; ' + note : note;
  // The d20 off the table, through the same rules (advantage, Reliable
  // Talent, Bless's d4, exhaustion).
  r.redo = v => { const x = sktRollD20For(csPc(), label, mod, kind, pick, v); if (note) x.why = x.why ? x.why + '; ' + note : note; return x; };
  return csLog(r, x => {
    if (once) csModeSpent();
    if (vx) csVexSet(csPc(), null);
    if (/^attack/.test(kind || '') && !CS.readOnly){ const co = (state.combatants || []).find(y => y && y.id === (csPc() || {}).id); if (co && (co.mocked || co.sapped)){ co.mocked = undefined; co.sapped = undefined; save(); } }
    // A weapon attack is the Attack action (the player app's turn card).
    if (CS.embed && /^attack(:str)?$/.test(kind || '') && typeof paMarkEcon === 'function' && paMarkEcon(econ)) save();
    // The party card's own strip shows the DM the same roll.
    const pc = csPc();
    try { if (panelDefs.party && panelDefs.party._setLastRoll && !document.body.classList.contains('player-mode'))
            panelDefs.party._setLastRoll(pc, Object.assign({ kept: x.rolls.length > 1 && (x.mode === 'adv' ? x.rolls[1] > x.rolls[0] : x.rolls[1] < x.rolls[0]) ? 1 : 0 }, x)); } catch(e){}
    if (after) after(x);
  });
}
// "2d6+1d4+3 slashing", "1d10+4 force ×2 beams": every term, crits double the dice.
function sktDamageRoll(expr, crit, opts){
  opts = opts || {};
  const s = String(expr || '');
  const math = s.split(/[a-z]{2,}/i)[0];
  const type = s.slice(math.length).trim();
  let total = 0, dice = 0; const parts = [];
  math.replace(/([+-]?)\s*(\d*)d(\d+)|([+-]?)\s*(\d+)/gi, (m, sg, n, d, sg2, k) => {
    if (d){
      // A crit doubles the dice; Brutal Critical / Savage Attacks add more of
      // the first die; Great Weapon Fighting rerolls 1s and 2s (2014) or
      // counts them as 3s (2024).
      const first = !parts.length;
      const cnt = (parseInt(n || '1', 10) || 1) * (crit ? 2 : 1) + (crit && first ? (opts.extraDice || 0) : 0), rs = [];
      for (let i = 0; i < cnt; i++){
        let x = csD(+d);
        if (opts.gwf === '2014' && x <= 2) x = csD(+d);
        else if (opts.gwf === '2024' && x <= 2) x = 3;
        rs.push(x);
      }
      const sum = rs.reduce((x, y) => x + y, 0) * (sg === '-' ? -1 : 1);
      total += sum; dice += sum; parts.push(cnt + 'd' + d + ' [' + rs.join(', ') + ']');
    } else if (k){ const v = (+k) * (sg2 === '-' ? -1 : 1); total += v; parts.push(String(v)); }
    return m;
  });
  // Flat bonuses the attack itself doesn't carry, each named: Rage.
  (opts.add || []).forEach(x => { if (x && +x.n){ total += +x.n; parts.push(x.n + ' ' + x.label); } });
  // `dice`: what the dice alone came to (Savage Attacker rerolls just those).
  return { total: Math.max(0, total), detail: parts.join(' + '), type, crit: !!crit, dice };
}
// A raging barbarian's Rage Damage on this attack: +2, +3 from 9th level,
// +4 from 16th — on an attack using Strength (2014: a melee weapon attack;
// 2024: a weapon or an Unarmed Strike). 0 when it doesn't apply.
function sktRageBonus(pc, a){
  if (!pc || !pc.rage || !a || a.spell || !a.str) return 0;
  // A built character's sheet turns its Rage on with them, and the attacks it
  // computes then carry the damage already ("1d12+5"): added again here, a
  // raging greataxe hit for +4.
  if (((pc.sheet || {}).states || []).some(s => s && s.key === 'Rage' && s.on)) return 0;
  const ed = (pc.build && pc.build.edition) || pc.rules || '2024';
  if (ed === '2014' && (a.props || []).includes('A')) return 0;
  const cl = ((pc.sheet || {}).classLevels || []).find(x => x && x.cls === 'barbarian');
  const lv = cl ? +cl.level || 0 : (/barbarian/i.test(String(pc.cls || '')) ? +pc.level || 1 : 0);
  if (!lv) return 0;
  return lv >= 16 ? 4 : lv >= 9 ? 3 : 2;
}
// Elemental Cleaver (Path of the Giant): "When you enter your Rage, you can
// infuse one Simple or Martial Melee weapon you're holding with one of the
// following damage types… the weapon's damage type changes to the chosen type,
// it deals an extra 1d6 damage of the chosen type when it hits". The type is
// the one the Turn View keeps (p.active), picked beside "Raging"; '' when there
// is none, or not a weapon's attack.
function csHasCleaver(pc){ return (((pc || {}).sheet || {}).featureList || []).some(f => f && f.name === 'Elemental Cleaver' && !f.info); }
function csCleaver(pc, a){
  if (!pc || !pc.rage || (pc.wildshape && pc.wildshape.name) || !csHasCleaver(pc)) return '';
  if (a && (a.spell || /^Unarmed Strike/i.test(a.name || ''))) return '';
  return (pc.active || {})['Elemental Cleaver'] || '';
}
// A weapon's damage as it lands, the cleaver's die and type in it.
function csAtkDmg(pc, a, expr){
  const v = csCleaver(pc, a), s = sktSpellTyped(pc, a, expr);
  if (!v || !s) return s;
  const x = ((pc.sheet || {}).extraDamage || []).find(e => e && e.label === 'Elemental Cleaver');
  const die = (/^\d+d\d+/.exec(String((x || {}).dice || '')) || ['1d6'])[0];
  return s.replace(/\s*[a-z]{2,}.*$/i, '') + '+' + die + ' ' + v;
}
// Cleave (a weapon mastery): on a hit, one more attack at a creature within
// 5 ft, its damage the weapon's dice without the ability modifier. Turn View
// had it; the sheet only said so, and Ulrick's phone rolled his second
// creature's damage with his +3 (2026-12-15). The Cleave button rolls that
// attack; the weapon's Damage that follows goes without the +3, once.
function csHasCleave(pc, a){ return !!a && !a.spell && (typeof sktMasteryOf === 'function' ? sktMasteryOf(pc, a) : a.mastery) === 'Cleave'; }
function csCleaveDmg(pc, a, expr){
  const mod = typeof sktMasteryMod === 'function' ? sktMasteryMod(pc, a) : 0, s = String(expr || '');
  return mod > 0 ? s.replace(new RegExp('\\s*\\+\\s*' + mod + '(?![\\d.]|\\s*d)'), '') : s;
}
function csCleaveArmed(a){ return !!(CS.cleave && a && CS.cleave.i === a.i); }
function csCleaveBtn(pc, a, i){
  if (CS.readOnly || !csHasCleave(pc, a)) return '';
  return '<button class="btn small cs-cleave' + (csCleaveArmed(Object.assign({}, a, { i })) ? ' active' : '') + '" data-cs-cleave="' + i + '" title="Cleave: one more attack at a creature within 5 ft of the one you hit, once a turn. Its damage is the weapon’s dice without your modifier">Cleave</button>';
}
// Graze (a weapon mastery): a miss still deals the ability modifier, of the
// weapon's type. Turn View offered it; the sheet only said so.
function csGrazeN(pc, a){
  if (!a || a.spell || (typeof sktMasteryOf === 'function' ? sktMasteryOf(pc, a) : a.mastery) !== 'Graze') return 0;
  return Math.max(0, typeof sktMasteryMod === 'function' ? sktMasteryMod(pc, a) : 0);
}
function csGrazeBtn(pc, a, i){
  const n = CS.readOnly ? 0 : csGrazeN(pc, a); if (!n) return '';
  return '<button class="btn small cs-cleave" data-cs-graze="' + i + '" title="Graze: you missed, and the target still takes ' + n + ' damage">Graze ' + n + '</button>';
}
function csCleaverSel(pc){
  const v = (pc.active || {})['Elemental Cleaver'] || '';
  if (CS.readOnly) return v ? '<span class="cs-chip">Cleaver: ' + csE(v) + '</span>' : '';
  return '<select class="cb-sel" data-cs-cleaver aria-label="Elemental Cleaver: the infused weapon’s damage type" title="Elemental Cleaver: the weapon’s damage type while raging, and 1d6 more of it on each hit">'
    + '<option value="">Cleaver: none</option>' + ['acid', 'cold', 'fire', 'lightning', 'thunder'].map(t => '<option value="' + t + '"' + (v === t ? ' selected' : '') + '>Cleaver: ' + t + '</option>').join('') + '</select>';
}
// A feature's dice, rolled from its row: the damage type its text gives them.
// The row's text is cut short, and the dice went out untyped (Dread Ambusher's
// "2d6 Psychic damage", a Breath Weapon's lightning), or as a plain number
// for the DM to read rather than damage to apply (Land's Aid's necrotic
// thorns, a monk's Martial Arts strike). Every mention of the dice in the
// feature's whole text has to agree: a Wild Surge's 1d6 is force or
// radiant, by the table, and stays untyped.
const CS_DTYPE_WORDS = 'acid|bludgeoning|cold|fire|force|lightning|necrotic|piercing|poison|psychic|radiant|slashing|thunder';
function csActDmgType(pc, a){
  if (/^Unarmed Strike/i.test(a.name || '')) return 'bludgeoning';
  const die = /^(\d*)d(\d+)/.exec(String(a.dice || '')); if (!die) return '';
  const f = ((pc.sheet || {}).featureList || []).find(x => x && (x.name === a.name || x.name === a.feature));
  const t = (String(a.desc || '') + ' ' + String((f && f.text) || '')).replace(/\{@\w+ ([^|}]+)[^}]*\}/g, '$1');
  const re = new RegExp('\\b' + (die[1] && die[1] !== '1' ? die[1] : '1?') + 'd' + die[2] + '(?: ?\\+ ?(?:\\d+|your [A-Za-z]+ modifier))? (' + CS_DTYPE_WORDS + ') damage\\b', 'gi');
  // (or the other way round: "Radiant damage equal to 1d8 + your Wisdom modifier")
  const re2 = new RegExp('\\b(' + CS_DTYPE_WORDS + ') damage equal to ' + (die[1] && die[1] !== '1' ? die[1] : '1?') + 'd' + die[2] + '\\b', 'gi');
  // (or the Martial Arts die: Hand of Harm's "extra Necrotic damage equal to
  // one roll of your Martial Arts die plus your Wisdom modifier")
  const re3 = new RegExp('\\b(' + CS_DTYPE_WORDS + ') damage equal to (?:a|one) roll of your Martial Arts die\\b', 'gi');
  const seen = new Set([...t.matchAll(re), ...t.matchAll(re2), ...t.matchAll(re3)].map(m => m[1].toLowerCase()));
  // (and none when the same dice are temporary hit points somewhere in it:
  // a Beasthide shifter's 1d6, beside a Longtooth's 1d6 piercing)
  if (new RegExp('\\b' + (die[1] && die[1] !== '1' ? die[1] : '1?') + 'd' + die[2] + '\\b[^.]{0,40}\\btemporary hit points', 'i').test(t)) return '';
  return seen.size === 1 ? [...seen][0] : '';
}
function csRollDamage(label, expr, crit, opts, fin){
  const r = Object.assign({ kind: 'dmg', label }, sktDamageRoll(expr, crit, opts));
  if (opts && opts.leap) r.leap = opts.leap;
  csLog(r, fin);
  return r;
}
// Vex (a weapon mastery): "If you hit a creature with this weapon and deal
// damage to the creature, you have Advantage on your next attack roll against
// that creature before the end of your next turn." Kael and Zoey hit with
// theirs and rolled the next attack straight: nothing marked it. Its damage
// rolled marks it; the next attack roll is at advantage and spends it; the
// chip by the roll mode drops it (attacking another creature). In a fight the
// mark is the combatant's own (c.vex), where the Combat Tracker ends it with
// the turn and the DM's Turn View sets and reads it; out of one, here.
let csVexOut = null;   // { id, w }
function csVexCombatant(pc){ return pc ? (state.combatants || []).find(c => c && c.isPC && c.id === pc.id) || null : null; }
function csVexGet(pc){
  if (!pc) return null;
  const c = csVexCombatant(pc);
  if (c) return c.vex || null;
  return csVexOut && csVexOut.id === pc.id ? csVexOut : null;
}
function csVexSet(pc, v){
  if (!pc) return;
  const c = csVexCombatant(pc);
  if (c){
    // "Before the end of your next turn": hit on your own turn, two turn ends.
    c.vex = v ? Object.assign({ tgt: null, left: state.activeCombatantId === c.id ? 2 : 1 }, v) : undefined;
    if (typeof save === 'function') save();
    return;
  }
  csVexOut = v ? Object.assign({ id: pc.id }, v) : null;
}
function csVexWho(v){
  const t = v && v.tgt != null ? (state.combatants || []).find(c => c && c.id === v.tgt) : null;
  return t ? t.name : 'the creature you hit';
}
// A Vex weapon's damage roll that dealt some: the mark.
// Savage Attacker (a feat): once a turn, the weapon's damage dice rolled
// again and the better roll used (2014: a melee weapon). The DM's Turn View
// offered it on a hit; Ulrick's phone didn't. A weapon's damage roll is
// marked with its dice (x.sav: how many, which, what they came to) for the
// roll bar's button.
function csSavageMark(pc, a, ex, crit){
  if (!pc || !a || a.spell || !(((pc.sheet || {}).featureList) || []).some(f => f && f.name === 'Savage Attacker' && !f.info)) return null;
  const ed = (pc.build && pc.build.edition) || pc.rules || '2024';
  if (ed === '2014' && (a.props || []).includes('A')) return null;
  const terms = String(ex || '').split(/[a-z]{2,}/i)[0].match(/\d*d\d+/gi) || []; if (!terms.length) return null;
  const gwf = (csDamageOpts(pc, a, false) || {}).gwf || null;
  return x => {
    if (!x) return;
    const m = /^(\d+)d(\d+) \[([^\]]*)\]/.exec(String(x.detail || ''));
    if (m) x.sav = { n: +m[1], d: +m[2], old: m[3].split(',').reduce((t, v) => t + (+v || 0), 0), gwf, w: a.name };
    // (rolled at the table: the dice typed are the weapon's, when they're all it has)
    else if (terms.length === 1 && x.dice != null){ const t = /(\d*)d(\d+)/i.exec(terms[0]); x.sav = { n: (+t[1] || 1) * (crit ? 2 : 1), d: +t[2], old: +x.dice, gwf, w: a.name }; }
  };
}
function csSavageOk(pc, last){ return !!(last && last.kind === 'dmg' && last.sav && !last.savage && !csOnceUsed(pc, 'Savage Attacker')); }
// Once a turn, in a fight: the combatant's own record (c.onceTurn), the one
// the DM's Turn View keeps and reads — used on the phone, it isn't offered
// again there that turn, nor here after the Turn View used it. Out of a
// fight, the button after each roll.
function csTurnKey(){ return String(state.activeCombatantId) + '#' + (state.combatRound || 0); }
function csOnceUsed(pc, k){ const c = state.activeCombatantId ? csVexCombatant(pc) : null; return !!(c && (c.onceTurn || {})[k] === csTurnKey()); }
function csOnceMark(pc, k){ const c = state.activeCombatantId ? csVexCombatant(pc) : null; if (!c) return; c.onceTurn = Object.assign({}, c.onceTurn, { [k]: csTurnKey() }); save(); }
function csSavageRoll(last, n2){
  const s0 = last.sav, gain = Math.max(0, n2 - s0.old), term = s0.n + 'd' + s0.d;
  return Object.assign({}, last, { label: last.label + ' (Savage Attacker)', total: last.total + gain, dice: n2, savage: true, typed: false,
    detail: (last.detail || '') + ' · Savage Attacker: ' + term + ' again [' + n2 + ']' + (gain ? ', +' + gain : ', the first roll stands') });
}
function csVexAfter(pc, a){
  if ((typeof sktMasteryOf === 'function' ? sktMasteryOf(pc, a) : a.mastery) !== 'Vex') return undefined;
  return x => { if (x && x.total > 0) csVexSet(csPc(), { w: a.name }); };
}
// ─── Rolling your own dice ──────────────────────────────────────────────────
// The roll bar's "My dice": a tap asks what the die showed instead of rolling
// it, and the sheet does the rest (the bonus, a crit, the log, the DM's
// strip). A d20 goes back through the same rules; damage keeps its flat part
// (+4, Rage) and takes the dice as typed. Every roll here was the app's own —
// nowhere to put the d20 in front of you. Per device: whoever holds it rolls.
const CS_OWN_DICE = 'skt-own-dice-v1';
function csOwnDice(){ try { return localStorage.getItem(CS_OWN_DICE) === '1'; } catch(e){ return false; } }
function csAskable(r){ return !r.typed && !r.noAsk && (r.kind === 'd20' ? r.natural != null : r.kind === 'dmg' && r.dice != null); }
function csAskHtml(p){
  const r = p.r, d20 = r.kind === 'd20';
  const flat = d20 ? r.total - r.natural : r.total - r.dice;
  const what = r.askWhat ? csE(r.askWhat) : d20 ? 'd20' + (r.mode === 'adv' ? ' with advantage: the higher' : r.mode === 'dis' ? ' with disadvantage: the lower' : '') + (flat ? ' ' + csSigned(flat) : '')
    : csE(String(r.detail || '').replace(/ \[[^\]]*\]/g, '')) + (r.type ? ' ' + csE(r.type) : '');
  return '<div class="pa-roll-in cs-ask"><span class="pa-roll-l">' + csE(r.label) + '</span><span class="pa-roll-d">' + (d20 || r.askWhat ? what : 'the dice: ' + what) + '</span>'
    + '<span class="cs-ask-row"><input type="number" inputmode="numeric" min="' + (d20 ? 1 : 0) + '"' + (d20 ? ' max="' + (r.askMax || 20) + '"' : '') + ' data-cs-owndie aria-label="' + (d20 ? 'The d20 rolled' : 'What the dice came to') + '" placeholder="' + (d20 ? 'd20' : 'dice') + '">'
    + '<button class="btn primary" data-cs="owndie">Use it</button><button class="btn" data-cs="owndieroll">Roll for me</button><button class="btn" data-cs="owndiex" aria-label="Never mind">✕</button></span></div>';
}
// The question, where the player is looking: the roll card on a phone, the
// roll bar on the sheet.
function csAskShow(){
  if (!CS || !CS.pending) return;
  if (CS.embed && typeof paShowRoll === 'function'){
    paShowRoll(csAskHtml(CS.pending));
    if (typeof paRollTimer !== 'undefined') clearTimeout(paRollTimer);   // it waits for the answer
    const box = document.getElementById('pa-roll');
    if (box){
      box.querySelectorAll('[data-cs]').forEach(b => b.addEventListener('click', () => csOwnDieAct(b.dataset.cs, box)));
      const inp = box.querySelector('[data-cs-owndie]');
      if (inp){ inp.addEventListener('keydown', e => { if (e.key === 'Enter') csOwnDieAct('owndie', box); else if (e.key === 'Escape') csOwnDieAct('owndiex', box); }); setTimeout(() => { try { inp.focus(); } catch(e){} }, 30); }
    }
  }
}
function csOwnDieAct(act, scope){
  const p = CS && CS.pending; if (!p) return;
  if (act === 'owndiex'){ CS.pending = null; if (CS.embed && typeof paHideRoll === 'function') paHideRoll(); csRender(); return; }
  const r = p.r;
  let x;
  if (act === 'owndieroll') x = r;                      // the app's roll after all
  else {
    const v = parseInt(((scope || document).querySelector('[data-cs-owndie]') || {}).value, 10);
    if (r.kind === 'd20'){
      const top = r.askMax || 20;
      if (!(v >= 1 && v <= top)){ if (typeof showToast === 'function') showToast('Type the ' + (r.askMax ? 'd' + top : 'd20') + ' rolled, 1 to ' + top); return; }
      x = r.redo ? r.redo(v) : Object.assign(r, { rolls: [v], natural: v, total: v + (r.total - r.natural), crit: v === 20, fumble: v === 1 });
      x.why = [x.why, 'rolled at the table'].filter(Boolean).join('; ');
    } else {
      if (!(v >= 0)){ if (typeof showToast === 'function') showToast('Type what the dice came to'); return; }
      if (r.askMax && v > r.askMax){ if (typeof showToast === 'function') showToast('Type the d' + r.askMax + ' rolled, 1 to ' + r.askMax); return; }
      const flat = r.total - r.dice;
      x = r.redo ? r.redo(v) : Object.assign(r, { total: Math.max(0, v + flat), dice: v, detail: v + ' rolled at the table' + (flat ? ' ' + csSigned(flat) : '') });
    }
  }
  x.typed = true; delete x.redo; delete r.redo; delete x.askWhat; delete x.askMax;
  CS.pending = null;
  csLog(x, p.fin);
  csRender();
}
// `fin(r)` runs once the roll is final. Rolling your own dice, that waits for
// the number; csLog returns null meanwhile.
function csLog(r, fin){
  if (!CS.readOnly && csOwnDice() && csAskable(r)){
    CS.pending = { r, fin };
    csAskShow();
    return null;
  }
  // A Bardic Inspiration die rolled on its own, before the roll it was for
  // (Namroc's +3, then his Dexterity check six seconds later: the check went
  // to the DM without it): it goes on the next d20 roll — a Valor bard's on
  // an attack's damage too — within ten minutes, once.
  const h = CS.bardicHeld;
  if (h && !CS.readOnly){
    // (or the die is back — the spend undone: it isn't had twice)
    if (Date.now() - (h.at || 0) > 10 * 60 * 1000 || csBardicDie(csPc())) CS.bardicHeld = null;
    else if (r.label !== 'Bardic Inspiration' && r.type !== 'hit points' && csBardicFits(csPc(), r)){ r = csBardicRoll(r, h.die, h.n, h.from); CS.bardicHeld = null; }
  }
  delete r.redo;
  // Chromatic Orb: two d8s alike and it leaps. Dice typed in are only a sum.
  if (r.leap){
    const rs = ((/\[([^\]]+)\]/.exec(r.detail || '') || [])[1] || '').split(/\s*,\s*/).filter(Boolean);
    const to = 'leaps to another target within 30 ft (' + (r.leap > 1 ? 'up to ' + r.leap + ' times' : 'once') + ' a casting): roll a new attack and damage';
    if (!rs.length) r.why = 'If two of the d8s match, it ' + to;
    else if (new Set(rs).size < rs.length) r.why = 'Two dice match — it ' + to;
  }
  r._at = Date.now();
  CS.log.unshift(r); CS.log = CS.log.slice(0, 8);
  // On the player's screen a result goes on the roll card above the tab bar.
  if (CS.embed && typeof paShowRoll === 'function') paShowRoll(csRollCard(r));
  // The die in the tray (js/ui/dice-fx.js); the line of text where there's no tray.
  else if (!(typeof sktDiceFx === 'function' && sktDiceFx(r)) && typeof showToast === 'function') showToast(csRollPlain(r));
  const pc = csPc();
  if (pc && !CS.readOnly) sktKeepRoll(pc, csRollPlain(r).replace(/^[^:]*: /, ''), r);
  if (fin) fin(r);
  return r;
}
function sktKeepRoll(pc, text, r){
  const from = document.body.classList.contains('player-mode') ? 'player' : 'dm';
  // A roll made over from the one before it (Savage Attacker's better dice,
  // Fury of the Small's or a Valor bard's die added, a Luck Point's d20 —
  // each a copy of the roll it changes): the one it replaces isn't offered
  // to the DM as well, unless it's already applied.
  const prev = r && r._kept ? (pc.rolls || []).find(x => x && x.id === r._kept) : null;
  if (prev && !prev.applied){ prev.dropped = true; prev.replaced = true; }
  // One the DM already applied: only what the new one adds is offered
  // (Savage Attacker's 13 over the 6 applied: 7 more). It was offered whole,
  // and applying it dealt 19. Nothing more (the first roll stood): nothing.
  const over = prev && prev.applied && prev.kind === 'damage' && r.kind === 'dmg' && !r.plain && r.type !== 'hit points' ? Math.max(0, +prev.total || 0) : 0;
  // (a damage roll keeps its type: the DM's Turn View can apply it)
  pc.rolls = [Object.assign({ label: r.label, total: r.total, text, at: Date.now(), from },
    // (a heal already given — a potion drunk — is not one to give again)
    r.kind === 'dmg' && !r.plain ? Object.assign({ kind: 'damage', type: r.type || '', crit: !!r.crit, id: typeof uid === 'function' ? uid() : String(Date.now()) }, r.applied ? { applied: true } : {}, r.many > 1 ? { many: r.many } : {}, over ? { over } : {}, over && !((+r.total || 0) > over) ? { dropped: true } : {})
    // (and an attack roll its die: the Turn View says hit or miss)
    : /^attack/.test(r.kindTag || '') ? { kind: 'attack', natural: r.natural, crit: !!r.crit, fumble: !!r.fumble, id: typeof uid === 'function' ? uid() : String(Date.now()) } : {})].concat(pc.rolls || []).slice(0, 6);
  // (which one this is: a copy made of the roll carries it — Object.assign)
  if (r && pc.rolls[0].id) r._kept = pc.rolls[0].id;
  save();
  // And the table's log (js/panels/game-log.js), where everyone sees it.
  if (typeof sktLogAdd === 'function'){
    const t = String(text || '');
    sktLogAdd({ who: pc.name, pcId: pc.id, from, kind: r.kind === 'dmg' ? 'damage' : 'roll', label: r.label, total: r.total, text: t,
                crit: (r.crit || /natural 20|\(crit\)/.test(t)) || undefined, fumble: (r.fumble || /natural 1\b|nat 1\b/.test(t)) || undefined });
  }
}
function csRollPlain(r){
  if (r.kind === 'dmg') return r.label + ': ' + r.total + (r.type ? ' ' + r.type : '') + (r.crit ? ' (crit)' : '') + ' — ' + r.detail;
  return r.label + ': ' + r.total + ' (d20 ' + r.rolls.join(' / ') + (r.mod ? ' ' + csSigned(r.mod) : '') + (r.bardic ? ' + Bardic ' + r.bardic : '') + (r.mode !== 'normal' ? ', ' + (r.mode === 'adv' ? 'advantage' : 'disadvantage') : '') + ')'
    + (r.crit ? ' — natural 20' : r.fumble ? ' — natural 1' : '') + (r.why ? ' [' + r.why + ']' : '');
}
function csRollCard(r){
  const cls = r.crit ? ' crit' : r.fumble || r.autoFail ? ' fumble' : '';
  const die = typeof sktDieHtml === 'function' ? (r.kind === 'dmg' ? sktDieHtml(sktDieSides(r), 'd' + sktDieSides(r)) : sktDieHtml(20, r.natural != null ? r.natural : (r.rolls || [])[0], cls.trim())) : '';
  // A heal (Hand of Healing, Healing Light) is no damage: "Damage 5 hit
  // points", in red, said otherwise; a plain roll (Portent) is a roll.
  if (r.kind === 'dmg') return '<div class="pa-roll-in' + cls + '">' + die + '<span class="pa-roll-l">' + csE(r.label) + '</span><span class="pa-roll-dmg' + (typeof sktDmgKind === 'function' ? sktDmgKind(r) : '') + '">' + r.total
    + '<i> ' + csE(r.type || '') + '</i></span><span class="pa-roll-d">' + csE(r.detail || '') + '</span>'
    + (r.why ? '<span class="pa-roll-why">' + csE(r.why) + '</span>' : '') + '</div>';
  return '<div class="pa-roll-in' + cls + '">' + die + '<span class="pa-roll-l">' + csE(r.label) + '</span><span class="pa-roll-hit">' + (r.autoFail ? 'Fails' : r.total) + '</span>'
    + '<span class="pa-roll-d">d20 ' + csE((r.rolls || []).join(' / ')) + (r.mod ? ' ' + csSigned(r.mod) : '') + (r.bardic ? ' + Bardic ' + r.bardic : '') + (r.mode && r.mode !== 'normal' ? ' (' + (r.mode === 'adv' ? 'advantage' : 'disadvantage') + ')' : '') + '</span>'
    + (r.crit ? '<span class="pa-roll-tag">nat 20</span>' : r.fumble ? '<span class="pa-roll-tag">nat 1</span>' : '')
    + (r.why ? '<span class="pa-roll-why">' + csE(r.why) + '</span>' : '') + '</div>';
}
function csRollText(r){
  return '<b class="cs-last-n' + (r.crit ? ' crit' : r.fumble ? ' fumble' : '') + '">' + r.total + '</b> ' + csE(csRollPlain(r).replace(/^[^:]*: \d+ ?/, r.label + ' '));
}

// An attack's name as shown. A D&D Beyond import lists the Soulknife's two
// Psychic Blades under one name, so the 1d4 bonus-action blade read as a
// duplicate row. The builder already names its own "(bonus action)".
function sktAtkLabel(a){
  const n = String((a && a.name) || '');
  return n === 'Psychic Blades' && /^\s*1d4\b/i.test(String(a.damage || '')) ? n + ' (bonus action)' : n;
}

// An attack row's notes: its mastery (tap for what it does), range, ammunition.
function csAtkNotes(pc, a){
  const ms = typeof sktMasteryOf === 'function' ? sktMasteryOf(pc, a) : a.mastery;
  const rest = [a.range ? a.range + ' ft' : '', (a.props || []).includes('A') ? csAmmoLeft(pc, a) : ''].filter(Boolean).join(' · ');
  return (ms ? '<button class="cs-mastery" data-cs-mastery="' + csE(ms) + '" data-cs-mastery-t="' + csE(sktMasteryText(pc, a, ms)) + '" title="' + csE(sktMasteryText(pc, a, ms)) + '">Mastery: <b>' + csE(ms) + '</b></button>' + (rest ? ' · ' : '') : '') + csE(rest);
}

// ── The tabs ─────────────────────────────────────────────────────────────────
const CS_TAB_RENDER = {};

// The hands, at the top of Act (and React, for an opportunity attack): the
// weapon in the main hand, picked once and kept on the character, and what
// the off hand does with the Bonus Action — the second light weapon (the
// rules' "(off-hand)" row, there only when the character carries two),
// Psychic Blades' second blade, a monk's Martial Arts strike. One tap to hit,
// one for damage, through the same rows the Actions tab rolls.
function csHandRows(pc){
  const l = ((pc.sheet || {}).attacks || []).map((a, i) => Object.assign({}, a, { i }));
  return l.filter(a => a && a.name && !a.spell && !a.offhand && !/\(bonus action\)$/.test(a.name) && /^[+-]?\d+$/.test(String(a.atkBonus || '').trim()));
}
function csMainHand(pc){
  const l = csHandRows(pc); if (!l.length) return null;
  return l.find(a => a.name === pc.mainHand) || l.find(a => !/^Unarmed Strike/.test(a.name)) || l[0];
}
function csOffHand(pc, main){
  const atks = ((pc.sheet || {}).attacks || []).map((a, i) => Object.assign({}, a, { i }));
  const light = main && (main.props || []).includes('L');
  const off = light && atks.find(a => a.offhand);
  if (off) return { a: off, why: 'Bonus action' };
  const blade = main && main.name === 'Psychic Blades' && atks.find(a => a.name === 'Psychic Blades (bonus action)');
  if (blade) return { a: blade, why: 'Bonus action' };
  const monk = ((pc.sheet || {}).featureList || []).some(f => f && f.name === 'Martial Arts' && !f.info) && atks.find(a => /^Unarmed Strike/.test(a.name));
  if (monk) return { a: monk, why: 'Bonus action · Martial Arts' };
  return null;
}
function csHandsHtml(pc, mode){
  const main = csMainHand(pc); if (!main) return '';
  const sh = pc.sheet || {}, ro = CS.readOnly;
  const card = (a, head, sel, econ) => '<div class="cs-hand">'
    + '<div class="cs-hand-h">' + head + '</div>'
    + (sel || '<b class="cs-hand-n">' + csE(sktAtkLabel(a).replace(/ \((off-hand|bonus action)\)$/, '')) + '</b>')
    + '<div class="cs-hand-b"><button class="btn cs-hand-hit" data-cs-atk="' + a.i + '"' + (econ ? ' data-cs-econ="' + econ + '"' : '') + '>' + csE(csSigned(parseInt(a.atkBonus, 10) || 0)) + ' <span>to hit</span></button>'
    + (a.damage ? '<button class="btn cs-hand-dmg" data-cs-dmg="' + a.i + '">' + (csCleaveArmed(a) ? csDmgHtml(csCleaveDmg(pc, a, csAtkDmg(pc, a, a.damage))) + ' <span>Cleave</span>' : csDmgHtml(csAtkDmg(pc, a, a.damage))) + '</button>' : '')
    + (a.versatile ? '<button class="btn cs-hand-dmg" data-cs-dmg2="' + a.i + '" title="Two-handed">' + csDmgHtml(csAtkDmg(pc, a, a.versatile)) + ' <span>two hands</span></button>' : '') + '</div>'
    + (csAtkNotes(pc, a) || csCleaveBtn(pc, a, a.i) || csGrazeBtn(pc, a, a.i) ? '<div class="cs-hand-x cb-dim">' + csCleaveBtn(pc, a, a.i) + csGrazeBtn(pc, a, a.i) + csAtkNotes(pc, a) + '</div>' : '') + '</div>';
  const list = csHandRows(pc);
  const sel = list.length > 1 && !ro ? '<select class="cb-sel cs-hand-n" data-cs-hand aria-label="Main hand">' + list.map(a => '<option value="' + csE(a.name) + '"' + (a.i === main.i ? ' selected' : '') + '>' + csE(a.name) + '</option>').join('') + '</select>' : '';
  const per = sh.attacksPerAction > 1 && mode === 'act' ? ' <span>' + sh.attacksPerAction + ' attacks</span>' : '';
  const off = mode === 'act' ? csOffHand(pc, main) : null;
  return '<div class="cs-hands' + (off ? ' two' : '') + '">' + card(main, 'Main hand' + (mode === 'react' ? ' <span>opportunity attack</span>' : per), sel)
    + (off ? card(off.a, 'Off hand <span>' + off.why + '</span>', '', 'bonus') : '') + '</div>';
}

// Wild Shape on Act and React: the beast's attacks from its stat block, each
// a card like a hand's (the to-hit, the damage), and the way back. A druid in
// the form attacks as the beast and casts no spells until Beast Spells (18th).
function csWildForm(pc){ return pc && pc.wildshape && pc.wildshape.name ? pc.wildshape : null; }
function csBeastSpells(pc){ return !(pc.wildshape && pc.wildshape.poly) && ((pc.sheet || {}).featureList || []).some(f => /^Beast Spells$/i.test(f.name)); }
function csWildHtml(pc, ws, mode){
  const list = csCreatureAttacks(ws), ro = CS.readOnly;
  const head = '<div class="cs-hand-h">' + csE(ws.name) + ' <span>' + sktFormWord(ws) + (mode === 'react' ? ' · opportunity attack' : '') + '</span></div>';
  const cards = list.map((a, k) => '<div class="cs-hand"><b class="cs-hand-n">' + csE(a.name) + '</b><div class="cs-hand-b">'
    + (a.toHit && a.toHit !== 'auto' ? '<button class="btn cs-hand-hit" data-cs-cratk="ws:' + k + '" data-cs-econ="' + (mode === 'react' ? 'reaction' : 'action') + '">' + csE(csAtkText(a.toHit)) + ' <span>to hit</span></button>' : '')
    + (a.save ? '<span class="cs-save">DC ' + csE(a.save.dc) + ' ' + csE(a.save.ability) + '</span>' : '')
    + ((a.parts || []).length ? '<button class="btn cs-hand-dmg" data-cs-crdmg="ws:' + k + '">' + csDmgHtml(a.parts.map(p => p.dice + (p.type ? ' ' + p.type : '')).join(' + ')) + '</button>' : '')
    + '</div></div>').join('');
  return '<div class="cs-wild">' + head + (cards ? '<div class="cs-hands' + (list.length > 1 ? ' two' : '') + '">' + cards + '</div>' : '<div class="cb-dim">No attacks in its stat block.</div>')
    + (mode === 'act' && !ro && !ws.poly ? '<button class="btn small cs-wild-end" data-cs="endwild">Return to your form</button>' : '') + '</div>';
}

// Act and React, a player's phone in a fight (player-app.js paPlayMode): the
// Actions tab's own rows, those for the moment — on your turn the attacks,
// actions, bonus actions and what's limited, and the spells cast with an
// action or a bonus action; on someone else's, the reactions and the spells
// cast with one, the saving throws you'll be asked for, and the attacks (an
// opportunity attack). Table, the bar's third choice, is the whole sheet.
function csPlayHtml(pc, mode){
  const sh = pc.sheet || {}, ab = pc.abilities || {}, pb = sh.profBonus || 2;
  const rows = f => { CS.playF = f; try { return CS_TAB_RENDER.actions(pc); } finally { CS.playF = null; } };
  const spells = csSpellsHtml(pc, { time: mode === 'act' ? ['action', 'bonus'] : ['reaction'] });
  const sp = spells ? '<div class="cs-play-sp"><h4 class="cs-play-h">Spells' + (mode === 'act' ? '' : ' <span class="cb-dim">cast as a reaction</span>') + '</h4>' + spells + '</div>' : '';
  // In Wild Shape the beast's attacks, not the weapons; no spells before Beast Spells.
  const ws = csWildForm(pc), wsp = ws && !csBeastSpells(pc) ? (spells ? '<div class="cs-wild-x cb-dim">No spells in ' + (ws.poly ? 'a beast’s form' : 'Wild Shape') + '.</div>' : '') : sp, wc = ws ? ' wild' : '';
  if (mode === 'act') return '<div class="cs-play act' + wc + '">' + (ws ? csWildHtml(pc, ws, 'act') : csHandsHtml(pc, 'act')) + rows('act') + wsp + '</div>';
  const W = typeof sktWildStats === 'function' ? sktWildStats(pc) : null;
  const saveOf = k => { const v = sh.saves && sh.saves[k] != null ? sh.saves[k] : csMod(ab[k]) + ((sh.saveProf || []).includes(k) ? pb : 0); return W ? W.save(k, v) : v; };
  const saves = '<h4 class="cs-play-h">Saving throws</h4><div class="cs-play-saves">' + Object.keys(CS_AB).map(k => '<button class="cs-box" data-cs-roll="save:' + k + '">'
    + '<span>' + k.toUpperCase() + csAdvMark(pc, 'save:' + k) + '</span><b>' + csSigned(saveOf(k)) + '</b></button>').join('') + '</div>';
  return '<div class="cs-play react' + wc + '">' + rows('reaction') + (ws ? csWildHtml(pc, ws, 'react') : csHandsHtml(pc, 'react')) + wsp + saves + rows('attack') + '</div>';
}

// Actions: attacks, then what each action type can do, then limited uses.
CS_TAB_RENDER.abilities = pc => '<div class="cs-side-tab">' + csSide(pc) + '</div>';
CS_TAB_RENDER.actions = pc => {
  const sh = pc.sheet || {}, ro = CS.readOnly;
  // Two daggers are one row, "Dagger ×2": the sheet lists each weapon carried,
  // and identical rows read like a mistake. The first one's index rolls.
  const atks = [];
  (sh.attacks || []).forEach((a, i) => {
    if (!a || !a.name) return;
    const k = [a.name, a.atkBonus || '', a.damage || '', a.versatile || ''].join('|').toLowerCase();
    const same = atks.find(x => x.k === k);
    if (same) same.n++; else atks.push(Object.assign({}, a, { k, i, n: 1 }));
  });
  // In a beast's form, its attacks; your own weapons folded away under them.
  const wf = CS.playF ? null : csWildForm(pc);
  let h = (wf ? '<div class="cs-asec" data-k="attack">' + csWildHtml(pc, wf, 'act') + '</div>' : '') + '<div class="cs-asec" data-k="attack">' + (wf ? '<details class="cs-own-atk"><summary>Your own attacks, out of this form</summary>' : '') + '<h4>Attacks' + (sh.attacksPerAction > 1 ? ' <span class="cb-dim">' + sh.attacksPerAction + ' per Attack action</span>' : '') + '</h4>';
  h += atks.length ? '<div class="cs-atks"><div class="cs-atk cs-atk-h"><span>Name</span><span>Hit / DC</span><span>Damage</span><span>Notes</span></div>'
    + atks.map(a => { const i = a.i; return '<div class="cs-atk"><b>' + csE(sktAtkLabel(a)) + (a.n > 1 ? ' <span class="cs-atk-x">×' + a.n + '</span>' : '') + '</b>'
      + (/^[+-]?\d+$/.test(String(a.atkBonus || '').trim()) ? '<button class="btn small" data-cs-atk="' + i + '">' + csE(a.atkBonus) + '</button>' : '<span>' + csE(a.atkBonus || '') + '</span>')
      + (a.damage ? '<span class="cs-dmgs"><button class="btn small" data-cs-dmg="' + i + '">' + (csCleaveArmed(a) ? csDmgHtml(csCleaveDmg(pc, a, csAtkDmg(pc, a, a.damage))) + ' Cleave' : csDmgHtml(csAtkDmg(pc, a, a.damage))) + '</button>'
        + (a.versatile ? '<button class="btn small" data-cs-dmg2="' + i + '" title="Two-handed">' + csDmgHtml(csAtkDmg(pc, a, a.versatile)) + ' <span class="cs-dmg2-w">two hands</span></button>' : '') + (a.spell ? csTypeUi(csSpell(a.name)) : '') + '</span>' : '<span></span>')
      + '<span class="cb-dim">' + csCleaveBtn(pc, a, i) + csGrazeBtn(pc, a, i) + csAtkNotes(pc, a) + '</span></div>'; }).join('') + '</div>'
    : '<div class="cb-dim">No attacks recorded.</div>';
  // Levelled spells that attack or call for a save, as D&D Beyond lists them.
  const spl = [...new Set(sh.spells || [])].map(n => csSpell(n)).filter(s => s && s.level > 0 && ((s.spellAttack || []).length || (s.savingThrow || []).length) && csSpellDamage(s, s.level));
  if (spl.length) h += '<h4>Spells</h4><div class="cs-atks">' + spl.map(s => '<div class="cs-atk"><b>' + csE(s.name) + ' <span class="cb-dim">' + CS_ORD[s.level] + '</span></b>'
    + ((s.spellAttack || []).length ? '<button class="btn small" data-cs-spatk="1" data-cs-spatkn="' + csE(s.name) + '">' + csE(csAtkText(sh.spellAtkBonus)) + '</button>' : '<span>DC ' + (sh.spellSaveDc || '?') + ' ' + csE(String(s.savingThrow[0]).slice(0, 3).toUpperCase()) + '</span>')
    + '<span class="cs-dmgs"><button class="btn small" data-cs-spdmg="' + csE(s.name) + '">' + csDmgHtml(csSpellDamageTyped(s, s.level)) + '</button>' + csTypeUi(s) + '</span><span class="cb-dim">' + csE(csSpellMeta(s)) + '</span></div>').join('') + '</div>';
  h += csExtraDamageHtml(pc) + (wf ? '</details>' : '') + '</div>';
  const acts = typeof sktShownActivations === 'function' ? sktShownActivations(sh.activations) : (sh.activations || []);
  // A 2024 Magic action is an action.
  const kind = a => a.action === 'Magic' ? 'Action' : (a.action || 'Action');
  const groups = [['Action', 'Actions', 'action'], ['Bonus Action', 'Bonus actions', 'bonus'], ['Reaction', 'Reactions', 'reaction']];
  groups.forEach(([k, l, tag]) => {
    const list = acts.filter(a => kind(a) === k);
    if (list.length) h += '<div class="cs-asec" data-k="' + tag + '"><h4>' + l + '</h4>' + list.map(a => csActHtml(pc, a)).join('') + '</div>';
  });
  const other = acts.filter(a => !groups.some(([k]) => k === kind(a)));
  if (other.length) h += '<div class="cs-asec" data-k="other"><h4>Other</h4>' + other.map(a => csActHtml(pc, a)).join('') + '</div>';
  if (csItems(pc).some(csMaybeMagic)) csEnsureMagic();
  const itemsH = csItemActionsHtml(pc);
  h += csPotionsHtml(pc) + csGearHtml(pc) + itemsH;
  const res = pc.resources || [];
  if (res.length){
    h += '<div class="cs-asec" data-k="limited"><h4>Limited use</h4>' + res.map((r, i) => '<div class="cs-res"><b>' + csE(sktResLabel(pc, r.name)) + '</b>'
      + (csPoolHtml(pc, r, i, ro) || '<span class="cs-pips">' + Array.from({ length: Math.min(r.max || 0, 20) }, (_, n) => '<button class="cs-pip' + (n < (r.current || 0) ? ' on' : '') + '" data-cs-res="' + i + ':' + n + '"' + (ro ? ' disabled' : ' title="' + (n < (r.current || 0) ? 'Used one? Tap' : 'Got one back? Tap') + '"') + ' aria-label="' + csE(r.name) + ' ' + (n + 1) + '"></button>').join('') + '</span>')
      + csDawnHtml(pc, r) + '<span class="cb-dim">' + csPoolCount(r) + (r.recharge ? ' · ' + (r.recharge === 'short-one' ? 'one back on a short rest' : r.recharge === 'turn' ? 'once a turn' : /short/.test(r.recharge) ? 'short rest' : r.recharge === 'dawn' ? (r.note || 'at dawn') : r.recharge === 'never' ? 'doesn’t come back' : 'long rest') : '') + (CS_RES_HINT[r.name] ? ' · ' + CS_RES_HINT[r.name] : '') + '</span></div>').join('') + '</div>';
  }
  if (!ro && pc.build){
    h += '<details class="cs-addcustom"><summary>+ Add a tracker, an action or a spell</summary>'
      + '<div class="cs-add"><input data-cs-trk placeholder="Tracker — e.g. Wand charges" maxlength="40"><input type="number" min="1" max="99" data-cs-trkmax placeholder="Uses" aria-label="Uses">'
      + '<select class="cb-sel" data-cs-trkrec aria-label="Recharge"><option value="long">Long rest</option><option value="short">Short rest</option><option value="dawn">Dawn</option></select><button class="btn" data-cs="addtrk">Add tracker</button></div>'
      + '<div class="cs-add"><input data-cs-act placeholder="Action — e.g. Breath of the Wyrm" maxlength="40"><select class="cb-sel" data-cs-acttype aria-label="Kind"><option>Action</option><option>Bonus Action</option><option>Reaction</option><option>Free</option></select>'
      + '<input data-cs-actdesc placeholder="What it does" maxlength="200"><button class="btn" data-cs="addact">Add action</button></div>'
      // A spell cast without a slot, so many times (a Deck of Many Things' wish).
      + '<div class="cs-add"><input data-cs-gsp list="cs-gsp-list" placeholder="Spell without a slot — e.g. Wish" maxlength="60"><datalist id="cs-gsp-list">' + (((CS.R || {}).spells) || []).map(s => '<option value="' + csE(s.name) + '">').join('') + '</datalist>'
      + '<input type="number" min="1" max="9" data-cs-gspn placeholder="Times" aria-label="Times">'
      + '<select class="cb-sel" data-cs-gspper aria-label="Comes back"><option value="never">Never comes back</option><option value="long">Long rest</option></select><button class="btn" data-cs="addgsp">Add spell</button></div>'
      + ((pc.build.customResources || []).length || (pc.build.customActions || []).length || (pc.build.grantedSpells || []).length ? '<div class="cb-dim">Yours: '
        + (pc.build.customResources || []).map((r, i) => csE(r.name) + ' <button class="cs-linkbtn" data-cs-deltrk="' + i + '">remove</button>').concat(
          (pc.build.customActions || []).map((a, i) => csE(a.name) + ' <button class="cs-linkbtn" data-cs-delact="' + i + '">remove</button>'),
          (pc.build.grantedSpells || []).map((g, i) => csE(g.name) + ' (no slot) <button class="cs-linkbtn" data-cs-delgsp="' + i + '">remove</button>')).join(' · ') + '</div>' : '')
      + '</details>';
  }
  h += '<details class="cs-std"><summary>Standard actions</summary><div class="cb-dim">'
    + ((pc.rules || (pc.build && pc.build.edition)) === '2014'
      ? 'Attack · Cast a Spell · Dash · Disengage · Dodge · Help · Hide · Ready · Search · Use an Object · Grapple · Shove'
      : 'Attack · Dash · Disengage · Dodge · Help · Hide · Influence · Magic · Ready · Search · Study · Utilize') + '</div></details>';
  if (CS.playF) return '<div class="cs-actions" data-f="' + CS.playF + '">' + h + '</div>';
  const f = CS.actF || 'all';
  const pills = [['all', 'All'], ['attack', 'Attack'], ['action', 'Action'], ['bonus', 'Bonus action'], ['reaction', 'Reaction'], ['other', 'Other'], ['limited', 'Limited use']].concat(itemsH ? [['items', 'Magic items']] : []);
  return '<div class="cs-spfilter"><span class="cb-seg">' + pills.map(([k, l]) => '<button class="' + (f === k ? 'on' : '') + '" data-cs-actf="' + k + '">' + l + '</button>').join('') + '</span></div>'
    + '<div class="cs-actions" data-f="' + f + '">' + h + '</div>';
};
// A 2024 rogue's Cunning Strike effects (level 5; Devious Strikes adds three
// at 14): the Sneak Attack dice each costs, and what it does.
function csCunningStrikes(pc){
  const has = n => ((pc.sheet || {}).featureList || []).some(f => f.name === n && !f.info);
  if (!has('Cunning Strike')) return [];
  const dc = csCunningDc(pc);
  const out = [
    { name: 'Poison', cost: 1, text: 'DC ' + dc + ' Constitution save or Poisoned for 1 minute (it repeats the save at the end of each of its turns). Needs a Poisoner’s Kit.' },
    { name: 'Trip', cost: 1, text: 'a Large or smaller target: DC ' + dc + ' Dexterity save or knocked Prone.' },
    { name: 'Withdraw', cost: 1, text: 'right after the attack, move up to half your Speed without provoking Opportunity Attacks.' },
  ];
  if (has('Envenom Weapons')) out[0].text += ' On a failed save it also takes 2d6 poison damage, ignoring resistance.';
  if (has('Strike Fear')) out.push({ name: 'Terrify', cost: 1, text: 'DC ' + dc + ' Wisdom save or Frightened for 1 minute.' });
  if (has('Supreme Sneak')) out.push({ name: 'Stealth Attack', cost: 1, text: 'if you’re invisible from Hide, this attack doesn’t end it, as long as you end the turn behind three-quarters or total cover.' });
  if (has('Devious Strikes')) out.push(
    { name: 'Daze', cost: 2, text: 'DC ' + dc + ' Constitution save or on its next turn it can do only one of: move, take an action, or take a Bonus Action.' },
    { name: 'Knock Out', cost: 6, text: 'DC ' + dc + ' Constitution save or Unconscious for 1 minute or until it takes damage (it repeats the save at the end of each of its turns).' },
    { name: 'Obscure', cost: 3, text: 'DC ' + dc + ' Dexterity save or Blinded until the end of its next turn.' });
  return out;
}
function csCunningDc(pc){
  const dex = Math.floor((((pc.abilities || {}).dex) || 10) / 2) - 5;
  return 8 + dex + (+((pc.sheet || {}).profBonus) || 2);
}
// Damage a hit can add: a rogue's Sneak Attack, a paladin's smite (paid
// with a slot), Hex and Hunter's Mark — rolled on their own, like D&D
// Beyond's damage buttons.
// The tracked uses an extra-damage row spends, by its name.
// A feature's extra damage whose type is the player's to choose (Primal
// Strike: cold, fire, lightning or thunder), for the same picker as a spell's.
function csXdmgAs(x){ return x && x.types ? { name: x.label, xtypes: x.types } : null; }
// …and its dice as rolled: the type chosen; one that takes the weapon's type
// (Frenzy, Brutal Strike), that of the attack last rolled.
function csXdmgDice(pc, x){
  if (x.types){ const v = csSpellTypePick(csXdmgAs(x), pc); return x.dice + (v ? ' ' + v : ''); }
  if (!x.weapon || !CS.lastAtkCrit) return x.dice;
  const a = ((pc.sheet || {}).attacks || [])[CS.lastAtkCrit.i], m = a && !a.spell && new RegExp('\\b(' + SKT_DMG_TYPE_RE.source + ')\\b', 'i').exec(String(csAtkDmg(pc, a, a.damage)));
  return x.dice + (m ? ' ' + m[1].toLowerCase() : '');
}
function csXdmgRes(pc, label){ const r = (pc.resources || []).find(y => y.name === label); return r && +r.max > 0 ? r : null; }
function csExtraDamageHtml(pc){
  const sh = pc.sheet || {}, ro = CS.readOnly;
  const rows = [];
  const sa = (pc.resources || []).find(r => r.name === 'Sneak Attack' && r.die);
  const cun = sa ? csCunningStrikes(pc) : [];
  const saN = sa ? parseInt(sa.die, 10) || 0 : 0;
  const two = cun.length && ((sh.featureList || []).some(f => f.name === 'Improved Cunning Strike' && !f.info));
  const cunSel = (attr, none) => '<select class="cb-sel" ' + attr + ' aria-label="Cunning Strike"><option value="">' + none + '</option>'
      + cun.filter(c => c.cost <= saN).map(c => '<option value="' + csE(c.name) + '" title="' + csE(c.text) + '">' + csE(c.name) + ' (−' + c.cost + 'd6)</option>').join('') + '</select>';
  if (sa) rows.push('<div class="cs-act"><div class="cs-act-h"><b>Sneak Attack</b><span class="cb-dim">once a turn, with advantage or an ally beside the target</span>'
    + (cun.length ? cunSel('data-cs-cunning', 'No effect') + (two ? cunSel('data-cs-cunning2', 'No second effect') : '') : '')
    + '<button class="btn small" data-cs-sneak="' + csE(sa.die) + '">' + csE(sa.die) + '</button></div>'
    + (cun.length ? '<div class="cs-act-d">Cunning Strike: give up Sneak Attack dice for an effect' + (two ? ', up to two on one hit' : '') + '; save DC ' + csCunningDc(pc) + '.</div>'
      + '<ul class="cs-cun-list">' + cun.map(c => '<li class="' + (c.cost > saN ? 'off' : '') + '"><b>' + csE(c.name) + '</b> <span class="cb-dim">(−' + c.cost + 'd6)</span> — ' + csE(c.text) + '</li>').join('') + '</ul>' : '') + '</div>');
  const smite = (sh.activations || []).some(a => /Divine Smite|Paladin.s Smite/.test(a.name)) || (sh.spells || []).includes('Divine Smite');
  if (smite){
    const slots = sh.spellSlots || {};
    const avail = Object.keys(slots).map(Number).filter(l => (slots[l].total - (slots[l].expended || 0)) > 0).sort((a, b) => a - b);
    rows.push('<div class="cs-act"><div class="cs-act-h"><b>Divine Smite</b><span class="cb-dim">on a melee hit: 2d8 radiant, +1d8 a slot level above 1st (+1d8 against fiends and undead)</span>'
      + (ro ? '' : avail.length ? '<select class="cb-sel" data-cs-smitelvl>' + avail.map(l => '<option value="' + l + '">' + CS_ORD[l] + ' slot</option>').join('') + '</select>'
        + '<label class="cb-inline"><input type="checkbox" data-cs-smiteundead> fiend/undead</label><button class="btn small" data-cs="smite">Smite</button>' : '<span class="cb-dim">no slots</span>') + '</div></div>');
  }
  if ((sh.spells || []).includes('Hex')) rows.push('<div class="cs-act"><div class="cs-act-h"><b>Hex</b><span class="cb-dim">each hit on the cursed target</span><button class="btn small" data-cs-xdmg="Hex|1d6 necrotic">1d6 necrotic</button></div></div>');
  if ((sh.spells || []).some(n => /Hunter.s Mark/.test(n))) rows.push('<div class="cs-act"><div class="cs-act-h"><b>Hunter’s Mark</b><span class="cb-dim">each weapon hit on the marked target</span><button class="btn small" data-cs-xdmg="Hunter’s Mark|1d6 force">1d6</button></div></div>');
  // (Elemental Cleaver's 1d6 is in the infused weapon's damage, in its type:
  // a button of its own rolled it untyped, raging or not)
  // (one with uses of its own, Dread Ambusher's Dreadful Strike, says how
  // many are left and spends one when rolled: Kael's roll left his 1/1)
  sktExtraDmg(pc).filter(x => x.label !== 'Elemental Cleaver').forEach(x => { const r = csXdmgRes(pc, x.label), out = r && !(+r.current > 0);
    rows.push('<div class="cs-act"><div class="cs-act-h"><b>' + csE(x.label) + '</b><span class="cb-dim">' + csE(x.note || '') + '</span>'
    + (r ? '<span class="cs-xdmg-left' + (out ? ' out' : '') + '">' + (out ? 'no uses left' : (+r.current) + '/' + (+r.max) + ' left') + '</span>' : '')
    + '<button class="btn small" data-cs-xdmg="' + csE(x.label + '|' + csXdmgDice(pc, x)) + '"' + (out ? ' disabled title="No uses left: back on a ' + (r.recharge === 'short' ? 'short or long' : 'long') + ' rest"' : '') + '>' + csDmgHtml(csXdmgDice(pc, x)) + '</button>' + (x.types && !out ? csTypeUi(csXdmgAs(x)) : '') + '</div></div>'); });
  return rows.length ? '<h4>Extra damage</h4>' + rows.join('') : '';
}
function csActHtml(pc, a){
  // A spell slot for a use back (Regain Wild Shape, Regain Bardic
  // Inspiration): a Use button, where there was only the text.
  if (typeof SKT_SLOT_REGAIN !== 'undefined' && SKT_SLOT_REGAIN[a.name]){
    const pool = (pc.resources || []).find(x => x.name === SKT_SLOT_REGAIN[a.name]) || {};
    const slotLeft = Object.keys((pc.sheet || {}).spellSlots || {}).some(l => +l >= 1 && (+pc.sheet.spellSlots[l].total || 0) - (+pc.sheet.spellSlots[l].expended || 0) > 0);
    const can = !CS.readOnly && slotLeft && (+pool.current || 0) < (+pool.max || 0) && !(SKT_SLOT_REGAIN[a.name] === 'Wild Shape' && (+pool.current || 0) > 0);
    return '<div class="cs-act"><div class="cs-act-h"><b>' + csE(a.name) + '</b><span class="cb-dim">a spell slot · ' + (+pool.current || 0) + '/' + (+pool.max || 0) + ' ' + csE(SKT_SLOT_REGAIN[a.name]) + '</span>'
      + '<button class="btn small" data-cs-regain="' + csE(a.name) + '"' + (can ? '' : ' disabled') + '>Use</button></div>' + (a.desc ? '<div class="cs-act-d">' + csE(a.desc) + '</div>' : '') + '</div>';
  }
  // Speedy Recovery: a Hit Point Die spent and its roll healed (no resource
  // of its own, so it had no Use button — only its text).
  if (/^Speedy Recovery$/i.test(a.name)){
    const hd = pc.hitDice || {}, can = !CS.readOnly && (+hd.current || 0) > 0 && (pc.hp || 0) < (pc.hpMax || 0);
    return '<div class="cs-act"><div class="cs-act-h"><b>' + csE(a.name) + '</b><span class="cb-dim">1 Hit Point Die · ' + (+hd.current || 0) + ' left</span>'
      + '<button class="btn small" data-cs-speedy="1"' + (can ? '' : ' disabled') + '>Use</button></div>' + (a.desc ? '<div class="cs-act-d">' + csE(a.desc) + '</div>' : '') + '</div>';
  }
  // Elemental Cleaver's Bonus Action changes the infused weapon's type: the
  // type's picker while raging, not a 1d6 to roll on its own.
  if (/^Elemental Cleaver$/i.test(a.name)) return '<div class="cs-act"><div class="cs-act-h"><b>' + csE(a.name) + '</b>'
    + (pc.rage && !(pc.wildshape && pc.wildshape.name) ? csCleaverSel(pc) : '<span class="cb-dim">while raging</span>') + '</div>' + (a.desc ? '<div class="cs-act-d">' + csE(a.desc) + '</div>' : '') + '</div>';
  // Its own use spent and a die or points to restore it: those, on the button.
  if (typeof sktActCost === 'function') a = sktActCost(pc.resources, a);
  // Aberrant Surge: a Hit Point Die rolled when the feat's spell is cast.
  if (/^Aberrant Surge$/i.test(a.name)){
    const hd = pc.hitDice || {}, can = !CS.readOnly && (+hd.current || 0) > 0;
    return '<div class="cs-act"><div class="cs-act-h"><b>' + csE(a.name) + '</b><span class="cb-dim">1 Hit Point Die · ' + (+hd.current || 0) + ' left</span>'
      + '<button class="btn small" data-cs-surge="1"' + (can ? '' : ' disabled') + '>Use</button></div>' + (a.desc ? '<div class="cs-act-d">' + csE(a.desc) + '</div>' : '') + '</div>';
  }
  const r = a.resource ? (pc.resources || []).find(x => x.name === a.resource) : null;
  const can = !CS.readOnly && r && (r.current || 0) >= (a.amount || 1);
  return '<div class="cs-act"><div class="cs-act-h"><b>' + csE(a.name) + '</b>'
    + (a.dice ? '<button class="btn small" data-cs-actroll="' + csE(a.name) + '" title="Roll ' + csE(a.dice) + '">' + ICO('i-dice') + ' ' + csE(a.dice) + '</button>' : '')
    + (r ? '<span class="cb-dim">' + (a.amount || 1) + ' ' + csE(csResUnit(pc, r.name, a.amount || 1)) + ' · ' + (r.current || 0) + ' left' + (a.restored ? ' (its own use is spent)' : '') + '</span>'
         + '<button class="btn small" data-cs-use="' + csE(a.name) + '"' + (can ? '' : ' disabled') + (csSelfHeal(a) ? ' title="Roll ' + csE(csSelfHeal(a).dice) + ' and regain that many hit points' + (csSelfHeal(a).refill ? '; all ' + csE(csSelfHeal(a).refill) + ' back' : '') + '"' : '') + '>Use</button>' : '')
    + '</div>' + (a.desc ? '<div class="cs-act-d">' + csE(a.desc) + '</div>' : '')
    // The part that costs nothing (a 2024 monk's Disengage; Dash): its own line and button.
    + (a.free && r ? '<div class="cs-act-free"><span class="cs-act-d">Without a ' + csE(csResUnit(pc, r.name, 1)) + ': ' + csE(a.free) + ' only.</span>'
         + '<button class="btn small ghost" data-cs-freeact="' + csE(a.name) + '"' + (CS.readOnly ? ' disabled' : '') + ' title="' + csE(a.free) + ' as a Bonus Action, without a ' + csE(csResUnit(pc, r.name, 1)) + '">' + csE(a.free) + '</button></div>' : '')
    + '</div>';
}
// A use that heals its user by a roll, read as the DM's Turn View reads it:
// "Regain 1d10 + 6 hit points." (Second Wind); "When you roll initiative,
// regain all Focus Points and 1d8 + 6 hit points." (Uncanny Metabolism).
function csSelfHeal(a){
  const m = /^(?:When you [^,]+, )?regain (?:all ([^,]+?) and )?(\d*d\d+) \+ (\d+) hit points\.?$/i.exec(String((a && a.desc) || ''));
  return m ? { dice: m[2].replace(/^d/, '1d') + '+' + m[3], refill: m[1] ? m[1].trim() : '' } : null;
}
// "1 Focus Point", not "1 Focus Points" (only a pool named "… Points":
// Lay on Hands is no plural).
function csResUnit(pc, name, n){
  const l = sktResLabel(pc, name);
  return n === 1 ? l.replace(/ Points$/, ' Point') : l;
}

// Features & Traits: everything the character has, by where it comes from.
CS_TAB_RENDER.features = pc => {
  const sh = pc.sheet || {};
  const list = (sh.featureList || []).filter(f => !f.info);
  if (!list.length){
    // An imported character: the party card's own feature lookup.
    const P = panelDefs.party;
    return P && P._tabFeatures ? '<div class="cs-legacy">' + P._tabFeatures(pc) + '</div>' : '<div class="cb-dim">No features recorded.</div>';
  }
  const FROM = [['class', 'Class features'], ['subclass', 'Subclass features'], ['species', 'Species traits'], ['background', 'Background'], ['feat', 'Feats'], ['optional', 'Options']];
  let h = (sh.notes || []).length ? '<h4>Always in effect</h4>' + sh.notes.map(n => '<div class="cs-note">' + csE(n) + '</div>').join('') : '';
  FROM.forEach(([k, l]) => {
    const fs = list.filter(f => f.from === k); if (!fs.length) return;
    h += '<h4>' + l + '</h4>' + fs.map(f => '<details class="cs-feat"><summary><b>' + csE(f.name) + '</b>'
      + (f.level ? ' <span class="cb-dim">' + (f.cls ? _csTitle(f.cls) + ' ' : 'level ') + f.level + '</span>' : '')
      + (f.mech ? ' <span class="cb-badge">applied</span>' : '') + csFeatureUses(pc, f.name) + '</summary><div class="cs-feat-t">' + csE(f.text || '').replace(/\n/g, '<br>') + '</div></details>').join('');
  });
  return h;
};

// A pool too big for pips — Lay on Hands' 30 hit points at 6th level, a
// tracker counting the 336 hours of a griffon's training: − N +, and N can be
// typed. Twenty pips stood for thirty (the rest unseen), and healing 10 with
// Lay on Hands was ten taps. The party card steps its big pools the same way.
const CS_POOL_PIPS = 20;
function csPoolHtml(pc, r, ri, ro){
  if (!r || (r.max || 0) <= CS_POOL_PIPS) return '';
  const l = csE(sktResLabel(pc, r.name));
  return '<span class="cs-pool">' + (ro ? '' : '<button class="cs-pool-step" data-cs-pool="' + ri + ':-1" title="Used one" aria-label="' + l + ': one fewer">−</button>')
    + '<input type="number" class="cs-pool-n" data-cs-pooln="' + ri + '" min="0" max="' + r.max + '" step="1" inputmode="numeric" value="' + (r.current || 0) + '"' + (ro ? ' disabled' : ' title="How many left — type it"') + ' aria-label="' + l + ' left">'
    + (ro ? '' : '<button class="cs-pool-step" data-cs-pool="' + ri + ':1" title="Got one back" aria-label="' + l + ': one more">+</button>') + '</span>';
}
// "3/5" beside pips; "of 30" beside a pool's box (its number is in the box).
function csPoolCount(r){ return (r.max || 0) > CS_POOL_PIPS ? 'of ' + r.max : (r.current || 0) + '/' + (r.max || 0); }

// The uses a feature has left, with pips to spend and a Use button for its
// action, when it has a tracker.
function csFeatureUses(pc, name){
  const res = pc.resources || [];
  const ri = res.findIndex(r => r.name === name || (r.feature && r.feature === name));
  const act = ((pc.sheet || {}).activations || []).find(a => a.feature === name || a.name === name);
  if (ri < 0 && !act) return '';
  const r = res[ri], ro = CS.readOnly;
  let h = ' <span class="cs-fuses">';
  if (r && r.type !== 'toggle') h += (csPoolHtml(pc, r, ri, ro) || '<span class="cs-pips">' + Array.from({ length: Math.min(r.max || 0, 20) }, (_, n) => '<button class="cs-pip' + (n < (r.current || 0) ? ' on' : '') + '" data-cs-res="' + ri + ':' + n + '"' + (ro ? ' disabled' : ' title="' + (n < (r.current || 0) ? 'Used one? Tap' : 'Got one back? Tap') + '"') + ' aria-label="' + csE(r.name) + ' ' + (n + 1) + '"></button>').join('') + '</span>')
    + '<span class="cb-dim">' + csPoolCount(r) + '</span>';
  const ac = act && typeof sktActCost === 'function' ? sktActCost(res, act) : act;
  if (act && act.resource && !ro) h += '<button class="btn small" data-cs-use="' + csE(act.name) + '"' + ((res.find(x => x.name === ac.resource) || {}).current >= (ac.amount || 1) ? '' : ' disabled') + '>Use</button>';
  return h + '</span>';
}

// What the background gave, as D&D Beyond lists it first: ability scores,
// feat, skills, tools, languages, equipment. A printed background's own list,
// with the increases this character chose; a custom one from its choices.
// (The tab showed the name alone, and "(Custom)" for a custom background.)
const CS_AB_NAME = { str: 'Strength', dex: 'Dexterity', con: 'Constitution', int: 'Intelligence', wis: 'Wisdom', cha: 'Charisma' };
function csBgSummary(pc){
  const b = pc.build, R = CS.R, out = { name: '', rows: [] };
  if (!b || !R || typeof sktBuildBackground !== 'function') return out;
  let bg = null; try { bg = sktBuildBackground(R, b); } catch(e){ bg = null; }
  if (!bg) return out;
  out.name = bg.name || '';
  const inc = Object.keys(b.bgAsi || {}).filter(k => +b.bgAsi[k]).sort((x, y) => b.bgAsi[y] - b.bgAsi[x]).map(k => (CS_AB_NAME[k] || k) + ' +' + b.bgAsi[k]).join(', ');
  const plain = e => (typeof sktRulesText === 'function' ? sktRulesText([e]) : String(e)).replace(/\s+/g, ' ').trim();
  const list = (bg.entries || []).find(e => e && e.type === 'list' && (e.items || []).some(i => i && i.name));
  // A 2014 background in a 2024 build: the three abilities and origin feat chosen for it.
  if (bg.adapted){
    const a = b.bgAdapt || {};
    if ((a.abilities || []).length) out.rows.push(['Ability Scores', a.abilities.map(k => CS_AB_NAME[k] || k).join(', ') + (inc ? ' (' + inc + ')' : '')]);
    if (a.feat) out.rows.push(['Feat', a.feat]);
  }
  if (list){
    list.items.filter(i => i && i.name).forEach(i => {
      const k = String(i.name).replace(/:\s*$/, '');
      let v = plain(i.entry != null ? i.entry : (i.entries || []).join(' '));
      if (/^Ability Scores?$/i.test(k) && inc) v += ' (' + inc + ')';
      // "Choose A or B": the one this character took.
      const ab = /^Equipment$/i.test(k) && /\(A\)\s*(.*?);?\s*or\s*\(B\)\s*(.*)$/i.exec(v), took = ((b.equipment || {}).bg || '').toUpperCase();
      if (ab && (took === 'A' || took === 'B')) v = (took === 'A' ? ab[1] : ab[2]).replace(/[;,]\s*$/, '');
      out.rows.push([k, v]);
    });
  } else if (bg.custom){
    const c = b.customBg || {};
    if ((c.abilities || []).length) out.rows.push(['Ability Scores', c.abilities.map(k => CS_AB_NAME[k] || k).join(', ') + (inc ? ' (' + inc + ')' : '')]);
    if (c.feat) out.rows.push(['Feat', c.feat]);
    if ((c.skills || []).length) out.rows.push(['Skill Proficiencies', c.skills.map(k => (typeof SKT_SKILL_LABEL !== 'undefined' && SKT_SKILL_LABEL[k]) || k).join(', ')]);
    if ((c.tools || []).length) out.rows.push(['Tool Proficiencies', c.tools.join(', ')]);
    if (+c.languages) out.rows.push(['Languages', c.languages + ' of your choice']);
  }
  return out;
}
// Background: who they are. Written into the build too, so the builder shows it.
CS_TAB_RENDER.background = pc => {
  const sh = pc.sheet || {}, d = sh.details || (pc.build && pc.build.details) || {}, ro = CS.readOnly;
  const bgFeat = (sh.featureList || []).filter(f => f.from === 'background');
  const sum = csBgSummary(pc);
  let h = '<h4>' + csE(sum.name || pc.background || (pc.build && pc.build.background) || 'Background') + '</h4>'
    + (sum.rows.length ? '<div class="cs-bgsum">' + sum.rows.map(([k, v]) => '<div class="cs-kv"><span>' + csE(k) + '</span><b>' + csE(v) + '</b></div>').join('') + '</div>' : '')
    + bgFeat.map(f => '<div class="cs-feat-t"><b>' + csE(f.name) + '</b><br>' + csE(f.text || '').replace(/\n/g, '<br>') + '</div>').join('');
  const facts = [['alignment', 'Alignment'], ['gender', 'Gender'], ['faith', 'Faith'], ['lifestyle', 'Lifestyle'], ['age', 'Age'], ['height', 'Height'], ['weight', 'Weight'], ['eyes', 'Eyes'], ['hair', 'Hair'], ['skin', 'Skin']];
  h += '<div class="cs-facts">' + (sh.size ? '<div class="cs-kv"><span>Size</span><b>' + csE(sh.size) + '</b></div>' : '')
    + facts.map(([k, l]) => '<label class="cs-kv"><span>' + l + '</span>' + (ro ? '<b>' + csE(d[k] || '—') + '</b>' : '<input data-cs-detail="' + k + '" value="' + csE(d[k] || '') + '" maxlength="40">') + '</label>').join('') + '</div>';
  [['personality', 'Personality traits'], ['ideals', 'Ideals'], ['bonds', 'Bonds'], ['flaws', 'Flaws'], ['appearance', 'Appearance'],
   ['allies', 'Allies & organizations'], ['enemies', 'Enemies'], ['backstory', 'Backstory']].forEach(([k, l]) => {
    if (ro && !d[k]) return;
    h += '<h5>' + l + '</h5>' + (ro ? '<div class="cs-text">' + csE(d[k]).replace(/\n/g, '<br>') + '</div>'
      : '<textarea data-cs-detail="' + k + '" rows="' + (k === 'backstory' ? 6 : 2) + '" maxlength="4000">' + csE(d[k] || '') + '</textarea>');
  });
  return h;
};

// Notes: the player's own page.
CS_TAB_RENDER.notes = pc => {
  if (CS.readOnly) return pc.playerNotes ? '<div class="cs-text">' + csE(pc.playerNotes).replace(/\n/g, '<br>') + '</div>' : '<div class="cb-dim">No notes.</div>';
  return '<div class="cb-dim">Anything worth remembering: names, debts, the map you were promised. Saved as you type.</div>'
    + '<textarea class="cs-notes" data-cs-notes rows="16" maxlength="20000">' + csE(pc.playerNotes || '') + '</textarea>';
};

// Extras: a familiar, a steed, a beast companion — any creature from the
// bestiary, with its hit points kept here and its stat block a tap away.
function csMonster(name, source){
  if (typeof _5eData === 'undefined' || !Array.isArray(_5eData)) return null;
  const n = String(name || '').toLowerCase(), all = _5eData.filter(d => d.cat === 'monster' && String(d.name).toLowerCase() === n);
  // The one from its book when we know it (a 2014 wolf bites for 2d4 + 2, a 2024 one for 1d6 + 2).
  return (source && all.find(d => String(d._source || '').toLowerCase() === String(source).toLowerCase())) || all[0] || null;
}
// Companions a feature brings, as D&D Beyond adds them to Extras: the
// Battle Smith's Steel Defender, the Drakewarden's drake, the Beast Master's
// primal companion, the Wildfire Spirit, a Homunculus Servant infusion.
const CS_COMPANIONS = [
  { feature: 'Steel Defender', names: ['Steel Defender'] },
  { feature: 'Drake Companion', names: ['Drake Companion'] },
  { feature: 'Primal Companion', names: ['Beast of the Land', 'Beast of the Sea', 'Beast of the Sky'] },
  { feature: 'Summon Wildfire Spirit', names: ['Wildfire Spirit'] },
  { feature: 'Homunculus Servant', names: ['Homunculus Servant'], edition: '2014' },
];
// Creatures a spell or a pact calls, offered as a list: a familiar's forms,
// Pact of the Chain's special ones, a steed.
const CS_SUMMONS = [
  { label: 'Familiar', spell: 'Find Familiar', names: ['Bat', 'Cat', 'Crab', 'Frog', 'Hawk', 'Lizard', 'Octopus', 'Owl', 'Poisonous Snake', 'Venomous Snake', 'Quipper', 'Rat', 'Raven', 'Sea Horse', 'Spider', 'Weasel'] },
  { label: 'Pact familiar', feature: 'Pact of the Chain', names: ['Imp', 'Pseudodragon', 'Quasit', 'Sprite', 'Skeleton', 'Slaad Tadpole', 'Sphinx of Wonder'] },
  { label: 'Steed', spell: 'Find Steed', names: ['Warhorse', 'Pony', 'Camel', 'Elk', 'Mastiff', 'Otherworldly Steed'] },
];
// A stat block's AC or HP written as a formula ("5 + five times your
// Artificer level", "12 + your Intelligence modifier", "14 + PB"), worked
// out for this character. Null when it isn't one.
function csCompanionFormula(pc, text){
  let s = String(text || '').split('(')[0].toLowerCase();
  if (!/your|pb/.test(s)) return null;
  const NUM = { two: 2, three: 3, four: 4, five: 5, six: 6 };
  const lvl = cls => { const p = pc.build && CS.R ? sktClassLevels(pc.build, CS.R).find(x => x.key === cls) : null; return p ? p.level : (pc.level || 1); };
  const mod = ab => Math.floor((((pc.abilities || {})[ab.slice(0, 3)] || 10) - 10) / 2);
  const pb = (pc.sheet && pc.sheet.profBonus) || sktProfBonus(pc.level || 1);
  s = s.replace(/(two|three|four|five|six) times your (\w+) level/g, (_, n, c) => String(NUM[n] * lvl(c)))
       .replace(/your (\w+) level/g, (_, c) => String(lvl(c)))
       .replace(/your (strength|dexterity|constitution|intelligence|wisdom|charisma) modifier/g, (_, a) => String(mod(a)))
       .replace(/\bpb\b|your proficiency bonus/g, String(pb));
  const nums = s.match(/-?\d+/g);
  return nums ? nums.reduce((t, n) => t + +n, 0) : null;
}
// The edition's own printing where both books have the creature (the 2014
// and 2024 Steel Defender differ).
function csCompanionMonster(pc, name){
  if (typeof _5eData === 'undefined' || !Array.isArray(_5eData)) return null;
  const n = String(name).toLowerCase(), new24 = (pc.rules || (pc.build && pc.build.edition)) === '2024';
  const hits = _5eData.filter(d => d.cat === 'monster' && String(d.name).toLowerCase() === n);
  return hits.find(d => (typeof SKT_2024_ERA !== 'undefined' && SKT_2024_ERA.has(d._source || d.source)) === new24) || hits[0] || null;
}
function csCompanionStats(pc, m){
  const raw = (m && m._raw) || {};
  const ac = raw.ac_special ? csCompanionFormula(pc, raw.ac_special) : (((raw.armor_class || [])[0] || {}).value || parseInt(m && m.ac, 10) || null);
  const hp = raw.hp_special ? csCompanionFormula(pc, raw.hp_special) : (raw.hit_points || parseInt(m && m.hp, 10) || 0);
  return { ac, hp: Math.max(1, hp || 1) };
}
// The creatures a character has, where they can't be forgotten: above the
// tabs, each with its hit points; a tap opens Extras.
function csCreaturesStrip(pc){
  const list = pc.extras || []; if (!list.length) return '';
  const fighting = x => (state.combatants || []).some(c => c.extraOf && c.extraOf.pc === pc.id && c.extraOf.name === x.name);
  return '<div class="cs-creatures"><span class="cs-creatures-l">Creatures</span>' + list.map(x => '<button class="cs-creature" data-cs-tab="extras" title="Open Extras"><b>' + csE(x.name) + '</b> '
    + '<span class="cb-dim">' + (x.hp ?? 0) + '/' + (x.hpMax ?? 0) + ' HP' + (fighting(x) ? ' · in the fight' : '') + '</span></button>').join('') + '</div>';
}
// A creature's attacks, from its stat block, to roll from the sheet as D&D
// Beyond's Extras does: the to-hit (the sheet's Advantage/Disadvantage, not
// the character's own Lucky or Bless — those are theirs) and the damage,
// every type, doubled after a critical.
function csCreatureAttacks(x){
  const m = csMonster(x && x.name, x && x.source), raw = m && m._raw;
  if (!raw || typeof panelDefs === 'undefined' || !panelDefs.attacks || typeof panelDefs.attacks._parsed !== 'function') return [];
  try { return (panelDefs.attacks._parsed(raw).attacks || []).filter(a => (a.toHit && a.toHit !== 'auto') || (a.parts || []).length || a.save); } catch(e){ return []; }
}
function csCreatureAttacksHtml(x, i){
  const list = csCreatureAttacks(x); if (!list.length) return '';
  return '<div class="cs-cr-atks">' + list.map((a, k) => '<span class="cs-cr-atk"><b>' + csE(a.name) + '</b>'
    + (a.toHit && a.toHit !== 'auto' ? '<button class="btn small" data-cs-cratk="' + i + ':' + k + '" title="Roll its attack">' + csE(csAtkText(a.toHit)) + '</button>' : '')
    + (a.save ? '<span class="cs-save">DC ' + csE(a.save.dc) + ' ' + csE(a.save.ability) + '</span>' : '')
    + ((a.parts || []).length ? '<button class="btn small" data-cs-crdmg="' + i + ':' + k + '" title="Roll its damage">' + csDmgHtml(a.parts.map(p => p.dice + (p.type ? ' ' + p.type : '')).join(' + ')) + '</button>' : '')
    + '</span>').join('') + '</div>';
}
// A creature's checks and saves, from its stat block: each ability's
// modifier, the saves it's proficient in (otherwise the bare modifier), and
// its skills — so "the griffon makes a Dex save" is one click, not a hunt
// through the stat block and a roll by hand.
const CS_CR_AB = [['str', 'strength', 'STR'], ['dex', 'dexterity', 'DEX'], ['con', 'constitution', 'CON'], ['int', 'intelligence', 'INT'], ['wis', 'wisdom', 'WIS'], ['cha', 'charisma', 'CHA']];
function csCreatureChecks(x){
  const m = csMonster(x && x.name), raw = m && m._raw; if (!raw) return null;
  const profs = raw.proficiencies || [], md = s => Math.floor(((+s || 10) - 10) / 2);
  const ab = CS_CR_AB.map(([k, full, up]) => {
    const p = profs.find(q => q && q.proficiency && q.proficiency.name === 'Saving Throw: ' + up);
    return { k, up, check: md(raw[full]), save: p ? +p.value || 0 : md(raw[full]), prof: !!p };
  });
  const skills = profs.filter(q => q && q.proficiency && /^Skill: /.test(q.proficiency.name)).map(q => ({ name: q.proficiency.name.slice(7), mod: +q.value || 0 }));
  return { ab, skills };
}
function csCreatureChecksHtml(x, i){
  const c = csCreatureChecks(x); if (!c) return '';
  const b = (attr, v, t, cls) => '<button class="btn small' + (cls ? ' ' + cls : '') + '" ' + attr + ' title="' + csE(t) + '">' + csSigned(v) + '</button>';
  return '<div class="cs-cr-checks"><span></span>' + c.ab.map(a => '<span class="cs-cr-abh">' + a.up + '</span>').join('')
    + '<span class="cs-cr-rowl">Check</span>' + c.ab.map(a => b('data-cs-crchk="' + i + ':' + a.k + '"', a.check, 'Roll its ' + a.up + ' check')).join('')
    + '<span class="cs-cr-rowl">Save</span>' + c.ab.map(a => b('data-cs-crsav="' + i + ':' + a.k + '"', a.save, 'Roll its ' + a.up + ' save' + (a.prof ? ' (proficient)' : ''), a.prof ? 'cs-cr-prof' : '')).join('')
    + '</div>'
    + (c.skills.length ? '<div class="cs-cr-skills">' + c.skills.map(s => '<button class="btn small" data-cs-crsk="' + i + ':' + csE(s.name) + '" title="Roll its ' + csE(s.name) + '">' + csE(s.name) + ' ' + csSigned(s.mod) + '</button>').join('') + '</div>' : '');
}
function csCreatureD20(label, mod, ev, after){
  const mode = ev && ev.shiftKey ? 'adv' : ev && ev.altKey ? 'dis' : (CS.mode || 'normal');
  if (csModeOnce(ev)){ const a0 = after; after = x => { csModeSpent(); if (a0) a0(x); }; }
  const a = csD(20), b = mode === 'normal' ? null : csD(20);
  const nat = b == null ? a : mode === 'adv' ? Math.max(a, b) : Math.min(a, b);
  const r = { kind: 'd20', label, mod, rolls: b == null ? [a] : [a, b], natural: nat, total: nat + mod, mode, crit: nat === 20, fumble: nat === 1, why: '', kindTag: null };
  csLog(r, after);
  return r;
}
CS_TAB_RENDER.extras = pc => {
  const ro = CS.readOnly, list = pc.extras || [];
  let h = '<div class="cb-dim">Familiars, mounts, companions and summoned creatures.</div>';
  h += list.length ? list.map((x, i) => {
    const m = csMonster(x.name), open = CS.open['ex:' + i];
    return '<div class="cs-extra"><div class="cs-extra-h"><b>' + csE(x.name) + '</b><span>AC ' + csE(x.ac ?? '—') + '</span>'
      + '<span class="cs-qty">HP ' + (ro ? '' : '<button class="btn small" data-cs-exhp="' + i + ':-1" aria-label="Damage">−</button>') + '<b>' + (x.hp ?? 0) + '</b> / ' + (x.hpMax ?? 0)
      + (ro ? '' : '<button class="btn small" data-cs-exhp="' + i + ':1" aria-label="Heal">+</button>') + '</span>'
      + (m ? '<button class="btn small" data-cs-open="ex:' + i + '">' + (open ? 'Hide' : 'Stat block') + '</button>' : '')
      + (ro ? '' : '<button class="btn small" data-cs-exdel="' + i + '" aria-label="Remove ' + csE(x.name) + '">✕</button>') + '</div>'
      + csCreatureAttacksHtml(x, i) + csCreatureChecksHtml(x, i)
      + (open && m && typeof buildDetailCard === 'function' ? '<div class="cs-extra-card">' + buildDetailCard(m, '-cs-' + i) + '</div>' : '') + '</div>';
  }).join('') : '<div class="cb-dim">None yet.</div>';
  if (!ro){
    const feats = new Set(((pc.sheet || {}).featureList || []).map(f => f.name));
    const ed = pc.rules || (pc.build && pc.build.edition);
    const have = new Set(list.map(x => x.name));
    const offer = [].concat(...CS_COMPANIONS.filter(c => feats.has(c.feature) && (!c.edition || c.edition === ed)).map(c => c.names)).filter(n => !have.has(n) && csCompanionMonster(pc, n));
    if (offer.length) h += '<h5>Your companions</h5><div class="cs-add">' + offer.map(n => '<button class="btn" data-cs-comp="' + csE(n) + '">+ ' + csE(n) + '</button>').join('') + '</div>';
    const known = new Set([].concat((pc.sheet || {}).spells || [], (pc.sheet || {}).spellbook || []));
    const opts = name => (pc.build && pc.build.optional && Object.values(pc.build.optional).some(l => (l || []).includes(name)));
    CS_SUMMONS.filter(c => (c.spell && known.has(c.spell)) || (c.feature && (feats.has(c.feature) || opts(c.feature)))).forEach(c => {
      const forms = c.names.filter(n => csCompanionMonster(pc, n));
      if (forms.length) h += '<h5>' + csE(c.label) + '</h5><div class="cs-add"><select class="cb-sel" data-cs-sumsel="' + csE(c.label) + '">' + forms.map(n => '<option>' + csE(n) + '</option>').join('') + '</select>'
        + '<button class="btn" data-cs="addsummon" data-cs-sumfor="' + csE(c.label) + '">Add</button></div>';
    });
    // Wild Shape: take a form from the sheet (a use spent), as D&D Beyond's druid does.
    if (feats.has('Wild Shape') || /druid/i.test(pc.cls || '')){
      const ws = pc.wildshape && pc.wildshape.name ? pc.wildshape : null, use = (pc.resources || []).find(r => r.name === 'Wild Shape');
      h += '<h5>Wild Shape</h5><div class="cs-add">' + (ws ? '<span>In the form of <b>' + csE(ws.name) + '</b>' + (ws.poly ? ' (Polymorph)' : '') + (ws.tempModel ? '' : ' — ' + (ws.hp ?? 0) + ' / ' + (ws.hpMax ?? 0) + ' HP') + '</span>' + (ws.poly ? '' : '<button class="btn" data-cs="endwild">Return to your form</button>')
        : '<button class="btn" data-cs="wildshape"' + (use && use.current <= 0 ? ' disabled title="No Wild Shape uses left"' : '') + '>🐺 Take a beast form</button>' + (use ? '<span class="cb-dim">' + use.current + ' of ' + use.max + ' uses left</span>' : '')) + '</div>';
    }
    const names = typeof _5eData !== 'undefined' && Array.isArray(_5eData) ? [...new Set(_5eData.filter(d => d.cat === 'monster').map(d => d.name))].sort() : [];
    h += '<h5>Add a creature</h5><div class="cs-add"><input data-cs-exq list="cs-mon-dl" placeholder="Owl, Riding Horse, Wolf…"><button class="btn" data-cs="addextra">Add</button></div>'
      + '<datalist id="cs-mon-dl">' + names.map(n => '<option value="' + csE(n) + '">').join('') + '</datalist>';
  }
  return h;
};

// Spells and Inventory are filled in by their own sections below.
CS_TAB_RENDER.spells = pc => typeof csSpellsHtml === 'function' ? csSpellsHtml(pc) : '';
CS_TAB_RENDER.inventory = pc => typeof csInventoryHtml === 'function' ? csInventoryHtml(pc) : '';

// ── Events ───────────────────────────────────────────────────────────────────
// The same roll pressed twice by accident. Namroc's Wisdom save went to the
// table five times inside a second (2026-12-27); a double tap on Cast spent
// two slots, on a death save made two. The press repeated within half a
// second does nothing, and nor do the ones that keep coming; a roll meant
// again is after a pause. Rolls, casts and uses only: − and + are for tapping.
const CS_TAP_ONCE = ['csRoll', 'csAtk', 'csDmg', 'csDmg2', 'csCratk', 'csCrdmg', 'csCrchk', 'csCrsav', 'csCrsk', 'csSpatk', 'csSpdmg', 'csSpheal', 'csCast', 'csUse', 'csSneak', 'csXdmg', 'csGraze', 'csCleave', 'csGear', 'csRam', 'csBreakfree', 'csPutout'];
const CS_TAP_MS = 500;
let csLastTap = null;   // { k, at }
function csTapAgain(d, now){
  const on = CS_TAP_ONCE.some(k => d[k] != null) || d.cs === 'death' || d.cs === 'smite';
  if (!on){ csLastTap = null; return false; }
  const k = JSON.stringify(Object.assign({}, d)), again = !!csLastTap && csLastTap.k === k && now - csLastTap.at < CS_TAP_MS;
  csLastTap = { k, at: now };
  return again;
}
function csOnClick(e){
  if (!CS) return;
  // The Export menu closes on a click anywhere else.
  if (CS.exportOpen && !e.target.closest('.cs-exwrap')){ CS.exportOpen = false; csRender(); }
  if (e.target.closest('[data-cs="headmenu"]')){ CS.headMenu = !CS.headMenu; return csRender(); }
  if (CS.headMenu){ CS.headMenu = false; csRender(); }
  const t = e.target.closest('button, [data-cs-tab]'); if (!t) return;
  const d = t.dataset, pc = csPc(); if (!pc) return;
  // (a person's presses: the app's own .click(), a type chosen then rolled, isn't one)
  if (e.isTrusted && csTapAgain(d, Date.now())) return;
  if (d.cs === 'close') return csClose();
  if (d.cs === 'print'){ if (CS.exportOpen){ CS.exportOpen = false; csRender(); } return csPrint(pc); }
  if (d.cs === 'cards'){ if (CS.exportOpen || CS.headMenu){ CS.exportOpen = false; CS.headMenu = false; csRender(); } return csCardsPick(pc); }
  if (d.cs === 'portrait' && !CS.readOnly){
    const inp = document.createElement('input'); inp.type = 'file'; inp.accept = 'image/*';
    inp.addEventListener('change', async ev => {
      const f = ev.target.files[0]; if (!f) return;
      try {
        const url = typeof showCropModal === 'function' ? await showCropModal(f, { size: 96, shape: 'circle', title: 'Crop the portrait' }) : await fileToIconDataUrl(f, 96);
        if (url) csEdit('New portrait', p => { p.icon = url; if (p.build) p.build.icon = url; });
      } catch(err){ if (typeof showToast === 'function') showToast('Upload failed: ' + err.message); }
    });
    inp.click(); return;
  }
  if (d.cs === 'exportmenu'){ CS.exportOpen = !CS.exportOpen; return csRender(); }
  if (d.cs === 'export' || d.cs === 'print' || d.cs === 'copytext') CS.exportOpen = false;
  if (d.cs === 'export'){ csRender(); return sktExportCharacter(pc); }
  if (d.cs === 'copytext'){
    const text = csCharacterText(pc);
    CS.textOut = null;
    const shown = () => { CS.textOut = text; csRender(); const ta = document.querySelector('#cs-root [data-cs-textout]'); if (ta){ ta.focus(); ta.select(); } };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(() => { if (typeof showToast === 'function') showToast('Copied ' + pc.name + ' as text'); csRender(); }, shown);
    else shown();
    return;
  }
  if (d.cs === 'closetext'){ CS.textOut = null; return csRender(); }
  if (d.csTab){
    csGoTab(d.csTab);
    return;
  }
  if (d.csMode){ CS.mode = d.csMode === CS.mode ? 'normal' : d.csMode; return csRender(); }
  if (d.cs === 'owndice'){ try { localStorage.setItem(CS_OWN_DICE, csOwnDice() ? '0' : '1'); } catch(err){} if (!csOwnDice() && CS.pending) CS.pending = null; return csRender(); }
  if (d.cs === 'owndie' || d.cs === 'owndieroll' || d.cs === 'owndiex') return csOwnDieAct(d.cs, document.getElementById('cs-root'));
  if (d.cs === 'log'){ CS.showLog = !CS.showLog; return csRender(); }
  if (d.cs === 'bardicadd' && !CS.readOnly){ csBardicAdd(pc); return csRender(); }
  if (d.csCheckadd && !CS.readOnly){
    const last = CS.log[0], x = csCheckAdds(pc, last).find(y => y.a.name === d.csCheckadd); if (!x) return;
    const r = csCheckAddRoll(last, x, x.dice ? sktRollDice(x.dice).total : x.flat);
    // (a number, no die — Survivor's proficiency bonus: nothing to ask with My dice)
    if (x.dice){ r.redo = v => csCheckAddRoll(last, x, v); r.askWhat = 'the ' + x.dice.replace(/^1d/, 'd') + ' for ' + x.a.name + ' (added to the ' + last.total + ')'; r.askMax = x.top; }
    else r.noAsk = true;
    // (spent once the roll is in; Tactical Mind's given back if it still fails;
    // a Reaction's marked used in a fight)
    csLog(r, () => {
      if (x.a.resource) csEdit('Used ' + x.a.name, p => { const q = (p.resources || []).find(y => y.name === x.a.resource); if (q) q.current = Math.max(0, (+q.current || 0) - (+x.a.amount || 1)); });
      const c = x.react ? csVexCombatant(csPc()) : null; if (c && !c.reactionUsed){ c.reactionUsed = true; save(); }
    });
    return csRender();
  }
  if (d.cs === 'checkaddback' && !CS.readOnly){
    const last = CS.log[0]; if (!last || !last.giveBack || last.givenBack) return;
    const a = (pc.sheet.activations || []).find(y => y.name === last.checkAdd); if (!a || !a.resource) return;
    last.givenBack = true;
    csEdit(a.name + ': still failed, the use kept', p => { const q = (p.resources || []).find(y => y.name === a.resource); if (q) q.current = Math.min(+q.max || Infinity, (+q.current || 0) + (+a.amount || 1)); });
    if (typeof showToast === 'function') showToast(a.name + ': the check still failed, so the ' + sktResLabel(pc, a.resource) + ' use isn’t spent');
    return csRender();
  }
  if (d.cs === 'savage' && !CS.readOnly){
    const last = CS.log[0]; if (!csSavageOk(pc, last)) return;
    const s0 = last.sav, term = s0.n + 'd' + s0.d;
    const r = csSavageRoll(last, sktDamageRoll(term, false, { gwf: s0.gwf }).dice);
    r.redo = v => csSavageRoll(last, v);
    r.askWhat = 'the ' + term + ' again (they came to ' + s0.old + '; the better is kept)'; r.askMax = s0.n * s0.d;
    csLog(r, () => csOnceMark(csPc(), 'Savage Attacker'));
    return csRender();
  }
  if (d.cs === 'dmgadd' && !CS.readOnly){
    const last = CS.log[0], x = csDmgAdd(pc, last); if (!x) return;
    // (a number, no die: nothing to ask with My dice)
    const r = Object.assign({}, last, { label: last.label + ' (+ ' + x.a.name + ')', total: last.total + x.n, dmgAdd: x.a.name, noAsk: true, typed: false,
      detail: (last.detail || '') + ' + ' + x.a.name + ' ' + x.n });
    delete r.redo;
    csLog(r, () => { csOnceMark(csPc(), x.a.name); if (x.a.resource) csEdit('Used ' + x.a.name, p => { const q = (p.resources || []).find(y => y.name === x.a.resource); if (q) q.current = Math.max(0, (+q.current || 0) - (+x.a.amount || 1)); }); });
    return csRender();
  }
  if (d.cs === 'luck' && !CS.readOnly){
    const last = CS.log[0]; if (!csLuckOk(pc, last)) return;
    // (spent once the roll is in: a die typed at the table, or not at all if
    // the player thinks better of it)
    const r = csLuckRoll(last, csD(20)); r.redo = v => csLuckRoll(last, v);
    r.askWhat = 'the second d20 (the first was ' + last.natural + '; the higher is kept)';
    csLog(r, () => csEdit('Spent a Luck Point', p => { const x = csLuckRes(p); if (x) x.current = Math.max(0, (+x.current || 0) - 1); }));
    return csRender();
  }
  if (d.cs === 'saveadv' && !CS.readOnly){
    const last = CS.log[0], m = csSaveAdv(pc, last); if (!m) return;
    const what = m.src || 'Advantage';
    const r = csAdvRoll(last, csD(20), what); r.redo = v => csAdvRoll(last, v, what);
    r.askWhat = 'the second d20 (the first was ' + last.natural + '; the higher is kept)';
    csLog(r);
    return csRender();
  }
  if (d.cs === 'vexoff' && !CS.readOnly){ csVexSet(pc, null); return csRender(); }
  if (d.cs === 'reroll' && !CS.readOnly && pc.inspiration){
    const last = CS.log[0]; if (!last || last.kind !== 'd20') return;
    csEdit('Spent Heroic Inspiration', p => { p.inspiration = false; });
    // Rolled at advantage for Vex: so is the reroll.
    if (last.vexd){ csVexSet(csPc(), last.vexd); CS.atkVex = true; }
    // Rolled at advantage: so is the roll again (the bar is back on Normal).
    if (!last.vexd && (last.pick === 'adv' || last.pick === 'dis')) CS.mode = last.pick;
    csRollD20(last.label + ' (reroll)', last.mod - 0, null, last.kindTag || null, r => { r.rerolled = true; });
    return csRender();
  }
  if (d.csMastery){
    const t = d.csMasteryT || SKT_MASTERY_TEXT[d.csMastery] || '';
    if (CS.embed && typeof paShowRoll === 'function') paShowRoll('<div class="pa-roll-in"><span class="pa-roll-l">' + csE(d.csMastery) + ' (weapon mastery)</span><span class="pa-roll-why">' + csE(t) + '</span></div>');
    else if (typeof showToast === 'function') showToast(d.csMastery + ': ' + t);
    return;
  }
  if (d.csRoll) return csRollFor(pc, d.csRoll, e);
  if (d.csCrchk != null || d.csCrsav != null || d.csCrsk != null){
    const key = String(d.csCrchk ?? d.csCrsav ?? d.csCrsk), at = key.indexOf(':'), x = (pc.extras || [])[+key.slice(0, at)], what = key.slice(at + 1);
    const c = x && csCreatureChecks(x); if (!c) return;
    if (d.csCrsk != null){ const s = c.skills.find(q => q.name === what); if (!s) return; csCreatureD20(x.name + ' · ' + s.name, s.mod, e); }
    else { const a = c.ab.find(q => q.k === what); if (!a) return; csCreatureD20(x.name + ' · ' + a.up + (d.csCrsav != null ? ' save' : ' check'), d.csCrsav != null ? a.save : a.check, e); }
    return csRender();
  }
  if (d.csCratk != null || d.csCrdmg != null){
    const key = String(d.csCratk != null ? d.csCratk : d.csCrdmg), at = key.indexOf(':'), si = key.slice(0, at), k = +key.slice(at + 1);
    const x = si === 'ws' ? csWildForm(pc) : (pc.extras || [])[+si], a = x ? csCreatureAttacks(x)[k] : null; if (!a) return;
    // The form's attack is the druid's own: the Attack action (or a reaction).
    if (si === 'ws' && d.csCratk != null && typeof paMarkEcon === 'function') paMarkEcon(d.csEcon || 'action');
    if (d.csCratk != null){
      // (the crit once the d20 is in: with My dice, the typed one)
      csCreatureD20(x.name + ' · ' + a.name, parseInt(String(a.toHit).replace(/[^\d+-]/g, ''), 10) || 0, e, r => { CS.lastCrCrit = { key, crit: r.crit }; });
    } else {
      const crit = !!(CS.lastCrCrit && CS.lastCrCrit.key === key && CS.lastCrCrit.crit);
      const rs = a.parts.map(p => sktDamageRoll(p.dice + (p.type ? ' ' + p.type : ''), crit));
      // (its dice too: with My dice a companion's damage was the app's roll)
      csLog({ kind: 'dmg', label: x.name + ' · ' + a.name + ' damage', total: rs.reduce((t, r) => t + r.total, 0), dice: rs.reduce((t, r) => t + (r.dice || 0), 0),
        detail: rs.map(r => r.detail + (rs.length > 1 && r.type ? ' ' + r.type : '')).join(' + '), type: [...new Set(rs.map(r => r.type).filter(Boolean))].join(' + '), crit });
      CS.lastCrCrit = null;
    }
    return csRender();
  }
  if (d.csGraze != null){
    const a = (pc.sheet.attacks || [])[+d.csGraze], n = csGrazeN(pc, a); if (!n) return;
    const type = (/[a-z]{3,}.*$/i.exec(a.damage || '') || [''])[0];
    CS.cleave = null; CS.lastAtkCrit = null;
    csRollDamage(a.name + ' — Graze (a miss)', n + (type ? ' ' + type : ''), false);
    return csRender();
  }
  if (d.csCleave != null){
    const a = (pc.sheet.attacks || [])[+d.csCleave]; if (!a || !csHasCleave(pc, a)) return;
    const ai = +d.csCleave, mod = typeof sktMasteryMod === 'function' ? sktMasteryMod(pc, a) : 0;
    CS.rollNote = 'Cleave: a creature within 5 ft of the first. On a hit, its damage is the weapon’s dice' + (mod > 0 ? ' without your +' + mod : '') + ' (the Damage button).';
    CS.atkEcon = null;
    csRollD20(a.name + ' attack (Cleave)', parseInt(a.atkBonus, 10) || 0, e, a.str ? 'attack:str' : 'attack', r => {
      if (r.natural >= ((pc.sheet || {}).critRange || 20) && !r.crit){ r.crit = true; r.why = [r.why, 'critical on ' + pc.sheet.critRange + '+'].filter(Boolean).join('; '); }
      CS.lastAtkCrit = { i: ai, crit: r.crit };
    });
    CS.cleave = { i: ai };
    return csRender();
  }
  if (d.csAtk != null){
    const a = (pc.sheet.attacks || [])[+d.csAtk]; if (!a) return;
    CS.cleave = null;
    { const ms = typeof sktMasteryOf === 'function' ? sktMasteryOf(pc, a) : ''; CS.rollNote = ms ? ms + ': ' + sktMasteryText(pc, a, ms) : null; }
    const ai = +d.csAtk;
    // The off hand's attack is the Bonus Action, not the Attack action.
    CS.atkEcon = d.csEcon || (a.offhand || /\(bonus action\)$/.test(a.name) ? 'bonus' : null);
    CS.atkVex = true;
    csRollD20(a.name + ' attack', parseInt(a.atkBonus, 10) || 0, e, a.spell ? 'attack:spell' : a.str ? 'attack:str' : 'attack', r => {
      // A Champion crits on a 19 (or 18).
      if (!a.spell && r.natural >= ((pc.sheet || {}).critRange || 20) && !r.crit){ r.crit = true; r.why = [r.why, 'critical on ' + pc.sheet.critRange + '+'].filter(Boolean).join('; '); }
      CS.lastAtkCrit = { i: ai, crit: r.crit };
    });
    csSpendAmmo(pc, a);
    return csRender();
  }
  if (d.csXdmg){
    const [label, expr] = d.csXdmg.split('|');
    { const x = ((pc.sheet || {}).extraDamage || []).find(y => y && y.label === label && y.types);
      if (x && !CS.readOnly && !csSpellTypePick(csXdmgAs(x))){ CS.typeAsk = { n: label, xd: label }; return csRender(); } }
    const crit = !!(CS.lastAtkCrit && CS.lastAtkCrit.crit);
    const xr = csXdmgRes(pc, label);
    if (xr){ if (!(+xr.current > 0)) return; csEdit('Used ' + label, p => { const r = (p.resources || []).find(y => y.name === label); if (r) r.current = Math.max(0, (+r.current || 0) - 1); }); }
    csRollDamage(label + (crit ? ' (crit)' : ''), expr, crit);
    return csRender();
  }
  // Sneak Attack, less the dice a Cunning Strike costs; the effect goes on the roll.
  if (d.csSneak){
    const m = /^(\d+)(d\d+.*)$/.exec(d.csSneak); if (!m) return;
    const val = a => (document.querySelector('#cs-root [' + a + ']') || {}).value || '';
    const all = csCunningStrikes(pc);
    const picks = [...new Set([val('data-cs-cunning'), val('data-cs-cunning2')].filter(Boolean))].map(p => all.find(c => c.name === p)).filter(Boolean);
    const cost = picks.reduce((t, c) => t + c.cost, 0);
    if (cost > +m[1]){ if (typeof showToast === 'function') showToast('Those two cost ' + cost + 'd6 — more than your ' + m[1] + 'd6 of Sneak Attack'); return; }
    const n = +m[1] - cost;
    const crit = !!(CS.lastAtkCrit && CS.lastAtkCrit.crit);
    const label = 'Sneak Attack' + (picks.length ? ' — ' + picks.map(c => c.name).join(' + ') : '') + (crit ? ' (crit)' : '');
    if (n > 0) csRollDamage(label, n + m[2], crit);
    if (picks.length && typeof showToast === 'function') showToast('Cunning Strike — ' + picks.map(c => c.name + ': ' + c.text).join(' · '));
    return csRender();
  }
  if (d.cs === 'smite' && !CS.readOnly){
    const l = +((document.querySelector('#cs-root [data-cs-smitelvl]') || {}).value || 0); if (!l) return;
    const extra = (document.querySelector('#cs-root [data-cs-smiteundead]') || {}).checked ? 1 : 0;
    const ed = (pc.build && pc.build.edition) || pc.rules || '2024';
    const dice = Math.min(ed === '2014' ? 5 : 99, 1 + l) + extra;
    const crit = !!(CS.lastAtkCrit && CS.lastAtkCrit.crit);
    csEdit('Divine Smite', p => { const s = p.sheet.spellSlots[l]; if (s && s.total - (s.expended || 0) > 0) s.expended = (s.expended || 0) + 1; });
    csRollDamage('Divine Smite (' + CS_ORD[l] + ')', dice + 'd8 radiant', crit);
    return csRender();
  }
  if (d.csDmg2 != null){
    const a = (pc.sheet.attacks || [])[+d.csDmg2]; if (!a || !a.versatile) return;
    const cl = CS.cleave && CS.cleave.i === +d.csDmg2; CS.cleave = null;
    const crit = !!(CS.lastAtkCrit && CS.lastAtkCrit.i === +d.csDmg2 && CS.lastAtkCrit.crit);
    const type = (/[a-z]{3,}.*$/i.exec(a.damage || '') || [''])[0];
    const ex2 = csAtkDmg(pc, a, a.versatile + (type ? ' ' + type : ''));
    csRollDamage(a.name + ' damage (two hands' + (cl ? ', Cleave' : '') + ')', cl ? csCleaveDmg(pc, a, ex2) : ex2, crit, csDamageOpts(pc, a, true), csVexAfter(pc, a)); CS.lastAtkCrit = null;
    return csRender();
  }
  if (d.csDmg != null){
    const a = (pc.sheet.attacks || [])[+d.csDmg]; if (!a) return;
    if (a.spell && !CS.readOnly){ const s = csSpell(a.name); if (s && csSpellTypes(s).length && !csSpellTypePick(s)){ CS.typeAsk = { n: s.name, atk: +d.csDmg }; return csRender(); } }
    const crit = !!(CS.lastAtkCrit && CS.lastAtkCrit.i === +d.csDmg && CS.lastAtkCrit.crit);
    const cl = CS.cleave && CS.cleave.i === +d.csDmg; CS.cleave = null;
    const ex = csAtkDmg(pc, a, a.damage);
    const vf = csVexAfter(pc, a), sv = csSavageMark(pc, a, ex, crit);
    csRollDamage(a.name + ' damage' + (cl ? ' (Cleave)' : ''), cl ? csCleaveDmg(pc, a, ex) : ex, crit, csDamageOpts(pc, a, false), x => { if (sv) sv(x); if (vf) vf(x); }); CS.lastAtkCrit = null;
    return csRender();
  }
  if (CS.readOnly) return;
  if (d.csHp){
    const n = Math.abs(parseInt((document.querySelector('#cs-root [data-cs-amt]') || {}).value, 10) || 0); if (!n) return;
    CS.amt = n;
    if (d.csHp === 'temp') return csEdit('Temp HP ' + n, p => { p.tempHp = Math.max(p.tempHp || 0, n); });
    const i = csIdx(), sign = +d.csHp, type = sign < 0 ? (CS.dtype || null) : null;
    // Hurt while concentrating: a CON save to keep it, DC 10 or half the damage.
    if (sign < 0 && pc.concentration && !CS.embed && sktRuleOn('concSave')) CS.conc = { dc: sktConcDc(n, pc), spell: pc.concentration };
    const run = () => { panelDefs.party._applyHpDelta(i, sign * n, type); csCommit(); };
    // The number changes right in front of them, and the other button puts it
    // back: no Undo toast for it (Ctrl+Z still works).
    if (typeof sktUndoable === 'function') return sktUndoable((sign < 0 ? 'Took ' : 'Healed ') + n, run, CS_QUIET);
    return run();
  }
  if (d.csDawnroll) return csDawnApply(pc, d.csDawnroll, null);
  if (d.csDawnset){
    const v = parseInt((document.querySelector('#cs-root [data-cs-dawnval="' + CSS.escape(d.csDawnset) + '"]') || {}).value, 10);
    if (!(v >= 0)){ if (typeof showToast === 'function') showToast('Type the number rolled, or press Roll'); return; }
    return csDawnApply(pc, d.csDawnset, v);
  }
  if (d.csDrink){ CS.drink = CS.drink === 'i:' + d.csDrink ? null : 'i:' + d.csDrink; return csRender(); }
  if (d.csQuaff && !CS.readOnly){
    const name = d.csQuaff;
    csDrinkEcon(pc);
    csRebuild('Drank ' + name, b => {
      const at = (b.items || []).findIndex(x => x && x.name === name && (+x.qty || 1) > 0); if (at < 0) return;
      const x = b.items[at], q = +x.qty || 1;
      const one = Object.assign({}, x, { qty: 1, at: Date.now() }); delete one.equipped;
      if (q > 1) b.items[at] = Object.assign({}, x, { qty: q - 1 }); else b.items.splice(at, 1);
      b.drunk = (b.drunk || []).concat([one]);
    });
    // A Potion of Heroism: 10 temporary hit points too (they don't stack).
    if (/^Potion of Heroism$/i.test(name)) setTimeout(() => csEdit('Heroism: 10 temporary hit points', p => { p.tempHp = Math.max(+p.tempHp || 0, 10); }), 0);
    if (typeof showToast === 'function') showToast('Drank ' + name + ' — in effect until it ends (End, or a rest)');
    return;
  }
  if (d.csUnquaff != null && !CS.readOnly){
    const i = +d.csUnquaff;
    csRebuild('Potion ends', b => { b.drunk = (b.drunk || []).filter((x, k) => k !== i); if (!b.drunk.length) delete b.drunk; });
    return;
  }
  if (d.csDrinkx){ CS.drink = null; return csRender(); }
  if (d.csDrinkroll || d.csDrinkgo){
    const key = CS.drink || ''; if (!key) return;
    let typed = null;
    if (d.csDrinkgo){ typed = parseInt((document.querySelector('#cs-root [data-cs-drinkamt]') || {}).value, 10); if (!(typed >= 0)){ if (typeof showToast === 'function') showToast('Type the hit points rolled, or press Roll it'); return; } }
    CS.drink = null;
    return csDrink(pc, key, typed);
  }
  if (d.cs === 'insp') return csEdit(pc.inspiration ? 'Spent Heroic Inspiration' : 'Heroic Inspiration', p => { p.inspiration = !p.inspiration; }, CS_QUIET);
  if (d.cs === 'bardic'){
    const die = typeof pc.bardicInspiration === 'string' ? pc.bardicInspiration : (pc.bardicInspiration ? 'd6' : '');
    // None yet: mark it, as with Heroic Inspiration. A bard in the party with
    // a use left gives it (that use comes off their pool, and it's their die);
    // with none tracked, it's simply marked — their die if there is a bard.
    if (!die){
      if (CS.readOnly) return;
      const bards = typeof sktBards === 'function' ? sktBards().filter(b => b.id !== pc.id) : [];
      const ready = bards.filter(b => ((sktBardicPool(b) || {}).current || 0) > 0);
      if (ready.length && typeof sktAskBardic === 'function') return sktAskBardic({ to: pc.id, after: () => csRender() });
      const b0 = bards[0], d0 = b0 && typeof sktBardicDie === 'function' ? sktBardicDie(b0) : 'd6';
      return csEdit('Bardic Inspiration ' + d0, p => { p.bardicInspiration = d0; p.bardicFrom = b0 ? b0.name : null; });
    }
    // Tapped just after a roll it fits (the 2024 way: after seeing the d20):
    // into that roll, as "+ Bardic" under it does.
    const last = CS.log[0];
    if (!CS.readOnly && csBardicFits(pc, last) && last.type !== 'hit points' && Date.now() - (last._at || 0) < 2 * 60 * 1000){ csBardicAdd(pc); return csRender(); }
    const sides = parseInt(die.replace(/\D/g, ''), 10) || 6, n = csD(sides), from = pc.bardicFrom;
    const next = 'it goes on your next d20' + (csBardicValor(pc) ? ' or damage' : '') + ' roll';
    const hold = v => { CS.bardicHeld = { n: v, die, from, at: Date.now() }; };
    const spend = () => csEdit('Used Bardic Inspiration', p => { p.bardicInspiration = false; p.bardicFrom = null; });
    // Rolling your own dice: asked like any other roll, and spent once the
    // number is in (✕ keeps it). It was always the app's roll.
    if (!CS.readOnly && csOwnDice()){
      csLog({ kind: 'dmg', plain: true, label: 'Bardic Inspiration', total: n, dice: n, type: '', detail: '1' + die + (from ? ' from ' + from : '') + ' — ' + next }, x => { hold(+x.total || 0); spend(); });
      return csRender();
    }
    hold(n); spend();
    const r = { kind: 'dmg', label: 'Bardic Inspiration', total: n, type: '', detail: die + (from ? ' from ' + from : '') + ' — ' + next, rolls: [n], _at: Date.now() };
    CS.log.unshift(r); CS.log = CS.log.slice(0, 8);
    if (CS.embed && typeof paShowRoll === 'function') paShowRoll('<div class="pa-roll-in crit"><span class="pa-roll-l">Bardic Inspiration</span><span class="pa-roll-hit">+' + n + '</span><span class="pa-roll-d">' + csE(r.detail) + '</span></div>');
    else if (typeof showToast === 'function') showToast('🎵 Bardic Inspiration ' + die + ': +' + n + ' — ' + next);
    const p2 = csPc(); if (p2 && typeof sktKeepRoll === 'function') sktKeepRoll(p2, '+' + n + ' (' + die + ')', { label: 'Bardic Inspiration', total: n });
    return csRender();
  }
  if (d.cs === 'dropconc'){ CS.conc = null; return csEdit('Dropped concentration', p => { p.concentration = null; }); }
  if (d.cs === 'concok'){ CS.conc = null; return csRender(); }
  if (d.cs === 'concsave'){
    const c = CS.conc; if (!c) return;
    const sh = pc.sheet || {}, mod = (sh.saves && sh.saves.con != null ? sh.saves.con : csMod((pc.abilities || {}).con)) + (+sh.concBonus || 0);
    CS.conc = null;
    csRollD20('Concentration (DC ' + c.dc + ')', mod, e, 'conc', r => {
      if (r.total < c.dc || r.autoFail){
        if (typeof showToast === 'function') showToast(pc.name + ' loses concentration on ' + c.spell);
        csEdit('Lost concentration', p => { p.concentration = null; });
        return;
      }
      if (typeof showToast === 'function') showToast(pc.name + ' keeps concentrating on ' + c.spell);
    });
    return csRender();
  }
  if (d.csPutout != null){ const at = d.csPutout.indexOf('|'); return csPutOut(d.csPutout.slice(at + 1), d.csPutout.slice(0, at), e); }
  if (d.csBreakfree != null) return csBreakFree(d.csBreakfree, e);
  if (d.csCondinfo != null){ CS.condOpen = CS.condOpen === d.csCondinfo ? null : d.csCondinfo; return csRender(); }
  if (d.csCond) return csEdit('Condition', () => panelDefs.party._toggleCondition(csIdx(), d.csCond), CS_QUIET);
  if (d.csExh) return csEdit('Exhaustion', p => {
    p.exhaustion = Math.max(0, Math.min(6, (+p.exhaustion || 0) + (+d.csExh)));
    if (typeof sktExhaustionDeath === 'function' && sktExhaustionDeath(p) && typeof showToast === 'function') showToast('💀 ' + p.name + ' — exhaustion 6: dies', { alert: true });
  }, CS_QUIET);
  if (d.cs === 'death' || d.cs === 'deathset'){
    let given = null;
    if (d.cs === 'deathset'){ given = parseInt((document.querySelector('#cs-root [data-cs-deathval]') || {}).value, 10); if (!(given >= 1 && given <= 20)){ if (typeof showToast === 'function') showToast('Type the d20 rolled, 1 to 20'); return; } }
    const r = sktRollDeathSave(pc, given);
    csLog({ kind: 'd20', label: 'Death save', mod: 0, rolls: [r.nat], natural: r.nat, total: r.nat, mode: 'normal', crit: r.nat === 20, fumble: r.nat === 1, noAsk: true });
    return csCommit();
  }
  if (d.csPool){
    const [i, dir] = d.csPool.split(':').map(Number);
    return csEdit('Used a feature', p => { const r = p.resources[i]; if (r) r.current = Math.max(0, Math.min(r.max || 0, (r.current || 0) + dir)); }, CS_QUIET);
  }
  if (d.csRes){
    const [i, n] = d.csRes.split(':').map(Number);
    return csEdit('Used a feature', p => {
      const r = p.resources[i]; if (!r) return;
      // One use a tap: a lit pip spends one, a dark one gives one back. (It spent
      // DOWN TO the pip tapped — a player tapping the first of Zoey's five
      // Psionic Energy dice to use one had none left.)
      r.current = Math.max(0, Math.min(r.max || 0, (r.current || 0) + (n < (r.current || 0) ? -1 : 1)));
    }, CS_QUIET);
  }
  if (d.csActroll){
    const a = (pc.sheet.activations || []).find(x => x.name === d.csActroll); if (!a || !a.dice) return;
    // What the dice are for. A heal (Healing Light, Indestructible Life) is
    // a heal; a roll that is no damage (Portent, Bend Luck, Cutting Words'
    // subtraction, Protective Field's reduction) is a plain roll. Every one
    // reached the DM's Turn View as damage to apply to someone.
    const t = String(a.desc || '');
    const heal = !/temporary hit points/i.test(t) && /\b(?:regains?|restores?|restoring|heals?)\b[^.]{0,40}\bhit points\b|\bheal (?:yourself|one|a|the|each)\b/i.test(t);
    const dmg = !heal && /\bdamage\b/i.test(t) && !/\b(?:reduc\w*|subtract\w*|halve\w*|prevent\w*)\b/i.test(t);
    const r = Object.assign({ kind: 'dmg', label: a.name }, sktDamageRoll(a.dice, false));
    const ty = heal ? '' : csActDmgType(pc, a);
    if (heal) r.type = 'hit points'; else if (ty){ if (!r.type) r.type = ty; } else if (!dmg) r.plain = true;
    csLog(r);
    return csRender();
  }
  if (d.csRegain){
    const pool = typeof SKT_SLOT_REGAIN !== 'undefined' && SKT_SLOT_REGAIN[d.csRegain]; if (!pool || CS.readOnly || typeof sktRegainBySlot !== 'function') return true;
    let why = '';
    csEdit(d.csRegain, p => { const r = sktRegainBySlot(p, pool); if (!r.ok) why = r.why; });
    if (why && typeof showToast === 'function') showToast('Can’t — ' + why);
    return true;
  }
  if (d.csSpeedy){
    const P = panelDefs.party, i = csIdx();
    if (!P || typeof P._rollHitDie !== 'function' || i < 0 || CS.readOnly) return true;
    // The die spent and healed once the roll is final: rolling their own,
    // the number typed. It healed by the app's roll and then asked for theirs,
    // which changed only the line in the log.
    const pools = typeof sktHdPools === 'function' ? sktHdPools(pc).filter(x => x.current > 0) : [];
    if (!pools.length){ if (typeof showToast === 'function') showToast('No Hit Point Dice left'); return true; }
    const die = pools[0].die, n0 = sktD(_sktDieN(die));
    csLog({ kind: 'dmg', label: 'Speedy Recovery heals', total: n0, dice: n0, type: 'hit points', applied: true, detail: die + ' [' + n0 + ']' }, x => {
      const r = P._rollHitDie(i, x.dice, die, { noMod: true });
      if (!r){ if (typeof showToast === 'function') showToast('No Hit Point Dice left'); return; }
      x.total = r.heal;
      if (CS.embed && typeof paMarkEcon === 'function') paMarkEcon('bonus');
      csRender();
    });
    csRender(); return true;
  }
  // Aberrant Surge: the die spent and rolled — even, that many temporary
  // hit points; odd, that much force damage for the DM to give a creature
  // within 30 feet (the caster, if none). A die rolled at the table first,
  // when the player rolls their own.
  if (d.csSurge){
    const P = panelDefs.party, i = csIdx();
    if (!P || typeof P._rollHitDie !== 'function' || i < 0 || CS.readOnly) return true;
    const pools = typeof sktHdPools === 'function' ? sktHdPools(pc).filter(x => x.current > 0) : [];
    if (!pools.length){ if (typeof showToast === 'function') showToast('No Hit Point Dice left'); return true; }
    const die = pools[0].die;
    const go = given => {
      const r = P._rollHitDie(i, given, die, { noHeal: true });
      if (!r){ if (typeof showToast === 'function') showToast('No Hit Point Dice left'); return; }
      if (r.roll % 2 === 0){
        const q = state.party[i], had = +q.tempHp || 0;
        if (r.roll > had){ q.tempHp = r.roll; save(); if (typeof syncPartyToCombat === 'function') syncPartyToCombat(i); }
        csLog({ kind: 'dmg', label: 'Aberrant Surge', total: r.roll, dice: r.roll, plain: true, noAsk: true,
          detail: r.die + ' [' + r.roll + '], even: ' + (r.roll > had ? r.roll + ' temporary hit points' : 'keeps its ' + had + ' temporary hit points (they don’t stack)') });
      } else csLog({ kind: 'dmg', label: 'Aberrant Surge', total: r.roll, dice: r.roll, type: 'force', noAsk: true, detail: r.die + ' [' + r.roll + '], odd: to one creature within 30 ft (you, if none is)' });
      csRender();
    };
    if (csOwnDice() && typeof showConfirm === 'function'){
      showConfirm('Spend a ' + die + ' Hit Point Die (Aberrant Surge): an even roll gives that many temporary hit points; an odd one deals that much force damage to one creature within 30 feet (you, if none is).',
        { title: 'Aberrant Surge', confirmLabel: 'Spend', input: { label: 'The ' + die + ' rolled (blank: roll it here)', min: 1, max: 12 } }).then(v => { if (v !== false) go(typeof v === 'number' ? v : null); });
      return true;
    }
    go(null); return true;
  }
  // Patient Defense's Disengage, Step of the Wind's Dash (2024): the Bonus
  // Action and nothing spent. Use was the only button, and it took a Focus
  // Point for the part that costs none.
  if (d.csFreeact){
    const a = (pc.sheet.activations || []).find(x => x.name === d.csFreeact); if (!a || !a.free || CS.readOnly) return;
    if (CS.embed && typeof paMarkEcon === 'function' && paMarkEcon(paActKind(a.action))) save();
    if (typeof showToast === 'function') showToast(a.name + ': ' + a.free + ' as a Bonus Action (no ' + csResUnit(pc, a.resource, 1) + ')');
    csRender(); return;
  }
  if (d.csUse){
    const a0 = (pc.sheet.activations || []).find(x => x.name === d.csUse); if (!a0) return;
    // Its own use spent: what restores it pays (Psychic Whispers' die).
    const a = typeof sktActCost === 'function' ? sktActCost(pc.resources, a0) : a0;
    const pool = a.resource ? (pc.resources || []).find(x => x.name === a.resource) : null;
    if (pool && (+pool.current || 0) < (a.amount || 1)){ if (typeof showToast === 'function') showToast('No ' + sktResLabel(pc, a.resource) + ' left'); return; }
    // Wild Shape is the form picker, which spends the use when a beast is
    // chosen (party.js _applyWildShape), so backing out costs nothing.
    if (/^Wild Shape$/i.test(a.name) && panelDefs.party && panelDefs.party._editWildShape){
      panelDefs.party._editWildShape(csIdx(), () => csRender());
      return;
    }
    // Arcane Recovery, Natural Recovery: the Recover slots picker, on the
    // spells, which spends the use when the slots are chosen. Use spent it
    // with nothing back — and the picker went with the use.
    if (/^(Arcane|Natural) Recovery$/.test(a.name) && /^(Arcane|Natural) Recovery$/.test(a.resource || '')){
      const rec = csRecoveryBudget(pc), sl = (pc.sheet || {}).spellSlots || {};
      if (!rec) return;
      if (!Object.keys(sl).some(l => +l >= 1 && +l <= 5 && (+sl[l].expended || 0) > 0)){ if (typeof showToast === 'function') showToast('No spent spell slots of level 5 or lower to get back'); return; }
      CS.recPick = csRecSuggest(pc, rec.budget);
      csGoTab('spells');
      return;
    }
    // One that casts any of a list for its use (Natural Recovery's Circle
    // spell): the spell's own row casts it and spends the use. Here it spent
    // the use and cast nothing.
    if (Array.isArray(a.castSpells) && a.castSpells.length && !a.castSpell){
      if (typeof showToast === 'function') showToast(a.name + ': cast ' + a.castSpells.join(', ') + ' from its row on Spells — the ' + sktResLabel(pc, a.resource) + ' button');
      csGoTab('spells');
      return;
    }
    // One that moves another pool or a spell slot (Persistent Rage, Create
    // Spell Slot, Magical Cunning, Wild Resurgence's slot): that too. Only
    // the use was spent.
    const fx = typeof sktFeatureUse === 'function' ? sktFeatureUse(JSON.parse(JSON.stringify(pc)), a) : null;
    if (fx){
      if (!fx.ok){ if (typeof showToast === 'function') showToast('Can’t — ' + fx.why); return; }
      csEdit('Used ' + a.name, p => {
        sktFeatureUse(p, a);
        if (CS.embed && typeof paMarkEcon === 'function' && typeof paActKind === 'function') paMarkEcon(paActKind(a.action));
      });
      if (typeof showToast === 'function') showToast(a.name + ': ' + fx.text);
      return;
    }
    // One that heals you by a roll (Second Wind: 1d10 + fighter level;
    // Uncanny Metabolism, which fills the Focus Points too): the roll, given
    // to you, and the use spent once it's in (with My dice, once the dice are
    // typed; ✕ spends nothing). Use spent William's use and healed nothing.
    const sh = csSelfHeal(a);
    if (sh){
      const P = panelDefs.party, i = csIdx(); if (!P || typeof P._applyHpDelta !== 'function' || i < 0 || CS.readOnly) return;
      const r = Object.assign({ kind: 'dmg', label: a.name + ' heals' }, sktDamageRoll(sh.dice, false));
      r.type = 'hit points'; r.applied = true;
      csLog(r, x => {
        const p1 = csPc(), pl = p1 && (p1.resources || []).find(y => y.name === a.resource);
        if (!pl || (+pl.current || 0) < (a.amount || 1)){ if (typeof showToast === 'function') showToast('No ' + sktResLabel(p1, a.resource) + ' left'); return; }
        csEdit('Used ' + a.name, p => {
          const q = (p.resources || []).find(y => y.name === a.resource);
          if (q) q.current = Math.max(0, (q.current || 0) - (a.amount || 1));
          const f = sh.refill && (p.resources || []).find(y => y.name === sh.refill);
          if (f) f.current = f.max;
          P._applyHpDelta(i, x.total, null);
          if (CS.embed && typeof paMarkEcon === 'function' && typeof paActKind === 'function') paMarkEcon(paActKind(a.action));
        });
      });
      csRender(); return;
    }
    // Rage turns on what raging does (resistances, the damage bonus) via the
    // party card's own switch, told the use is already spent here.
    const rage = /^Rage$/i.test(a.name) && !pc.rage;
    // One its targets save against (a Breath Weapon, Land's Aid), used in a
    // fight: the DM's Turn View offers the saves, filled in, as a cast
    // spell's are. From a phone only the use was spent.
    // (Stunning Strike: once a turn, 2024 — as the Turn View counts it)
    const stun = /^Stunning Strike$/i.test(a.name) && ((pc.build && pc.build.edition) || pc.rules) !== '2014';
    if (stun && csOnceUsed(pc, 'Stunning Strike')){ if (typeof showToast === 'function') showToast('Stunning Strike: once a turn — used this turn'); return; }
    const svq = csFeatureSaveReq(pc, a), heal = csFeatureHeal(pc, a);
    if (stun) csOnceMark(pc, 'Stunning Strike');
    csEdit('Used ' + a.name, p => {
      const r = (p.resources || []).find(x => x.name === a.resource);
      if (r) r.current = Math.max(0, (r.current || 0) - (a.amount || 1));
      if (a.castSpell) csCastEffects(p, a.castSpell);
      const wq = svq || (a.castSpell ? csWhoRequest(p, csSpell(a.castSpell)) : null);
      if (wq) p.castReq = (p.castReq || []).slice(-2).concat([wq]);
      if (CS.embed && typeof paMarkEcon === 'function' && typeof paActKind === 'function') paMarkEcon(paActKind(a.action));
    });
    // (Land's Aid's flowers: the 2d6 for one creature in the area, rolled for
    // the DM to give, as a healing spell's roll is)
    if (heal){ const r = Object.assign({ kind: 'dmg', label: a.name + ' heals' }, sktDamageRoll(heal, false)); r.type = 'hit points'; csLog(r); csRender(); }
    if (rage && panelDefs.party && panelDefs.party._setRage){ panelDefs.party._setRage(csIdx(), true, { paid: true }); csRender(); }
    return;
  }
  if (d.csState != null){
    if (CS.readOnly) return;
    const s = ((pc.sheet || {}).states || []).find(x => x.key === d.csState); if (!s) return;
    const P = panelDefs.party, i = csIdx();
    const res = !s.on && s.resource ? (pc.resources || []).find(x => x.name === s.resource) : null;
    if (res && (res.current || 0) <= 0){ if (typeof showToast === 'function') showToast('No ' + s.resource + ' left'); return; }
    const spend = p => { if (!res) return; const r = (p.resources || []).find(x => x.name === s.resource); if (r) r.current = Math.max(0, (r.current || 0) - 1); };
    // Rage is the party card's own switch (it ends concentration, and the
    // tracker counts its minute down).
    if (s.key === 'Rage'){
      if (!s.on) csEdit('Rage', spend);
      if (P && P._setRage) P._setRage(i, !s.on, { paid: true }); else csEdit(s.on ? 'Rage ends' : 'Rage', p => { p.rage = !s.on; });
      return csRender();
    }
    return csEdit((s.on ? 'Ended ' : '') + s.label, p => {
      if (s.conc && s.on && (p.active || {})[s.key]){ p.active = Object.assign({}, p.active); delete p.active[s.key]; }
      else if (s.conc){
        delete p.concWho;
        if (s.on) p.concentration = sktConcLess(p.concentration, s.spell);
        else {
          p.concentration = csConcOn(p.concentration, s.spell);
        }
      } else {
        p.active = Object.assign({}, p.active);
        if (s.on) delete p.active[s.key]; else if (s.key === 'Armor of Agathys') sktStateOn(p, s.key, (+p.active[s.key + ':opt'] || 5) / 5); else p.active[s.key] = true;
      }
      spend(p);
    });
  }
  if (d.cs === 'endrage'){ if (panelDefs.party && panelDefs.party._setRage) panelDefs.party._setRage(csIdx(), false); return csRender(); }
  if (d.cs === 'endwild') return csEdit('Wild Shape ends', p => { p.wildshape = null; });
  if (d.cs === 'wildshape' && !CS.readOnly){
    const P = typeof panelDefs !== 'undefined' && panelDefs.party;
    if (!P || typeof P._editWildShape !== 'function') return;
    // The form taken spends a use (party.js _applyWildShape).
    P._editWildShape(csIdx(), () => csRender());
    return;
  }
  if (d.cs === 'short'){ CS.resting = { healed: 0, rolls: [] }; return csRender(); }
  if (d.cs === 'restdie' || d.cs === 'restset'){
    const P = panelDefs.party, i = csIdx();
    let given = null;
    if (d.cs === 'restset'){ given = parseInt((document.querySelector('#cs-root [data-cs-restval]') || {}).value, 10); if (!(given >= 1)){ if (typeof showToast === 'function') showToast('Type the number on the hit die rolled'); return; } }
    const die = (document.querySelector('#cs-root [data-cs-restdie]') || {}).value || null;
    const r = P && P._rollHitDie ? P._rollHitDie(i, given, die) : null;
    if (!r) return;
    CS.resting.healed += r.heal; CS.resting.rolls.push(r.roll + csSigned(r.conMod) + ' = ' + r.heal);
    const p = state.party[i]; p.hp = Math.min(p.hpMax || p.hp, (p.hp || 0));
    return csCommit();
  }
  if (d.cs === 'restdone'){
    const i = csIdx(); CS.resting = null;
    return csEdit(pc.name + ' took a short rest', () => panelDefs.party._shortRestOne(state.party[i], i));
  }
  if (d.cs === 'restcancel'){ CS.resting = null; return csRender(); }
  if (d.cs === 'long'){
    const go = () => csEdit(pc.name + ' took a long rest', () => panelDefs.party._longRestOne(state.party[csIdx()], csIdx()));
    if (typeof showConfirm === 'function') return showConfirm('Hit points to full, ' + (((pc.build && pc.build.edition) || pc.rules || '2024') === '2024' ? 'every hit die' : 'half the hit dice') + ', every slot and feature back, one level of exhaustion gone.', { title: 'Long rest', confirmLabel: 'Rest' }).then(ok => { if (ok) go(); });
    return go();
  }
  if (d.cs === 'fixtodo'){
    const i = csIdx(); csClose();
    return openCharBuilder({ idx: i, step: d.step || 'review' });
  }
  if (d.cs === 'levelup' || d.cs === 'edit' || d.cs === 'convert'){
    const i = csIdx(); csClose();
    return openCharBuilder({ idx: i, levelup: d.cs === 'levelup' });
  }
  if (d.cs === 'customize' && typeof csCustomizeOpen === 'function') return csCustomizeOpen(pc);
  if (d.cs === 'addtrk'){
    const nm = ((document.querySelector('#cs-root [data-cs-trk]') || {}).value || '').trim(); if (!nm) return;
    const max = Math.max(1, Math.min(99, parseInt((document.querySelector('#cs-root [data-cs-trkmax]') || {}).value, 10) || 1));
    const rec = (document.querySelector('#cs-root [data-cs-trkrec]') || {}).value || 'long';
    return csRebuild('Added ' + nm, b => { b.customResources = (b.customResources || []).concat([{ name: nm, max, recharge: rec === 'short' ? 'short' : 'long' }]); });
  }
  if (d.cs === 'addact'){
    const nm = ((document.querySelector('#cs-root [data-cs-act]') || {}).value || '').trim(); if (!nm) return;
    const action = (document.querySelector('#cs-root [data-cs-acttype]') || {}).value || 'Action';
    const desc = ((document.querySelector('#cs-root [data-cs-actdesc]') || {}).value || '').trim();
    return csRebuild('Added ' + nm, b => { b.customActions = (b.customActions || []).concat([{ name: nm, action, desc }]); });
  }
  if (d.csDeltrk != null) return csRebuild('Removed a tracker', b => { b.customResources = (b.customResources || []).filter((x, i) => i !== +d.csDeltrk); });
  if (d.csDelact != null) return csRebuild('Removed an action', b => { b.customActions = (b.customActions || []).filter((x, i) => i !== +d.csDelact); });
  if (d.cs === 'addgsp'){
    const v = ((document.querySelector('#cs-root [data-cs-gsp]') || {}).value || '').trim(); if (!v) return;
    const s = CS.R && typeof sktRulesSpell === 'function' ? sktRulesSpell(CS.R, v) : null;
    if (!s){ if (typeof showToast === 'function') showToast('No spell called ' + v); return; }
    const uses = Math.max(1, Math.min(9, parseInt((document.querySelector('#cs-root [data-cs-gspn]') || {}).value, 10) || 1));
    const per = (document.querySelector('#cs-root [data-cs-gspper]') || {}).value === 'long' ? 'long' : 'never';
    return csRebuild('Added ' + s.name + ' (no slot)', b => { b.grantedSpells = (b.grantedSpells || []).filter(x => x.name !== s.name).concat([{ name: s.name, uses, per }]); });
  }
  if (d.csDelgsp != null) return csRebuild('Removed a spell', b => { b.grantedSpells = (b.grantedSpells || []).filter((x, i) => i !== +d.csDelgsp); });
  if (d.cs === 'notheme') return csEdit('Sheet colour', p => { delete p.theme; }, CS_QUIET);
  if (d.cs === 'cskilladd') return csEdit('Added a custom skill', p => { p.customSkills = (p.customSkills || []).concat([{ name: 'New skill', ab: 'int', prof: 1, bonus: 0 }]); });
  if ('csCskilldel' in d) return csEdit('Removed a custom skill', p => { p.customSkills = (p.customSkills || []).filter((x, i) => i !== +d.csCskilldel); });
  if (d.cs === 'addsummon'){
    const sel = document.querySelector('#cs-root [data-cs-sumsel="' + CSS.escape(d.csSumfor || '') + '"]');
    const pc = csPc(), m = sel && pc && csCompanionMonster(pc, sel.value); if (!m) return true;
    const st = csCompanionStats(pc, m);
    return csEdit('Added ' + m.name, p => { p.extras = (p.extras || []).concat([{ name: m.name, hp: st.hp, hpMax: st.hp, ac: st.ac }]); });
  }
  if (d.csComp){
    const pc = csPc(), m = pc && csCompanionMonster(pc, d.csComp); if (!m || !pc) return true;
    const st = csCompanionStats(pc, m);
    return csEdit('Added ' + m.name, p => { p.extras = (p.extras || []).concat([{ name: m.name, hp: st.hp, hpMax: st.hp, ac: st.ac }]); });
  }
  if (d.cs === 'addextra'){
    const q = ((document.querySelector('#cs-root [data-cs-exq]') || {}).value || '').trim(); if (!q) return;
    const m = csMonster(q);
    const raw = (m && m._raw) || {};
    const hp = m ? (parseInt(m.hp, 10) || (raw.hp && raw.hp.average) || 0) : 0;
    const ac0 = Array.isArray(raw.ac) ? raw.ac[0] : null;
    const acv = m ? (parseInt(m.ac, 10) || (typeof ac0 === 'number' ? ac0 : ac0 && ac0.ac) || null) : null;
    return csEdit('Added ' + q, p => { p.extras = (p.extras || []).concat([{ name: m ? m.name : q, hp, hpMax: hp, ac: acv }]); });
  }
  if (d.csExhp){
    const [i, sg] = d.csExhp.split(':').map(Number);
    const n = Math.abs(parseInt((document.querySelector('#cs-root [data-cs-amt]') || {}).value, 10) || 1);
    return csEdit('Companion HP', p => { const x = p.extras[i]; if (x) x.hp = Math.max(0, Math.min(x.hpMax || 0, (x.hp || 0) + sg * n)); }, CS_QUIET);
  }
  if (d.csExdel != null) return csEdit('Removed a companion', p => { p.extras = (p.extras || []).filter((x, i) => i !== +d.csExdel); });
  if (d.cs === 'addxp'){
    const n = parseInt((document.querySelector('#cs-root [data-cs-xp]') || {}).value, 10) || 0;
    if (!n) return;
    return csEdit((n > 0 ? 'Gained ' : 'Lost ') + Math.abs(n) + ' XP', p => {
      const before = +p.xp || 0; p.xp = Math.max(0, before + n);
      const lv = p.level || 1;
      if (lv < 20 && before < CS_XP[lv] && p.xp >= CS_XP[lv] && typeof showToast === 'function') showToast(p.name + ' can reach level ' + (lv + 1) + ' — Level up');
    });
  }
  if (typeof csSpellsClick === 'function' && csSpellsClick(e, t, d, pc)) return;
  if (typeof csItemClick === 'function' && csItemClick(d, pc)) return;
  if (typeof csInventoryClick === 'function' && csInventoryClick(e, t, d, pc)) return;
}
// A bow uses an arrow, a crossbow a bolt, a sling a bullet, a blowgun a needle.
// What changes this weapon's damage roll for this character.
function csDamageOpts(pc, a, twoHands){
  const sh = pc.sheet || {}, props = a.props || [];
  const melee = !a.spell && !(props.includes('A')) && !/^Unarmed/.test(a.name);
  const ed = (pc.build && pc.build.edition) || pc.rules || '2024';
  return {
    extraDice: melee ? (sh.critExtraDice || 0) : 0,
    gwf: sh.greatWeaponFighting && melee && (props.includes('2H') || twoHands) ? ed : null,
    add: sktRageBonus(pc, a) ? [{ n: sktRageBonus(pc, a), label: 'rage' }] : [],
  };
}
function csAmmoFor(a){
  const n = String(a.name || '').toLowerCase();
  return /crossbow/.test(n) ? /bolt/ : /bow/.test(n) ? /arrow/ : /sling/.test(n) ? /bullet/ : /blowgun/.test(n) ? /needle/ : null;
}
function csAmmoLeft(pc, a){
  const re = csAmmoFor(a); if (!re) return '';
  const n = csItems(pc).filter(x => re.test(String(x.name).toLowerCase())).reduce((t, x) => t + (x.qty || 1), 0);
  return n + ' ' + (re.source === 'arrow' ? 'arrows' : re.source + 's') + (!sktAmmoOn() ? ' (not counted)' : ' left');
}
function csSpendAmmo(pc, a){
  if (CS.readOnly || !sktAmmoOn() || !(a.props || []).includes('A')) return;
  const re = csAmmoFor(a); if (!re) return;
  const items = csItems(pc), at = items.findIndex(x => re.test(String(x.name).toLowerCase()) && (x.qty || 1) > 0);
  if (at < 0){ if (typeof showToast === 'function') showToast('No ammunition for the ' + a.name + ' in the inventory'); return; }
  csItemsEdit('Used ammunition', l => { const x = l[at]; if (!x) return; x.qty = (x.qty || 1) - 1; if (x.qty <= 0) l.splice(at, 1); });
}
// A custom skill (D&D Beyond's "Custom Skills"): an ability, a proficiency
// level and a bonus.
function csCustomSkillVal(pc, s){
  const pb = (pc.sheet || {}).profBonus || 2;
  return csMod((pc.abilities || {})[s.ab || 'str']) + Math.floor((+s.prof || 0) * pb) + (parseInt(s.bonus, 10) || 0);
}
function csCustomSkillsHtml(pc){
  const ab = v => '<select class="cb-sel" data-cs-cskill="ab" aria-label="Ability">' + Object.keys(CS_AB).map(k => '<option value="' + k + '"' + (v === k ? ' selected' : '') + '>' + k.toUpperCase() + '</option>').join('') + '</select>';
  const pr = v => '<select class="cb-sel" data-cs-cskill="prof" aria-label="Proficiency">' + [['0', 'None'], ['0.5', 'Half'], ['1', 'Proficient'], ['2', 'Expertise']].map(([x, l]) => '<option value="' + x + '"' + (String(+v || 0) === x ? ' selected' : '') + '>' + l + '</option>').join('') + '</select>';
  return '<h5>Custom skills</h5><div class="cb-dim">A skill the rules don’t have — a craft, a homebrew skill. It rolls like any other.</div>'
    + (pc.customSkills || []).map((s, i) => '<div class="cs-ovrow cs-cskill" data-cs-cskill-i="' + i + '"><input data-cs-cskill="name" value="' + csE(s.name || '') + '" maxlength="40" aria-label="Skill name">'
      + ab(s.ab) + pr(s.prof) + '<input type="number" step="1" data-cs-cskill="bonus" value="' + (parseInt(s.bonus, 10) || 0) + '" aria-label="Bonus"><button class="btn small" data-cs-cskilldel="' + i + '" aria-label="Remove">✕</button></div>').join('')
    + '<button class="btn small" data-cs="cskilladd">+ Custom skill</button>';
}
// Initiative as the sheet has it — in Wild Shape, on the beast's Dexterity.
function csInitOf(pc){
  const v = pc.init ?? csMod((pc.abilities || {}).dex), W = typeof sktWildStats === 'function' ? sktWildStats(pc) : null;
  return W ? W.init(v) : v;
}
function csRollFor(pc, what, e){
  const W = typeof sktWildStats === 'function' ? sktWildStats(pc) : null;
  const sh = pc.sheet || {}, ab = pc.abilities || {}, pb = sh.profBonus || 2;
  const [kind, k] = what.split(':');
  if (kind === 'init'){
    csRollD20('Initiative', csInitOf(pc), e, 'init', r => {
      // In a fight: the combat card takes the roll.
      const ci = (typeof _findCombatantForPartyMember === 'function') ? _findCombatantForPartyMember(pc) : -1;
      if (ci >= 0 && !CS.readOnly){
        state.combatants[ci] = Object.assign({}, state.combatants[ci], { initiative: r.total });
        save(); try { panelDefs.combat && panelDefs.combat._render && panelDefs.combat._render(); } catch(_){}
        if (typeof showToast === 'function') showToast(pc.name + "'s initiative is " + r.total + ' on the Combat Tracker');
      }
    });
  }
  else if (kind === 'ab') csRollD20(CS_AB[k] + ' check', csMod((W ? W.ab : ab)[k]) + (+sh.checkBonus || 0), e, 'abcheck:' + k);
  else if (kind === 'save'){ const v = sh.saves && sh.saves[k] != null ? sh.saves[k] : csMod(ab[k]) + ((sh.saveProf || []).includes(k) ? pb : 0); csRollD20(CS_AB[k] + ' save', W ? W.save(k, v) : v, e, 'save:' + k); }
  else if (kind === 'skill'){ const v = csSkillVal(sh, k) != null ? csSkillVal(sh, k) : csMod(ab[CS_SKILLS[k][1]]); csRollD20(CS_SKILLS[k][0], W ? W.skill(k, v) : v, e, 'check:' + k); }
  else if (kind === 'cskill'){ const s = (pc.customSkills || [])[+k]; if (s) csRollD20(s.name || 'Custom skill', csCustomSkillVal(pc, s), e, 'abcheck:' + (s.ab || 'str')); }
  csRender();
}
function csOnChange(e){
  if (!CS) return;
  const t = e.target, d = t.dataset, pc = csPc(); if (!pc) return;
  if ('csDtype' in d){ CS.dtype = t.value; return; }
  if ('csCastlvl' in d){ CS.castLvl = Object.assign({}, CS.castLvl, { [d.csCastlvl]: +t.value }); csRender(); return; }
  if ('csIlvlsel' in d){ CS.iLvl = Object.assign({}, CS.iLvl, { [d.csIlvlsel]: +t.value }); csRender(); return; }
  if ('csTheme' in d && !CS.readOnly) return csEdit('Sheet colour', p => { p.theme = t.value; }, CS_QUIET);
  if ('csCskill' in d && !CS.readOnly){
    const i = +((t.closest('[data-cs-cskill-i]') || {}).dataset || {}).csCskillI, k = d.csCskill;
    const v = k === 'name' ? t.value.slice(0, 40) : k === 'ab' ? t.value : k === 'prof' ? +t.value : (parseInt(t.value, 10) || 0);
    return csEdit('Custom skill', p => { const l = (p.customSkills || []).slice(); if (!l[i]) return; l[i] = Object.assign({}, l[i], { [k]: v }); p.customSkills = l; }, CS_QUIET);
  }
  if (CS.readOnly) return;
  if ('csPooln' in d){
    const i = +d.csPooln, v = parseInt(t.value, 10);
    return csEdit('Used a feature', p => { const r = p.resources[i]; if (r && v >= 0) r.current = Math.min(r.max || 0, v); }, CS_QUIET);
  }
  if ('csAddcond' in d){ if (t.value) csEdit('Condition', () => panelDefs.party._toggleCondition(csIdx(), t.value), CS_QUIET); return; }
  if ('csHand' in d) return csEdit('Main hand: ' + t.value, p => { p.mainHand = t.value; }, CS_QUIET);
  // The infusion is picked as the rage begins; changing it after is a Bonus Action.
  if ('csCleaver' in d){
    const was = (pc.active || {})['Elemental Cleaver'] || '';
    if (was && t.value && CS.embed && typeof paMarkEcon === 'function') paMarkEcon('bonus');
    return csEdit('Elemental Cleaver: ' + (t.value || 'none'), p => { const a = Object.assign({}, p.active); if (t.value) a['Elemental Cleaver'] = t.value; else delete a['Elemental Cleaver']; p.active = Object.keys(a).length ? a : null; }, CS_QUIET);
  }
  if ('csStateopt' in d) return csEdit(d.csStateopt + ': ' + t.value, p => { p.active = Object.assign({}, p.active, { [d.csStateopt + ':opt']: t.value }); }, CS_QUIET);
  if (typeof csSpellsChange === 'function' && csSpellsChange(e, t, d, pc)) return;
  if (typeof csInventoryChange === 'function' && csInventoryChange(e, t, d, pc)) return;
}
// Typing: saved as it goes, no redraw, so the box keeps the caret.
function csOnInput(e){
  if (!CS) return;
  const t = e.target, d = t.dataset, pc = csPc(); if (!pc) return;
  if (CS.readOnly && !('csSpq' in d)) return;
  if ('csNotes' in d){ pc.playerNotes = t.value; csSaveSoon(); return; }
  if (d.csDetail){
    pc.sheet = pc.sheet || {};
    pc.sheet.details = Object.assign({}, pc.sheet.details, { [d.csDetail]: t.value });
    if (pc.build) pc.build.details = Object.assign({}, pc.build.details, { [d.csDetail]: t.value });
    csSaveSoon(); return;
  }
  if ('csSpq' in d){
    CS.spQ = t.value; clearTimeout(CS._spT);
    CS._spT = setTimeout(() => { if (!CS) return; const at = t.selectionStart; csRender();
      const q = document.querySelector('#cs-root [data-cs-spq]'); if (q){ q.focus(); try { q.setSelectionRange(at, at); } catch(_){} } }, 200);
    return;
  }
  if (typeof csInventoryInput === 'function') csInventoryInput(e, t, d, pc);
}
let _csSaveT = null;
function csSaveSoon(){ clearTimeout(_csSaveT); _csSaveT = setTimeout(() => save(), 400); }

// ── Spells ───────────────────────────────────────────────────────────────────
// Slots to spend, every spell the character has by level with what it does,
// a Cast button that spends the slot (at a higher level if wanted) and starts
// concentration, and — for a character made in the builder — preparing and
// unpreparing on the sheet, the way D&D Beyond does it.
// A spell's text as D&D Beyond shows it: what it does, then casting it with a
// higher-level slot ("Using a Higher-Level Spell Slot", "Cantrip Upgrade"),
// which the sheet left off.
function csSpellText(s){
  if (!s || typeof sktRulesText !== 'function') return '';
  const h = s.entriesHigherLevel || s.higher;
  return sktRulesText(s.entries) + (h ? '\n\n' + sktRulesText(h) : '');
}
// The edition a character plays by, and the one they use a spell from.
function csOwnEd(pc){ return (pc && ((pc.build && pc.build.edition) || pc.rules)) || '2024'; }
function csSpellEd(pc, name){ const m = pc && pc.spellEd; return (m && (m[name] === '2014' || m[name] === '2024')) ? m[name] : csOwnEd(pc); }
// Whether a spell is printed in both books (both editions' rules loaded).
function csSpellInBoth(name){
  if (!(CS && CS.R && CS.R2 && typeof sktRulesSpell === 'function')) return false;
  const a = sktRulesSpell(CS.R, name), b = sktRulesSpell(CS.R2, name);
  // (a 2024 spell copied into the 2014 rules is one spell, not two)
  return !!(a && b && !a.from2024 && !b.from2024);
}
const csEdLabel = ed => ed === '2014' ? 'Legacy (2014)' : '2024';
// On the row: a tag when the character uses the other book's version.
function csSpellVerTag(pc, n){
  const own = CS && CS.R && typeof sktRulesSpell === 'function' ? sktRulesSpell(CS.R, n) : null;
  if (own && own.from2024) return '<i class="cs-tag cs-tag-ver" title="From the 2024 Player’s Handbook">2024</i>';
  const ved = csSpellEd(pc, n);
  return csSpellInBoth(n) && ved !== csOwnEd(pc) ? '<i class="cs-tag cs-tag-ver" title="The ' + ved + ' version of this spell">' + (ved === '2014' ? 'Legacy' : '2024') + '</i>' : '';
}
// In the opened spell: both versions, the one in use marked, the other a click away.
function csSpellVerHtml(pc, n, ro){
  if (!csSpellInBoth(n)) return '';
  const ved = csSpellEd(pc, n), oed = csOwnEd(pc);
  return '<div class="cs-sp-ver"><span class="cb-dim">Version</span><span class="cb-seg">' + ['2024', '2014'].map(e => ro
      ? (e === ved ? '<button class="on" disabled>' + csEdLabel(e) + '</button>' : '')
      : '<button class="' + (e === ved ? 'on' : '') + '" data-cs-sped="' + csE(n) + '|' + e + '" aria-pressed="' + (e === ved) + '" title="' + (e === ved ? 'In use' : 'Use the ' + e + ' version') + '">' + csEdLabel(e) + '</button>').join('') + '</span>'
    + (ved !== oed ? '<span class="cb-dim">This character plays by ' + oed + '; this spell is the ' + ved + ' version.</span>' : '') + '</div>';
}
function csSpell(name){
  // The character's own homebrew spells first.
  const pc0 = csPc();
  const own = pc0 && pc0.build && (pc0.build.customSpells || []).find(s => s.name === name);
  if (own) return { name: own.name, level: +own.level || 0, school: own.school || '', entries: [own.text || ''],
    time: [{ number: 1, unit: own.time || 'action' }], range: own.range ? { type: 'point', distance: { type: 'feet', amount: +own.range || 0 } } : {},
    duration: [own.concentration ? { type: 'timed', concentration: true, duration: { type: 'minute', amount: 1 } } : { type: 'instant' }],
    concentration: !!own.concentration, ritual: !!own.ritual, custom: true,
    // csSpellDamage reads {@damage …} from the text.
    entriesDamage: own.damage || '' };
  const R = CS && CS.R;
  // The other book's version, where the character chose it.
  if (pc0 && CS.R2 && csSpellEd(pc0, name) !== csOwnEd(pc0) && typeof sktRulesSpell === 'function'){
    const s2 = sktRulesSpell(CS.R2, name); if (s2) return s2;
  }
  const s = R && typeof sktRulesSpell === 'function' ? sktRulesSpell(R, name) : null;
  if (s) return s;
  if (typeof _5eData !== 'undefined' && Array.isArray(_5eData)){
    const n = String(name || '').toLowerCase();
    const d = _5eData.find(x => x.cat === 'spell' && String(x.name).toLowerCase() === n);
    // Homebrew (js/panels/homebrew.js) carries the books' own shape.
    if (d && d._raw && d._raw._src){ const h = d._raw._src; return Object.assign({}, h, { concentration: [].concat(h.duration || []).some(x => x && x.concentration), ritual: !!(h.meta && h.meta.ritual), higher: h.entriesHigherLevel || null }); }
    if (d && d._raw) return { name: d.name, level: d._raw.level, entries: d._raw.entries, time: d._raw.time, range: d._raw.range,
      duration: [].concat(d._raw.duration || []), components: d._raw.components, concentration: [].concat(d._raw.duration || []).some(x => x && x.concentration),
      ritual: !!(d._raw.meta && d._raw.meta.ritual), spellAttack: d._raw.spellAttack, savingThrow: d._raw.savingThrow };
  }
  return null;
}
function csSpellMeta(s){
  if (!s) return '';
  const t = [].concat(s.time || [])[0], r = s.range || {}, du = [].concat(s.duration || [])[0] || {};
  // "8 hours", "10 minutes" (they read "8 hour", "10 minute"), and each way
  // to cast it (Plant Growth: "1 action or 8 hours").
  const timeOf = x => { const u = String(x.unit || '').replace('bonus', 'bonus action'); return x.number + ' ' + u + (+x.number > 1 && /^(minute|hour|round|day|action)$/.test(u) ? 's' : ''); };
  const time = t ? [...new Set([].concat(s.time || []).filter(x => x && x.unit).map(timeOf))].join(' or ') : '';
  // An area from you with its size, as the book's range line has it: "Self
  // (15-ft cone)" — it read "Cone", with no size and no "Self". A distance of
  // one mile is "1 mile".
  const unit = d => d.type === 'miles' ? (+d.amount === 1 ? 'mile' : 'miles') : d.type;
  const AREA = { cone: 1, cube: 1, emanation: 1, sphere: 1, line: 1, radius: 1, hemisphere: 1, cylinder: 1 };
  const range = r.type === 'point' && r.distance ? (r.distance.amount ? r.distance.amount + ' ' + unit(r.distance) : _csTitle(r.distance.type))
    : AREA[r.type] && r.distance && r.distance.amount ? 'Self (' + r.distance.amount + '-' + (r.distance.type === 'miles' ? 'mile' : 'ft') + ' ' + r.type + ')'
    : r.type ? _csTitle(r.type) : '';
  // "Until dispelled" (Arcane Lock read "Permanent"), "… or triggered"
  // (Glyph of Warding); and each of a spell's durations (Control Flames:
  // "Instantaneous or 1 hour", which showed the first alone).
  const durOf = x => x.type === 'timed' && x.duration ? x.duration.amount + ' ' + x.duration.type + (x.duration.amount > 1 ? 's' : '')
    : x.type === 'instant' ? 'Instantaneous'
    : x.type === 'permanent' && (x.ends || []).length ? 'Until ' + x.ends.map(e => ({ dispel: 'dispelled', trigger: 'triggered', discharge: 'discharged' })[e] || e).join(' or ')
    : _csTitle(x.type || '');
  const dur = [...new Set([].concat(s.duration || []).filter(Boolean).map(durOf).filter(Boolean))].join(' or ') || durOf(du);
  const c = s.components || {};
  const comp = [c.v ? 'V' : '', c.s ? 'S' : '', c.m ? 'M' : ''].filter(Boolean).join(', ');
  return [time, range, comp, dur].filter(Boolean).join(' · ');
}
// A spell's damage at a slot level: the first {@damage} in its text, plus
// the {@scaledamage} step for each level above its own.
// Damage text with each damage type in its colour, as the books show them.
const CS_DTYPES = /\b(acid|bludgeoning|cold|fire|force|lightning|necrotic|piercing|poison|psychic|radiant|slashing|thunder)\b/gi;
function csDmgHtml(t){ return csE(t).replace(CS_DTYPES, m => '<span class="dt dt-' + m.toLowerCase() + '">' + m + '</span>'); }
// The first damage roll in a spell's text that is the spell's: not Wish's
// stress, "you take 1d10 necrotic damage per level of that spell" — a button
// that rolled it at a target.
function csSpellDmgMatch(txt){
  const re = /\{@damage ([^}|]+)/g; let m;
  // (nor Web's burning webs: sktIncidentalDmg)
  while ((m = re.exec(txt))) if (!/^[^.]{0,30}?damage per level\b/i.test(txt.slice(m.index + m[0].length, m.index + m[0].length + 50))
    && !(typeof sktIncidentalDmg === 'function' && sktIncidentalDmg(txt, m.index))) return m;
  return null;
}
function csSpellDamage(s, slot){
  if (!s) return '';
  if (s.custom) return s.entriesDamage || '';
  const m = csSpellDmgMatch(JSON.stringify(s.entries || []));
  if (!m) return '';
  let expr = m[1].trim();
  // (a cantrip's dice, by the character's level)
  if (!s.level && s.scalingLevelDice && typeof _sktCantripDice === 'function'){ const me = typeof csPc === 'function' && CS ? csPc() : null; expr = _sktCantripDice(s, +((me || {}).level) || 1) || expr; }
  const up = typeof sktSpellUp === 'function' ? sktSpellUp(s, 0, slot || s.level) : Math.max(0, (slot || s.level) - s.level);
  // Only when the text grows this roll: Ice Knife's first is the piercing
  // shard, and "1d10 + 1d6" at 2nd level put the cold dice on it.
  if (up && typeof sktSpellStep === 'function'){
    const after = JSON.stringify(s.entries || []).slice(m.index + m[0].length).slice(0, 40);
    const ty = (new RegExp('^[^a-z]*(' + SKT_DMG_TYPE_RE.source + ')\\b', 'i').exec(after) || [])[1] || (s.damageInflict || [])[0] || '';
    const st = sktSpellStep(s, 0, ty);
    if (st){ const a = /^(\d+)d(\d+)$/.exec(st), bm = /^(\d+)d(\d+)(.*)$/.exec(expr);
      expr = a && bm && a[2] === bm[2] ? (+bm[1] + up * +a[1]) + 'd' + bm[2] + bm[3] : expr + (a ? ' + ' + (up * +a[1]) + 'd' + a[2] : ''); }
  }
  // A bonus to one school's spell damage (the Evoker's Empowered Evocation).
  { const pc = typeof csPc === 'function' && CS ? csPc() : null, sd = pc && pc.sheet && pc.sheet.schoolDamage;
    if (sd && sd[s.school]) expr += (sd[s.school] > 0 ? '+' : '') + sd[s.school];
    // "1d8 plus your spellcasting ability modifier" (Spiritual Weapon, 2024
    // Flame Blade, Mordenkainen's Sword, Conjure Fey): the modifier with the
    // dice. It read "1d8 force".
    const tail = JSON.stringify(s.entries || []).slice(m.index + m[0].length, m.index + m[0].length + 90);
    const sh = pc && pc.sheet;
    if (sh && /^[^}]*\}[^.]{0,60}?(?:\+|plus) your spellcasting ability modifier/i.test(tail)){
      const mod = (parseInt(sh.spellAtkBonus, 10) || 0) - (+sh.profBonus || 0);
      if (mod) expr += (mod > 0 ? '+' : '') + mod;
    } }
  return expr;
}
// The type of a spell's damage roll: the word after its dice in the text
// ("{@damage 3d10} lightning damage"), or the one type the spell deals. None
// for a spell whose type is chosen (Chromatic Orb). A levelled spell's damage
// read "3d10" with no type, and was rolled that way — a cantrip's said
// "2d6 psychic" — so the DM's screen had no type to resist.
function csSpellDamageType(s){
  if (!s || s.custom) return '';
  const txt = JSON.stringify(s.entries || []), m = csSpellDmgMatch(txt);
  if (!m) return '';
  const after = txt.slice(m.index + m[0].length).slice(0, 40);
  const ty = (new RegExp('^[^a-z]*(' + SKT_DMG_TYPE_RE.source + ')\\b', 'i').exec(after) || [])[1];
  if (ty) return ty.toLowerCase();
  const inf = [].concat(s.damageInflict || []);
  return inf.length === 1 ? String(inf[0]).toLowerCase() : csSpellTypePick(s);
}
// A spell whose damage type the caster chooses (Chromatic Orb: "Choose Acid,
// Cold, Fire, Lightning, Poison, or Thunder"; Dragon's Breath, Sorcerous
// Burst, Spirit Shroud): the types it offers, or [] when the book gives one.
// Not Chaos Bolt, whose d8s say which. Jerry's Orb went to the DM as "11",
// no type to resist (2026-12-27).
function csSpellTypes(s){
  if (s && s.xtypes) return s.xtypes;   // (a feature's extra damage: csXdmgAs)
  if (!s || s.custom || s.name === 'Chaos Bolt') return [];
  const txt = JSON.stringify(s.entries || []), m = csSpellDmgMatch(txt);
  if (!m) return [];
  if (new RegExp('^[^a-z]*(' + SKT_DMG_TYPE_RE.source + ')\\b', 'i').test(txt.slice(m.index + m[0].length).slice(0, 40))) return [];
  if (s.name === 'Absorb Elements') return ['acid', 'cold', 'fire', 'lightning', 'thunder'];   // (the triggering damage's)
  const inf = [...new Set([].concat(s.damageInflict || []).map(t => String(t).toLowerCase()))];
  return inf.length > 1 ? inf.sort() : [];
}
// The type this character last chose for it (pc.spType), '' until they have.
function csSpellTypePick(s, p){
  const pc = p || (CS ? csPc() : null), v = pc && s && (pc.spType || {})[s.name];
  return v && csSpellTypes(s).includes(v) ? v : '';
}
// An attack cantrip's damage in the chosen type: Sorcerous Burst's was saved
// as "1d8 acid", the first on its list, whatever the sorcerer chose.
function sktSpellTyped(pc, a, expr){
  if (!a || !a.spell || a.name !== 'Sorcerous Burst') return String(expr || '');
  const v = ((pc || {}).spType || {})[a.name] || '';
  return String(expr || '').replace(/\s*[a-z]{3,}\s*$/i, '') + (v ? ' ' + v : '');
}
// Beside its damage button: the types while it's asking, else a button to change it.
function csTypeUi(s){
  const types = CS.readOnly ? [] : csSpellTypes(s); if (!types.length) return '';
  const pick = csSpellTypePick(s);
  if (CS.typeAsk && CS.typeAsk.n === s.name) return '<span class="cs-types" role="group" aria-label="' + csE(s.name) + ': the damage type">'
    + types.map(t => '<button class="btn small' + (t === pick ? ' active' : '') + '" data-cs-sptype="' + csE(s.name + ':' + t) + '">' + csDmgHtml(t) + '</button>').join('') + '</span>';
  return pick ? '<button class="btn small ghost" data-cs-sptypeask="' + csE(s.name) + '" title="Choose another damage type">Type ▾</button>' : '';
}
// A spell's damage rolled at a level: each of its rolls on its own line, each
// with its type (Flame Strike's fire and its radiant), so each meets the
// target's resistances. After a natural 20 on its attack, the dice doubled —
// a weapon's were, a Chromatic Orb's or a Scorching Ray's never.
function csRollSpellDmg(s, lvl){
  const isAtk = (s.spellAttack || []).length > 0, k = CS.spCrit;
  const crit = isAtk && !!k && (!k.n || k.n === s.name);
  if (isAtk) CS.spCrit = null;
  const parts = csSpellDamageParts(s, lvl), nm = s.name + (lvl > s.level ? ' (level ' + lvl + ')' : '') + (crit ? ' (crit)' : '');
  // 2024 Chromatic Orb: "If you roll the same number on two or more of the
  // d8s, the orb leaps to a different target".
  const leaps = /same number on two or more/i.test(JSON.stringify(s.entries || []));
  if (parts.length > 1) parts.forEach(x => csRollDamage(nm + (x.type ? ' — ' + x.type : ''), x.dice + (x.type ? ' ' + x.type : ''), crit));
  else csRollDamage(nm, csSpellDamageTyped(s, lvl), crit, leaps ? { leap: lvl } : null);
}
// A spell's damage rolls at a slot level, each with its type: one, or the
// ones dealt together — Flame Strike's "5d6 Fire damage and 5d6 Radiant
// damage", Ice Storm's, Meteor Swarm's. Only the first was rolled, half of
// Flame Strike. A second roll counts when the text joins it to the first
// with "and" / "plus" in the same sentence (not Wall of Thorns' second
// sentence, nor Spirit Guardians' "or"). `forSave`: the roll its saves take
// — Ice Knife's burst (2d6 cold), not the shard's attack (1d10 piercing).
function csSpellDamageParts(s, slot, forSave){
  if (!s) return [];
  if (s.custom) return s.entriesDamage ? [{ dice: s.entriesDamage, type: '' }] : [];
  const txt = JSON.stringify(s.entries || []);
  let from = 0;
  if (forSave && (s.spellAttack || []).length){ const k = txt.search(/saving throw/i); if (k > 0) from = k; }
  const re = /\{@damage ([^}|]+)[^}]*\}/g; re.lastIndex = from;
  const raw = []; let m, end = -1;
  while ((m = re.exec(txt))){
    if (/^[^.]{0,30}?damage per level\b/i.test(txt.slice(m.index + m[0].length, m.index + m[0].length + 50))) continue;
    if (typeof sktIncidentalDmg === 'function' && sktIncidentalDmg(txt, m.index)) continue;
    // (not one that comes later: Vitriolic Sphere's "another 5d4 … at the
    // end of its next turn", Melf's Acid Arrow's, Delayed Blast Fireball's
    // "the damage increases by 1d6 whenever")
    if (raw.length){ const gap = txt.slice(end, m.index), next = txt.slice(m.index + m[0].length, m.index + m[0].length + 60);
      if (gap.length > 40 || /[.;]/.test(gap) || !/\b(and|plus|as well as)\b/i.test(gap) || /\b(another|increases?)\b/i.test(gap)
          || /\b(at the (?:end|start) of|whenever|next turn)\b/i.test(next)) break; }
    // (for the saves, not a weapon's "1d4 extra damage" — Enlarge/Reduce's:
    // a failed save dealt it as though the spell did)
    if (forSave && (/^[^.]{0,20}?\b(?:extra|less) damage\b/i.test(txt.slice(m.index + m[0].length, m.index + m[0].length + 40))
        || /\b(?:extra|subtract)\s*$/i.test(txt.slice(Math.max(0, m.index - 12), m.index)))) continue;
    end = m.index + m[0].length;
    const ty = (new RegExp('^[^a-z]*(' + SKT_DMG_TYPE_RE.source + ')\\b', 'i').exec(txt.slice(end, end + 40)) || [])[1];
    raw.push({ dice: m[1].trim(), type: ty ? ty.toLowerCase() : '' });
  }
  if (!raw.length) return [];
  // One roll, from the start: as it always was (its own growth and bonus).
  if (raw.length === 1 && !from) return [{ dice: csSpellDamage(s, slot), type: raw[0].type || csSpellDamageType(s) }];
  const up = typeof sktSpellUp === 'function' ? sktSpellUp(s, 0, slot || s.level) : Math.max(0, (slot || s.level) - s.level);
  // The save's own roll, past an attack's (Bigby's Hand's Grasping Hand after
  // its Clenched Fist): the step of its own die, not the attack's — 4d6 at
  // 6th grew by 2d8.
  const hiSteps = from ? [...JSON.stringify(s.higher || s.entriesHigherLevel || []).matchAll(/\{@scaledamage [^|]+\|[^|]+\|([^}|]+)/g)].map(q => q[1].trim()) : [];
  const stepOf = (x, i) => { const die = (/d(\d+)/.exec(x.dice) || [])[1], own = die && hiSteps.find(st => (/d(\d+)/.exec(st) || [])[1] === die); return own || sktSpellStep(s, from ? 0 : i, x.type); };
  return raw.map((x, i) => ({ dice: up && typeof sktSpellStepped === 'function' ? sktSpellStepped(x.dice, stepOf(x, i), typeof sktSpellUp === 'function' ? sktSpellUp(s, from ? 0 : i, slot || s.level) : up) : x.dice, type: x.type }));
}
// A spell's damage at a slot level with its type(s), as it's shown.
function csSpellDamageTyped(s, slot){
  const parts = csSpellDamageParts(s, slot);
  if (parts.length > 1) return parts.map(x => x.dice + (x.type ? ' ' + x.type : '')).join(' + ');
  const d = csSpellDamage(s, slot); if (!d) return '';
  const ty = csSpellDamageType(s);
  return ty && !new RegExp('\\b' + ty + '\\b', 'i').test(d) ? d + ' ' + ty : d;
}
// The temporary hit points a spell gives its caster, at a slot level (False
// Life's "2d4 + 4", 5 more a slot level). Armor of Agathys: with its switch.
function csSpellTemp(s, slot){
  if (!s || /^(Armor of Agathys|Guardian of Nature)$/.test(s.name)) return '';
  const flat = x => JSON.stringify(x || []).replace(/\{@variantrule ([^|}]+)[^}]*\}/g, '$1');
  const m = /\byou gain (?:\{@dice ([^}|]+)\}|(\d+)) temporary hit points/i.exec(flat(s.entries)); if (!m) return '';
  const up = Math.max(0, (slot || s.level) - s.level), h = up ? /\b(\d+) additional temporary hit points for each/i.exec(flat(s.higher)) : null, more = h ? up * +h[1] : 0;
  if (m[2]) return String(+m[2] + more);
  const d = /^(\d*d\d+)(?:\s*\+\s*(\d+))?$/.exec(m[1].trim()); return d ? d[1] + ((+d[2] || 0) + more ? ' + ' + ((+d[2] || 0) + more) : '') : '';
}
function csTempBtn(s, at, name, item){
  const t = at && !CS.readOnly ? csSpellTemp(s, at) : '';
  return t ? '<button class="btn small cs-heal" data-cs-sptemp="' + csE(name) + '"' + (item ? ' data-cs-ilvl="' + at + '"' : '') + ' title="Roll its temporary hit points and take them">Temp HP ' + csE(t) + '</button>' : '';
}
// A healing spell's dice at a slot level: {@dice} where the text says hit
// points are regained, plus the {@scaledice} step above its level, plus the
// caster's spellcasting modifier when the text adds it.
function csSpellHeal(s, slot, mod){
  if (!s) return '';
  const txt = JSON.stringify(s.entries || []);
  // "regain", or "restore": Aura of Vitality's "restore 2d6 Hit Points",
  // Healing Spirit's, and Heal's "restoring 70 Hit Points" — none of which
  // had a heal button. A fixed amount is the heal (not a berry's single
  // point: Goodberry's is eating one, not the casting).
  // The dice the healing is ("regains a number of Hit Points equal to 2d8"),
  // not any roll in the text: Prismatic Spray's 1d8 for a colour, Wish's
  // stress, Reincarnate's d100 had heal buttons.
  const m = /\b(?:regains?|restor(?:e|es|ing))\b[^.]{0,70}?\{@dice ([^}|]+)\}/i.exec(txt);
  let expr;
  if (m) expr = m[1].trim();
  else {
    const f = /\b(?:regains?|restor(?:es|ing|e))\s+(\d+)\s+(?:\{@variantrule )?hit points?/i.exec(txt);
    if (!f || +f[1] < 2) return '';
    expr = f[1];
  }
  const sc = /\{@scaledice [^|]+\|[^|]+\|([^}|]+)/.exec(JSON.stringify(s.higher || []));
  const up = typeof sktSpellUp === 'function' ? sktSpellUp(s, 0, slot || s.level) : Math.max(0, (slot || s.level) - s.level);
  if (sc && up){
    const st = /^(\d+)d(\d+)$/.exec(sc[1].trim()), bm = /^(\d+)d(\d+)(.*)$/.exec(expr);
    if (st && bm && st[2] === bm[2]) expr = (+bm[1] + up * +st[1]) + 'd' + bm[2] + bm[3];
    // (a fixed amount grows by a fixed step: Heal's 10 a slot level)
    else if (/^\d+$/.test(expr) && /^\d+$/.test(sc[1].trim())) expr = String(+expr + up * +sc[1].trim());
  }
  // (2014 Heal says it in words: "increases by 10 for each slot level above 6th")
  else if (up && /^\d+$/.test(expr)){
    const w = /increases by (\d+) for each (?:spell )?slot level/i.exec(JSON.stringify(s.higher || []));
    if (w) expr = String(+expr + up * +w[1]);
  }
  // The modifier when it's added to these dice ("2d8 plus your spellcasting
  // ability modifier") — not Healing Spirit's "1 + your spellcasting ability
  // modifier" times it can heal.
  if (m && mod && new RegExp('\\{@dice ' + m[1].replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '[^}]*\\}\\s*(?:\\+|plus)\\s*your spellcasting ability modifier', 'i').test(txt)) expr += (mod >= 0 ? '+' : '') + mod;
  return expr;
}
// The casting ability: the sheet's, or for a character brought in from a PDF
// (which has none) the class's.
const CS_CAST_AB = { artificer: 'int', bard: 'cha', cleric: 'wis', druid: 'wis', paladin: 'cha', ranger: 'wis', sorcerer: 'cha', warlock: 'cha', wizard: 'int' };
function csSpellAbility(pc){
  const sh = pc.sheet || {};
  if (sh.spellAbility) return sh.spellAbility;
  const cls = String(pc.cls || sh.class || '').toLowerCase().split(/[\s/,]+/).find(c => CS_CAST_AB[c]);
  return cls ? CS_CAST_AB[cls] : '';
}
// An attack bonus as the table says it: "+7", not "7".
function csAtkText(v){
  const n = parseInt(v, 10);
  return v == null || v === '' ? '' : isNaN(n) ? String(v) : csSigned(n);
}
const CS_ORD = ['Cantrips', '1st level', '2nd level', '3rd level', '4th level', '5th level', '6th level', '7th level', '8th level', '9th level'];
// opt.time: only the spells cast with one of those ('action', 'bonus',
// 'reaction'), the slots above them, and nothing else (Act and React).
function csSpellsHtml(pc, opt){
  opt = opt || {};
  const sh = pc.sheet || {}, ro = CS.readOnly;
  const slots = sh.spellSlots || {};
  const lvls = Object.keys(slots).map(Number).filter(l => (slots[l].total || 0) > 0).sort((a, b) => a - b);
  let h = '';
  if (sh.spellSaveDc && !opt.time) h += '<div class="cs-spellhead"><div class="cs-box"><span>Ability</span><b>' + csE(String(csSpellAbility(pc) || '').toUpperCase() || '—') + '</b></div>'
    + '<div class="cs-box"><span>Save DC</span><b>' + sh.spellSaveDc + '</b></div>'
    + '<button class="cs-box" data-cs-spatk="1"><span>Spell attack</span><b>' + csE(csAtkText(sh.spellAtkBonus)) + '</b></button></div>';
  // How many are prepared against how many may be (a builder character).
  if (pc.build && CS.R && typeof sktBuildSpellcasting === 'function' && !opt.time){
    const sc = sktBuildSpellcasting(pc.build, CS.R, sktBuildAbilities(pc.build, CS.R));
    (sc && (sc.classes || [{ primary: true, sc, cls: pc.build.cls }]) || []).forEach(x => {
      const lst = x.primary ? pc.build : (x.entry || {}), want = x.sc.prepared || x.sc.known;
      if (!want) return;
      const have = sktPickedSpells(pc.build, CS.R, lst.spells).length;
      h += '<div class="cs-prepcount' + (have < want ? ' short' : '') + '">' + csE(_csTitle(x.cls)) + ': ' + (x.sc.prepared ? 'prepared' : 'known') + ' <b>' + have + ' / ' + want + '</b>'
        + (have < want && !CS.readOnly ? ' — <button class="cs-linkbtn" data-cs="manage">choose ' + (want - have) + ' more</button>' : '') + '</div>';
    });
  }
  if (lvls.length) h += '<div class="cs-slots">' + lvls.map(l => {
    const s = slots[l];
    return '<div class="cs-slot"><span>' + CS_ORD[l] + (typeof sktSlotPactTag === 'function' ? sktSlotPactTag(s) : (s.pact ? ' (pact)' : '')) + '</span><span class="cs-pips">'
      + Array.from({ length: s.total }, (_, n) => '<button class="cs-pip slot' + (n < (s.total - (s.expended || 0)) ? ' on' : '') + '" data-cs-slot="' + l + ':' + n + '"' + (ro ? ' disabled' : ' title="' + (n < (s.total - (s.expended || 0)) ? 'Used one? Tap' : 'Got one back? Tap') + '"') + ' aria-label="Level ' + l + ' slot ' + (n + 1) + '"></button>').join('')
      + '</span></div>';
  }).join('') + '</div>';
  // Where each spell comes from, for the labels.
  const from = {};
  (sh.alwaysPrepared || []).forEach(n => { from[n] = 'Always prepared'; });
  (sh.featSpells || []).forEach(g => g.spells.forEach(n => { from[n] = g.feat; }));
  if (sh.speciesSpells) sh.speciesSpells.spells.forEach(n => { from[n] = 'Species'; });
  // (an imported character's species spells too: sktSpeciesFreeDaily)
  const daily = new Set([].concat(...(sh.featSpells || []).map(g => g.daily || []), typeof sktSpeciesFreeDaily === 'function' ? sktSpeciesFreeDaily(pc) : (sh.speciesSpells && sh.speciesSpells.daily) || []));
  // Which of those come back on a short rest as well (Aberrant Dragonmark).
  const shortFree = new Set([].concat(...(sh.featSpells || []).map(g => g.short || []), (sh.speciesSpells && sh.speciesSpells.short) || []));
  const arcLv = {}; Object.keys(sh.arcanum || {}).forEach(lv => { arcLv[sh.arcanum[lv]] = lv; from[sh.arcanum[lv]] = 'Mystic Arcanum'; });
  const all = [...new Set(sh.spells || [])];
  // Always-prepared spells the rules give now but a record saved before they
  // did lacks: a 2024 ranger's Hunter's Mark, a druid's Speak with Animals.
  // Shown, not written back: rebuilding the record could undo hand edits.
  if (pc.build && CS.R && typeof sktBuildAlwaysPrepared === 'function')
    sktBuildAlwaysPrepared(pc.build, CS.R).forEach(n => { if (!all.includes(n)) all.push(n); if (!from[n]) from[n] = 'Always prepared'; });
  // A wizard casts the rituals in the spellbook without preparing them: they
  // are listed with only the ritual to cast.
  const ritualOnly = new Set();
  (sh.spellbook || []).forEach(n => { const s = csSpell(n); if (s && s.ritual && !all.includes(n)){ all.push(n); ritualOnly.add(n); from[n] = 'Spellbook · ritual only'; } });
  if (opt.time){
    const want = all.filter(n => !ritualOnly.has(n) && [].concat((csSpell(n) || {}).time || []).some(x => x && opt.time.includes(x.unit)));
    if (!want.length) return '';
    all.length = 0; all.push(...want);
  }
  if (!all.length) h += '<div class="cb-dim">No spells.</div>';
  // D&D Beyond's level pills and search.
  const lvSet = [...new Set(all.map(n => { const s = csSpell(n); return s ? +s.level || 0 : 0; }))].sort((a, b) => a - b);
  if (all.length > 4 && !opt.time) h += '<div class="cs-spfilter"><span class="cb-seg">' + ['all'].concat(lvSet).map(v => '<button class="' + (String(CS.spLv ?? 'all') === String(v) ? 'on' : '') + '" data-cs-splv="' + v + '">' + (v === 'all' ? 'All' : v === 0 ? 'Cantrips' : CS_ORD[v].replace(' level', '')) + '</button>').join('') + '</span>'
    + '<input data-cs-spq placeholder="Search…" value="' + csE(CS.spQ || '') + '"></div>';
  const names = all.filter(n => { const s = csSpell(n), l = s ? +s.level || 0 : 0;
    return opt.time || (CS.spLv == null || CS.spLv === 'all' || +CS.spLv === l) && (!CS.spQ || n.toLowerCase().includes(CS.spQ.toLowerCase())); });
  const by = {};
  names.forEach(n => { const s = csSpell(n); const l = s ? +s.level || 0 : 0; (by[l] = by[l] || []).push({ n, s }); });
  Object.keys(by).map(Number).sort((a, b) => a - b).forEach(l => {
    h += '<h4>' + CS_ORD[l] + '</h4>' + by[l].sort((a, b) => a.n.localeCompare(b.n)).map(({ n, s }) => {
      const open = CS.open['sp:' + n];
      const tags = (s && s.concentration ? '<i class="cs-tag" title="Concentration">C</i>' : '') + (s && s.ritual ? '<i class="cs-tag" title="Ritual">R</i>' : '') + csSpellVerTag(pc, n);
      const ver = csSpellVerHtml(pc, n, ro);
      const avail = l ? lvls.filter(x => x >= l && (slots[x].total - (slots[x].expended || 0)) > 0) : [];
      const at = avail.includes(+(CS.castLvl || {})[n]) ? +CS.castLvl[n] : (avail[0] || l);
      const cast = ro ? '' : ritualOnly.has(n) ? '<button class="btn small" data-cs-cast="' + csE(n) + ':ritual" title="As a ritual: 10 minutes longer, no slot">Ritual</button>'
        : l === 0 ? '<button class="btn small" data-cs-cast="' + csE(n) + ':0">Cast</button>'
        : (avail.length ? (avail.length > 1 ? '<select class="cb-sel cs-castlvl" data-cs-castlvl="' + csE(n) + '">' + avail.map(x => '<option value="' + x + '"' + (x === at ? ' selected' : '') + '>' + CS_ORD[x] + '</option>').join('') + '</select>' : '')
          + '<button class="btn small" data-cs-cast="' + csE(n) + ':' + at + '">Cast</button>' : csCastUses(pc, n).length ? '' : '<span class="cb-dim">no slots</span>')
          + (!daily.has(n) ? '' : (pc.freeUsed || {})[n]
            ? '<button class="btn small ghost" data-cs-freeback="' + csE(n) + '" title="The free cast is used until a ' + (shortFree.has(n) ? 'short or long' : 'long') + ' rest. Click to give it back.">Free: used</button>'
            : '<button class="btn small" data-cs-cast="' + csE(n) + ':free" title="Once per ' + (shortFree.has(n) ? 'short or long' : 'long') + ' rest without a slot">Free</button>')
          + csCastUses(pc, n).map(({ a, r }) => '<button class="btn small" data-cs-cast="' + csE(n) + ':use"' + (r && (+r.current || 0) >= (a.amount || 1) ? '' : ' disabled')
            + ' title="Without a slot: ' + csE(sktResLabel(pc, a.resource)) + (r ? ', ' + (+r.current || 0) + ' left' : '') + '">' + csE(sktResLabel(pc, a.resource)) + '</button>').join('')
          + (arcLv[n] ? '<button class="btn small" data-cs-cast="' + csE(n) + ':arcanum"' + (((pc.resources || []).find(r => r.name === 'Mystic Arcanum (' + arcLv[n] + 'th)') || {}).current > 0 ? '' : ' disabled') + ' title="Mystic Arcanum: once per long rest">Arcanum</button>' : '')
          + (s && s.ritual ? '<button class="btn small" data-cs-cast="' + csE(n) + ':ritual" title="As a ritual: 10 minutes longer, no slot">Ritual</button>' : '')
          + (l && csConcOnSpell(pc, n) && csRepeatOf(s) ? '<button class="btn small primary" data-cs-cast="' + csE(n) + ':again" title="' + csE(csRepeatOf(s).text) + '">Again</button>' : '');
      const sv = s && (s.savingThrow || [])[0] ? String(s.savingThrow[0]).slice(0, 3).toUpperCase() + ' save DC ' + (sh.spellSaveDc || '?') : '';
      const cantripAtk = !l ? (sh.attacks || []).find(a => a.name === n) : null;
      // A cantrip that's a spell attack (Starry Wisp, Fire Bolt) had its
      // damage here and no roll to hit. Its own attack when it has one, so a
      // crit carries to the damage beside it.
      const atk = s && (s.spellAttack || []).length
        ? (cantripAtk ? '<button class="btn small" data-cs-atk="' + (sh.attacks || []).indexOf(cantripAtk) + '">Attack ' + csE(csAtkText(cantripAtk.atkBonus)) + '</button>'
                      : '<button class="btn small" data-cs-spatk="1" data-cs-spatkn="' + csE(s.name) + '">Attack ' + csE(csAtkText(sh.spellAtkBonus)) + '</button>') : '';
      const dmg = (l || !cantripAtk) && csSpellDamage(s, l) ? '<button class="btn small" data-cs-spdmg="' + csE(n) + '" title="At the slot level chosen beside Cast">' + csDmgHtml(csSpellDamageTyped(s, at)) + '</button>' + csTypeUi(s) : '';
      const scMod = (parseInt(sh.spellAtkBonus, 10) || 0) - (sh.profBonus || 0);
      const heal = l && csSpellHeal(s, at, scMod) ? '<button class="btn small cs-heal" data-cs-spheal="' + csE(n) + '">Heal ' + csE(csSpellHeal(s, at, scMod)) + '</button>' : csTempBtn(s, l && at, n);
      const info = [sv ? '<span class="cs-save">' + csE(sv) + '</span>' : '', atk, dmg, heal,
                    cantripAtk ? '<button class="btn small" data-cs-dmg="' + (sh.attacks || []).indexOf(cantripAtk) + '">' + csDmgHtml(csAtkDmg(pc, cantripAtk, cantripAtk.damage)) + '</button>' + csTypeUi(s) : ''].join('');
      return '<div class="cs-spell"><button class="cs-spell-n" data-cs-open="sp:' + csE(n) + '"><b>' + csE(n) + '</b>' + tags
        + '<span class="cb-dim">' + csE(csSpellMeta(s)) + '</span>' + (from[n] ? '<span class="cs-from">' + csE(from[n]) + '</span>' : '') + '</button>'
        + '<span class="cs-spell-c">' + info + cast + '</span>'
        + (open ? ver + '<div class="cs-feat-t">' + (s ? csE(csSpellText(s)).replace(/\n/g, '<br>')
          : CS.R ? 'This spell isn’t in the rules data here (a newer book, or homebrew).' : 'Loading the rules…') + '</div>' : '') + '</div>';
    }).join('');
  });
  if (opt.time) return h;
  if (csItems(pc).some(csMaybeMagic)) csEnsureMagic();
  const fromItems = csItemSpellsHtml(pc);
  if (fromItems) h = h.replace('<div class="cb-dim">No spells.</div>', '') + fromItems;
  if (!ro) h += csSlotToolsHtml(pc, lvls, slots);
  if (!ro && pc.build) h += csManageSpellsHtml(pc) + csCustomSpellHtml(pc);
  return h;
}
function csCustomSpellHtml(pc){
  const own = pc.build.customSpells || [];
  return '<details class="cs-addcustom"><summary>+ A homebrew spell</summary>'
    + '<div class="cs-add"><input data-cs-csn placeholder="Name" maxlength="40"><select class="cb-sel" data-cs-csl aria-label="Level">' + CS_ORD.map((l, i) => '<option value="' + i + '">' + l + '</option>').join('') + '</select>'
    + '<input data-cs-csd placeholder="Damage, e.g. 3d8 fire" maxlength="30"><label class="cb-inline"><input type="checkbox" data-cs-csc> Concentration</label><label class="cb-inline"><input type="checkbox" data-cs-csr> Ritual</label></div>'
    + '<textarea data-cs-cst rows="2" maxlength="2000" placeholder="What it does"></textarea><button class="btn" data-cs="addspell">Add spell</button>'
    + (own.length ? '<div class="cb-dim">Yours: ' + own.map((s, i) => csE(s.name) + ' <button class="cs-linkbtn" data-cs-delspell="' + i + '">remove</button>').join(' · ') + '</div>' : '')
    + '</details>';
}
// Features that move spell slots: recovering them on a short rest (a
// wizard's Arcane Recovery, a land druid's Natural Recovery) and a
// sorcerer's Font of Magic.
const CS_FONT_COST = { 1: 2, 2: 3, 3: 5, 4: 6, 5: 7 };
function csClassLevel(pc, key){
  const cl = ((pc.sheet || {}).classLevels || []).find(p => p.cls === key);
  return cl ? cl.level : (String(pc.cls || '').toLowerCase() === key ? (pc.level || 1) : 0);
}
function csRecoveryBudget(pc){
  const r = (pc.resources || []).find(x => /^(Arcane|Natural) Recovery$/.test(x.name) && (x.current || 0) > 0);
  if (!r) return null;
  const lvl = csClassLevel(pc, /Arcane/.test(r.name) ? 'wizard' : 'druid') || pc.level || 1;
  return { res: r, budget: Math.ceil(lvl / 2) };
}
const csRecUsed = pick => Object.keys(pick || {}).reduce((s, l) => s + l * pick[l], 0);
function csRecSuggest(pc, budget){
  const slots = (pc.sheet && pc.sheet.spellSlots) || {}, pick = {}; let left = budget;
  Object.keys(slots).map(Number).filter(l => l >= 1 && l < 6).sort((a, b) => b - a).forEach(l => {
    let n = 0; while (n < (slots[l].expended || 0) && left >= l){ n++; left -= l; }
    if (n) pick[l] = n;
  });
  return pick;
}
function csSlotToolsHtml(pc, lvls, slots){
  let h = '';
  const rec = csRecoveryBudget(pc);
  const spent = lvls.filter(l => l < 6 && (slots[l].expended || 0) > 0);
  if (rec && spent.length && !CS.recPick) h += '<div class="cs-slottool"><b>' + csE(rec.res.name) + '</b> <span class="cb-dim">get back slots worth up to ' + rec.budget + ' levels (none 6th or higher), once a day after a short rest</span>'
    + '<button class="btn small" data-cs="recover">Recover slots…</button></div>';
  // Which slots: a 3rd, or a 2nd and a 1st. Starts on the highest-first pick.
  if (rec && spent.length && CS.recPick){
    const used = csRecUsed(CS.recPick), left = rec.budget - used;
    h += '<div class="cs-slottool cs-rec"><div class="cs-rec-h"><b>' + csE(rec.res.name) + '</b> <span class="cb-dim">up to <b>' + rec.budget + '</b> levels · <b>' + left + '</b> left</span></div>'
      + spent.map(l => { const n = CS.recPick[l] || 0, sp = slots[l].expended || 0;
          return '<div class="cs-rec-row"><span>' + CS_ORD[l] + ' <i class="cb-dim">' + sp + ' spent</i></span>'
            + '<button class="cs-rec-b" data-cs-recstep="' + l + ':-1" aria-label="One fewer"' + (n ? '' : ' disabled') + '>−</button><b>' + n + '</b>'
            + '<button class="cs-rec-b" data-cs-recstep="' + l + ':1" aria-label="One more"' + (n < sp && left >= l ? '' : ' disabled') + '>+</button></div>'; }).join('')
      + '<div class="cs-rec-f"><button class="btn small" data-cs="reccancel">Cancel</button><button class="btn small primary" data-cs="recgo"' + (used ? '' : ' disabled') + '>Recover ' + (used ? used + ' level' + (used === 1 ? '' : 's') : '') + '</button></div></div>';
  }
  const sp = (pc.resources || []).find(x => x.name === 'Sorcery Points');
  if (sp){
    const toPts = lvls.filter(l => (slots[l].total - (slots[l].expended || 0)) > 0);
    const toSlot = Object.keys(CS_FONT_COST).map(Number).filter(l => slots[l] && (slots[l].expended || 0) > 0 && (sp.current || 0) >= CS_FONT_COST[l]);
    h += '<div class="cs-slottool"><b>Font of Magic</b> <span class="cb-dim">' + (sp.current || 0) + ' sorcery points</span>'
      + (toPts.length ? '<select class="cb-sel" data-cs-fontslot>' + toPts.map(l => '<option value="' + l + '">' + CS_ORD[l] + ' slot → ' + l + ' points</option>').join('') + '</select><button class="btn small" data-cs="font2pts">Convert</button>' : '')
      + (toSlot.length ? '<select class="cb-sel" data-cs-fontpts>' + toSlot.map(l => '<option value="' + l + '">' + CS_FONT_COST[l] + ' points → ' + CS_ORD[l] + ' slot</option>').join('') + '</select><button class="btn small" data-cs="font2slot">Create</button>' : '')
      + '</div>';
  }
  return h;
}
// Preparing on the sheet: each casting class's list, its limits from the rules.
function csManageSpellsHtml(pc){
  const R = CS.R, b = pc.build;
  if (!R || typeof sktBuildSpellcasting !== 'function') return '';
  const sc = sktBuildSpellcasting(b, R, sktBuildAbilities(b, R));
  if (!sc) return '';
  let h = '<button class="btn cs-manage" data-cs="manage">' + (CS.manage ? 'Done' : 'Manage spells') + '</button>';
  if (!CS.manage) return h;
  (sc.classes || [{ primary: true, sc, cls: b.cls, view: b, entry: null }]).forEach(x => {
    const s = x.sc, lst = x.primary ? b : (x.entry || {}), view = x.view || b;
    const mi = x.primary ? -1 : (b.multi || []).indexOf(x.entry);
    const want = s.prepared || s.known;
    const always = typeof sktBuildAlwaysPrepared === 'function' ? sktBuildAlwaysPrepared(view, R) : [];
    const key = (kind, n) => mi + '|' + kind + '|' + n;
    // A row per spell, as in the list above: the box prepares it, the name
    // opens what it does. Names alone left a player choosing spells they
    // couldn't read without leaving the sheet.
    // A 2014 Eldritch Knight or Arcane Trickster: two schools, and a few from any.
    const lim = typeof sktSchoolLimit === 'function' ? sktSchoolLimit(Object.assign({}, view, { spells: lst.spells || [] }), R) : null;
    // (box() lists lst.spells for 'spells': those that count, once)
    const pickedN = sktPickedSpells(b, R, lst.spells).length;
    const box = (opts, chosen, max, kind) => '<div class="cs-preplist">' + opts.map(n => {
      const on = (chosen || []).includes(n), full = (max != null && (kind === 'spells' ? pickedN : (chosen || []).length) >= max && sktRuleOn('spellLimits')) || (kind === 'spells' && lim && lim.off >= lim.free && lim.outside(n));
      const s = csSpell(n), ok = 'pp:' + kind + ':' + n, open = CS.open[ok];
      const tags = (s && s.concentration ? '<i class="cs-tag" title="Concentration">C</i>' : '') + (s && s.ritual ? '<i class="cs-tag" title="Ritual">R</i>' : '') + csSpellVerTag(pc, n);
      return '<div class="cs-spell cs-prep' + (on ? ' on' : '') + '">'
        + '<input type="checkbox" data-cs-prep="' + csE(key(kind, n)) + '"' + (on ? ' checked' : '') + (!on && full ? ' disabled' : '') + ' aria-label="' + (kind === 'spellbook' ? 'In the spellbook: ' : 'Prepare ') + csE(n) + '">'
        + '<button class="cs-spell-n" data-cs-open="' + csE(ok) + '" aria-expanded="' + !!open + '"><b>' + csE(n) + '</b>' + tags
        + '<span class="cb-dim">' + csE(csSpellMeta(s)) + '</span></button>'
        + (open ? csSpellVerHtml(pc, n, CS.readOnly) + '<div class="cs-feat-t">' + (s ? csE(csSpellText(s)).replace(/\n/g, '<br>') : 'This spell isn’t in the rules data here.') + '</div>' : '')
        + '</div>';
    }).join('') + '</div>';
    h += '<h4>' + csE(_csTitle(x.cls)) + ' spells</h4>';
    if (s.cantrips) h += '<h5>Cantrips ' + (lst.cantrips || []).length + ' / ' + s.cantrips + '</h5>' + box(sktSpellOptions(R, view, 0).map(o => o.name), lst.cantrips, s.cantrips, 'cantrips');
    const book = s.spellbook ? ((lst.spellbook && lst.spellbook.length) ? lst.spellbook : (lst.spells || [])) : null;
    if (s.spellbook){
      // A wizard copies found spells into the book: no limit here.
      h += '<h5>Spellbook ' + book.length + '</h5>';
      for (let lv = 1; lv <= s.maxSpellLevel; lv++){
        const opts = sktSpellOptions(R, view, lv).map(o => o.name).filter(n => !always.includes(n));
        if (opts.length) h += '<div class="cb-dim">' + CS_ORD[lv] + '</div>' + box(opts, book, null, 'spellbook');
      }
    }
    if (want){
      h += '<h5>' + (s.prepared ? 'Prepared' : 'Known') + ' ' + sktPickedSpells(b, R, lst.spells).length + ' / ' + want + '</h5>'
        + (lim ? '<div class="' + (lim.off > lim.free ? 'cb-warn' : 'cb-dim') + '">' + csE(lim.text.charAt(0).toUpperCase() + lim.text.slice(1)) + ' spells, but for ' + lim.free + ' from any school (' + lim.off + ' chosen).</div>' : '');
      if (book) h += box(book.filter(n => !always.includes(n)), lst.spells, want, 'spells');
      else for (let lv = 1; lv <= s.maxSpellLevel; lv++){
        const opts = sktSpellOptions(R, view, lv).map(o => o.name).filter(n => !always.includes(n));
        if (opts.length) h += '<div class="cb-dim">' + CS_ORD[lv] + '</div>' + box(opts, lst.spells, want, 'spells');
      }
    }
  });
  return h;
}
function csSpellsClick(e, t, d, pc){
  if (d.csOpen){ CS.open[d.csOpen] = !CS.open[d.csOpen]; csRender(); return true; }   // spells, items and extras
  if (d.csSplv != null){ CS.spLv = d.csSplv; csRender(); return true; }
  if (d.csActf){ CS.actF = d.csActf; csRender(); return true; }
  if (d.csSpatk){
    const n = d.csSpatkn || ''; CS.spCrit = null;
    csRollD20(n ? n + ' attack' : 'Spell attack', d.csSpatkv != null ? +d.csSpatkv : (parseInt((pc.sheet || {}).spellAtkBonus, 10) || 0), e, 'attack:spell', r => { CS.spCrit = r && r.crit ? { n } : null; });
    csRender(); return true;
  }
  if (d.csSptypeask){ CS.typeAsk = { n: d.csSptypeask }; csRender(); return true; }
  if (d.csSptype && !CS.readOnly){
    const i = d.csSptype.lastIndexOf(':'), n = d.csSptype.slice(0, i), t = d.csSptype.slice(i + 1), ask = CS.typeAsk; CS.typeAsk = null;
    csEdit(n + ': ' + t, p => { p.spType = Object.assign({}, p.spType, { [n]: t }); }, { quiet: true });
    // (asked by pressing its damage: that roll, now)
    if (ask && ask.lvl){ const s = csSpell(n); if (s) csRollSpellDmg(s, ask.lvl); }
    csRender();
    if (ask && ask.xd){ const b = [...document.querySelectorAll('#cs-root [data-cs-xdmg]')].find(q => q.dataset.csXdmg.startsWith(ask.xd + '|')); if (b) b.click(); }
    if (ask && ask.atk != null){ const b = document.querySelector('#cs-root [data-cs-dmg="' + ask.atk + '"]'); if (b) b.click(); }
    return true;
  }
  if (d.csSpdmg){
    const s = csSpell(d.csSpdmg); if (!s) return true;
    const sel = document.querySelector('#cs-root [data-cs-castlvl="' + CSS.escape(d.csSpdmg) + '"]');
    const lvl = +d.csIlvl > 0 ? +d.csIlvl : sel ? +sel.value : s.level;
    // The caster's choice of type first, if they haven't made it.
    if (!CS.readOnly && csSpellTypes(s).length && !csSpellTypePick(s)){ CS.typeAsk = { n: s.name, lvl }; csRender(); return true; }
    csRollSpellDmg(s, lvl);
    csRender(); return true;
  }
  if (d.csSpheal){
    const s = csSpell(d.csSpheal); if (!s) return true;
    const sh = pc.sheet || {}, scMod = (parseInt(sh.spellAtkBonus, 10) || 0) - (sh.profBonus || 0);
    const sel = document.querySelector('#cs-root [data-cs-castlvl="' + CSS.escape(d.csSpheal) + '"]');
    const lvl = +d.csIlvl > 0 ? +d.csIlvl : sel ? +sel.value : s.level;
    const r = Object.assign({ kind: 'dmg', label: s.name + ' heals' }, sktDamageRoll(csSpellHeal(s, lvl, scMod), false));
    r.type = 'hit points';
    // "Up to six creatures" (Mass Healing Word, Mass Cure Wounds, Prayer of
    // Healing): the one roll heals each, in Turn View.
    const nm = /\bup to (two|three|four|five|six|seven|eight|nine|ten|\d+) creatures\b/i.exec(typeof csSpellText === 'function' ? csSpellText(s) : '');
    if (nm){ const n = { two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 }[nm[1].toLowerCase()] || +nm[1]; if (n > 1) r.many = n; }
    csLog(r); csRender(); return true;
  }
  if (d.csSptemp && !CS.readOnly){
    const s = csSpell(d.csSptemp); if (!s) return true;
    const sel = document.querySelector('#cs-root [data-cs-castlvl="' + CSS.escape(d.csSptemp) + '"]');
    const r = Object.assign({ kind: 'dmg', label: s.name }, sktDamageRoll(csSpellTemp(s, +d.csIlvl > 0 ? +d.csIlvl : sel ? +sel.value : s.level), false));
    r.type = 'temporary hit points'; r.plain = true;
    csLog(r, x => {
      const n = Math.max(0, +x.total || 0), had = +(csPc() || {}).tempHp || 0;
      if (n > had) csEdit(s.name + ': ' + n + ' temporary hit points', p => { p.tempHp = n; });
      if (typeof showToast === 'function') showToast(n > had ? n + ' temporary hit points' : 'You keep your ' + had + ' temporary hit points: they don’t stack');
    });
    csRender(); return true;
  }
  if (CS.readOnly) return false;
  if (d.cs === 'recover'){
    const rec = csRecoveryBudget(pc); if (!rec) return true;
    CS.recPick = csRecSuggest(pc, rec.budget); csRender(); return true;
  }
  if (d.cs === 'reccancel'){ CS.recPick = null; csRender(); return true; }
  if (d.csRecstep){
    const rec = csRecoveryBudget(pc); if (!rec || !CS.recPick) return true;
    const [l, dd] = d.csRecstep.split(':').map(Number), s = (pc.sheet.spellSlots || {})[l]; if (!s) return true;
    const pick = Object.assign({}, CS.recPick), n = (pick[l] || 0) + dd;
    if (n < 0 || n > (s.expended || 0) || (dd > 0 && csRecUsed(pick) + l > rec.budget)) return true;
    if (n) pick[l] = n; else delete pick[l];
    CS.recPick = pick; csRender(); return true;
  }
  if (d.cs === 'recgo'){
    const rec = csRecoveryBudget(pc), pick = CS.recPick; if (!rec || !pick) return true;
    const used = csRecUsed(pick); if (!used || used > rec.budget) return true;
    CS.recPick = null;
    csEdit(rec.res.name, p => {
      Object.keys(pick).forEach(l => { const s = p.sheet.spellSlots[l]; if (s && +l < 6) s.expended = Math.max(0, (s.expended || 0) - pick[l]); });
      const r = p.resources.find(x => x.name === rec.res.name); if (r) r.current = Math.max(0, (r.current || 0) - 1);
    });
    const got = Object.keys(pick).map(Number).sort((a, b) => b - a).map(l => (pick[l] > 1 ? pick[l] + ' × ' : '') + CS_ORD[l]).join(', ');
    if (CS.embed && typeof paShowRoll === 'function') paShowRoll('<div class="pa-roll-in"><span class="pa-roll-l">' + csE(rec.res.name) + '</span><span class="pa-roll-hit">' + used + '<i> levels back</i></span><span class="pa-roll-d">' + csE(got) + '</span></div>');
    else if (typeof showToast === 'function') showToast(rec.res.name + ': ' + got + ' back');
    return true;
  }
  if (d.cs === 'font2pts' || d.cs === 'font2slot'){
    const to = d.cs === 'font2pts';
    const l = +((document.querySelector('#cs-root [data-cs-' + (to ? 'fontslot' : 'fontpts') + ']') || {}).value || 0); if (!l) return true;
    csEdit(to ? 'Slot into sorcery points' : 'Sorcery points into a slot', p => {
      const sp = p.resources.find(x => x.name === 'Sorcery Points'), s = p.sheet.spellSlots[l]; if (!sp || !s) return;
      if (to){ if (s.total - (s.expended || 0) <= 0) return; s.expended = (s.expended || 0) + 1; sp.current = Math.min(sp.max || 99, (sp.current || 0) + l); }
      else { if ((s.expended || 0) <= 0 || (sp.current || 0) < CS_FONT_COST[l]) return; s.expended -= 1; sp.current -= CS_FONT_COST[l]; }
    });
    return true;
  }
  if (d.cs === 'manage'){ CS.manage = !CS.manage; csRender(); return true; }
  if (d.cs === 'addspell'){
    const v = s => (document.querySelector('#cs-root [data-cs-' + s + ']') || {});
    const name = (v('csn').value || '').trim(); if (!name) return true;
    const sp = { name, level: +v('csl').value || 0, damage: (v('csd').value || '').trim(), concentration: !!v('csc').checked, ritual: !!v('csr').checked, text: (v('cst').value || '').trim() };
    csRebuild('Added ' + name, b => { b.customSpells = (b.customSpells || []).filter(x => x.name !== name).concat([sp]); });
    return true;
  }
  if (d.csDelspell != null){ csRebuild('Removed a spell', b => { b.customSpells = (b.customSpells || []).filter((x, i) => i !== +d.csDelspell); }); return true; }
  if (d.csSlot){
    const [l, n] = d.csSlot.split(':').map(Number);
    csEdit('Spell slot', p => {
      const s = p.sheet.spellSlots[l]; if (!s) return;
      const left = s.total - (s.expended || 0);
      // (one a tap, as the uses' pips)
      const nowLeft = left + (n < left ? -1 : 1);
      s.expended = Math.max(0, Math.min(s.total, s.total - nowLeft));
    }, CS_QUIET);
    return true;
  }
  if (d.csFreeback != null){
    const name = d.csFreeback;
    csEdit('Gave back the free ' + name, p => { if (p.freeUsed){ delete p.freeUsed[name]; if (!Object.keys(p.freeUsed).length) delete p.freeUsed; } });
    return true;
  }
  // Which book's version of a spell this character uses.
  if (d.csSped && !CS.readOnly){
    const i = d.csSped.lastIndexOf('|'), name = d.csSped.slice(0, i), ed = d.csSped.slice(i + 1);
    return csEdit(name + ': ' + csEdLabel(ed) + ' version', p => {
      const m = Object.assign({}, p.spellEd);
      if (ed === csOwnEd(p)) delete m[name]; else m[name] = ed;
      if (Object.keys(m).length) p.spellEd = m; else delete p.spellEd;
    });
  }
  if (d.csCast){
    const i = d.csCast.lastIndexOf(':'), name = d.csCast.slice(0, i);
    let how = d.csCast.slice(i + 1);
    const sel = document.querySelector('#cs-root [data-cs-castlvl="' + CSS.escape(name) + '"]');
    if (sel && /^\d+$/.test(how) && how !== '0') how = sel.value;
    const s = csSpell(name);
    let used = null;
    csEdit('Cast ' + name, p => {
      if (/^\d+$/.test(how) && +how > 0 && sktRuleOn('slots')){
        const slot = p.sheet.spellSlots[+how];
        if (!slot || slot.total - (slot.expended || 0) <= 0) return;
        slot.expended = (slot.expended || 0) + 1;
      }
      // The free cast a feat or the species gives: once until a rest.
      if (how === 'free'){
        if ((p.freeUsed || {})[name]) return;
        p.freeUsed = Object.assign({}, p.freeUsed, { [name]: 1 });
      }
      if (how === 'arcanum'){
        const lv = Object.keys(p.sheet.arcanum || {}).find(k => p.sheet.arcanum[k] === name);
        const r = (p.resources || []).find(x => x.name === 'Mystic Arcanum (' + lv + 'th)');
        if (!r || r.current <= 0) return;
        r.current -= 1;
      }
      if (how === 'use'){
        const u = csCastUses(p, name).find(x => x.r && (+x.r.current || 0) >= (x.a.amount || 1));
        if (!u) return;
        u.r.current = (+u.r.current || 0) - (u.a.amount || 1); used = u.a;
      }
      if (how === 'again'){
        // Its effect again (Call Lightning's next bolt): no slot, the
        // concentration going on, at the level it was cast with.
        const rep = csRepeatOf(s);
        if (!rep || !csConcOnSpell(p, name)) return;
        const lv = +((p.concLvl || {})[name]) || (s && s.level) || 1;
        const rq = !rep.dice && typeof csSaveRequest === 'function' ? csSaveRequest(p, s, lv) : null;
        if (rq) p.castReq = (p.castReq || []).slice(-2).concat([rq]);
        used = rep;
        if (CS.embed && typeof paMarkEcon === 'function' && typeof paActKind === 'function') paMarkEcon(paActKind(rep.act === 'Bonus Action' ? 'bonus' : 'action'));
        return;
      }
      csCastEffects(p, name, /^\d+$/.test(how) && +how > 0 ? +how : 0);
      if (s && s.concentration) p.concLvl = Object.assign({}, p.concLvl, { [name]: /^\d+$/.test(how) && +how > 0 ? +how : (s.level || 0) });
      // A spell its targets save against, cast in a fight: the DM's Turn
      // View offers the saves, filled in (csSaveRequest).
      const rqL = /^\d+$/.test(how) && +how > 0 ? +how : (s && s.level), rq = csSaveRequest(p, s, rqL) || csWhoRequest(p, s, rqL);
      if (rq) p.castReq = (p.castReq || []).slice(-2).concat([rq]);
      const t = s && [].concat(s.time || [])[0];
      if (CS.embed && t && how !== 'ritual' && typeof paMarkEcon === 'function' && typeof paActKind === 'function') paMarkEcon(paActKind(t.unit));
    });
    if (how === 'again'){
      // (its own dice — Witch Bolt's 1d12 — rolled for the DM to apply)
      if (used && used.dice && typeof csRollDamage === 'function') csRollDamage(name + ' again', used.dice + (used.type ? ' ' + used.type : ''), false);
      if (typeof showToast === 'function') showToast(used ? name + ' again — ' + (used.act === 'Bonus Action' ? 'a Bonus Action' : 'an action') + ', no slot' : 'Not concentrating on ' + name);
      return true;
    }
    if (s && typeof csOfferSummon === 'function') csOfferSummon(pc, s, /^\d+$/.test(how) ? +how : null);
    csOfferArea(pc, s, /^\d+$/.test(how) && +how > 0 ? +how : s && s.level);
    if (typeof showToast === 'function') showToast('Cast ' + name + (/^\d+$/.test(how) && +how > 0 ? ' (' + CS_ORD[+how] + ' slot)' : how === 'ritual' ? ' as a ritual' : how === 'free' ? ' (free use)' : how === 'arcanum' ? ' (Mystic Arcanum)' : how === 'use' && used ? ' (' + sktResLabel(pc, used.resource) + ')' : ''));
    return true;
  }
  return false;
}
// What the DM needs to run a cast spell's saves: the save, the caster's DC,
// the damage at the slot it was cast with (and its type), and whether a
// success halves it. Only a levelled spell, cast by someone in the fight.
function csSaveElse(s){
  const t = JSON.stringify((s || {}).entries || []).replace(/\{@\w+ ([^}|]+)[^}]*\}/g, '$1'), m = /\b(?:is|or be) pushed (\d+) feet away from you\b/i.exec(t);
  return Object.assign({}, m ? { push: +m[1] } : {}, /\bmust immediately use its reaction, if available, to move\b/i.test(t) ? { flee: true } : {},
    /\bdisadvantage on the next (?:weapon )?attack roll it makes before the end of its next turn\b/i.test(t) ? { failDis: true } : {});
}
function csSaveRequest(p, s, lvl, opts){
  if (!p || !s || !(+s.level >= 0) || s.name === 'Fount of Moonlight') return null;   // (its save comes with a reaction, later)
  const ab = [].concat(s.savingThrow || [])[0]; if (!ab) return null;
  // (an item's own DC — a Wand of Fireballs' 15 — when it gives one)
  const dc = (opts && +opts.dc > 0) ? +opts.dc : parseInt((p.sheet || {}).spellSaveDc, 10); if (!(dc > 0)) return null;
  if (!(typeof state !== 'undefined' && (state.combatants || []).some(c => c && c.id === p.id))) return null;
  // The rolls its saves take, each with its type: both of Flame Strike's,
  // Ice Knife's burst rather than its shard.
  let parts = csSpellDamageParts(s, lvl, true).filter(x => x.dice);
  // (a type the caster chooses: this caster's — the DM's Turn View asks too,
  // with no sheet open or another's — and none rather than the list's first)
  const chosen = csSpellTypes(s).length > 0;
  if (chosen) parts = parts.map(x => Object.assign({}, x, { type: csSpellTypePick(s, p) }));
  const cond = typeof sktSpellSaveCond === 'function' ? sktSpellSaveCond(s) : null;
  // Phantasmal Killer: its dice, at this level, on each failed repeat too (2014: only then).
  if (cond && cond.failDmg){ cond.failDmg = parts.length ? { name: s.name, parts: parts.map(x => ({ dice: x.dice, type: x.type || 'psychic' })) } : null; if (cond.later) parts = []; }
  // (a cantrip's: the sheet's own row for it, or its dice at their level)
  if (!s.level && parts.length && typeof _sktCantripDice === 'function'){
    const row = ((p.sheet || {}).attacks || []).find(a => a && a.name === s.name), d = /^\d+d\d+(?:\s*[+-]\s*\d+)?/.exec(String((row || {}).damage || ''));
    parts = [Object.assign({}, parts[0], { dice: d ? d[0].replace(/\s+/g, '') : _sktCantripDice(s, +p.level || 1) || parts[0].dice })];
  }
  const dice = parts.map(x => x.dice).join(' + ');
  const rq = { id: typeof uid === 'function' ? uid() : String(Date.now()), spell: s.name, lvl: lvl || s.level,
    ab: String(ab).slice(0, 3).toUpperCase(), dc, dice, type: dice ? (parts[0].type || (chosen ? '' : String([].concat(s.damageInflict || [])[0] || ''))) : '', parts,
    // ("half the initial damage only": Vitriolic Sphere; "takes half damage": Arms of Hadar)
    half: /half as much damage|takes half (?:the initial )?damage/i.test(JSON.stringify(s.entries || [])), at: Date.now(),
    // Vitriolic Sphere's 5d4 more, at the end of a creature's next turn.
    ongoing: s.name === 'Vitriolic Sphere' ? { key: 'vitriol', label: 'covered in acid', parts: [{ avg: 12, dice: '5d4', type: 'acid' }], whose: 'target', at: 'end', left: 1, shot: true } : undefined,
    // The damage whatever the save: Heat Metal's ("takes 2d8 Fire damage when
    // you cast the spell", the save to drop it), Feeblemind's, Mental
    // Prison's (a success takes it too). It was none on a success.
    full: !!dice && csSaveFull(s),
    // (Enlarge/Reduce: which of the two, the DM's to switch)
    ...(s.name === 'Enlarge/Reduce' ? { grow: 'Enlarge' } : {}),
    // …and what else it does to one that fails: Thunderwave's 10 feet,
    // Dissonant Whispers' flight, Vicious Mockery's next attack.
    ...csSaveElse(s),
    // what a failed save inflicts (Hold Person: paralyzed, a save at the end
    // of each turn, held by concentration)
    cond };
  // (what it covers, for the DM's card to lay on the map)
  // (Bestow Curse: which, and for how long by the slot — none of it
  // concentration from a 5th-level one on)
  if (s.name === 'Bestow Curse' && cond){
    rq.opts = Object.keys(SKT_CURSES); rq.opt = 'Wisdom';
    if (rq.lvl >= 4) cond.dur = rq.lvl === 4 ? { kind: 'rounds', left: 100 } : undefined; if (rq.lvl >= 5) delete cond.concSpell;
  }
  const ar = csAreaFor(p, s, lvl, rq); if (ar) rq.area = ar;
  return rq;
}
// The saves a feature's use asks for (a Breath Weapon's Dexterity save and
// its damage, Land's Aid's Constitution save), read as the DM's Turn View
// reads them (_actSave), as a cast spell's request (csSaveRequest): only
// in a fight the character is in. Not Turn Undead, which only undead make.
function csFeatureSaveReq(p, a){
  const T = typeof panelDefs !== 'undefined' && panelDefs.turnview;
  if (!p || !a || !T || typeof T._actSave !== 'function' || !(state.combatants || []).some(c => c && c.id === p.id)) return null;
  // Stunning Strike, used after a hit: the target's Constitution save, Stunned
  // until the start of your next turn (2014: the end of it), and on a 2024
  // success its Speed halved and the next attack against it at Advantage —
  // as the DM's own hit offers it. From the phone only the point was spent.
  if (/^Stunning Strike$/i.test(a.name)){
    const st = T._actSave({ id: p.id, isPC: true, name: p.name }, Object.assign({}, a, { action: 'Action' }));
    if (!st) return null;
    const e14 = ((p.build && p.build.edition) || p.rules) === '2014';
    return { id: typeof uid === 'function' ? uid() : String(Date.now()), spell: a.name, feature: true, lvl: 0, ab: st.ab, dc: st.dc, dice: '', type: '', parts: [], half: false, full: false,
      cond: { cond: 'Stunned', dur: { kind: e14 ? 'end-next' : 'start-next', src: true } },
      onSave: e14 ? '' : 'its Speed is halved and the next attack roll against it has Advantage, until the start of ' + p.name + '’s next turn', at: Date.now() };
  }
  const s = T._actSave({ id: p.id, isPC: true, name: p.name }, a);
  if (!s || s.turn) return null;
  const parts = (s.parts || []).filter(x => x && x.dice);
  return { id: typeof uid === 'function' ? uid() : String(Date.now()), spell: a.name, feature: true, lvl: 0, ab: s.ab, dc: s.dc,
    dice: parts.map(x => x.dice).join(' + '), type: parts.length ? parts[0].type || '' : '', parts, half: !!s.half, full: false, cond: s.cond || null, at: Date.now() };
}
// What a feature's use heals one creature by (Land's Aid: "One creature of
// your choice in that area regains 2d6 Hit Points"), or ''.
function csFeatureHeal(p, a){
  const fl = ((p && p.sheet) || {}).featureList || [];
  const f = fl.find(x => x && x.name === a.name) || fl.find(x => x && x.name === a.feature);
  const m = /\bOne creature of your choice in (?:that|the) area regains (\d*d\d+) Hit Points\b/i.exec(String((f && f.text) || a.desc || ''));
  return m ? m[1].replace(/^d/, '1d') : '';
}
function csSaveFull(s){
  const t = JSON.stringify((s && s.entries) || []).replace(/\{@\w+ ([^|}]+)[^}]*\}/g, '$1');
  return !/half as much damage/i.test(t) && (/\btakes? \d+d\d+ [a-z]+ damage (?:when you cast the spell|and must make an? [a-z]+ saving throw)/i.test(t)
    || /\bOn a successful save, the target takes \d+d\d+/i.test(t));
}
// A summoning spell cast during a fight offers its creature: which one (Find
// Familiar's forms, Animate Dead's skeleton or zombie) and how many, then in
// after the caster. On a player's phone it goes to the DM's screen through
// their own character (summonReq); the DM's adds it directly.
function csOfferSummon(pc, s, level){
  const who = typeof sktSummonCreatures === 'function' ? sktSummonCreatures(s).filter(x => typeof sktMonsterByName !== 'function' || sktMonsterByName(x.name, x.source)) : [];
  if (!(state.combatants || []).some(c => c.id === pc.id) || (CS && CS.readOnly) || typeof showModal !== 'function') return;
  const lv = level || s.level || 0;
  // A 2014 Conjure spell: any creature of its kind and challenge rating, as many as that allows.
  if (!who.length){
    const conj = typeof sktConjureOptions === 'function' ? sktConjureOptions(s, lv) : null;
    const list = conj ? sktConjureCreatures(conj, pc.rules || (pc.build && pc.build.edition) || '2014') : [];
    if (!list.length) return;
    const pick = list.find(x => /^wolf$/i.test(x.name)) || list[0];
    showModal(s.name + ' — into the fight?', [
      { id: 'who', label: 'Creature (challenge rating ' + conj.options.map(o => o.n + ' × ' + (o.cr < 1 ? '1/' + Math.round(1 / o.cr) : o.cr)).join(', ') + ')', type: 'select',
        options: list.map(x => ({ value: x.name, label: x.name + ' — CR ' + x.crText + ' (' + x.n + ')' })), value: pick.name },
      { id: 'n', label: 'How many (blank: as many as the spell gives)', type: 'number', value: '' },
    ], 'Add to the fight').then(r => {
      if (!r || !r.who) return;
      const x = list.find(w => w.name === r.who); if (!x) return;
      const n = Math.max(1, Math.min(x.n, parseInt(r.n, 10) || x.n));
      csSendSummon(pc, { spell: s.name, name: x.name, source: x.source, level: lv, count: n, conc: !!s.concentration });
    });
    return;
  }
  showModal(s.name + ' — into the fight?', [
    { id: 'who', label: 'Creature', type: 'select', options: who.map(x => x.name), value: who[0].name },
    { id: 'n', label: 'How many', type: 'number', value: '1' },
  ], 'Add to the fight').then(r => {
    if (!r || !r.who) return;
    const x = who.find(w => w.name === r.who) || who[0];
    csSendSummon(pc, { spell: s.name, name: x.name, source: x.source, level: lv, count: Math.max(1, Math.min(20, parseInt(r.n, 10) || 1)), conc: !!s.concentration });
  });
}
function csSendSummon(pc, req){
  if (document.body.classList.contains('player-mode')){
    csEdit('Summoned ' + req.name, p => { p.summonReq = (p.summonReq || []).concat([req]); });
    if (typeof showToast === 'function') showToast(req.name + ' — sent to the DM’s tracker');
  } else if (panelDefs.combat && typeof panelDefs.combat.addSummon === 'function') panelDefs.combat.addSummon(Object.assign({ ownerId: pc.id }, req));
}
// Actions that cast a spell for a use of a feature instead of a slot: a 2024
// ranger's Hunter's Mark for Favored Enemy, a druid's Find Familiar for Wild
// Shape. The spell's row offers it, and the action's Use casts the spell, so
// either way concentration starts and Hunter's Mark's damage is counted.
function csCastUses(pc, name){
  return ((pc.sheet || {}).activations || []).filter(a => (a.castSpell === name || (Array.isArray(a.castSpells) && a.castSpells.includes(name))) && a.resource)
    .map(a => ({ a, r: (pc.resources || []).find(x => x.name === a.resource) }));
}
// What casting does beyond paying for it: concentration, a spell's own toggle.
// Concentration on a new spell: it replaces the one going, which ends (and
// says so) — or, with the table's rule off, joins it ("A + B").
function csConcOn(was, spell){
  if (!was || was === spell) return spell;
  if (sktRuleOn('concOne')){
    if (typeof showToast === 'function') showToast('Concentration on ' + was + ' ends');
    return spell;
  }
  return String(was).split(' + ').includes(spell) ? was : was + ' + ' + spell;
}
// A concentration spell whose effect comes again on later turns for an
// action and no slot (Call Lightning, Heat Metal, Witch Bolt, Sunbeam,
// Vampiric Touch): the sentence that says so, the action it takes, and the
// dice when the repeat names its own (Witch Bolt's 1d12). Null otherwise —
// and for one whose later action only moves it (Cloud of Daggers).
function csRepeatOf(s){
  if (!s || !s.concentration || !(s.level > 0) || typeof sktRulesText !== 'function') return null;
  const sents = String(sktRulesText(s.entries || [])).replace(/\{@\w+ ([^|}]+)[^}]*\}/g, '$1').replace(/\s+/g, ' ').split(/(?<=[.!?])\s+/);
  const x = sents.find(z => /\b(until the spell ends|subsequent turns|later turns|each of your turns|for the duration)\b/i.test(z)
    && /\b(bonus action|magic action|action)\b/i.test(z) && /\b(again|repeat|make the attack|to deal|to automatically deal)\b/i.test(z));
  if (!x) return null;
  const d = /\b(?:deal|takes?)\s+(\d+d\d+)\s+([a-z]+)\s+damage/i.exec(x);
  return { act: /bonus action/i.test(x) ? 'Bonus Action' : 'Action', dice: d ? d[1] : '', type: d ? d[2].toLowerCase() : '', text: x };
}
function csConcOnSpell(p, name){ return String((p && p.concentration) || '').split(' + ').includes(name); }
// A spell put on someone at the table, no save: the DM's Turn View asks whom
// (Invisibility; one more creature for each slot level above 2nd).
// Who a spell can be put on, by how many slot levels above its own: in a
// fight the DM's Turn View asks. (Barkskin on a friend went on the druid.)
// The conditions a spell takes off, one of them (Remove Curse: every curse on it).
const CS_CURES = { 'Lesser Restoration': ['blinded', 'deafened', 'paralyzed', 'poisoned'], 'Greater Restoration': ['charmed', 'petrified', 'cursed', 'unhealing', 'exhausted', 'drained'], 'Remove Curse': ['cursed', 'unhealing'] };
const CS_WHO = { 'Invisibility': m => 1 + m, 'Greater Invisibility': () => 1, 'Aid': () => 3, 'Protection from Poison': () => 1, 'Barkskin': () => 1, 'Longstrider': m => 1 + m, 'Fly': m => 1 + m,
  'Haste': () => 1, 'Stoneskin': () => 1, 'Heroism': m => 1 + m, 'Freedom of Movement': m => 1 + m, 'Mirror Image': () => 1, 'Death Ward': () => 1,
  'Enhance Ability': m => 1 + m, 'Protection from Energy': () => 1, 'Bless': m => 3 + m, 'Shield of Faith': () => 1, 'Protection from Evil and Good': () => 1, 'Warding Bond': () => 1, 'Sanctuary': () => 1,
  'Spare the Dying': () => 1, 'Mage Armor': () => 1, 'Revivify': () => 1, 'Dispel Magic': () => 1, 'Lesser Restoration': () => 1, 'Greater Restoration': () => 1, 'Remove Curse': () => 1, 'Jump': (m, s) => 1 + ((s.higher || []).length ? m : 0) };
// A cast's area, and what it asks of whoever is in it later (a Moonbeam's
// save as their turn ends), kept with it on the map.
function csAreaFor(p, s, lvl, rq){
  if (rq === undefined){ rq = csSaveRequest(p, s, lvl); if (rq) return rq.area || null; }
  const a = sktSpellArea(s), z = a && typeof sktSpellZone === 'function' ? sktSpellZone(s) : null; if (!z) return a;
  if (!(state.combatants || []).some(c => c && c.id === p.id)) return a;
  const parts = rq ? rq.parts || [] : csSpellDamageParts(s, lvl, true).filter(x => x.dice), plain = x => x.map(y => ({ dice: String(y.dice).replace(/\s+/g, ''), type: y.type || '' }));
  if (rq) Object.assign(z, { ab: rq.ab, dc: rq.dc, parts: plain(parts), half: rq.half !== false, full: !!rq.full, cond: rq.cond || null });
  else if (parts.length) Object.assign(z, { dmg: plain(parts) });   // (Cloud of Daggers: no save)
  else return a;
  // "starts its turn in the area takes 2d6 cold … ends its turn there … save or 2d6 acid"
  if (s.name === 'Hunger of Hadar' && rq){ z.startDmg = z.parts; z.parts = [{ dice: '2d6', type: 'acid' }]; }
  return Object.assign(a, { zone: z });
}
// Its area on the battle map: one press from the cast, not the Area tool's
// shape and size picked by hand.
function csOfferArea(pc, s, lvl){
  const a = pc && typeof sktSpellArea === 'function' ? csAreaFor(pc, s, lvl) : null, B = typeof panelDefs !== 'undefined' && panelDefs.battlemap;
  if (!a || !B || (CS && CS.readOnly) || typeof showToast !== 'function') return;
  const phone = document.body.classList.contains('player-mode');
  if (phone ? !(typeof paVisibleTabs === 'function' && paVisibleTabs().some(t => t.id === 'map')) : !localStorage.getItem('skt-battlemap-v1')) return;
  showToast(s.name + ': ' + B._areaName(Object.assign({}, a, { spell: '' })), { aside: true, action: { label: 'Place it on the map', run: () => phone ? paLayArea(a) : csLayArea(pc.id, a) } });
}
// (the DM's: the sheet put away, the map opened)
function csLayArea(id, a){
  const B = panelDefs.battlemap; if (!B) return;
  try { if (CS && !CS.embed) csClose(); } catch(e){}
  openPanel('battlemap'); setTimeout(() => B._spellAreaStart(a, id), B._body ? 0 : 400);
}
function csWhoRequest(p, s, lvl){
  const more = Math.max(0, (lvl || (s || {}).level || 0) - ((s || {}).level || 0));
  const n = !s ? 0 : CS_WHO[s.name] ? CS_WHO[s.name](more, s) : 0;
  if (!p || !n || (s.concentration && !/Invisibility$|^(Fly|Haste|Stoneskin|Heroism|Enhance Ability|Protection from Energy|Bless|Shield of Faith|Barkskin|Protection from Evil and Good)$/.test(s.name))) return null;
  if (!(typeof state !== 'undefined' && (state.combatants || []).some(c => c && c.id === p.id))) return null;
  return { id: typeof uid === 'function' ? uid() : String(Date.now()), spell: s.name, lvl: lvl || s.level, who: n, on: [], at: Date.now(), ...(s.name === 'Mirror Image' ? { self: true } : {}), ...(s.name === 'Spare the Dying' ? { dying: true } : {}), ...(s.name === 'Enhance Ability' ? { opts: ['Strength', 'Dexterity'].concat((p.rules || (p.build || {}).edition) === '2014' ? ['Constitution'] : [], ['Intelligence', 'Wisdom', 'Charisma']), opt: 'Strength' } : s.name === 'Protection from Energy' ? { opts: ['Acid', 'Cold', 'Fire', 'Lightning', 'Thunder'], opt: 'Acid' } : {}), ...(s.name === 'Revivify' ? { gone: true } : {}), ...(s.name === 'Dispel Magic' ? { dispel: true } : {}), ...(CS_CURES[s.name] ? { cure: CS_CURES[s.name] } : {}) };
}
function csCastEffects(p, name, lvl){
  p.lastCast = Date.now();
  const s = csSpell(name);
  const ask = csWhoRequest(p, s, lvl) || (name === 'Enlarge/Reduce' && typeof state !== 'undefined' && (state.combatants || []).some(c => c && c.id === p.id));
  if (s && s.concentration && !(name === 'Bestow Curse' && lvl >= 5)){ p.concentration = csConcOn(p.concentration, name); if (ask) p.concWho = name; else delete p.concWho; }
  const tg = ((p.sheet || {}).states || []).find(x => x.spell === name && !x.conc);
  if (tg && !ask) sktStateOn(p, tg.key, lvl);
}
// ── Inventory ────────────────────────────────────────────────────────────────
// Everything carried, with quantities, weight against what the character can
// carry, equipped and attuned toggles, and coins. For a character made in the
// builder the starting kit becomes an ordinary list the first time anything
// is changed here — from then on the inventory, not the kit, is what they
// carry, and the sheet's AC and attacks follow what is equipped.
const CS_COINS = [['pp', 10], ['gp', 1], ['ep', 0.5], ['sp', 0.1], ['cp', 0.01]];
function csItems(pc){
  if (pc.build){
    const eq = pc.build.equipment || {};
    if (eq.materialized || !CS.R || typeof sktKitItems !== 'function') return pc.build.items || [];
    return sktKitItems(pc.build, CS.R, CS.gear).concat(pc.build.items || []);
  }
  return pc.inventory || [];
}
function csCoins(pc){ return Object.assign({ pp: 0, ep: 0, sp: 0, cp: 0 }, pc.coins || {}, { gp: +pc.gold || 0 }); }
// For an imported character: what the PDF's AC is made of. A guess until
// the player says, editable after.
function csPdfGearHtml(pc){
  if (pc.build || CS.readOnly || !CS.R) return '';
  const R = CS.R, g = pc.acGear;
  const nm = k => k ? (_csTitle(R.items[k] ? R.items[k].name : k)) : 'No armour';
  const describe = d => [d.armor ? (d.bonus ? '+' + d.bonus + ' ' : '') + nm(d.armor) : 'no armour', d.shield ? (d.shieldBonus ? '+' + d.shieldBonus + ' ' : '') + 'shield' : ''].filter(Boolean).join(' and ');
  if (g && !CS.pdfGearEdit) return '<div class="cs-pdfgear">AC <b>' + g.pdfAc + '</b> from the PDF: ' + csE(describe(g.decl)) + (g.misc ? ', plus ' + (g.misc > 0 ? '+' : '') + g.misc + ' from elsewhere' : '')
    + ' <button class="cs-linkbtn" data-cs="pdfgearedit">change</button></div>';
  // Not confirmed yet: the guess in a line, not a box on every imported
  // character's inventory. "check" opens the question.
  if (!g && !CS.pdfGearEdit) return '<div class="cs-pdfgear cs-pdfgear-guess">AC <b>' + pc.ac + '</b> from the PDF, guessed as ' + csE(describe(csGuessPdfGear(pc, R)))
    + ' <button class="cs-linkbtn" data-cs="pdfgearedit">check</button></div>';
  const d = g ? g.decl : csGuessPdfGear(pc, R);
  const armors = Object.keys(R.items).filter(k => /^(LA|MA|HA)$/.test(String(R.items[k].type || '').split('|')[0]) && (!R.items[k].rarity || R.items[k].rarity === 'none'))
    .sort((a, b) => (+R.items[a].ac || 0) - (+R.items[b].ac || 0));
  const plus = (attr, v) => '<select class="cb-sel" ' + attr + '>' + [0, 1, 2, 3].map(n => '<option value="' + n + '"' + (+v === n ? ' selected' : '') + '>+' + n + '</option>').join('') + '</select>';
  return '<div class="cs-pdfgear cs-pdfgear-ask"><div><b>What makes this AC (' + (g ? g.pdfAc : pc.ac) + ') from the PDF?</b> <span class="cb-dim">So putting on other armour changes it by the right amount.' + (g ? '' : ' A guess — check it.') + '</span></div>'
    + '<div class="cs-add"><select class="cb-sel" data-cs-pdfarmor aria-label="Armour"><option value="">No armour</option>'
    + armors.map(k => '<option value="' + csE(k) + '"' + (d.armor === k ? ' selected' : '') + '>' + csE(nm(k)) + ' (AC ' + R.items[k].ac + ')</option>').join('') + '</select>'
    + plus('data-cs-pdfab aria-label="Armour bonus"', d.bonus)
    + '<label class="cb-inline"><input type="checkbox" data-cs-pdfsh' + (d.shield ? ' checked' : '') + '> Shield</label>' + plus('data-cs-pdfsb aria-label="Shield bonus"', d.shieldBonus)
    + '<button class="btn primary" data-cs="pdfgear">That\u2019s it</button></div></div>';
}
function csInventoryHtml(pc){
  const ro = CS.readOnly;
  csEnsureMagic();
  const items = csItems(pc), coins = csCoins(pc);
  const pref = (pc.build && pc.build.overrides) || {};
  const { lb, cap } = csCarry(pc);
  const boxes = items.filter(x => CS_CONTAINER.test(x.name));
  const attuned = items.filter(m => m.reqAttune && m.attuned).length, attMax = csAttuneMax(pc);
  let h = '<div class="cs-coins">' + CS_COINS.map(([k]) => '<label class="cs-coin"><span>' + k.toUpperCase() + '</span>'
    + (ro ? '<b>' + (coins[k] || 0) + '</b>' : '<input type="number" min="0" data-cs-coin="' + k + '" value="' + (coins[k] || 0) + '">') + '</label>').join('')
    + '<span class="cb-dim">Worth ' + Math.round(CS_COINS.reduce((n, [k, v]) => n + (+coins[k] || 0) * v, 0) * 100) / 100 + ' gp</span></div>'
    + (ro ? '' : '<div class="cs-add cs-cointx"><input type="number" min="0" data-cs-txn placeholder="Amount" aria-label="Amount"><select class="cb-sel" data-cs-txc aria-label="Coin">'
      + CS_COINS.map(([k]) => '<option value="' + k + '"' + (k === 'gp' ? ' selected' : '') + '>' + k + '</option>').join('') + '</select>'
      + '<button class="btn" data-cs="coinadd">Add</button><button class="btn" data-cs="coinspend">Spend</button></div>');
  h += csPdfGearHtml(pc);
  h += '<div class="cs-carry' + (csCarryNote(pref.encumbrance, lb, cap) ? ' over' : '') + '">Carrying <b>' + Math.round(lb * 10) / 10 + ' lb</b>'
    + (pref.encumbrance === 'none' ? '' : ' of ' + cap + ' lb') + csCarryNote(pref.encumbrance, lb, cap)
    + (items.some(m => m.reqAttune) ? ' · attuned ' + attuned + ' of ' + attMax : '') + '</div>';
  const gearType = m => { const st = m.stats || (m.base && CS.R && CS.R.items[m.base]); return st && /^(M|R|LA|MA|HA|S)(\||$)/.test(String(st.type)); };
  const lootRows = csLootRows(pc);
  const row = (m, i) => '<div class="cs-item' + (m.equipped === false ? ' off' : '') + '">'
    + (gearType(m) ? '<label class="cs-eq" title="Equipped"><input type="checkbox" data-cs-equip="' + i + '"' + (m.equipped !== false ? ' checked' : '') + (ro ? ' disabled' : '') + '></label>' : '<span class="cs-eq"></span>')
    + '<button class="cs-itemn" data-cs-open="it:' + i + '"><b>' + csE(m.name) + '</b>' + csItemSub(m, pc) + '</button>'
    + (m.reqAttune ? '<label class="cs-att"' + (!m.attuned && attuned >= attMax ? ' title="Already attuned to ' + attMax + ' items"' : '') + '><input type="checkbox" data-cs-attune="' + i + '"' + (m.attuned ? ' checked' : '') + (ro || (!m.attuned && attuned >= attMax) ? ' disabled' : '') + '> attuned</label>' : '')
    + '<span class="cs-qty">' + (ro ? '' : '<button class="btn small" data-cs-qty="' + i + ':-1" aria-label="One fewer">−</button>') + '×' + (m.qty || 1)
    + (ro ? '' : '<button class="btn small" data-cs-qty="' + i + ':1" aria-label="One more">+</button>') + '</span>'
    + (boxes.length && !CS_CONTAINER.test(m.name) && !ro ? '<select class="cb-sel cs-in" data-cs-in="' + i + '" aria-label="Carried in"><option value="">carried</option>'
      + boxes.map(x => '<option' + (m.in === x.name ? ' selected' : '') + '>' + csE(x.name) + '</option>').join('') + '</select>' : (m.in ? '<span class="cb-dim">in ' + csE(m.in) + '</span>' : ''))
    + '<span class="cb-dim cs-wt">' + (m.weight ? (csItemWeight(items, m) ? Math.round(csItemWeight(items, m) * 10) / 10 + ' lb' : 'weightless') : '') + '</span>'
    + (!ro && !m.charges && csCatalogCharges(m) ? '<button class="btn small" data-cs-trackchg="' + i + '" title="Count this item\u2019s charges">Track charges</button>' : '')
    + (ro ? '' : '<button class="btn small" data-cs-del="' + i + '" aria-label="Remove ' + csE(m.name) + '">✕</button>') + '</div>'
    + (CS.open['it:' + i] ? '<div class="cs-feat-t cs-itemt">' + csItemText(m) + (m.notes ? '<div class="cs-itemnotes">' + csE(m.notes) + '</div>' : '') + (ro ? '' : csItemEditHtml(m, i)) + '</div>' : '');
  // As D&D Beyond lays it out: what's carried loose, then each container with
  // what's in it and its load against what it holds.
  const loose = items.map((m, i) => [m, i]).filter(([m]) => !m.in || !boxes.some(x => x.name === m.in));
  const r1 = n => Math.round(n * 10) / 10;
  const boxSec = x => {
    const inside = items.map((m, i) => [m, i]).filter(([m]) => m.in === x.name && m !== x);
    const cap = csBoxCapacity(x), wt = inside.reduce((n, [m]) => n + (+m.weight || 0) * (m.qty || 1), 0), cnt = inside.reduce((n, [m]) => n + (m.qty || 1), 0);
    const load = cap && cap.lb ? ' · ' + r1(wt) + ' / ' + cap.lb + ' lb' : cap && cap.count ? ' · ' + cnt + ' / ' + cap.count + ' ' + cap.of : wt ? ' · ' + r1(wt) + ' lb' : '';
    const over = !!cap && (cap.lb ? wt > cap.lb : cnt > cap.count);
    const shut = !!(CS.boxShut || {})[x.name];
    return '<div class="cs-boxh' + (over ? ' over' : '') + '" data-cs-box="' + csE(x.name) + '"><button class="cs-linkbtn" data-cs-boxshut="' + csE(x.name) + '" aria-label="' + (shut ? 'Show' : 'Hide') + ' contents">' + (shut ? '▸' : '▾') + '</button>'
      + '<b>' + csE(x.name) + '</b><span class="cb-dim">' + inside.length + ' item' + (inside.length === 1 ? '' : 's') + load + (over ? ' — too full' : '') + (CS_WEIGHTLESS.test(x.name) ? ' · contents weigh nothing' : '') + '</span></div>'
      + (shut ? '' : inside.length ? inside.map(([m, i]) => row(m, i)).join('') : '<div class="cb-dim cs-boxempty">Empty' + (CS.readOnly ? '' : ' — choose “' + csE(x.name) + '” beside an item to put it in') + '.</div>');
  };
  h += '<div class="cs-inv">' + (items.length ? (boxes.length ? '<div class="cs-boxh"><b>Equipment</b></div>' : '') + loose.map(([m, i]) => row(m, i)).join('') + boxes.map(boxSec).join('')
    : (lootRows ? '' : '<div class="cb-dim">Nothing carried.</div>')) + lootRows + '</div>';
  h += csPartyLootHtml(pc);
  h += '<h5>Other possessions</h5>' + (ro ? (pc.possessions ? '<div class="cs-note">' + csE(pc.possessions).replace(/\n/g, '<br>') + '</div>' : '<div class="cb-dim">None.</div>')
    : '<textarea class="cs-possess" data-cs-possess rows="2" maxlength="2000" placeholder="Treasure, property, holdings — anything not in the list.">' + csE(pc.possessions || '') + '</textarea>');
  if (!ro){
    const e = csGearFind(CS.q);
    const bases = e && e.kind === 'variant' && typeof sktMagicBases === 'function' ? sktMagicBases(CS.R, e) : null;
    h += '<h5>Add an item</h5><div class="cs-add"><input data-cs-q list="cs-gear-dl" placeholder="' + (CS.gear ? 'Search gear and magic items…' : 'Loading the item list…') + '" value="' + csE(CS.q || '') + '">'
      + (bases ? '<select class="cb-sel" data-cs-qbase><option value="">Which one?</option>' + bases.map(k => '<option value="' + csE(k) + '"' + (CS.qBase === k ? ' selected' : '') + '>' + csE(CS.R.items[k].name) + '</option>').join('') + '</select>' : '')
      + '<button class="btn" data-cs="additem"' + (e && (!bases || (CS.qBase && bases.includes(CS.qBase))) ? '' : ' disabled') + '>Add</button>'
      + (csPrice(e) ? '<button class="btn primary" data-cs="buyitem">Buy (' + sktCoinText(csPrice(e)) + ')</button>' : '') + '</div>'
      + '<datalist id="cs-gear-dl">' + csGearEntries().map(x => '<option value="' + csE(x.name) + '">' + csE(x.rarity && x.rarity !== 'none' ? x.rarity : '') + '</option>').join('') + '</datalist>'
      + '<div class="cs-add"><input data-cs-custom placeholder="Or a custom item…" maxlength="60"><input type="number" min="0" step="0.1" data-cs-customwt placeholder="lb" aria-label="Weight">'
      + '<select class="cb-sel" data-cs-customkind aria-label="Kind"><option value="">Gear</option><option value="simple">Simple weapon</option><option value="martial">Martial weapon</option><option value="LA">Light armour</option><option value="MA">Medium armour</option><option value="HA">Heavy armour</option><option value="S">Shield</option></select>'
      + '<input data-cs-customstat placeholder="1d8 slashing / AC 14" maxlength="30" aria-label="Damage or armour class">'
      + '<input type="number" min="0" max="3" data-cs-custombonus placeholder="+0" aria-label="Magic bonus">'
      + '<button class="btn" data-cs="addcustom">Add</button></div>';
  }
  return h;
}
// D&D Beyond's item Customize: rename it, note it, its weight and value.
function csItemEditHtml(m, i){
  return '<div class="cs-itemedit"><label>Name <input data-cs-itemedit="' + i + ':name" value="' + csE(m.name || '') + '" maxlength="60"></label>'
    + '<label>Notes <input data-cs-itemedit="' + i + ':notes" value="' + csE(m.notes || '') + '" maxlength="200" placeholder="Engraved, borrowed, cursed…"></label>'
    + '<label>Weight (lb each) <input type="number" min="0" step="0.1" data-cs-itemedit="' + i + ':weight" value="' + (m.weight || 0) + '"></label>'
    + '<label>Value (gp each) <input type="number" min="0" step="0.01" data-cs-itemedit="' + i + ':gp" value="' + (m.value ? Math.round(m.value) / 100 : 0) + '"></label>'
    // A homebrew or custom item can need attunement too, and then counts
    // toward the limit like any other.
    + '<label class="cb-inline"><input type="checkbox" data-cs-itemedit="' + i + ':reqAttune"' + (m.reqAttune ? ' checked' : '') + '> Requires attunement</label></div>';
}
function csGearEntries(){ return [].concat(CS.magic || [], CS.gear || []); }
// An item's description: from the item data where it has one, else what
// the sheet knows (its weapon or armour numbers, its bonuses).
function csItemText(m){
  const n = String(m.name || '').toLowerCase();
  const named = (CS.magic || []).find(x => x.name.toLowerCase() === n && x.text);
  const bi = m.base && CS.R && CS.R.items[m.base];
  const st = m.stats || bi;
  const facts = [];
  if (m.rarity) facts.push(m.rarity + (m.reqAttune ? ', requires attunement' : ''));
  if (st && st.dmg1) facts.push(st.dmg1 + (st.dmgType ? ' ' + ({ A: 'acid', B: 'bludgeoning', C: 'cold', F: 'fire', O: 'force', L: 'lightning', N: 'necrotic', P: 'piercing', I: 'poison', Y: 'psychic', R: 'radiant', S: 'slashing', T: 'thunder' }[st.dmgType] || '') : ''));
  if (st && st.ac) facts.push('AC ' + st.ac);
  ['bonusWeapon', 'bonusAc', 'bonusSavingThrow', 'bonusSpellAttack', 'bonusSpellSaveDc'].forEach(k => { if (m[k]) facts.push({ bonusWeapon: 'weapon', bonusAc: 'AC', bonusSavingThrow: 'saving throws', bonusSpellAttack: 'spell attack', bonusSpellSaveDc: 'spell save DC' }[k] + ' +' + m[k]); });
  if (m.destroyed) facts.push('destroyed (corroded)');
  else if (+m.corroded) facts.push('corroded: −' + m.corroded + ' to damage rolls');
  if (m.weight) facts.push(m.weight + ' lb each');
  const text = named ? named.text : bi && bi.entries ? (typeof sktRulesText === 'function' ? sktRulesText(bi.entries) : '') : '';
  return '<div class="cb-dim">' + csE(facts.join(' · ')) + '</div>' + (text ? csE(text).replace(/\n/g, '<br>') : (m.custom ? '<i>Your own item.</i>' : ''));
}
// ── Magic items in use ───────────────────────────────────────────────────────
// What an item does beyond its numbers, as D&D Beyond shows it: its spells
// (an Instrument of the Bards' seven, once a day each) with a Cast button,
// an ability it grants (an Eldritch Claw Tattoo's bonus action, once a day),
// and the uses left. Only while it's in use: carried, worn if it's gear, and
// attuned where it needs that. Uses are kept on the item ({ used: { key: n } })
// and a long rest brings them back.

// The catalogue's entry merged under what the character's copy says, so an
// item added before the sheet knew about spells still has them.
// A Spell Scroll: its level from its name ("Spell Scroll (3rd Level)",
// "(Level 3)", "(Cantrip)"), and the spell written on it (m.scrollSpell,
// chosen on the sheet; the item is then "Spell Scroll (3rd Level): Fireball").
// The scroll's own save DC and attack bonus by level (the DMG's table). A
// scroll was only its level: no spell, nothing to cast.
// A scroll named for its spell, as loot is ("Scroll of Fireball", "Spell
// Scroll of Cure Wounds"): that spell, at its own level. (Not a Scroll of
// Protection: no spell by that name.)
function csScrollSpellOf(m){
  if (m && m.scrollSpell) return m.scrollSpell;
  const x = /^(?:Spell )?Scroll of (.+?)\s*$/i.exec(String((m && m.name) || ''));
  const s = x && typeof csSpell === 'function' ? csSpell(x[1]) : null;
  return s ? s.name : null;
}
function csScrollLevel(m){
  const n = String((m && m.name) || '');
  if (!/^Spell Scroll\b/i.test(n)){ const sp = csScrollSpellOf(m), s = sp && csSpell(sp); return s ? +s.level || 0 : null; }
  if (/\(cantrip\)/i.test(n)) return 0;
  const x = /\((\d)(?:st|nd|rd|th) level\)|\(level (\d)\)/i.exec(n);
  return x ? +(x[1] || x[2]) : null;
}
const CS_SCROLL_DC = [13, 13, 13, 15, 15, 17, 17, 18, 18, 19], CS_SCROLL_ATK = [5, 5, 5, 7, 7, 9, 9, 10, 10, 11];
function csItemInfo(m){
  const n = String((m && m.name) || '').toLowerCase().replace(/^(spell scroll \([^)]*\)):.*$/, '$1');
  const e = ((CS && CS.magic) || []).find(x => x.name.toLowerCase() === n) || {};
  const charges = +m.charges || +e.charges || 0;
  return {
    rarity: m.rarity || e.rarity || '', reqAttune: !!(m.reqAttune || e.reqAttune), attuneBy: m.attuneBy || e.attuneBy || '',
    spells: csItemSpellList(csScrollSpellOf(m) ? [{ n: csScrollSpellOf(m), per: 'scroll' }] : (m.spells || e.spells || null), charges), unarmed: !!(m.unarmed || e.unarmed), charges, props: e.props || null,
    text: e.text || '',
  };
}
// An item's spells as the sheet tracks them. A "shared" daily use with only
// one spell in it is that spell's own (a Cape of the Mountebank's Dimension
// Door). A charged item's spell listed "at will" costs a charge a spell level
// (a Staff of Healing's Cure Wounds).
function csItemSpellList(list, charges){
  if (!list) return null;
  return list.map(sp => {
    if (sp.per === 'will' && charges){ const sx = csSpell(sp.n); return Object.assign({}, sp, { per: 'charges', k: Math.max(1, sx ? +sx.level || 0 : 1), perLevel: true }); }
    if ((sp.per === 'day' || sp.per === 'rest') && !sp.each && list.filter(x => x.per === sp.per && x.k === sp.k && !x.each).length === 1) return Object.assign({}, sp, { each: true });
    return sp;
  });
}
// Who an item lets attune ("by a bard", "by a cleric or paladin", "by a
// spellcaster"), against the character's classes: '' when they qualify or
// the book names nobody, else what they'd need.
const CS_CASTERS = ['artificer', 'bard', 'cleric', 'druid', 'paladin', 'ranger', 'sorcerer', 'warlock', 'wizard'];
function csAttuneMiss(pc, by){
  const t = String(by || '').toLowerCase(); if (!t || !pc) return '';
  const cls = pc.build ? [pc.build.cls].concat((pc.build.multi || []).map(x => x.cls)).filter(Boolean).map(c => String(c).toLowerCase()) : csImpClasses(pc);
  const named = ['artificer', 'barbarian', 'bard', 'cleric', 'druid', 'fighter', 'monk', 'paladin', 'ranger', 'rogue', 'sorcerer', 'warlock', 'wizard'].filter(c => new RegExp('\\b' + c + 's?\\b').test(t));
  const caster = /spellcaster/.test(t);
  if (!named.length && !caster) return '';
  if (named.some(c => cls.includes(c)) || (caster && cls.some(c => CS_CASTERS.includes(c)))) return '';
  return t.replace(/^by an? /, '');
}
// "Rare · requires attunement by a bard", under an item's name, and a note
// when the character isn't one.
function csItemSub(m, pc){
  const i = csItemInfo(m);
  const r = /^(none|unknown)/i.test(i.rarity) ? '' : _csTitle(i.rarity);
  const a = i.reqAttune ? 'requires attunement' + (i.attuneBy ? ' ' + i.attuneBy : '') : '';
  const miss = i.reqAttune && pc ? csAttuneMiss(pc, i.attuneBy) : '';
  return r || a ? '<span class="cs-item-sub">' + csE([r, a].filter(Boolean).join(' · '))
    + (miss ? ' <b class="cs-item-warn">— ' + csE(pc.name) + ' isn’t a ' + csE(miss) + '</b>' : '') + '</span>' : '';
}
// The most a character can attune to: 3, more for an artificer.
function csAttuneMax(pc){ return sktRuleOn('attune') ? +((pc.sheet || {}).attuneMax) || 3 : Infinity; }
// The items in use, in attunement order up to the limit.
function csActiveItems(pc){
  const max = csAttuneMax(pc); let n = 0;
  return csItems(pc).filter(m => {
    if (!m || (!pc.build && m.equipped === false)) return false;
    if (!m.reqAttune) return true;
    if (!m.attuned || n >= max) return false;
    n++; return true;
  });
}
// How the item's ability is used, from its description: the kind of action,
// and whether it's once a day.
function csItemAbility(text){
  const t = String(text || '');
  const kind = /\b(as|use|take) a bonus action\b/i.test(t) ? 'Bonus action'
    : /\b(as|use|take) (a|your) reaction\b/i.test(t) ? 'Reaction'
    : /\b(as|use|take) an action\b|\bmagic action\b/i.test(t) ? 'Action' : '';
  // The paragraph that says how, shown under the item; and extra damage it
  // deals ("an extra 1d6 force damage"), for a roll button.
  const how = kind === 'Bonus action' ? /bonus action/i : kind === 'Reaction' ? /reaction/i : /\b(as|use|take) an action\b|magic action/i;
  const para = kind ? (t.split(/\n+/).find(x => how.test(x)) || '') : '';
  const xd = /extra (\d+d\d+) (\w+) damage/i.exec(para);
  return { kind, daily: /until the next dawn|once per day|once each day/i.test(t), para, xdmg: xd ? xd[1] + ' ' + xd[2] : '' };
}
// One named property's use: the action it takes, how often ("once per
// short or long rest", "three times ... at the next dawn"), the save it
// calls for, extra damage, a charge it spends.
const CS_NUMW = { once: 1, twice: 2, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6 };
function csPropUse(text){
  const t = String(text || ''), a = csItemAbility(t);
  const times = /can be used (once|twice|one|two|three|four|five|six|\d+)(?: times?)?/i.exec(t) || /has (one|two|three|four|five|six|\d+) uses/i.exec(t);
  const k = times ? (CS_NUMW[times[1].toLowerCase()] || +times[1] || 1) : 1;
  let uses = null;
  if (/until (?:you finish )?a short or long rest|until you finish a short rest/i.test(t)) uses = { k, rest: 'short' };
  else if (/until (?:you finish )?a long rest|until the next dawn|at the next dawn|daily at dawn|until dawn|once per day|once each day/i.test(t) || times) uses = { k, rest: 'long' };
  const sv = /(?:DC )?(\d+) (Strength|Dexterity|Constitution|Intelligence|Wisdom|Charisma) saving throw/i.exec(t);
  const ch = /expend (\d+|one|a) charges?/i.exec(t);
  return { kind: a.kind, uses, xdmg: a.xdmg, dc: sv ? 'DC ' + sv[1] + ' ' + sv[2].slice(0, 3).toUpperCase() : '',
           charge: ch ? (CS_NUMW[ch[1].toLowerCase()] || +ch[1] || 1) : 0 };
}
// The properties worth a row: ones you use (an action, or uses it counts,
// not a note on when charges come back),
// leaving out a rune's Gift (an 8-hour transfer that destroys the item) and
// one that only casts a spell the item already lists.
function csItemPropRows(i){
  const names = (i.spells || []).map(sp => csSpellNm(sp.n).toLowerCase());
  return (i.props || []).map(pr => ({ pr, u: csPropUse(pr.text) }))
    .filter(x => (x.u.kind || (x.u.uses && /can be used|has (?:one|two|three|four|five|six|\d+) uses/i.test(x.pr.text))) && !/^gift of\b/i.test(x.pr.name) && !names.some(n => x.pr.text.toLowerCase().includes(n)));
}
// What an item in use does to the character, in a line: "+1 AC · +1 to
// saving throws", "STR 19", "Resistance: cold", "Advantage on Stealth
// checks" — so it can be seen working. And what only sometimes applies.
const CS_ABN = { str: 'STR', dex: 'DEX', con: 'CON', int: 'INT', wis: 'WIS', cha: 'CHA' };
function csItemEffects(m){
  const f = csItemFx(m), out = [], sg = n => (n > 0 ? '+' : '') + n;
  const n = (k, v) => { const x = parseInt(v != null ? v : f[k], 10); return isNaN(x) ? 0 : x; };
  const gear = !!(m.stats || m.base);
  if (n('bonusAc', m.bonusAc) && !gear) out.push(sg(n('bonusAc', m.bonusAc)) + ' AC' + (m.unarmoredOnly ? ' without armour' + (m.noShield ? ' or a shield' : '') : ''));
  if (n('bonusWeapon', m.bonusWeapon) && gear) out.push(sg(n('bonusWeapon', m.bonusWeapon)) + ' to attack and damage');
  if (f.unarmed && n('bonusWeapon', m.bonusWeapon)) out.push(sg(n('bonusWeapon', m.bonusWeapon)) + ' to unarmed strikes');
  if (n('bonusSavingThrow')) out.push(sg(n('bonusSavingThrow')) + ' to saving throws');
  if (n('bonusAbilityCheck')) out.push(sg(n('bonusAbilityCheck')) + ' to ability checks');
  if (n('bonusProficiencyBonus')) out.push(sg(n('bonusProficiencyBonus')) + ' proficiency bonus');
  if (n('bonusSpellAttack')) out.push(sg(n('bonusSpellAttack')) + ' spell attack');
  if (n('bonusSpellSaveDc')) out.push(sg(n('bonusSpellSaveDc')) + ' spell save DC');
  if (n('bonusSavingThrowConcentration')) out.push(sg(n('bonusSavingThrowConcentration')) + ' to concentration saves');
  const a = f.ability;
  if (a && typeof a === 'object'){
    Object.keys(a.static || {}).forEach(k => out.push((CS_ABN[k] || k) + ' ' + a.static[k]));
    Object.keys(CS_ABN).forEach(k => { if (typeof a[k] === 'number') out.push(CS_ABN[k] + ' ' + sg(a[k]) + ' (max 20)'); });
  }
  const list = v => [].concat(v || []).filter(x => typeof x === 'string');
  if (list(f.resist).length) out.push('Resistance: ' + list(f.resist).join(', '));
  if (list(f.immune).concat(list(f.conditionImmune)).length) out.push('Immunity: ' + list(f.immune).concat(list(f.conditionImmune)).join(', '));
  if (list(f.vulnerable).length) out.push('Vulnerability: ' + list(f.vulnerable).join(', '));
  const sp = f.modifySpeed;
  if (sp && typeof sp === 'object'){
    Object.keys(sp.static || {}).forEach(k => out.push(_csTitle(k) + ' ' + sp.static[k] + ' ft' + (k === 'walk' ? ' (unless higher)' : '')));
    Object.keys(sp.equal || {}).forEach(k => out.push(_csTitle(k) + ' speed equal to ' + sp.equal[k] + 'ing'));
    Object.keys(sp.bonus || {}).forEach(k => out.push(sg(+sp.bonus[k]) + ' ft to ' + (k === '*' ? 'every speed' : k + ' speed')));
    Object.keys(sp.multiply || {}).forEach(k => out.push(_csTitle(k) + ' speed ×' + sp.multiply[k] + (f.active ? ' — on' : ' while switched on')));
  }
  const tf = f.textFx || {};
  (tf.adv || []).forEach(x => out.push('Advantage on ' + x.on.map(t => t === 'init' ? 'initiative' : t.startsWith('check:') ? _csTitle(t.slice(6).replace(/_/g, ' ')) + ' checks' : (CS_ABN[t.slice(3)] || t) + ' checks').join(' and ')));
  Object.keys(tf.skill || {}).forEach(k => out.push(sg(tf.skill[k]) + ' to ' + (typeof SKT_SKILL_LABEL !== 'undefined' ? SKT_SKILL_LABEL[k] : k) + ' checks'));
  if (tf.senses && tf.senses.darkvision) out.push('Darkvision ' + tf.senses.darkvision + ' ft');
  if ((tf.langs || []).length) out.push('Languages: ' + tf.langs.join(', '));
  if ((tf.weapons || []).length) out.push('Proficiency: ' + tf.weapons.join(', '));
  (tf.dmg || []).forEach(d => out.push(sg(d.n) + ' damage with a ' + d.w.join(' or ')));
  return { line: out, notes: (tf.notes || []).map(x => x.replace(/^[^:]*:\s*/, '')) };
}
// An imported character's senses and languages from items in use, shown
// beside the PDF's (which are its own text, left alone).
function csItemTextAll(pc){ return csActiveItems(pc).map(m => ({ m, f: (csItemFx(m).textFx || {}) })); }
function csItemSensesHtml(pc){
  const dv = csItemTextAll(pc).filter(x => x.f.senses && x.f.senses.darkvision);
  return dv.length ? '<div class="cs-note">Darkvision ' + Math.max(...dv.map(x => x.f.senses.darkvision)) + ' ft. (' + csE(dv.map(x => x.m.name).join(', ')) + ')</div>' : '';
}
function csItemProfs(pc){
  const all = csItemTextAll(pc), langs = [...new Set([].concat(...all.map(x => x.f.langs || [])))], wp = [...new Set([].concat(...all.map(x => x.f.weapons || [])))];
  return [langs.length ? langs.join(', ') : '', wp.length ? wp.map(_csTitle).join(', ') : ''].filter(Boolean).join('; ');
}
// The items worth a place in Actions: what they change, their spells, a
// usable ability, charges.
function csItemActions(pc){
  return csActiveItems(pc).map(m => {
    const i = csItemInfo(m);
    return { m, i, ab: csItemAbility(i.text), rows: csItemPropRows(i), fx: csItemEffects(m) };
  }).filter(x => x.i.spells || csScrollLevel(x.m) != null || x.i.charges || x.rows.length || x.fx.line.length || x.fx.notes.length || (x.ab.kind && (x.i.rarity || x.i.reqAttune)) || csPotionHeal(x.m, x.i));
}
const csSpellNm = n => { const s = csSpell(n); return s ? s.name : _csTitle(n); };
// What one of an item's uses is: the item's charges ('c'), its once-a-day
// ability ('ab'), one spell's own uses ('sp:Fly'), or a pool its spells
// share ('day:3').
function csItemUseMax(m, key){
  const info = csItemInfo(m);
  if (key === 'c') return info.charges;
  if (key === 'ab') return 1;
  if (/^spr?:/.test(key)){ const nm = key.replace(/^spr?:/, ''); const sp = (info.spells || []).find(s => csSpellNm(s.n) === nm); return sp ? (sp.k || 1) : 1; }
  if (/^(sr|lr):/.test(key)){ const pr = (info.props || []).find(x => x.name === key.slice(3)); const u = pr && csPropUse(pr.text).uses; return u ? u.k : 1; }
  return +key.split(':')[1] || 1;
}
// The uses left of one of those. Charges on a built character are its
// Limited use pool (the builder makes one per charged item).
function csItemUses(pc, m, key){
  if (key === 'c' && pc.build){
    const r = (pc.resources || []).find(x => x.name === m.name);
    if (r) return { max: +r.max || 0, left: +r.current || 0, key };
  }
  const max = csItemUseMax(m, key), used = +((m.used || {})[key]) || 0;
  return { max, left: Math.max(0, max - used), key };
}
function csItemPips(pc, m, u){
  const ro = CS.readOnly;
  return '<span class="cs-pips">' + Array.from({ length: Math.min(u.max, 20) }, (_, n) => '<button class="cs-pip' + (n < u.left ? ' on' : '') + '" data-cs-ipip="'
    + csE(m.name + '|' + u.key + '|' + n) + '"' + (ro ? ' disabled' : ' title="' + (n < u.left ? 'Used one? Tap' : 'Got one back? Tap') + '"') + ' aria-label="' + csE(m.name) + ' use ' + (n + 1) + '"></button>').join('') + '</span>';
}
// One of an item's spells: its level and timing, the save or attack at the
// character's own numbers, its uses, and Cast.
function csItemSpellRow(pc, m, info, sp){
  const sh = pc.sheet || {}, ro = CS.readOnly, s = csSpell(sp.n), nm = csSpellNm(sp.n);
  const scl = sp.per === 'scroll' ? csScrollLevel(m) : null;
  const key = sp.per === 'scroll' ? 'scroll' : sp.per === 'charges' ? 'c' : sp.per === 'will' || sp.per === 'item' ? '' : sp.each ? (sp.per === 'rest' ? 'spr:' : 'sp:') + nm : sp.per + ':' + sp.k;
  const u = key && key !== 'scroll' ? csItemUses(pc, m, key) : null;
  const cost0 = sp.per === 'charges' ? (sp.k || 1) : 1;
  // Cast higher for more charges — a Staff of Healing's Cure Wounds (a charge
  // a level), a Wand of Fireballs ("one level higher for each additional
  // charge"). It cast at the lowest only, whatever the charges.
  const base = s ? +s.level || 0 : 0;
  const up = base && sp.per === 'charges' && (sp.perLevel || /\beach (?:additional|extra) charge\b|\bfor each charge (?:you expend )?(?:above|beyond) the first\b/i.test(info.text || ''));
  const ik = m.name + '|' + (s ? s.name : sp.n);
  const top = up ? Math.min(9, base + Math.max(0, ((u && u.left) || 0) - cost0)) : base;
  const at = up ? Math.max(base, Math.min(top, +((CS.iLvl || {})[ik]) || base)) : scl != null ? Math.max(base, scl) : base;
  const cost = cost0 + (at - base);
  const can = !ro && (!u || u.left >= cost);
  const lvSel = up && top > base && !ro ? '<select class="cb-sel cs-castlvl" data-cs-ilvlsel="' + csE(ik) + '" aria-label="Cast at level">' + Array.from({ length: top - base + 1 }, (_, i) => base + i).map(x => '<option value="' + x + '"' + (x === at ? ' selected' : '') + '>' + CS_ORD[x] + '</option>').join('') + '</select>' : '';
  // The DC the item gives ("save DC 17"), else the character's own; a
  // character who doesn't cast and an item that doesn't say: the save alone.
  const idc = /\bsave DC (?:of |is )?(\d+)/i.exec(info.text || ''), dc = scl != null ? CS_SCROLL_DC[scl] : idc ? +idc[1] : sh.spellSaveDc;
  const sv = s && (s.savingThrow || [])[0] ? String(s.savingThrow[0]).slice(0, 3).toUpperCase() + ' save' + (dc ? ' DC ' + dc : '') : '';
  const atk = s && (s.spellAttack || []).length && scl != null ? '<button class="btn small" data-cs-spatk="1" data-cs-spatkn="' + csE(s.name) + '" data-cs-spatkv="' + CS_SCROLL_ATK[scl] + '">Attack +' + CS_SCROLL_ATK[scl] + '</button>'
    : s && (s.spellAttack || []).length && sh.spellAtkBonus != null && sh.spellAtkBonus !== '' ? '<button class="btn small" data-cs-spatk="1" data-cs-spatkn="' + csE(s.name) + '">Attack ' + csE(csAtkText(sh.spellAtkBonus)) + '</button>' : '';
  // Its damage or healing to roll, as the spell list's own rows have — a
  // Wand of Magic Missiles' darts, a Staff of Healing's Cure Wounds had none.
  const lv = at, scMod = (parseInt(sh.spellAtkBonus, 10) || 0) - (sh.profBonus || 0);
  const dmg = lv && typeof csSpellDamage === 'function' && csSpellDamage(s, lv) ? '<button class="btn small" data-cs-spdmg="' + csE(nm) + '" data-cs-ilvl="' + lv + '">' + csDmgHtml(csSpellDamageTyped(s, lv)) + '</button>' + csTypeUi(s) : '';
  const heal = lv && typeof csSpellHeal === 'function' && csSpellHeal(s, lv, scMod) ? '<button class="btn small cs-heal" data-cs-spheal="' + csE(nm) + '" data-cs-ilvl="' + lv + '">Heal ' + csE(csSpellHeal(s, lv, scMod)) + '</button>' : csTempBtn(s, lv, nm, true);
  const per = sp.per === 'will' ? 'at will' : sp.per === 'charges' ? cost + ' charge' + (cost > 1 ? 's' : '') + (sp.perLevel ? ', +1 a level higher' : '')
    : sp.per === 'day' ? sp.k + '/day' + (sp.each ? '' : ', shared') : sp.per === 'rest' ? sp.k + '/short rest' + (sp.each ? '' : ', shared')
    : sp.per === 'scroll' ? 'the scroll is used up' + ((+m.qty || 1) > 1 ? ' (' + (+m.qty || 1) + ')' : '') : '';
  const ok = 'isp:' + m.name + ':' + nm;
  return '<div class="cs-spell cs-ispell"><button class="cs-spell-n" data-cs-open="' + csE(ok) + '"><b>' + csE(nm) + '</b>'
    + (s && s.concentration ? '<i class="cs-tag" title="Concentration">C</i>' : '')
    + '<span class="cb-dim">' + csE([s ? (+s.level ? CS_ORD[+s.level] : 'Cantrip') : '', s ? csSpellMeta(s) : ''].filter(Boolean).join(' · ')) + '</span></button>'
    + '<span class="cs-spell-c">' + (sv ? '<span class="cs-save">' + csE(sv) + '</span>' : '') + atk + dmg + heal
    + (u && sp.each ? csItemPips(pc, m, u) : '')
    + '<span class="cb-dim">' + csE(per) + '</span>' + lvSel
    + (ro ? '' : '<button class="btn small" data-cs-icast="' + csE(m.name + '|' + nm + '|' + key + '|' + cost + '|' + at) + '"' + (can ? '' : ' disabled') + '>Cast</button>') + '</span>'
    + (CS.open[ok] ? '<div class="cs-feat-t">' + (s ? csE(csSpellText(s)).replace(/\n/g, '<br>') : 'This spell isn’t in the rules data here.') + '</div>' : '') + '</div>';
}
// The Actions tab's "Magic items" section.
// A healing potion's dice, from its text ("regains 2d4 + 2 Hit Points").
function csPotionHeal(m, i){
  if (!/^potion\b/i.test(String(m && m.name || ''))) return '';
  const x = /regains? (\d+d\d+(?:\s*\+\s*\d+)?) hit points/i.exec((i && i.text) || '');
  return x ? x[1].replace(/\s+/g, '') : '';
}
// A magic item's charges back at dawn, after a long rest: its dice, to roll
// here or to type the number rolled at the table.
function csDawnHtml(pc, r){
  const p = (pc.dawnRegain || []).find(x => x.name === r.name);
  if (!p || CS.readOnly) return '';
  return '<span class="cs-dawn" data-cs-dawnname="' + csE(r.name) + '"><span class="cb-dim">dawn: regains ' + csE(p.dice) + '</span>'
    + '<button class="btn small" data-cs-dawnroll="' + csE(r.name) + '">🎲 Roll</button>'
    + '<input type="number" min="0" inputmode="numeric" data-cs-dawnval="' + csE(r.name) + '" aria-label="Charges rolled" placeholder="rolled">'
    + '<button class="btn small" data-cs-dawnset="' + csE(r.name) + '">Add</button></span>';
}
function csDawnApply(pc, name, typed){
  const p = (pc.dawnRegain || []).find(x => x.name === name); if (!p) return;
  if (p.item && !(pc.resources || []).some(x => x.name === name)){
    // An imported character's item, which counts its own spent charges.
    const roll = typed != null ? { total: typed, detail: typed + ' (rolled at the table)' } : sktDamageRoll(p.dice, false);
    csLog({ kind: 'dmg', plain: true, label: name + ' regains charges', total: roll.total, detail: roll.detail, type: 'charges' });
    return csEdit(name + ': ' + roll.total + ' charges back', q => {
      [q.inventory, q.build && q.build.items].forEach(l => (l || []).forEach(m => {
        if (!m || m.name !== name || !m.used) return;
        const left = Math.max(0, (+m.used.c || 0) - roll.total);
        if (left) m.used = Object.assign({}, m.used, { c: left }); else { const u = Object.assign({}, m.used); delete u.c; if (Object.keys(u).length) m.used = u; else delete m.used; }
      }));
      q.dawnRegain = (q.dawnRegain || []).filter(x => x.name !== name);
      if (!q.dawnRegain.length) delete q.dawnRegain;
    });
  }
  const roll = typed != null ? { total: typed, detail: typed + ' (rolled at the table)' } : sktDamageRoll(p.dice, false);
  csLog({ kind: 'dmg', plain: true, label: name + ' regains charges', total: roll.total, detail: roll.detail, type: 'charges' });
  csEdit(name + ': ' + roll.total + ' charges back', q => {
    const r = (q.resources || []).find(x => x.name === name);
    if (r) r.current = Math.min(+r.max || 0, (+r.current || 0) + roll.total);
    q.dawnRegain = (q.dawnRegain || []).filter(x => x.name !== name);
    if (!q.dawnRegain.length) delete q.dawnRegain;
  });
}
// Drinking a potion is a Bonus Action in the 2024 rules, an action in 2014's:
// the player app's turn card shows it spent.
function csDrinkEcon(pc){
  const ed = (pc.build && pc.build.edition) || pc.rules || '2024';
  if (CS.embed && typeof paMarkEcon === 'function') paMarkEcon(ed === '2014' ? 'action' : 'bonus');
}
// Drink it: heal by the roll (the app's, or the total typed), and one potion
// fewer — from the character's own things ('i:Name') or the loot ('l:id').
function csDrink(pc, key, typed){
  const own = key.startsWith('i:'), id = key.slice(2);
  let m, take;
  if (own){
    const items = csItems(pc), at = items.findIndex(x => x.name === id && (x.qty || 1) > 0); if (at < 0) return;
    m = items[at];
    take = () => csItemsEdit('Drank ' + m.name, l => { const x = l[at]; if (!x) return; x.qty = (x.qty || 1) - 1; if (x.qty <= 0) l.splice(at, 1); });
  } else {
    const L = csLootRead(), x = (L.items || []).find(y => y.id === id); if (!x) return;
    m = csLootAsItem(x);
    take = () => { const L2 = csLootRead(), y = (L2.items || []).find(z => z.id === id); if (!y) return; const q = Math.max(1, +y.qty || 1); if (q > 1) y.qty = q - 1; else L2.items = L2.items.filter(z => z !== y); csLootWrite(L2); };
  }
  const dice = csPotionHeal(m, csItemInfo(m)); if (!dice) return;
  const r = typed != null ? { kind: 'dmg', label: m.name + ' heals', total: typed, detail: typed + ' (rolled at the table)' }
    : Object.assign({ kind: 'dmg', label: m.name + ' heals' }, sktDamageRoll(dice, false));
  r.type = 'hit points'; r.noAsk = true; r.applied = true;   // (it has its own box for the roll; healed below)
  take(); csDrinkEcon(pc);
  panelDefs.party._applyHpDelta(csIdx(), r.total, null); csLog(r); csCommit();
}
// Drinking a potion, once Drink is pressed: roll it here, or type the total
// rolled at the table — then it heals and the potion is used up. Drink healed
// straight away with the app's own roll.
function csDrinkHtml(key, dice){
  if (CS.drink !== key || !dice) return '';
  return '<div class="cs-drink" data-cs-drinkkey="' + csE(key) + '"><span>Heals <b>' + csE(dice) + '</b>:</span>'
    + '<button class="btn small cs-heal" data-cs-drinkroll="1">🎲 Roll it</button>'
    + '<span class="cb-dim">or what you rolled</span><input type="number" min="0" class="cs-drinkamt" data-cs-drinkamt aria-label="Hit points rolled" placeholder="Total">'
    + '<button class="btn small" data-cs-drinkgo="1">Heal</button><button class="btn small" data-cs-drinkx="1">Cancel</button></div>';
}
// Potions drunk for what they do, not their healing (a Potion of Giant
// Strength, of Fire Resistance, of Flying): Drink takes one from the pack and
// puts it in effect (build.drunk) — its score, resistance, speed — until it
// ends: by End, or a rest. A potion did nothing at all, carried or drunk.
function csPotionsHtml(pc){
  if (!pc.build) return '';
  const ro = CS.readOnly;
  const carried = csItems(pc).filter(m => m && /^(Potions?|Elixir|Philter) of\b/i.test(String(m.name || '')) && (+m.qty || 1) > 0 && !csPotionHeal(m, csItemInfo(m)));
  const drunk = pc.build.drunk || [];
  if (!carried.length && !drunk.length) return '';
  const seen = new Set();
  return '<div class="cs-asec" data-k="potions"><h4>Potions</h4>'
    + drunk.map((m, i) => '<div class="cs-act cs-mi"><div class="cs-act-h"><b>' + csE(m.name) + '</b><span class="cs-mi-kind">in effect</span>'
        + (ro ? '' : '<button class="btn small" data-cs-unquaff="' + i + '">End</button>') + '</div></div>').join('')
    + carried.filter(m => !seen.has(m.name) && seen.add(m.name)).map(m => '<div class="cs-act cs-mi"><div class="cs-act-h"><b>' + csE(m.name) + '</b>'
        + ((+m.qty || 1) > 1 ? '<span class="cb-dim">×' + (+m.qty || 1) + '</span>' : '')
        + (ro ? '' : '<button class="btn small" data-cs-quaff="' + csE(m.name) + '">Drink</button>') + '</div></div>').join('')
    + '</div>';
}
function csItemActionsHtml(pc){
  const list = csItemActions(pc); if (!list.length) return '';
  const ro = CS.readOnly;
  return '<div class="cs-asec" data-k="items"><h4>Magic items</h4>' + list.map(({ m, i, ab: ab0, rows, fx }) => {
    const spells = i.spells || [];
    // An item with named properties lists them; its text as a whole isn't
    // read for one ability then.
    const ab = rows.length ? { kind: '', daily: false, para: '', xdmg: '' } : ab0;
    const propRows = rows.map(({ pr, u }) => {
      const key = u.uses ? (u.uses.rest === 'short' ? 'sr:' : 'lr:') + pr.name : '';
      const uu = key ? csItemUses(pc, m, key) : null;
      return '<div class="cs-mi-prop"><div class="cs-act-h"><b>' + csE(pr.name) + '</b>'
        + (u.kind ? '<span class="cs-mi-kind">' + csE(u.kind) + '</span>' : '')
        + (u.dc ? '<span class="cs-save">' + csE(u.dc) + '</span>' : '')
        + (uu ? csItemPips(pc, m, uu) + '<span class="cb-dim">' + (uu.max > 1 ? uu.max + '/' : 'once a ') + (u.uses.rest === 'short' ? 'short rest' : 'day') + '</span>'
          + (ro ? '' : '<button class="btn small" data-cs-iprop="' + csE(m.name + '|' + key) + '"' + (uu.left ? '' : ' disabled') + '>Use</button>') : '')
        + (!uu && u.charge && i.charges && !ro ? '<button class="btn small" data-cs-icharge="' + csE(m.name + '|' + u.charge) + '">Use (' + u.charge + ' charge' + (u.charge > 1 ? 's' : '') + ')</button>' : '')
        + (u.xdmg ? '<button class="btn small" data-cs-xdmg="' + csE(pr.name + '|' + u.xdmg) + '" title="Roll the extra damage">' + ICO('i-dice') + ' ' + csE(u.xdmg) + '</button>' : '')
        + '</div><div class="cs-act-d">' + csE(pr.text) + '</div></div>';
    }).join('');
    // Spells that share their uses ("3/day" across the list) get one row of pips.
    const pools = [...new Set(spells.filter(sp => (sp.per === 'day' || sp.per === 'rest') && !sp.each).map(sp => sp.per + ':' + sp.k))];
    const charges = i.charges ? csItemUses(pc, m, 'c') : null;
    const abUse = !spells.length && ab.daily ? csItemUses(pc, m, 'ab') : null;
    const open = CS.open['ia:' + m.name];
    return '<div class="cs-act cs-mi"><div class="cs-act-h"><button class="cs-itemn" data-cs-open="' + csE('ia:' + m.name) + '" title="What it does"><b>' + csE(m.name) + '</b></button>'
      + (ab.kind ? '<span class="cs-mi-kind">' + csE(spells.length ? ab.kind + ' to cast' : ab.kind) + '</span>' : '')
      + ((csItemFx(m).modifySpeed || {}).multiply && !ro ? '<button class="btn small' + (m.active ? ' on' : '') + '" data-cs-iactive="' + csE(m.name) + '" aria-pressed="' + !!m.active + '">' + (m.active ? 'Switch off' : 'Switch on') + '</button>' : '')
      + (abUse ? csItemPips(pc, m, abUse) + '<span class="cb-dim">once a day</span>'
        + (ro ? '' : '<button class="btn small" data-cs-iuse="' + csE(m.name) + '"' + (abUse.left ? '' : ' disabled') + '>Use</button>') : '')
      + (charges && !(pc.resources || []).some(x => x.name === m.name) ? csDawnHtml(pc, { name: m.name }) : '')
      + (charges ? csItemPips(pc, m, charges) + '<span class="cb-dim">' + charges.left + '/' + charges.max + ' charges</span>'
        + (!spells.length && !rows.some(x => x.u.charge) && !csRamOf(i) && !ro ? '<button class="btn small" data-cs-icharge="' + csE(m.name) + '"' + (charges.left ? '' : ' disabled') + '>Use</button>' : '') : '')
      + pools.map(k => { const u = csItemUses(pc, m, k), [per, n] = k.split(':'); return csItemPips(pc, m, u) + '<span class="cb-dim">' + n + '/' + per + '</span>'; }).join('')
      + (ab.xdmg ? '<button class="btn small" data-cs-xdmg="' + csE(m.name + '|' + ab.xdmg) + '" title="Roll the extra damage">' + ICO('i-dice') + ' ' + csE(ab.xdmg) + '</button>' : '')
      // A healing potion: drink it — roll, heal, one fewer in the bag.
      + (csPotionHeal(m, i) && !ro ? '<button class="btn small cs-heal" data-cs-drink="' + csE(m.name) + '" title="Drink it: roll the healing here, or type what you rolled">Drink · ' + csE(csPotionHeal(m, i)) + (m.qty > 1 ? ' <span class="cb-dim">×' + m.qty + '</span>' : '') + '</button>' : '')
      + '</div>' + csDrinkHtml('i:' + m.name, csPotionHeal(m, i)) + (charges ? csRamHtml(pc, m, i, charges.left) : '')
      + (open && i.text ? '<div class="cs-act-d">' + csE(i.text).replace(/\n/g, '<br>') + '</div>'
        : !spells.length && ab.para ? '<div class="cs-act-d">' + csE(ab.para) + ' <button class="cs-linkbtn" data-cs-open="' + csE('ia:' + m.name) + '">more</button></div>' : '')
      + (fx.line.length ? '<div class="cs-mi-fx">' + csE(fx.line.join(' · ')) + '</div>' : '')
      + fx.notes.map(x => '<div class="cs-mi-fx cs-mi-when">' + csE(x) + '</div>').join('')
      + propRows + spells.map(sp => csItemSpellRow(pc, m, i, sp)).join('') + csScrollPickHtml(m) + '</div>';
  }).join('') + '</div>';
}
// A scroll with no spell written yet: which one (the spells of its level).
function csScrollPickHtml(m){
  const lv = csScrollLevel(m);
  if (lv == null || csScrollSpellOf(m) || CS.readOnly) return '';
  const names = ((CS.R && CS.R.spells) || []).filter(s => s && (+s.level || 0) === lv).map(s => s.name).sort();
  const id = 'cs-scroll-' + lv;
  return '<div class="cs-add cs-scrollpick"><input list="' + id + '" data-cs-scrollpick="' + csE(m.name) + '" placeholder="The spell on it (' + (lv ? CS_ORD[lv] : 'a cantrip') + ')" aria-label="The spell on the scroll">'
    + '<datalist id="' + id + '">' + names.map(n => '<option value="' + csE(n) + '">').join('') + '</datalist>'
    + '<button class="btn small" data-cs-scrollset="' + csE(m.name) + '">Set</button></div>';
}
// The Spells tab's list of what items cast.
function csItemSpellsHtml(pc){
  const list = csItemActions(pc).filter(x => x.i.spells); if (!list.length) return '';
  return '<h4>From magic items</h4>' + list.map(({ m, i }) => '<div class="cs-ispell-from">' + csE(m.name) + '</div>'
    + i.spells.map(sp => csItemSpellRow(pc, m, i, sp)).join('')).join('');
}
// Ordinary gear with a use in a fight: a net or a flask thrown (2024: a
// Dexterity save, DC 8 + Dexterity + Proficiency Bonus), a Healer's Kit. The
// sheet listed them and none did anything. 2014's are attack rolls: a Net is
// a weapon there.
const CS_GEAR = [
  { re: /^(?:weighted )?nets?$/i, ft: 15, cond: { cond: 'Restrained', free: { ab: ['str'], skill: 'athletics', dc: 10 } }, spare: 'huge', keep: true, say: 'or it’s Restrained until it breaks free (DC 10)' },
  { re: /^oil(?: flasks?| \(flasks?\))?$/i, ft: 20, cond: { cond: 'Oiled', dur: { kind: 'rounds', left: 10 } }, say: 'or it’s covered in oil: 5 more from the next Fire damage' },
  { re: /^acid(?: vials?| flasks?| \(vials?\))?$|^vials? of acid$/i, ft: 20, dice: '2d6', type: 'acid', say: 'or 2d6 acid damage' },
  { re: /^alchemist['’]s fire(?: flasks?| \(flasks?\))?$/i, ft: 20, dice: '1d4', type: 'fire', ongoing: { key: 'Burning', label: 'burning', parts: [{ avg: 2, dice: '1d4', type: 'fire' }], whose: 'target', at: 'start', burning: true }, say: 'or 1d4 fire damage, and it’s burning' },
  { re: /^holy water(?: flasks?| \(flasks?\))?$|^(?:flasks?|vials?) of holy water$/i, ft: 20, dice: '2d8', type: 'radiant', spare: 'unholy', say: 'or 2d8 radiant damage, if it’s a Fiend or an Undead' },
  { re: /^healer['’]s kits?$/i, kit: true },
  // Laid on the ground: whoever walks in saves (the spells' own areas, sktSpellZone).
  { re: /^ball bearings(?: \(.*\))?$|^bags? of ball bearings$/i, lay: 10, dc: 10, at: 10, cond: { cond: 'Prone' }, say: 'or it falls Prone' },
  { re: /^caltrops(?: \(.*\))?$|^bags? of caltrops$/i, lay: 5, dc: 15, at: 5, parts: [{ dice: '1', type: 'piercing' }], cond: { cond: 'Speed 0', dur: { kind: 'start-next' } }, say: 'or 1 piercing damage, and its Speed is 0 until the start of its next turn',
    old: { cond: { cond: 'Speed −10 ft' }, say: 'or 1 piercing damage, it stops, and its Speed is 10 ft less until it’s healed' } },
  { re: /^hunting traps?$/i, lay: 5, dc: 13, at: 5, once: true, parts: [{ dice: '1d4', type: 'piercing' }], cond: { cond: 'Trapped', free: { ab: ['str'], skill: 'athletics', dc: 13 } }, say: 'or 1d4 piercing damage, and it’s held by the trap’s chain until it breaks free (DC 13; each failed try costs it 1 hit point)' },
];
function csGearList(pc){
  const e14 = ((pc.build && pc.build.edition) || pc.rules) === '2014', of = (name, x) => { const g = CS_GEAR.find(y => y.re.test(String(name || '').trim())); return g && (g.kit || g.lay || !e14) ? Object.assign(x, { g: e14 && g.old ? Object.assign({}, g, g.old) : g, name }) : null; };
  return csItems(pc).filter(m => m && (+m.qty || 1) > 0).map(m => of(m.name, { key: 'i:' + m.name, qty: +m.qty || 1, used: +((m.used || {}).kit) || 0 }))
    .concat((typeof csLootFor === 'function' ? csLootFor(pc) : []).map(({ it }) => of(it.name, { key: 'l:' + it.id, qty: Math.max(1, +it.qty || 1), used: +it.kitUsed || 0 }))).filter(Boolean);
}
function csGearHtml(pc){
  const list = csGearList(pc); if (!list.length) return '';
  const fight = (state.combatants || []).some(c => c && c.id === pc.id), off = fight ? '' : ' disabled title="In a fight: it goes to the DM"';
  return '<div class="cs-asec" data-k="items"><h4>Gear</h4>' + list.map(({ g, name, key, qty, used }) => '<div class="cs-act cs-mi"><div class="cs-act-h"><b>' + csE(name) + '</b>'
    + '<span class="cs-mi-kind">Action</span>' + (qty > 1 ? '<span class="cb-dim">×' + qty + '</span>' : '') + (g.kit ? '<span class="cb-dim">' + (10 - used) + ' of 10 uses left</span>' : '<span class="cs-save">DC ' + (g.lay ? g.dc : csCunningDc(pc)) + ' DEX</span>')
    + (CS.readOnly ? '' : g.lay ? '<button class="btn small" data-cs-gear="' + csE(key) + '"' + (csGearMap() ? '' : ' disabled title="It goes on the battle map"') + '>' + (g.once ? 'Set it' : 'Spread') + '</button>' : '<button class="btn small" data-cs-gear="' + csE(key) + '"' + off + '>' + (g.kit ? 'Stabilize' : 'Throw') + '</button>') + '</div>'
    + '<div class="cs-act-d">' + (g.kit ? 'A creature at 0 hit points is stable: no more death saves, no check needed.' : g.lay ? 'A ' + g.lay + '-foot square on the battle map, within ' + g.at + ' ft of you. Whoever ' + (g.once ? 'steps on it' : 'walks in') + ': a Dexterity save, ' + csE(g.say) + '.' : 'In place of one of your attacks, at a creature within ' + g.ft + ' ft: a Dexterity save, ' + csE(g.say) + '.') + '</div></div>').join('') + '</div>';
}
// (a map to lay it on: this player's Map tab, or the DM's battle map)
function csGearMap(){ return document.body.classList.contains('player-mode') ? typeof paVisibleTabs === 'function' && paVisibleTabs().some(t => t.id === 'map') : !!localStorage.getItem('skt-battlemap-v1'); }
function csGearUse(pc, key){
  const x = csGearList(pc).find(y => y.key === key);
  if (x && x.g.lay && !CS.readOnly && csGearMap()){
    const g = x.g, a = { spell: x.name.replace(/ \(.*\)$/, ''), shape: 'cube', ft: g.lay, conc: false, color: '#b9c2cc',
      zone: { enter: true, later: true, once: !!g.once || undefined, gear: true, ab: 'DEX', dc: g.dc, parts: g.parts || [], half: false, full: false, cond: g.cond } };
    if (typeof paMarkEcon === 'function' && CS.embed && (state.combatants || []).some(c => c && c.id === pc.id)) paMarkEcon('action');
    if (document.body.classList.contains('player-mode')) paLayArea(a); else csLayArea(pc.id, a);
    return;
  }
  if (!x || x.g.lay || CS.readOnly || !(state.combatants || []).some(c => c && c.id === pc.id)) return;
  const g = x.g, rq = Object.assign({ id: typeof uid === 'function' ? uid() : String(Date.now()), spell: x.name, gear: true, at: Date.now() }, g.kit ? { who: 1, on: [], dying: true, lvl: 0 }
    : { feature: true, lvl: 0, ab: 'DEX', dc: csCunningDc(pc), dice: g.dice || '', type: g.type || '', parts: g.dice ? [{ dice: g.dice, type: g.type }] : [], half: false, full: false, cond: g.cond || null, ongoing: g.ongoing || null, spare: g.spare || '' });
  csEdit((g.kit ? 'Used ' : 'Threw ') + x.name, p => { p.castReq = (p.castReq || []).slice(-2).concat([rq]); if (CS.embed && typeof paMarkEcon === 'function') paMarkEcon('action'); });
  // One fewer: a flask, or one of a kit's ten uses. (A net is there to pick up.)
  const less = (m, f) => { const q = Math.max(1, +m.qty || 1); if (!g.kit) return q > 1 ? Object.assign({}, m, { qty: q - 1 }) : null;
    if (x.used + 1 < 10) return f(x.used + 1); return q > 1 ? Object.assign({}, f(0), { qty: q - 1 }) : null; };
  if (!g.keep && x.key[0] === 'i') csItemsEdit(x.name + ': one fewer', l => { const at = l.findIndex(m => m && m.name === x.name); if (at < 0) return; const n = less(l[at], u => Object.assign({}, l[at], { used: Object.assign({}, l[at].used, { kit: u }) })); if (n) l[at] = n; else l.splice(at, 1); });
  else if (!g.keep){ const L = csLootRead(), at = (L.items || []).findIndex(m => m.id === x.key.slice(2)); if (at >= 0){ const n = less(L.items[at], u => Object.assign({}, L.items[at], { kitUsed: u })); if (n) L.items[at] = n; else L.items.splice(at, 1); csLootWrite(L); csRender(); } }
  if (typeof showToast === 'function') showToast(g.kit ? 'Your DM picks who' : 'Thrown: your DM runs the save');
}
// A Ring of the Ram: 1 to 3 charges for a +7 ranged attack, 2d10 force and a
// 5-foot push for each. Its charges were spent and nothing was rolled.
function csRamOf(i){
  const m = /expend 1 to (\d) (?:of its )?charges to make a ranged spell attack[^]*?attack roll with a \+(\d+) bonus[^]*?for each charge you spend, the target takes (\d+)d(\d+) (\w+) damage and is pushed (\d+) feet/i.exec((i && i.text) || '');
  return m ? { max: +m[1], atk: +m[2], dice: n => (n * m[3]) + 'd' + m[4] + ' ' + m[5].toLowerCase(), push: +m[6] } : null;
}
function csRamHtml(pc, m, i, left){
  const r = csRamOf(i); if (!r || CS.readOnly) return '';
  const on = CS.ram && CS.ram.name === m.name ? CS.ram.n : 0;
  return '<div class="cs-act-h cs-ram"><span class="cb-dim">Attack +' + r.atk + ', 60 ft:</span>' + [1, 2, 3].slice(0, r.max).map(n => '<button class="btn small" data-cs-ram="' + csE(m.name + '|' + n) + '"' + (left >= n ? '' : ' disabled') + ' title="' + r.dice(n) + ' damage, and pushed ' + n * r.push + ' feet">' + n + ' charge' + (n > 1 ? 's' : '') + '</button>').join('')
    + (on ? '<button class="btn small" data-cs-xdmg="' + csE(m.name + ', pushed ' + on * r.push + ' ft|' + r.dice(on)) + '">' + ICO('i-dice') + ' ' + csE(r.dice(on)) + '</button>' : '') + '</div>';
}
// Spending and getting back an item's uses.
function csItemClick(d, pc){
  if (d.csGear != null){ csGearUse(pc, d.csGear); return true; }
  if (d.csRam != null){
    const [name, k] = d.csRam.split('|'), m = csItems(pc).find(x => x && x.name === name), r = m && csRamOf(csItemInfo(m)), n = +k; if (!r || CS.readOnly || csItemUses(pc, m, 'c').left < n) return true;
    csEdit('Used ' + n + ' charge' + (n > 1 ? 's' : '') + ' of ' + name, p => {
      const pool = p.build && (p.resources || []).find(x => x.name === name); if (pool){ pool.current = Math.max(0, (+pool.current || 0) - n); return; }
      const q = (p.build ? p.build.items || [] : p.inventory || []).find(x => x && x.name === name); if (q) q.used = Object.assign({}, q.used, { c: (+((q.used || {}).c) || 0) + n });
    });
    CS.ram = { name, n }; CS.lastAtkCrit = null;
    CS.rollNote = null; if (CS.embed && typeof paMarkEcon === 'function') paMarkEcon('action');
    csRollD20(name + ' attack', r.atk, null, 'attack:spell', x => { CS.lastAtkCrit = { i: 'ram', crit: !!x.crit }; });
    csRender(); return true;
  }
  if (d.csScrollset != null && !CS.readOnly){
    const name = d.csScrollset, lv = csScrollLevel({ name });
    const v = String((document.querySelector('#cs-root [data-cs-scrollpick="' + CSS.escape(name) + '"]') || {}).value || '').trim();
    const s = v && csSpell(v);
    if (!s){ if (typeof showToast === 'function') showToast(v ? 'No spell called ' + v : 'Type the spell on the scroll'); return true; }
    if ((+s.level || 0) > (lv || 0)){ if (typeof showToast === 'function') showToast(s.name + ' is too high for a ' + (lv ? CS_ORD[lv] : 'cantrip') + ' scroll'); return true; }
    const named = name + ': ' + s.name;
    csItemsEdit('Scroll of ' + s.name, list => {
      const at = list.findIndex(x => x && x.name === name && !x.scrollSpell); if (at < 0) return;
      const x = list[at], q = +x.qty || 1;
      if (q > 1) list[at] = Object.assign({}, x, { qty: q - 1 }); else list.splice(at, 1);
      const same = list.findIndex(y => y && y.name === named);
      if (same >= 0) list[same] = Object.assign({}, list[same], { qty: (+list[same].qty || 1) + 1 });
      else list.splice(Math.min(at, list.length), 0, Object.assign({}, x, { name: named, scrollSpell: s.name, qty: 1 }));
    });
    return true;
  }
  if (d.csIpip == null && d.csIcast == null && d.csIuse == null && d.csIcharge == null && d.csIprop == null && d.csIactive == null) return false;
  if (CS.readOnly) return true;
  const store = p => p.build ? (p.build.items || []) : (p.inventory || []);
  const spend = (p, name, key, n) => {
    // A scroll: one fewer, or gone.
    if (key === 'scroll'){
      const L = store(p), at = L.findIndex(x => x && x.name === name); if (at < 0) return false;
      const q = +L[at].qty || 1; if (q > 1) L[at] = Object.assign({}, L[at], { qty: q - 1 }); else L.splice(at, 1);
      return true;
    }
    if (key === 'c' && p.build){ const r = (p.resources || []).find(x => x.name === name); if (!r || (r.current || 0) < n) return false; r.current -= n; return true; }
    const m = store(p).find(x => x.name === name); if (!m) return false;
    const used = +((m.used || {})[key]) || 0;
    if (used + n > csItemUseMax(m, key)) return false;
    m.used = Object.assign({}, m.used, { [key]: used + n });
    return true;
  };
  if (d.csIpip != null){
    const parts = d.csIpip.split('|'), n = +parts.pop(), key = parts.pop(), name = parts.join('|');
    csEdit('Item uses', p => {
      if (key === 'c' && p.build){ const r = (p.resources || []).find(x => x.name === name); if (r){ r.current = Math.max(0, Math.min(r.max || 0, (r.current || 0) + (n < (r.current || 0) ? -1 : 1))); return; } }
      const m = store(p).find(x => x.name === name); if (!m) return;
      const max = csItemUseMax(m, key), left = max - (+((m.used || {})[key]) || 0);
      // (one a tap, as the uses' pips)
      const now = left + (n < left ? -1 : 1);
      m.used = Object.assign({}, m.used, { [key]: Math.max(0, max - now) });
    }, CS_QUIET);
    return true;
  }
  if (d.csIcharge != null){
    const parts = d.csIcharge.split('|'), n = parts.length > 1 && /^\d+$/.test(parts[parts.length - 1]) ? +parts.pop() : 1, name = parts.join('|');
    csEdit('Used ' + (n > 1 ? n + ' charges' : 'a charge') + ' of ' + name, p => { spend(p, name, 'c', n); });
    if (typeof showToast === 'function') showToast('Used ' + (n > 1 ? n + ' charges' : 'a charge') + ' of ' + name);
    return true;
  }
  // Boots of Speed: on doubles the speed, off puts it back.
  if (d.csIactive != null){
    const name = d.csIactive;
    csItemsEdit(name + ' switched', l => { const m = l.find(x => x.name === name); if (!m) return; if (m.active) delete m.active; else m.active = true; }, CS_QUIET);
    return true;
  }
  if (d.csIprop != null){
    const parts = d.csIprop.split('|'), key = parts.pop(), name = parts.join('|');
    csEdit('Used ' + key.slice(3) + ' (' + name + ')', p => { spend(p, name, key, 1); });
    if (typeof showToast === 'function') showToast('Used ' + key.slice(3));
    return true;
  }
  if (d.csIuse != null){
    const name = d.csIuse;
    csEdit('Used ' + name, p => { spend(p, name, 'ab', 1); });
    if (typeof showToast === 'function') showToast('Used ' + name);
    return true;
  }
  const parts = d.csIcast.split('|'), atLvl = +parts.pop() || 0, cost = +parts.pop() || 1, key = parts.pop(), spell = parts.pop(), name = parts.join('|');
  const s = csSpell(spell);
  // A spell from an item that its targets save against (a Wand of
  // Fireballs' Fireball): the DM's Turn View offers the saves, as a spell
  // cast from a slot does — at the item's DC when it gives one. It sent
  // nothing, and the DM ran the fireball by hand.
  const mi = (csItems(pc) || []).find(x => x && x.name === name);
  const sclv = mi ? csScrollLevel(mi) : null;
  const idc = sclv != null ? [null, CS_SCROLL_DC[sclv]] : mi ? /\bsave DC (?:of |is )?(\d+)/i.exec(csItemInfo(mi).text || '') : null;
  let ok = true;
  csEdit('Cast ' + spell + ' from ' + name, p => {
    if (key && !spend(p, name, key, cost)){ ok = false; return; }
    if (s && s.concentration) p.concentration = csConcOn(p.concentration, s.name);
    const rq = s && typeof csSaveRequest === 'function' ? csSaveRequest(p, s, Math.max(+s.level || 0, atLvl), { dc: idc ? +idc[1] : 0 }) : null;
    if (rq){ rq.from = name; p.castReq = (p.castReq || []).slice(-2).concat([rq]); }
    const t = s && [].concat(s.time || [])[0];
    if (CS.embed && t && typeof paMarkEcon === 'function' && typeof paActKind === 'function') paMarkEcon(paActKind(t.unit));
  });
  if (ok && typeof showToast === 'function') showToast('Cast ' + spell + (s && atLvl > (+s.level || 0) ? ' (level ' + atLvl + ')' : '') + ' from ' + name);
  return true;
}
// The magic item list, fetched once (it's the biggest file there is). The
// Inventory tab always needed it; Actions and Spells now do too, for an
// item's description and spells.
// An item worth loading the magic catalogue for: marked magic, or named like
// it — a potion or scroll added by name has no rarity on it, so its Drink
// button and its text never appeared on the Actions tab.
const CS_MAGIC_NAME = /^(?:potion|spell scroll|scroll|wand|staff of|rod of|ring of|amulet|cloak of|boots of|bag of|gloves of|bracers of|belt of|\+\d)/i;
function csMaybeMagic(m){ return !!(m && (m.rarity || m.reqAttune || CS_MAGIC_NAME.test(String(m.name || '')))); }
function csEnsureMagic(){
  if (CS.gear || CS.gearLoading || typeof sktGearLoad !== 'function' || !CS.R) return;
  CS.gearLoading = true;
  const ed = CS.R.edition;
  Promise.all([sktGearLoad(ed), typeof sktMagicLoad === 'function' ? sktMagicLoad(ed) : []]).then(([g, m]) => {
    if (!CS) return; CS.gear = g; CS.magic = m; CS.gearLoading = false; csRender();
  }).catch(() => { if (CS) CS.gearLoading = false; });
}

// Containers, and the magic ones whose contents weigh nothing.
const CS_CONTAINER = /backpack|\bbag\b|bag of|pouch|sack|chest|haversack|portable hole|quiver|case|basket|barrel/i;
// What the load does to the character under the chosen encumbrance rule.
// cap is 15 x Strength (size-adjusted); the variant's steps are a third and
// two thirds of it.
// What the character carries and can carry, for the sheet and the printout
// alike. Capacity is 15 × Strength, doubled for each size above Medium and
// halved for Tiny — and Powerful Build (a goliath's, a firbolg's; a
// centaur's Equine Build) counts one size larger: it was only a note, and the
// printout ignored size altogether.
const CS_CARRY_SIZES = ['Tiny', 'Small', 'Medium', 'Large', 'Huge', 'Gargantuan'];
const CS_CARRY_MULT = { Tiny: 0.5, Small: 1, Medium: 1, Large: 2, Huge: 4, Gargantuan: 8 };
function csCarryCap(pc){
  const sh = pc.sheet || {}, str = +((pc.abilities || {}).str) || 10;
  let i = CS_CARRY_SIZES.indexOf(String(sh.size || 'Medium').split(/\s+or\s+|\//)[0].trim()); if (i < 0) i = 2;
  if ((sh.featureList || []).some(f => f && !f.info && /^(Powerful Build|Equine Build|Little Giant|Hippo Build)$/.test(f.name))) i = Math.min(CS_CARRY_SIZES.length - 1, i + 1);
  return str * 15 * CS_CARRY_MULT[CS_CARRY_SIZES[i]];
}
function csCarry(pc){
  const items = csItems(pc), coins = csCoins(pc), pref = (pc.build && pc.build.overrides) || {};
  const lb = items.reduce((n, m) => n + csItemWeight(items, m), 0) + (pref.coinWeight === false ? 0 : CS_COINS.reduce((n, [k]) => n + (+coins[k] || 0), 0) / 50)
    + (typeof csLootLb === 'function' && typeof csLootFor === 'function' ? csLootLb(csLootFor(pc)) : 0);
  return { lb, cap: csCarryCap(pc) };
}
function csCarryNote(rule, lb, cap){
  if (rule === 'none') return '';
  if (rule === 'variant'){
    if (lb > cap) return ' — over the limit: speed drops to 5 ft';
    if (lb > cap * 2 / 3) return ' — heavily encumbered: speed −20 ft, disadvantage on STR, DEX and CON checks, saves and attacks';
    if (lb > cap / 3) return ' — encumbered: speed −10 ft';
    return '';
  }
  return lb > cap ? ' — over the limit: speed drops to 5 ft' : '';
}
const CS_WEIGHTLESS = /bag of holding|portable hole|handy haversack|heward/i;
// What a container holds, from the rules: a weight, or a count of ammunition.
const CS_BOX_CAP = [[/bag of holding/i, { lb: 500 }], [/handy haversack/i, { lb: 120 }], [/portable hole|component pouch/i, null], [/backpack/i, { lb: 30 }],
  [/\bsack\b/i, { lb: 30 }], [/\bchest\b/i, { lb: 300 }], [/\bpouch\b/i, { lb: 6 }], [/\bbasket\b/i, { lb: 40 }], [/quiver/i, { count: 20, of: 'arrows' }], [/bolt case/i, { count: 20, of: 'bolts' }]];
function csBoxCapacity(x){ const hit = CS_BOX_CAP.find(([re]) => re.test(x.name)); return hit ? hit[1] : null; }
function csItemWeight(items, m){
  const box = m.in && items.find(x => x.name === m.in);
  return box && CS_WEIGHTLESS.test(box.name) ? 0 : (+m.weight || 0) * (m.qty || 1);
}
function csPrice(e){
  if (!e) return 0;
  if (e.kind === 'variant'){ const bi = CS.qBase && CS.R.items[CS.qBase]; return bi && e.value ? e.value + (bi.value || 0) : 0; }
  return e.value || 0;
}
// Pay a price in copper from the purse, smallest coins first, with change.
function csPay(p, cp){
  const VAL = [['cp', 1], ['sp', 10], ['ep', 50], ['gp', 100], ['pp', 1000]];
  const purse = csCoins(p);
  const total = VAL.reduce((n, [k, v]) => n + (+purse[k] || 0) * v, 0);
  if (total < cp) return false;
  let owe = cp;
  for (const [k, v] of VAL){
    if (owe <= 0) break;
    const use = Math.min(+purse[k] || 0, Math.ceil(owe / v));
    purse[k] -= use; owe -= use * v;
  }
  // Overpaid with a big coin: the change in gold, silver and copper.
  let change = -owe;
  purse.gp += Math.floor(change / 100); change %= 100;
  purse.sp += Math.floor(change / 10); purse.cp += change % 10;
  p.gold = purse.gp; p.coins = { pp: purse.pp, ep: purse.ep, sp: purse.sp, cp: purse.cp };
  return true;
}
function csGearFind(name){
  const n = String(name || '').trim().toLowerCase();
  return n ? csGearEntries().find(e => e.name.toLowerCase() === n) || null : null;
}
// Change the list: for a built character, materialize the kit first.
// A magic item's charges from the catalogue, for one added before they were
// recorded (a wand from an older save).
function csCatalogCharges(m){
  const e = (CS.magic || []).find(x => x.name === m.name && x.charges);
  return e ? { charges: e.charges, recharge: e.recharge, rechargeAmount: e.rechargeAmount } : null;
}
// ── Armour and weapons on a character brought in from a PDF ─────────────────
// A built character's AC and attacks come from its gear (sktComputeCharacter).
// An imported one had only the numbers the PDF printed: equipping armour or a
// weapon changed nothing. Now the same rules apply to it:
//  • AC: armour's base + DEX (all of it for light, up to 2 for medium, none
//    for heavy) or unarmoured (10 + DEX; a barbarian's + CON, a monk's + WIS
//    without a shield, a draconic sorcerer's 13 + DEX); a shield's 2; magic
//    bonuses; a ring or cloak of protection once attuned.
//  • The PDF's AC is kept as the truth for what it was made of: the player
//    says (or the sheet guesses) which armour that was, and whatever else is
//    in it — a fighting style, a ring the sheet doesn't know — stays as a
//    fixed "other". Changing armour then changes AC by exactly the difference.
//  • An equipped weapon not already on the PDF gets an attack row: proficiency
//    plus STR, DEX for ranged, the better of the two for finesse, plus magic.
//  • Saving-throw and spell-attack/DC bonuses (a cloak, a rod) and an
//    armour's resistance follow what's worn.
const CS_ARMOR_PROF = { barbarian: 'LMS', bard: 'L', cleric: 'LMS', druid: 'LMS', fighter: 'LMHS', monk: '', paladin: 'LMHS', ranger: 'LMS', rogue: 'L', sorcerer: '', warlock: 'L', wizard: '', artificer: 'LMS' };
function csImpClasses(pc){
  const cl = (pc.sheet && pc.sheet.classLevels) || [];
  return (cl.length ? cl.map(c => String(c.cls || '')) : String(pc.cls || '').split(/[\s/,]+/)).map(s => s.toLowerCase()).filter(Boolean);
}
function csImpMods(pc){
  const a = pc.abilities || {}, m = k => Math.floor(((+a[k] || 10) - 10) / 2);
  return { str: m('str'), dex: m('dex'), con: m('con'), int: m('int'), wis: m('wis'), cha: m('cha') };
}
// What the PDF says the character can wear ("=== ARMOR === Light Armor,
// Medium Armor, Shields"), else what the class gives: a set of L/M/H/S.
// "=== ARMOR === Light Armor, Shields === LANGUAGES === Common" (how a
// D&D Beyond PDF's proficiency box comes in) → { armor, weapons, tools, languages }.
function csPdfProfs(text){
  const out = {}, t = String(text || '');
  if (!/===\s*[A-Z]+\s*===/.test(t)) return out;
  const re = /===\s*([A-Z ]+?)\s*===([\s\S]*?)(?====|$)/g; let m;
  const key = { ARMOR: 'armor', WEAPONS: 'weapons', TOOLS: 'tools', LANGUAGES: 'languages' };
  while ((m = re.exec(t))){ const k = key[m[1].trim()]; const v = m[2].replace(/\s+/g, ' ').trim(); if (k && v) out[k] = v; }
  return out;
}
function csImpArmorProf(pc){
  const m = /=== ARMOR ===([\s\S]*?)(?:===|$)/.exec((pc.sheet && pc.sheet.languages) || '');
  if (m){
    const t = m[1], out = new Set();
    if (/light/i.test(t)) out.add('L'); if (/medium/i.test(t)) out.add('M'); if (/heavy/i.test(t)) out.add('H'); if (/shield/i.test(t)) out.add('S');
    return out;
  }
  return new Set([].concat(...csImpClasses(pc).map(c => (CS_ARMOR_PROF[c] || '').split(''))));
}
// The Defense fighting style: +1 AC while wearing armour.
function csImpDefense(pc){
  const f = (pc.sheet && pc.sheet.bio && pc.sheet.bio.features) || '';
  return (pc.feats || []).some(x => /^defense$/i.test(String((x && x.name) || x).trim()))
    || /\+1 to AC when wearing|wearing armou?r, you gain a \+1 bonus to AC/i.test(f);
}
function csGearStat(m, R){ return m && (m.stats || (m.base && R && R.items[m.base])) || null; }
function csGearType(m, R){ const s = csGearStat(m, R); return s ? String(s.type || '').split('|')[0] : ''; }
// The AC a set of gear gives this character, and how: { ac, parts }.
function csGearAc(pc, gear, R){
  const md = csImpMods(pc), cls = csImpClasses(pc);
  const medCap = /Medium Armor Master/i.test((pc.sheet && pc.sheet.bio && pc.sheet.bio.features) || '') ? 3 : 2;
  const armor = gear.find(m => /^(LA|MA|HA)$/.test(csGearType(m, R))), shield = gear.find(m => csGearType(m, R) === 'S');
  const cands = [];
  if (armor){
    const s = csGearStat(armor, R), t = csGearType(armor, R), dex = t === 'HA' ? 0 : t === 'MA' ? Math.min(medCap, md.dex) : md.dex;
    const base = (+s.ac || 10) + (+armor.bonusAc || 0), def = csImpDefense(pc) ? 1 : 0;
    cands.push({ v: base + dex + def, ok: true, parts: [armor.name + ' ' + base].concat(dex ? ['DEX ' + dex] : [], def ? ['Defense 1'] : []) });
  } else {
    cands.push({ v: 10 + md.dex, ok: true, parts: ['Unarmored 10', 'DEX ' + md.dex] });
    if (cls.includes('barbarian')) cands.push({ v: 10 + md.dex + md.con, ok: true, parts: ['Unarmored Defense 10 + DEX ' + md.dex + ' + CON ' + md.con] });
    if (cls.includes('monk')) cands.push({ v: 10 + md.dex + md.wis, ok: false, parts: ['Unarmored Defense 10 + DEX ' + md.dex + ' + WIS ' + md.wis] });
    if (cls.includes('sorcerer') && /draconic/i.test(pc.subclass || '')){
      const f = (pc.sheet && pc.sheet.bio && pc.sheet.bio.features) || '';
      const old = /Draconic Resilience[^*]*?13 \+ your Dexterity|base AC equals 13/i.test(f);
      cands.push(old ? { v: 13 + md.dex, ok: true, parts: ['Draconic Resilience 13 + DEX ' + md.dex] }
        : { v: 10 + md.dex + md.cha, ok: true, parts: ['Draconic Resilience 10 + DEX ' + md.dex + ' + CHA ' + md.cha] });
    }
  }
  const sh = shield ? (+csGearStat(shield, R).ac || 2) + (+shield.bonusAc || 0) : 0;
  const best = cands.map(c => ({ ...c, total: c.v + (shield && c.ok ? sh : 0) })).sort((a, b) => b.total - a.total)[0];
  const parts = best.parts.slice();
  if (shield && best.ok) parts.push(shield.name + ' ' + sh);
  let ac = best.total;
  gear.forEach(m => {
    if (!m.bonusAc || csGearStat(m, R) || (m.unarmoredOnly && armor) || (m.noShield && shield)) return;
    ac += +m.bonusAc; parts.push(m.name + ' ' + m.bonusAc);
  });
  return { ac, parts };
}
// Worn: equipped (gear defaults to equipped), and attuned where that's needed.
function csImpWorn(pc){ return (pc.inventory || []).filter(m => m.equipped !== false && (!m.reqAttune || m.attuned) && !(typeof sktItemConsumable === 'function' && sktItemConsumable(m))); }
// An inventory line for armour or a shield, plain or magic.
function csGearLine(R, key, bonus){
  const bi = R.items[key]; if (!bi) return null;
  const t = String(bi.type || '').split('|')[0];
  const nm = (bonus ? '+' + bonus + ' ' : '') + (typeof _csTitle === 'function' ? _csTitle(bi.name) : bi.name);
  const m = { name: nm, base: key, weight: +bi.weight || 0, qty: 1, equipped: true };
  if (bonus) m.bonusAc = bonus;
  if (t === 'S' && !key) m.base = 'shield';
  return m;
}
// What the PDF's AC is most likely made of: armour the class can wear, a
// shield if it can use one, the fewest magic bonuses that make the number.
function csGuessPdfGear(pc, R){
  const pdfAc = pc.acGear ? pc.acGear.pdfAc : (+pc.ac || 10);
  const prof = csImpArmorProf(pc);
  const armors = [''].concat(Object.keys(R.items).filter(k => {
    const it = R.items[k], t = String(it.type || '').split('|')[0];
    return /^(LA|MA|HA)$/.test(t) && (!it.rarity || it.rarity === 'none') && prof.has(t[0]);
  }));
  const shieldKey = R.items.shield ? 'shield' : Object.keys(R.items).find(k => String(R.items[k].type || '').split('|')[0] === 'S');
  let best = null;
  armors.forEach(a => [0, 1, 2, 3].forEach(ab => {
    if (!a && ab) return;
    [false, true].forEach(sh => {
      if (sh && (!prof.has('S') || !shieldKey)) return;
      [0, 1, 2, 3].forEach(sb => {
        if (!sh && sb) return;
        const gear = [a ? csGearLine(R, a, ab) : null, sh ? csGearLine(R, shieldKey, sb) : null].filter(Boolean);
        const v = csGearAc(pc, gear, R).ac;
        if (v > pdfAc) return;
        const t = a ? String(R.items[a].type || '').split('|')[0] : '';
        // Exact beats close; then the fewest magic pluses; then no shield;
        // then the armour that suits the character's DEX (heavy armour for the
        // strong); then the cheaper of two that give the same.
        const { dex, str } = csImpMods(pc), fit = !a ? 0 : (t === 'LA' ? (dex >= 3 ? 0 : 0.2) : t === 'MA' ? (dex >= 1 && dex <= 2 ? 0 : 0.15) : (dex <= 0 || (str >= 2 && dex <= 1) ? 0 : 0.25));
        const cost = (pdfAc - v) * 10 + ab + sb + (sh ? 0.5 : 0) + fit + (a ? (+R.items[a].value || 0) / 1e6 : 0);
        if (!best || cost < best.cost) best = { cost, armor: a, bonus: ab, shield: sh, shieldBonus: sb };
      });
    });
  }));
  return best || { armor: '', bonus: 0, shield: false, shieldBonus: 0 };
}
function csPdfGearItems(decl, R){
  const shieldKey = R.items.shield ? 'shield' : Object.keys(R.items).find(k => String(R.items[k].type || '').split('|')[0] === 'S');
  return [decl.armor ? csGearLine(R, decl.armor, +decl.bonus || 0) : null, decl.shield && shieldKey ? csGearLine(R, shieldKey, +decl.shieldBonus || 0) : null]
    .filter(Boolean).map(m => Object.assign(m, { pdf: true }));
}
// Say what the PDF's AC was made of (or accept the guess). Those pieces are
// in the inventory, worn; an equipped item that already is one of them
// stands in for it rather than being worn twice.
function csDeclarePdfGear(p, decl, R){
  const pdfAc = p.acGear ? p.acGear.pdfAc : (+p.ac || 10);
  const inv = (p.inventory || []).filter(m => !m.pdf).map(x => Object.assign({}, x));
  const gear = csPdfGearItems(decl, R);
  const kindOf = m => { const t = csGearType(m, R); return /^(LA|MA|HA)$/.test(t) ? 'armor' : t === 'S' ? 'shield' : ''; };
  gear.forEach(g => {
    const same = inv.find(m => m.base === g.base && (+m.bonusAc || 0) === (+g.bonusAc || 0) && m.equipped !== false);
    if (same) return;
    // Something else of that kind is already worn: the PDF's is carried, not worn.
    if (inv.some(m => kindOf(m) === kindOf(g) && m.equipped !== false)) g.equipped = false;
    inv.push(g);
  });
  p.inventory = inv;
  p.acGear = { pdfAc, decl: Object.assign({}, decl), misc: pdfAc - csGearAc(p, gear, R).ac };
}
// What a worn item does to the numbers, with what the catalogue knows filled
// in under the character's copy (an item added before the sheet read a field).
const CS_FX_KEYS = ['ability', 'bonusSavingThrow', 'bonusSpellAttack', 'bonusSpellSaveDc', 'bonusAbilityCheck', 'bonusProficiencyBonus',
  'bonusSavingThrowConcentration', 'resist', 'immune', 'conditionImmune', 'vulnerable', 'modifySpeed', 'unarmed', 'textFx', 'active'];
function csItemFx(m){
  const n = String((m && m.name) || '').toLowerCase();
  const e = ((CS && CS.magic) || []).find(x => x.name.toLowerCase() === n) || {};
  const out = {};
  CS_FX_KEYS.forEach(k => { const v = m[k] != null ? m[k] : e[k]; if (v != null && v !== '' && v !== 0) out[k] = v; });
  return out;
}
// Ability scores with the items' changes: a score set to a number (never
// lowered), then raised (to 20 at most) — as the builder does it.
function csItemAbilities(base, fxs){
  const out = Object.assign({}, base);
  fxs.forEach(f => { const a = f.ability; if (!a || typeof a !== 'object') return;
    Object.keys(a.static || {}).forEach(k => { if (k in out && (+a.static[k] || 0) > (+out[k] || 0)) out[k] = +a.static[k]; }); });
  fxs.forEach(f => { const a = f.ability; if (!a || typeof a !== 'object') return;
    ['str', 'dex', 'con', 'int', 'wis', 'cha'].forEach(k => { if (typeof a[k] === 'number' && k in out) out[k] = Math.max(+out[k] || 0, Math.min(20, (+out[k] || 0) + a[k])); }); });
  return out;
}
// Speeds with the items': "becomes 30 feet, unless higher", "a flying speed
// equal to your walking speed", "a swimming speed of 60 feet". Boots of
// Speed's doubling is switched on with a bonus action, so it isn't applied.
function csItemSpeeds(walk, speeds, fxs){
  return sktItemSpeeds(Object.assign({}, speeds || {}, { walk }), fxs);
}
// "1d8+3 Bludgeoning" with n more: "1d8+4 Bludgeoning"; "0 Bludgeoning", "1".
function csAddFlat(dmg, n){
  const s = String(dmg || ''); if (!n) return s;
  const m = /^(\s*\d*d\d+)(\s*[+-]\s*\d+)?(.*)$/i.exec(s);
  if (m){ const f = (parseInt(String(m[2] || '0').replace(/\s/g, ''), 10) || 0) + n; return m[1] + (f ? (f > 0 ? '+' : '') + f : '') + m[3]; }
  const p = /^(\s*)(-?\d+)(.*)$/.exec(s);
  return p ? p[1] + Math.max(0, +p[2] + n) + p[3] : s;
}
// Everything worn magic items change on an imported character, applied as a
// difference on top of the PDF's numbers. What was applied last time comes
// off first (p.invFx), so an edit made in between — a level, a new score, a
// changed save — is kept, and taking an item off puts back exactly what the
// PDF said.
function csImpItemFx(p, worn){
  const sh = p.sheet;
  const SIX = ['str', 'dex', 'con', 'int', 'wis', 'cha'];
  const num = v => { const n = parseInt(v, 10); return isNaN(n) ? null : n; };
  const sign = n => (n >= 0 ? '+' : '') + n;
  const mod = v => Math.floor(((+v || 10) - 10) / 2);
  // The old way kept a copy of the PDF's saves and spell numbers: put them back.
  if (sh.invBase){
    if (sh.invBase.saves) sh.saves = Object.assign({}, sh.invBase.saves);
    if (sh.invBase.dc != null && sh.invBase.dc !== '') sh.spellSaveDc = sh.invBase.dc;
    if (sh.invBase.atk != null && sh.invBase.atk !== '') sh.spellAtkBonus = sh.invBase.atk;
    delete sh.invBase;
    if (p.invFx){ delete p.invFx.saves; delete p.invFx.dc; delete p.invFx.atk; }
  }
  const was = p.invFx || {};
  // (a potion's, a manual's ability score: not while carried — sktItemAbilityOn)
  const fxs = worn.map(m => { const f = csItemFx(m); if (f.ability && typeof sktItemAbilityOn === 'function' && !sktItemAbilityOn(m, worn)) delete f.ability; return f; });
  const sum = k => fxs.reduce((n, f) => n + (num(f[k]) || 0), 0);
  // The PDF's scores, and its proficiency bonus.
  const base = Object.assign({}, p.abilities || {});
  Object.keys(was.ab || {}).forEach(k => { base[k] = (+base[k] || 10) - was.ab[k]; });
  const pb0 = (num(sh.profBonus) != null ? num(sh.profBonus) : 2) - (was.pb || 0);
  const now = csItemAbilities(base, fxs);
  const fx = { ab: {}, saves: {}, skills: {} };
  const dMod = {};
  SIX.forEach(k => { if (base[k] == null) return; const d = (+now[k] || 0) - (+base[k] || 0); if (d) fx.ab[k] = d; dMod[k] = mod(now[k]) - mod(base[k]); });
  p.abilities = Object.assign({}, p.abilities || {}, now);
  const pbD = sum('bonusProficiencyBonus'), chk = sum('bonusAbilityCheck'), sv = sum('bonusSavingThrow');
  if (pbD || was.pb){ sh.profBonus = pb0 + pbD; fx.pb = pbD; }
  // Saving throws: the ability's change, the items' bonus, and a better
  // proficiency bonus where the save is proficient.
  if (sh.saves){
    const s2 = Object.assign({}, sh.saves);
    SIX.forEach(k => {
      const v = num(s2[k]); if (v == null) return;
      const b = v - ((was.saves || {})[k] || 0);
      const prof = b - mod(base[k]) >= pb0;
      const d = (dMod[k] || 0) + sv + (prof ? pbD : 0);
      s2[k] = b + d; if (d) fx.saves[k] = d;
    });
    sh.saves = s2;
  }
  // Skills: the ability's change, a Stone of Good Luck's bonus, and the
  // proficiency bonus's change times however proficient the PDF shows them.
  const skAb = {}; Object.keys(CS_SKILLS).forEach(k => { skAb[k.replace(/_/g, '').toLowerCase()] = CS_SKILLS[k][1]; });
  let percD = 0;
  if (sh.skills){
    const k2 = Object.assign({}, sh.skills);
    Object.keys(k2).forEach(k => {
      const v = num(k2[k]), ab = skAb[k.replace(/_/g, '').toLowerCase()]; if (v == null || !ab) return;
      const b = v - ((was.skills || {})[k] || 0);
      const mult = Math.max(0, Math.min(2, Math.round((b - mod(base[ab])) / (pb0 || 2) * 2) / 2));
      const own = fxs.reduce((n, f) => n + (+(((f.textFx || {}).skill || {})[Object.keys(SKT_SKILL_LABEL).find(x => x.toLowerCase() === k.replace(/_/g, '').toLowerCase()) || '']) || 0), 0);
      const d = (dMod[ab] || 0) + chk + Math.floor(mult * (pb0 + pbD)) - Math.floor(mult * pb0) + own;
      k2[k] = b + d; if (d) fx.skills[k] = d;
      if (ab === 'wis' && /^perception$/i.test(k)) percD = d;
    });
    sh.skills = k2;
  } else percD = (dMod.wis || 0) + chk;
  // Initiative (a Dexterity check) and passive Perception.
  const initD = (dMod.dex || 0) + chk;
  if (num(p.init) != null){ p.init = num(p.init) - (was.init || 0) + initD; if (initD) fx.init = initD; }
  if (num(p.pp) != null){ p.pp = num(p.pp) - (was.pp || 0) + percD; if (percD) fx.pp = percD; }
  if (num(sh.passivePerception) != null){ sh.passivePerception = num(sh.passivePerception) - (was.ppSheet || 0) + percD; if (percD) fx.ppSheet = percD; }
  // Hit points: Constitution's change for every level, and the current
  // hit points move with the maximum.
  const lv = ((sh.classLevels || []).reduce((n, c) => n + (+c.level || 0), 0)) || +p.level || 1;
  const hpD = (dMod.con || 0) * lv, hpWas = was.hpMax || 0;
  if (num(p.hpMax) != null && hpD !== hpWas){
    p.hpMax = num(p.hpMax) - hpWas + hpD;
    if (num(p.hp) != null) p.hp = Math.max(0, Math.min(p.hpMax, num(p.hp) + hpD - hpWas));
  }
  if (hpD) fx.hpMax = hpD;
  // Spellcasting: the casting ability's change, a better proficiency bonus,
  // and a rod's or robe's bonus.
  const cab = csSpellAbility(p);
  const dcD = (dMod[cab] || 0) + pbD + sum('bonusSpellSaveDc'), atD = (dMod[cab] || 0) + pbD + sum('bonusSpellAttack');
  if (num(sh.spellSaveDc) != null){ sh.spellSaveDc = num(sh.spellSaveDc) - (was.dc || 0) + dcD; if (dcD) fx.dc = dcD; }
  if (num(sh.spellAtkBonus) != null){ sh.spellAtkBonus = sign(num(sh.spellAtkBonus) - (was.atk || 0) + atD); if (atD) fx.atk = atD; }
  // Advantage an item gives (a Cloak of Elvenkind on Stealth, a Sentinel
  // Shield on initiative), marked as the items', so they come off with them;
  // and what only sometimes applies, as notes on the sheet.
  const adv = [].concat(...fxs.map(f => (f.textFx || {}).adv || [])).map(x => ({ on: x.on, label: x.label, item: true }));
  const keepAdv = (sh.rollAdv || []).filter(x => !x.item);
  if (adv.length || keepAdv.length !== (sh.rollAdv || []).length) sh.rollAdv = keepAdv.concat(adv);
  if (sh.rollAdv && !sh.rollAdv.length) delete sh.rollAdv;
  const notes = [].concat(...fxs.map(f => (f.textFx || {}).notes || []));
  if (notes.length) sh.itemNotes = notes; else delete sh.itemNotes;
  // Ability checks and concentration, for the dice.
  if (chk) sh.checkBonus = chk; else delete sh.checkBonus;
  const conc = sum('bonusSavingThrowConcentration'); if (conc) sh.concBonus = conc; else delete sh.concBonus;
  // Speeds. Not a sum, so kept as what they were before the items and what
  // the items made them; an edit since then becomes the new before.
  const sj = o => JSON.stringify(Object.keys(o).sort().map(k => [k, o[k]]));
  const spNow = Object.assign({}, p.speeds || {}, { walk: num(p.spd) || 0 });
  const spBase = was.spd && sj(spNow) === sj(was.spd.to) ? was.spd.from : spNow;
  const spTo = csItemSpeeds(spBase.walk, spBase, fxs);
  if (sj(spTo) !== sj(spBase)){
    fx.spd = { from: spBase, to: spTo };
    p.spd = spTo.walk; const o = Object.assign({}, spTo); delete o.walk; if (Object.keys(o).length) p.speeds = Object.assign({ walk: spTo.walk }, o);
  } else if (was.spd){ p.spd = spBase.walk; const o = Object.assign({}, spBase); delete o.walk; if (Object.keys(o).length) p.speeds = Object.assign({ walk: spBase.walk }, o); else delete p.speeds; }
  // Resistances, immunities (damage and conditions) and vulnerabilities:
  // the ones the items add come off again with them.
  const listFx = (field, mark, keys) => {
    const prev = p[mark] || [], baseL = (p[field] || []).filter(r => !prev.includes(r));
    const add = [...new Set([].concat(...fxs.map(f => [].concat(...keys.map(k => f[k] || [])))).filter(r => typeof r === 'string').map(r => r.toLowerCase()))];
    p[field] = [...new Set(baseL.concat(add))];
    p[mark] = add.filter(r => !baseL.includes(r));
    if (!p[mark].length) delete p[mark];
  };
  listFx('resistances', 'invResist', ['resist']);
  listFx('immunities', 'invImmune', ['immune', 'conditionImmune']);
  listFx('vulnerabilities', 'invVuln', ['vulnerable']);
  const keep = Object.keys(fx).filter(k => fx[k] != null && (typeof fx[k] !== 'object' || Object.keys(fx[k]).length));
  if (keep.length){ p.invFx = {}; keep.forEach(k => { p.invFx[k] = fx[k]; }); } else delete p.invFx;
  return { dMod, pbD, pb0, base, fxs };
}
// Which ability an attack row from the PDF uses, read off its numbers: its
// bonus less the proficiency bonus is that ability's modifier.
function csImpRowAbility(row, base, pb, cab){
  const v = parseInt(row.pdfAtk != null ? row.pdfAtk : row.atkBonus, 10); if (isNaN(v)) return '';
  const mod = k => Math.floor(((+base[k] || 10) - 10) / 2);
  const r = v - pb, hits = ['str', 'dex'].filter(k => mod(k) === r);
  if (hits.length === 1) return hits[0];
  if (hits.length === 2) return /\b(bow|crossbow|dart|sling|blowgun)\b/i.test(row.name || '') ? 'dex' : 'str';
  if (cab && mod(cab) === r) return 'spell:' + cab;
  return '';
}
function csImpRecalc(p, R){
  if (!p || p.build || !R) return;
  const worn = csImpWorn(p);
  const sh = p.sheet = Object.assign({}, p.sheet || {});
  // Ability scores and everything they feed, first: AC and the weapons below
  // read the new scores.
  const F = csImpItemFx(p, worn);
  const kinds = worn.map(m => csGearType(m, R));
  // The first time armour, a shield or a protection item is worn — or an item
  // changes a score AC is built from — the PDF's AC is broken down by the
  // guess, so it changes by the right amount.
  // Dexterity feeds every AC; Constitution a barbarian's unarmoured one, Wisdom a monk's.
  const cl = csImpClasses(p);
  const acAb = !!F.dMod.dex || (!!F.dMod.con && cl.includes('barbarian')) || (!!F.dMod.wis && cl.includes('monk'));
  if (!p.acGear && (acAb || kinds.some(t => /^(LA|MA|HA|S)$/.test(t)) || worn.some(m => m.bonusAc && !csGearStat(m, R)))){
    // Guessed from the PDF's own scores, not the new ones.
    const ab1 = p.abilities; p.abilities = Object.assign({}, ab1, F.base);
    csDeclarePdfGear(p, csGuessPdfGear(p, R), R);
    p.abilities = ab1;
  }
  if (p.acGear){
    const g = csGearAc(p, csImpWorn(p), R);
    p.ac = g.ac + (+p.acGear.misc || 0);
    sh.acDetail = g.parts.concat(p.acGear.misc ? ['other ' + (p.acGear.misc > 0 ? '+' : '') + p.acGear.misc] : []).join(' + ') + ' = ' + p.ac;
  }
  // The PDF's attack rows: the ability's change and a better proficiency
  // bonus, and an item that improves unarmed strikes (an Eldritch Claw
  // Tattoo). The PDF's numbers are kept on the row the first time; an edit
  // made since becomes the new PDF number.
  const base = (sh.attacks || []).filter(a => !a.fromInv);
  const ub = typeof sktItemUnarmedBonus === 'function' ? sktItemUnarmedBonus(worn.map(m => ({ bonusWeapon: m.bonusWeapon, unarmed: csItemFx(m).unarmed }))) : 0;
  const cab = csSpellAbility(p);
  base.forEach((a, k) => {
    let r = Object.assign({}, a);
    if (r.pdfAtk != null && r.fxAtk != null && (r.atkBonus !== r.fxAtk || r.damage !== r.fxDmg)){ delete r.pdfAtk; delete r.pdfDmg; }
    const ab = csImpRowAbility(r, F.base, F.pb0, cab);
    const spell = /^spell:/.test(ab), key = spell ? ab.slice(6) : ab;
    const unarmed = /^(unarmed strike|flurry of blows)\b/i.test(String(r.name || ''));
    const hitD = (key ? (F.dMod[key] || 0) : 0) + (ab ? F.pbD : 0) + (unarmed ? ub : 0);
    const dmgD = (key && !spell ? (F.dMod[key] || 0) : 0) + (unarmed ? ub : 0) + (spell ? 0 : sktItemWeaponDamage(F.fxs, r.name));
    if (!hitD && !dmgD){
      if (r.pdfAtk != null){ r.atkBonus = r.pdfAtk; r.damage = r.pdfDmg; delete r.pdfAtk; delete r.pdfDmg; delete r.fxAtk; delete r.fxDmg; base[k] = r; }
      return;
    }
    if (r.pdfAtk == null){ r.pdfAtk = r.atkBonus || ''; r.pdfDmg = r.damage || ''; }
    const v = parseInt(r.pdfAtk, 10);
    r.atkBonus = isNaN(v) ? r.pdfAtk : (v + hitD >= 0 ? '+' : '') + (v + hitD);
    r.damage = csAddFlat(r.pdfDmg, dmgD);
    r.fxAtk = r.atkBonus; r.fxDmg = r.damage;
    base[k] = r;
  });
  // Weapons: a row for each one worn that the PDF doesn't already list.
  const have = new Set(base.map(a => String(a.name || '').toLowerCase()));
  const md = csImpMods(p), prof = +sh.profBonus || 2, DT = { A: 'acid', B: 'bludgeoning', C: 'cold', F: 'fire', O: 'force', L: 'lightning', N: 'necrotic', P: 'piercing', I: 'poison', Y: 'psychic', R: 'radiant', S: 'slashing', T: 'thunder' };
  const rows = [];
  worn.forEach(m => {
    const s = csGearStat(m, R), t = csGearType(m, R);
    if (!s || !/^(M|R)$/.test(t) || m.pdf || have.has(String(m.name || '').toLowerCase())) return;
    const props = (s.property || []).map(x => String(x).split('|')[0]);
    const ab = t === 'R' ? md.dex : props.includes('F') ? Math.max(md.str, md.dex) : md.str;
    const hit = prof + ab + (+m.bonusWeapon || 0) + (+m.bonusWeaponAttack || 0);
    const dm = ab + (+m.bonusWeapon || 0) + (+m.bonusWeaponDamage || 0) - (+m.corroded || 0) + sktItemWeaponDamage(F.fxs, m.name);
    const fmt = die => die ? die + (dm ? (dm > 0 ? '+' : '') + dm : '') + (s.dmgType ? ' ' + (DT[s.dmgType] || '') : '') : '';
    rows.push({ name: m.name, atkBonus: (hit >= 0 ? '+' : '') + hit, damage: fmt(s.dmg1) || String(1 + dm), versatile: props.includes('V') && s.dmg2 ? fmt(s.dmg2) : null,
      props, range: s.range ? String(s.range).split('/')[0] : '', fromInv: true });
    have.add(String(m.name || '').toLowerCase());
  });
  sh.attacks = base.concat(rows);
}
function csItemsEdit(label, fn, undoOpts){
  const pc = csPc(); if (!pc) return;
  if (pc.build){
    const kit = !(pc.build.equipment || {}).materialized && typeof sktKitItems === 'function' && CS.R ? sktKitItems(pc.build, CS.R, CS.gear) : null;
    return csRebuild(label, b => {
      b.equipment = b.equipment || {};
      if (!b.equipment.materialized){ b.items = (kit || []).concat(b.items || []); b.equipment.materialized = true; }
      b.items = (b.items || []).map(x => Object.assign({}, x));
      fn(b.items, b);
    }, undoOpts);
  }
  csEdit(label, p => { p.inventory = (p.inventory || []).map(x => Object.assign({}, x)); fn(p.inventory, p); csImpRecalc(p, CS.R); }, undoOpts);
}

// ── Claimed loot is the character's ─────────────────────────────────────────
// Loot assigned to a character in the Loot tracker is theirs: it sits in
// their sheet's inventory like anything else they carry, and counts toward
// what they carry. Only what nobody has claimed is the party's loot. The
// tracker stays the record for those items (the rows read it, so a change
// from another device shows as soon as it syncs): − / + changes the count
// there, ↩ hands it back to the party loot, and equipping a weapon or armour
// moves it into the character's own gear, where it counts for AC and attacks.
const CS_LOOT_KEY = 'skt-loot-v1';
function csLootRead(){
  try { const L = JSON.parse(localStorage.getItem(CS_LOOT_KEY) || 'null'); if (L && Array.isArray(L.items)) return L; } catch(e){}
  return { cp: 0, sp: 0, ep: 0, gp: 0, pp: 0, items: [], tabGroups: [] };
}
function csLootWrite(L){
  saveJson(CS_LOOT_KEY, L, 'loot');
  const P = typeof panelDefs !== 'undefined' && panelDefs.loot;
  if (P){ P._loot = L; if (P._body){ try { P._render(); } catch(e){} } }
}
function csLootFor(pc){
  const L = csLootRead(), groups = L.tabGroups || [];
  return (L.items || []).map(it => {
    if (it.assignedTo === pc.id) return { it, mine: true };
    const g = groups.find(x => x.id === it.assignedTo && Array.isArray(x.memberIds) && x.memberIds.includes(pc.id));
    return g ? { it, group: g.name } : null;
  }).filter(Boolean);
}
// A magic variant by its full name. The catalogue keeps "+1 Armor" as a
// prefix, a base and a suffix, so "+1 Studded Leather Armor" — what a DM
// types into the Loot tracker — matched nothing, and the armour couldn't be
// worn. Every variant with every base it allows, built once per edition.
const _csVariantNames = {};
function csVariantFind(name){
  const R = CS && CS.R, magic = CS && CS.magic;
  if (!R || !magic || typeof sktMagicBases !== 'function') return null;
  const ed = R.edition || '2024';
  let map = _csVariantNames[ed];
  if (!map){
    map = _csVariantNames[ed] = new Map();
    magic.filter(e => e.kind === 'variant').forEach(e => {
      let bases = [];
      try { bases = sktMagicBases(R, e) || []; } catch(err){ bases = []; }
      bases.forEach(k => {
        const bi = R.items[k]; if (!bi) return;
        const full = ((e.namePrefix || '') + bi.name + (e.nameSuffix || '')).trim().toLowerCase();
        if (!full) return;
        if (!map.has(full)) map.set(full, { e, base: k });
        // "Mithral Half Plate" for "Mithral Half Plate Armor".
        const short = full.replace(/ armor\b/, '');
        if (short !== full && !map.has(short)) map.set(short, { e, base: k });
      });
    });
  }
  // The ways a name gets written at the table: as printed, "Longsword +1",
  // "Armor of Resistance (Leather)".
  const n = String(name || '').trim().toLowerCase().replace(/\s+/g, ' ');
  const tries = [n];
  const plus = /^(.*?)\s*(\+[1-3])$/.exec(n);
  if (plus) tries.push(plus[2] + ' ' + plus[1]);
  const par = /^(.*?)\s*\(([^)]+)\)$/.exec(n);
  if (par){
    const [, outer, inner] = par;
    tries.push(outer.replace(/\b(armor|weapon|shield)\b/, inner + ' $1'), outer.replace(/\b(armor|weapon)\b/, inner), inner + ' ' + outer);
  }
  for (const t of tries){ const hit = map.get(t) || map.get(t.replace(/ armor\b/, '')); if (hit) return hit; }
  return null;
}
// A loot entry as an inventory item: the catalogue's version where the name
// matches one (its weight, its weapon or armour numbers, its text).
function csLootAsItem(it){
  const g = csGearFind(it.name);
  let m = null;
  // A variant found by its exact name ("+3 Shield") still needs its base.
  if (g && g.kind === 'variant' && typeof sktMagicMake === 'function'){
    const v = csVariantFind(it.name);
    if (v){ try { m = sktMagicMake(CS.R, v.e, v.base); } catch(e){ m = null; } }
  }
  if (!m && g && (g.kind === 'item' || g.kind === 'variant') && typeof sktMagicMake === 'function' && CS.R){ try { m = sktMagicMake(CS.R, g, null); } catch(e){ m = null; } }
  if (!m && g) m = { name: g.name, base: g.base || undefined, weight: g.weight || 0 };
  if (!m && typeof sktMagicMake === 'function'){
    const v = csVariantFind(it.name);
    if (v){ try { m = sktMagicMake(CS.R, v.e, v.base); } catch(e){ m = null; } }
  }
  if (m && !m.base && !m.stats && g && /^S(\||$)/.test(String(g.type || '')) && CS.R && CS.R.items.shield) m.base = 'shield';
  if (!m) m = { name: it.name, weight: 0, custom: true };
  m.qty = Math.max(1, +it.qty || 1);
  if (it.weight != null && it.weight !== '' && !isNaN(+it.weight)) m.weight = +it.weight;
  if (it.value) m.value = it.value;
  // The DM's notes on it (the Loot window's): taken along into the inventory.
  if (it.notes) m.notes = String(it.notes).slice(0, 1000);
  return m;
}
// A loot item's weight: as typed, else the catalog's. The DM types "Half Plate
// Armor" with no weight, and the carried total left its 40 lb out.
function csLootWt(it){
  if (it.weight != null && it.weight !== '' && !isNaN(+it.weight)) return +it.weight;
  const g = typeof csGearFind === 'function' ? csGearFind(it.name) : null;
  const bi = g && g.base && CS.R && CS.R.items[g.base];
  return +((g && g.weight) || (bi && bi.weight) || 0);
}
const csLootLb = rows => rows.filter(r => r.mine).reduce((n, r) => n + csLootWt(r.it) * Math.max(1, +r.it.qty || 1), 0);
// The party's loot: what nobody has claimed (assigned to no current
// character and no group). Every character's Inventory tab lists it, so a
// player can see what's in the pile and claim it for themselves.
function csPartyLoot(){
  const L = csLootRead(), groups = new Set((L.tabGroups || []).map(g => g.id)), pcs = new Set((state.party || []).map(p => p.id));
  return (L.items || []).filter(it => !it.assignedTo || (!pcs.has(it.assignedTo) && !groups.has(it.assignedTo)));
}
function csPartyLootHtml(pc){
  const items = csPartyLoot(); if (!items.length) return '';
  const ro = CS.readOnly;
  return '<h5>Party loot <span class="cb-dim cs-h5sub">' + items.length + (items.length === 1 ? ' item' : ' items') + ' nobody has claimed</span></h5><div class="cs-inv cs-partyloot">'
    + items.map(it => {
      const k = 'pl:' + it.id, wt = csLootWt(it), q = Math.max(1, +it.qty || 1);
      return '<div class="cs-item cs-partylootitem"><span class="cs-eq"></span>'
        + '<button class="cs-itemn" data-cs-open="' + csE(k) + '"><b>' + csE(it.name) + '</b></button>'
        + '<span class="cs-qty">×' + q + '</span>'
        + '<span class="cb-dim cs-wt">' + csE([it.value || '', wt ? Math.round(wt * q * 10) / 10 + ' lb' : ''].filter(Boolean).join(' · ')) + '</span>'
        // A stack: one of it, or the lot. Five potions were one Claim, all five.
        + (ro ? '' : '<span class="cs-claim">'
          + (q < 2 ? '' : '<button class="btn small" data-cs-lootclaimone="' + csE(it.id) + '" title="Take one of the ' + q + ' for ' + csE(pc.name) + '; the rest stay the party\u2019s">Claim 1</button>')
          + '<button class="btn small" data-cs-lootclaim="' + csE(it.id) + '" title="Make ' + (q > 1 ? 'all ' + q : 'it') + ' ' + csE(pc.name) + '\u2019s">' + (q > 1 ? 'All' : 'Claim') + '</button></span>')
        + '</div>' + (CS.open[k] ? '<div class="cs-feat-t cs-itemt">' + csItemText(csLootAsItem(it)) + csLootNotes(it) + '</div>' : '');
    }).join('') + '</div>';
}
// A weapon, armour or a shield: something the sheet equips.
function csLootIsGear(it){
  const m = csLootAsItem(it), st = m.stats || (m.base && CS.R && CS.R.items[m.base]);
  return !!(st && /^(M|R|LA|MA|HA|S)(\||$)/.test(String(st.type)));
}
// Claimed loot as rows of the inventory list itself, after what's already
// in the character's own gear.
function csLootRows(pc){
  const ro = CS.readOnly;
  const items = csItems(pc), full = items.filter(m => m.reqAttune && m.attuned).length >= csAttuneMax(pc);
  return csLootFor(pc).map(({ it, mine, group }) => {
    const k = 'lt:' + it.id, wt = csLootWt(it), q = Math.max(1, +it.qty || 1);
    // A magic item that needs attuning: tick to attune, which makes it the
    // character's own (as equipping armour does), where it can do something.
    const mm = CS.magic ? csLootAsItem(it) : null, att = !!(mm && csItemInfo(mm).reqAttune);
    return '<div class="cs-item cs-lootitem" data-loot="' + csE(it.id) + '">'
      + (csLootIsGear(it) ? '<label class="cs-eq" title="Equip it"><input type="checkbox" data-cs-lootequip="' + csE(it.id) + '"' + (ro ? ' disabled' : '') + '></label>' : '<span class="cs-eq"></span>')
      + '<button class="cs-itemn" data-cs-open="' + csE(k) + '"><b>' + csE(it.name) + '</b>' + (group ? ' <span class="cs-from">shared with ' + csE(group) + '</span>' : '') + (mm ? csItemSub(mm, pc) : '') + '</button>'
      + (att ? '<label class="cs-att"' + (full ? ' title="Already attuned to ' + csAttuneMax(pc) + ' items"' : '') + '><input type="checkbox" data-cs-lootattune="' + csE(it.id) + '"' + (ro || full ? ' disabled' : '') + '> attune</label>' : '')
      + '<span class="cs-qty">' + (ro ? '' : '<button class="btn small" data-cs-lootqty="' + csE(it.id) + ':-1" aria-label="One fewer"' + (q <= 1 ? ' disabled' : '') + '>−</button>') + '×' + q
      + (ro ? '' : '<button class="btn small" data-cs-lootqty="' + csE(it.id) + ':1" aria-label="One more">+</button>') + '</span>'
      + '<span class="cb-dim cs-wt">' + csE([it.value || '', wt ? Math.round(wt * q * 10) / 10 + ' lb' : ''].filter(Boolean).join(' · ')) + '</span>'
      + (!ro && mine && CS.magic && csPotionHeal(csLootAsItem(it), csItemInfo(csLootAsItem(it))) ? '<button class="btn small cs-heal" data-cs-lootdrink="' + csE(it.id) + '" title="Drink one: roll the healing here, or type what you rolled">Drink · ' + csE(csPotionHeal(csLootAsItem(it), csItemInfo(csLootAsItem(it)))) + '</button>' : '')
      // (the two together: on a phone ✕ wrapped to a line of its own on some rows)
      + (ro ? '' : '<span class="cs-lootacts"><button class="btn small" data-cs-lootback="' + csE(it.id) + '" title="Give it to the party loot (nobody\u2019s)">↩ To party loot</button>'
        + '<button class="btn small" data-cs-lootdel="' + csE(it.id) + '" aria-label="Remove ' + csE(it.name) + '" title="Used up, sold or lost: remove it">✕</button></span>')
      + '</div>' + (CS.drink === 'l:' + it.id ? csDrinkHtml('l:' + it.id, csPotionHeal(csLootAsItem(it), csItemInfo(csLootAsItem(it)))) : '') + (CS.open[k] ? '<div class="cs-feat-t cs-itemt">' + csItemText(csLootAsItem(it)) + csLootNotes(it) + '</div>' : '');
  }).join('');
}
const csLootNotes = it => it.notes ? '<div class="cs-itemnotes">' + csE(String(it.notes)).replace(/\n/g, '<br>') + '</div>' : '';
function csLootClick(d, pc){
  if (d.csLootclaim != null){
    if (CS.readOnly) return true;
    const id = d.csLootclaim, it = csPartyLoot().find(x => x.id === id); if (!it) return true;
    const run = () => { const L = csLootRead(); const x = L.items.find(y => y.id === id); if (x){ x.assignedTo = pc.id; csLootWrite(L); } csRender(); };
    if (typeof sktUndoable === 'function') sktUndoable(pc.name + ' claimed ' + it.name, run, { keys: [CS_LOOT_KEY] }); else run();
    return true;
  }
  if (d.csLootclaimone != null){
    if (CS.readOnly || typeof sktLootSplit !== 'function') return true;
    const id = d.csLootclaimone, it = csPartyLoot().find(x => x.id === id); if (!it) return true;
    const run = () => { const L = csLootRead(); if (sktLootSplit(L, id, pc.id)) csLootWrite(L); csRender(); };
    if (typeof sktUndoable === 'function') sktUndoable(pc.name + ' claimed one ' + it.name, run, { keys: [CS_LOOT_KEY] }); else run();
    return true;
  }
  if (d.csLootdel != null){
    if (CS.readOnly) return true;
    const id = d.csLootdel, it = (csLootRead().items || []).find(x => x.id === id); if (!it) return true;
    const run = () => { const L = csLootRead(); L.items = L.items.filter(y => y.id !== id); csLootWrite(L); csRender(); };
    if (typeof sktUndoable === 'function') sktUndoable('Removed ' + it.name, run, { keys: [CS_LOOT_KEY] }); else run();
    return true;
  }
  if (d.csLootdrink != null){
    if (CS.readOnly) return true;
    CS.drink = CS.drink === 'l:' + d.csLootdrink ? null : 'l:' + d.csLootdrink; csRender();
    return true;
  }
  if (d.csLootqty != null){
    if (CS.readOnly) return true;
    const i = d.csLootqty.lastIndexOf(':'), id = d.csLootqty.slice(0, i), dn = +d.csLootqty.slice(i + 1);
    const run = () => { const L = csLootRead(); const x = L.items.find(y => y.id === id); if (x){ x.qty = Math.max(1, (Math.max(1, +x.qty || 1)) + dn); csLootWrite(L); } csRender(); };
    if (typeof sktUndoable === 'function') sktUndoable('Quantity', run, { keys: [CS_LOOT_KEY], quiet: true }); else run();
    return true;
  }
  if (d.csLoottake == null && d.csLootback == null && d.csLootattune == null) return false;
  if (CS.readOnly) return true;
  const id = d.csLoottake != null ? d.csLoottake : d.csLootback != null ? d.csLootback : d.csLootattune;
  const L0 = csLootRead(), it = (L0.items || []).find(x => x.id === id); if (!it) return true;
  const keys = { keys: ['skt-party-v1', 'skt-combat-v1', CS_LOOT_KEY] };
  if (d.csLootback != null){
    const run = () => { const L = csLootRead(); const x = L.items.find(y => y.id === id); if (x) x.assignedTo = null; csLootWrite(L); csRender(); };
    if (typeof sktUndoable === 'function') sktUndoable(it.name + ' to the party loot', run, { keys: [CS_LOOT_KEY] }); else run();
    return true;
  }
  const m = csLootAsItem(it);
  if (d.csLootequip != null) m.equipped = true;
  if (d.csLootattune != null){
    if (csItems(pc).filter(x => x.reqAttune && x.attuned).length >= csAttuneMax(pc)){
      if (typeof showToast === 'function') showToast('Already attuned to ' + csAttuneMax(pc) + ' items: end one first');
      csRender(); return true;
    }
    m.reqAttune = true; m.attuned = true;
    const miss = csAttuneMiss(pc, csItemInfo(m).attuneBy);
    if (miss && typeof showToast === 'function') showToast(it.name + ' is for a ' + miss + ' — attuned anyway; your DM decides');
  }
  csItemsEdit((d.csLootequip != null ? 'Equipped ' : d.csLootattune != null ? 'Attuned to ' : 'Took ') + it.name, l => {
    if (d.csLootequip != null){
      const kind = x => { const k = csGearType(x, CS.R); return /^(LA|MA|HA)$/.test(k) ? 'armor' : k === 'S' ? 'shield' : ''; };
      const k = kind(m); if (k) l.forEach(x => { if (kind(x) === k) x.equipped = false; });
    }
    l.push(m);
    const L = csLootRead(); L.items = L.items.filter(y => y.id !== id); csLootWrite(L);
  }, keys);
  return true;
}
function csInventoryClick(e, t, d, pc){
  if (csLootClick(d, pc)) return true;
  if (d.csBoxshut != null){ CS.boxShut = Object.assign({}, CS.boxShut, { [d.csBoxshut]: !(CS.boxShut || {})[d.csBoxshut] }); csRender(); return true; }
  if (CS.readOnly) return false;
  if (d.cs === 'pdfgearedit'){ CS.pdfGearEdit = true; csRender(); return true; }
  if (d.cs === 'pdfgear'){
    const v = s => document.querySelector('#cs-root ' + s);
    const decl = { armor: (v('[data-cs-pdfarmor]') || {}).value || '', bonus: +((v('[data-cs-pdfab]') || {}).value || 0),
                   shield: !!(v('[data-cs-pdfsh]') || {}).checked, shieldBonus: +((v('[data-cs-pdfsb]') || {}).value || 0) };
    CS.pdfGearEdit = false;
    csEdit('Armour in the PDF\u2019s AC', p => { csDeclarePdfGear(p, decl, CS.R); csImpRecalc(p, CS.R); });
    return true;
  }
  if (d.csTrackchg != null){
    const i = +d.csTrackchg, it = csItems(pc)[i], c = it && csCatalogCharges(it);
    if (c) csItemsEdit('Charges for ' + it.name, items => { if (items[i]) Object.assign(items[i], c); });
    return true;
  }
  if (d.csQty){ const [i, n] = d.csQty.split(':').map(Number); csItemsEdit('Quantity', l => { if (l[i]) l[i].qty = Math.max(1, (l[i].qty || 1) + n); }, CS_QUIET); return true; }
  if (d.csDel != null){ csItemsEdit('Removed an item', l => { l.splice(+d.csDel, 1); }); return true; }
  if (d.cs === 'additem' || d.cs === 'buyitem'){
    const g = csGearFind(CS.q); if (!g) return true;
    const price = d.cs === 'buyitem' ? csPrice(g) : 0;
    if (price){
      const purse = csCoins(pc), have = purse.cp + purse.sp * 10 + purse.ep * 50 + purse.gp * 100 + purse.pp * 1000;
      if (have < price){ if (typeof showToast === 'function') showToast('Not enough money for ' + g.name); return true; }
    }
    let it;
    if (g.kind === 'item' || g.kind === 'variant') it = sktMagicMake(CS.R, g, CS.qBase);
    else it = { name: g.name, base: g.base || undefined, weight: g.weight || 0 };
    // A bundle ("Arrows (20)") is twenty of a thing, not one.
    const bundle = !it.base && /^(.*?)\s*\((\d+)\)$/.exec(it.name);
    if (bundle){ it.name = bundle[1]; it.qty = +bundle[2]; it.weight = (+it.weight || 0) / +bundle[2]; }
    if (!it) return true;
    if (it.weight == null){ const bi = it.base && CS.R.items[it.base]; it.weight = (g.weight != null ? g.weight : bi && bi.weight) || 0; }
    it.qty = it.qty || 1;
    CS.q = ''; CS.qBase = '';
    csItemsEdit((price ? 'Bought ' : 'Added ') + it.name, l => { l.push(it); });
    if (price){ const p = csPc(); if (p && csPay(p, price)) csCommit(); }
    return true;
  }
  if (d.cs === 'coinadd' || d.cs === 'coinspend'){
    const n = Math.max(0, parseInt((document.querySelector('#cs-root [data-cs-txn]') || {}).value, 10) || 0);
    const c = (document.querySelector('#cs-root [data-cs-txc]') || {}).value || 'gp';
    if (!n) return true;
    const cp = n * { pp: 1000, gp: 100, ep: 50, sp: 10, cp: 1 }[c];
    if (d.cs === 'coinspend'){
      const purse = csCoins(pc), have = purse.cp + purse.sp * 10 + purse.ep * 50 + purse.gp * 100 + purse.pp * 1000;
      if (have < cp){ if (typeof showToast === 'function') showToast('Not that much money'); return true; }
      csEdit('Spent ' + n + ' ' + c, p => { csPay(p, cp); });
    } else csEdit('Gained ' + n + ' ' + c, p => { if (c === 'gp') p.gold = (+p.gold || 0) + n; else p.coins = Object.assign({}, p.coins, { [c]: (+(p.coins || {})[c] || 0) + n }); });
    return true;
  }
  if (d.cs === 'addcustom'){
    const nm = (document.querySelector('#cs-root [data-cs-custom]') || {}).value || '';
    const wt = parseFloat((document.querySelector('#cs-root [data-cs-customwt]') || {}).value) || 0;
    if (!nm.trim()) return true;
    const kind = (document.querySelector('#cs-root [data-cs-customkind]') || {}).value || '';
    const stat = ((document.querySelector('#cs-root [data-cs-customstat]') || {}).value || '').trim();
    const bonus = Math.max(0, Math.min(3, parseInt((document.querySelector('#cs-root [data-cs-custombonus]') || {}).value, 10) || 0));
    const it = { name: nm.trim(), qty: 1, weight: wt, custom: true };
    // A homebrew weapon or armour the sheet fights with and wears.
    const DT = { acid: 'A', bludgeoning: 'B', cold: 'C', fire: 'F', force: 'O', lightning: 'L', necrotic: 'N', piercing: 'P', poison: 'I', psychic: 'Y', radiant: 'R', slashing: 'S', thunder: 'T' };
    if (kind === 'simple' || kind === 'martial'){
      const m = /(\d*d\d+)\s*([a-z]+)?/i.exec(stat) || [];
      it.stats = { name: it.name, type: 'M', weaponCategory: kind, dmg1: m[1] || '1d6', dmgType: DT[String(m[2] || 'bludgeoning').toLowerCase()] || 'B', property: [] };
      if (bonus) it.bonusWeapon = bonus;
      it.equipped = true;
    } else if (kind){
      const ac = parseInt((/\d+/.exec(stat) || [])[0], 10) || (kind === 'S' ? 2 : 11);
      it.stats = { name: it.name, type: kind, ac };
      if (bonus) it.bonusAc = bonus;
      it.equipped = true;
    }
    csItemsEdit('Added ' + nm.trim(), l => { l.push(it); });
    return true;
  }
  return false;
}
function csInventoryChange(e, t, d, pc){
  if (d.csLootequip != null){ if (t.checked) csLootClick({ csLoottake: d.csLootequip, csLootequip: d.csLootequip }, pc); return true; }
  if (d.csLootattune != null){ if (t.checked) csLootClick({ csLootattune: d.csLootattune }, pc); return true; }
  if (d.csPossess != null){ const v = t.value.slice(0, 2000); csEdit('Other possessions', p => { if (v.trim()) p.possessions = v; else delete p.possessions; }, CS_QUIET); return true; }
  if (d.csItemedit){
    const [i, k] = d.csItemedit.split(':'), raw = t.value;
    csItemsEdit('Item ' + k, l => {
      const m = l[+i]; if (!m) return;
      if (k === 'name'){ const was = m.name, now = raw.trim().slice(0, 60); if (!now) return; m.name = now; l.forEach(x => { if (x.in === was) x.in = now; }); }
      else if (k === 'notes'){ if (raw.trim()) m.notes = raw.slice(0, 200); else delete m.notes; }
      else if (k === 'weight') m.weight = Math.max(0, +raw || 0);
      else if (k === 'gp') m.value = Math.max(0, Math.round((+raw || 0) * 100));
      else if (k === 'reqAttune'){ if (t.checked) m.reqAttune = true; else { delete m.reqAttune; delete m.attuned; } }
    }, CS_QUIET);
    return true;
  }
  if (d.csIn != null){ const i = +d.csIn, v = t.value; csItemsEdit(v ? 'Put in ' + v : 'Took out', l => { if (l[i]) { if (v) l[i].in = v; else delete l[i].in; } }); return true; }
  if (d.csEquip != null){
    const i = +d.csEquip;
    csItemsEdit(t.checked ? 'Equipped' : 'Unequipped', l => {
      if (!l[i]) return;
      l[i].equipped = t.checked;
      // One suit of armour and one shield at a time: putting one on takes
      // the other off.
      const kind = m => { const k = csGearType(m, CS.R); return /^(LA|MA|HA)$/.test(k) ? 'armor' : k === 'S' ? 'shield' : ''; };
      const k = kind(l[i]);
      if (t.checked && k) l.forEach((m, j) => { if (j !== i && kind(m) === k) m.equipped = false; });
    }, CS_QUIET);
    return true;
  }
  if (d.csAttune != null){
    const i = +d.csAttune;
    csItemsEdit(t.checked ? 'Attuned' : 'Ended attunement', l => {
      if (!l[i]) return;
      if (t.checked && l.filter(x => x.reqAttune && x.attuned).length >= csAttuneMax(pc)) return;
      l[i].attuned = t.checked;
    }, CS_QUIET);
    return true;
  }
  if (d.csCoin){
    const v = Math.max(0, parseInt(t.value, 10) || 0);
    csEdit('Coins', p => { if (d.csCoin === 'gp') p.gold = v; else p.coins = Object.assign({}, p.coins, { [d.csCoin]: v }); }, CS_QUIET);
    return true;
  }
  if ('csQ' in d){ CS.q = t.value; CS.qBase = ''; csRender(); return true; }
  if ('csQbase' in d){ CS.qBase = t.value; csRender(); return true; }
  return false;
}
function csInventoryInput(e, t, d){ if ('csQ' in d) CS.q = t.value; }

// ── Customize ────────────────────────────────────────────────────────────────
// Bonuses the rules don't know about — a blessing, a house rule, an item the
// list lacks: added to AC, initiative, speed, hit points, saves, skills and
// spellcasting. Kept on the build, so they survive levelling up.
const CS_OV_LISTS = [['languages', 'Languages'], ['tools', 'Tool proficiencies'], ['weapons', 'Weapon proficiencies'], ['armor', 'Armour training'],
                     ['resist', 'Resistances'], ['immune', 'Immunities'], ['vulnerable', 'Vulnerabilities'], ['senses', 'Senses (e.g. Darkvision 60 ft.)']];
const CS_OV = [['ac', 'Armor Class'], ['init', 'Initiative'], ['speed', 'Speed (ft)'], ['hpMax', 'Hit point maximum'], ['saveAll', 'All saving throws'],
               ['spellAttack', 'Spell attack'], ['spellDc', 'Spell save DC'], ['passive', 'Passive Perception']];
function csCustomizeOpen(){ CS.customize = !CS.customize; csRender(); }
function csCustomizeHtml(pc){
  // An imported sheet has no rules working its numbers out to add to: its
  // colour can change, and rebuilding it in the builder opens the rest.
  if (!pc.build) return '<div class="cs-custom"><h4>Customize <button class="btn small" data-cs="customize">Done</button></h4>'
    + '<label class="cs-kv"><span>Sheet colour</span><input type="color" data-cs-theme value="' + csE(pc.theme || '#c8a26b') + '"><button class="btn small" data-cs="notheme">Default</button></label>'
    + '<div class="cb-dim">Bonuses, numbers set outright and proficiency levels work on what the rules calculate. This sheet was imported, so its numbers are fixed as they came in — rebuild it in the character builder (it keeps your choices, items and hit points) to customize it.</div>'
    + (typeof openCharBuilder === 'function' ? '<button class="btn" data-cs="convert">⇪ Rebuild in the builder</button>' : '') + csCustomSkillsHtml(pc) + '</div>';
  const o = (pc.build && pc.build.overrides) || {};
  const num = (k, v) => '<input type="number" step="1" data-cs-ov="' + k + '" value="' + (v || 0) + '">';
  return '<div class="cs-custom"><h4>Customize <button class="btn small" data-cs="customize">Done</button></h4>'
    + '<div class="cb-dim">Added on top of what the rules work out. Use negative numbers to take away.</div>'
    + '<label class="cs-kv"><span>Sheet colour</span><input type="color" data-cs-theme value="' + csE(pc.theme || '#c8a26b') + '"><button class="btn small" data-cs="notheme">Default</button></label>'
    + '<label class="cs-kv"><span>Encumbrance</span><select class="cb-sel" data-cs-ovpref="encumbrance">'
    +   [['', 'Standard: up to 15 × STR'], ['variant', 'Variant: slowed at 5 × and 10 × STR'], ['none', 'Don’t track it']].map(([v, l]) => '<option value="' + v + '"' + ((o.encumbrance || '') === v ? ' selected' : '') + '>' + l + '</option>').join('') + '</select></label>'
    + '<label class="cb-inline"><input type="checkbox" data-cs-ovpref="coinWeight"' + (o.coinWeight === false ? '' : ' checked') + '> Coins have weight (50 to a pound)</label>'
    + '<h5>Bonuses</h5><div class="cs-ovgrid">' + CS_OV.map(([k, l]) => '<label class="cs-kv"><span>' + l + '</span>' + num(k, o[k]) + '</label>').join('') + '</div>'
    + csOverridesHtml(pc, o, num)
    + '<h5>Also</h5><div class="cb-dim">Comma-separated: what the rules don’t know about — a language learned in play, a curse’s vulnerability.</div>'
    + '<div class="cs-ovlists">' + CS_OV_LISTS.map(([k, l]) => '<label class="cs-kv"><span>' + l + '</span><input data-cs-ovlist="' + k + '" value="' + csE(o[k] || '') + '" maxlength="200"></label>').join('') + '</div>' + csCustomSkillsHtml(pc) + '</div>';
}

// D&D Beyond's overrides: a number set outright (empty: the rules' answer), a
// proficiency level chosen, an ability's bonus or score, every speed.
function csOverridesHtml(pc, o, num){
  const sh = pc.sheet || {};
  const setIn = (attr, v, ph) => '<input type="number" step="1" ' + attr + ' value="' + (v == null || v === '' ? '' : csE(v)) + '" placeholder="' + csE(ph == null ? '—' : ph) + '" aria-label="Set to">';
  const sel = (attr, v, opts) => '<select class="cb-sel" ' + attr + '>' + opts.map(([val, l]) => '<option value="' + val + '"' + (String(v == null ? '' : v) === val ? ' selected' : '') + '>' + l + '</option>').join('') + '</select>';
  const row = (label, cells) => '<div class="cs-ovrow"><span>' + label + '</span>' + cells.join('') + '</div>';
  const head = cols => '<div class="cs-ovrow cs-ovhead"><span></span>' + cols.map(c => '<i>' + c + '</i>').join('') + '</div>';
  const skillVal = k => { const v = typeof csSkillVal === 'function' ? csSkillVal(sh, k) : null; return v == null ? '' : csSigned(v); };
  return '<h5>Set outright</h5><div class="cb-dim">Replaces what the rules work out; empty uses the rules.</div><div class="cs-ovgrid">'
    + [['acSet', 'Armor Class', pc.ac], ['initSet', 'Initiative', csSigned(pc.init || 0)], ['hpMaxSet', 'Hit point maximum', pc.hpMax]]
      .map(([k, l, ph]) => '<label class="cs-kv"><span>' + l + '</span>' + setIn('data-cs-ovset="' + k + '"', o[k], ph) + '</label>').join('') + '</div>'
    + '<h5>Ability scores</h5><div class="cs-ovtable">' + head(['Bonus', 'Set to'])
    + Object.keys(CS_AB).map(k => row(CS_AB[k], [setIn('data-cs-ovmap="abBonus:' + k + '"', (o.abBonus || {})[k], '0'), setIn('data-cs-ovmap="abScore:' + k + '"', (o.abScore || {})[k], (pc.abilities || {})[k])])).join('') + '</div>'
    + '<h5>Saving throws</h5><div class="cs-ovtable cs-ov3">' + head(['Proficient', 'Bonus', 'Set to'])
    + Object.keys(CS_AB).map(k => row(CS_AB[k], [sel('data-cs-ovprof="save:' + k + '"', (o.saveProf || {})[k] == null ? '' : ((o.saveProf || {})[k] ? '1' : '0'), [['', 'Rules'], ['1', 'Yes'], ['0', 'No']]),
      num('save:' + k, (o.saves || {})[k]), setIn('data-cs-ovmap="saveSet:' + k + '"', (o.saveSet || {})[k], csSigned((sh.saves || {})[k] || 0))])).join('') + '</div>'
    + '<h5>Skills</h5><div class="cs-ovtable cs-ov3">' + head(['Proficiency', 'Bonus', 'Set to'])
    + Object.keys(CS_SKILLS).map(k => row(CS_SKILLS[k][0], [sel('data-cs-ovprof="skill:' + k + '"', (o.skillProf || {})[k], [['', 'Rules'], ['0', 'None'], ['0.5', 'Half'], ['1', 'Proficient'], ['2', 'Expertise']]),
      num('skill:' + k, (o.skills || {})[k]), setIn('data-cs-ovmap="skillSet:' + k + '"', (o.skillSet || {})[k], skillVal(k))])).join('') + '</div>'
    + '<h5>Speeds</h5><div class="cs-ovtable">' + head(['Set to (ft)'])
    + Object.keys(CS_MOVES).map(k => row(CS_MOVES[k], [setIn('data-cs-ovmap="speedSet:' + k + '"', (o.speedSet || {})[k], pc.speeds && pc.speeds[k] != null ? pc.speeds[k] : (k === 'walk' ? pc.spd : '—'))])).join('') + '</div>'
    + '<label class="cs-kv"><span>Speed shown on the sheet</span>' + sel('data-cs-ovpref="speedShow"', o.speedShow || '', Object.keys(CS_MOVES).map(k => [k === 'walk' ? '' : k, CS_MOVES[k]])) + '</label>';
}
function csSpellsChange(e, t, d, pc){
  if (d.csOvpref){
    const v = t.type === 'checkbox' ? (t.checked ? undefined : false) : (t.value || undefined);
    csRebuild('Preference', b => { b.overrides = Object.assign({}, b.overrides, { [d.csOvpref]: v }); if (v === undefined) delete b.overrides[d.csOvpref]; });
    return true;
  }
  if (d.csOvlist){
    const v = t.value;
    csRebuild('Custom ' + d.csOvlist, b => { b.overrides = Object.assign({}, b.overrides, { [d.csOvlist]: v }); });
    return true;
  }
  if (d.csOvset || d.csOvmap || d.csOvprof){
    const raw = t.value;
    csRebuild('Customized', b => {
      const o = b.overrides = Object.assign({}, b.overrides);
      if (d.csOvset){ const n = parseInt(raw, 10); if (isNaN(n)) delete o[d.csOvset]; else o[d.csOvset] = n; return; }
      const [map, key] = (d.csOvmap || '').split(':');
      if (d.csOvmap){ const m = o[map] = Object.assign({}, o[map]); const n = parseInt(raw, 10); if (isNaN(n)) delete m[key]; else m[key] = n; return; }
      const [kind, k] = d.csOvprof.split(':'), name = kind === 'save' ? 'saveProf' : 'skillProf';
      const m = o[name] = Object.assign({}, o[name]);
      if (raw === '') delete m[k]; else m[k] = kind === 'save' ? raw === '1' : +raw;
    }, CS_QUIET);
    return true;
  }
  if (d.csOv){
    const v = parseInt(t.value, 10) || 0;
    csRebuild('Custom bonus', b => {
      const o = b.overrides = Object.assign({}, b.overrides);
      const [k, sub] = d.csOv.split(':');
      if (sub){ o[k + 's'] = Object.assign({}, o[k + 's'], { [sub]: v }); }
      else o[k] = v;
    });
    return true;
  }
  if (!d.csPrep) return false;
  const [mi, kind, name] = d.csPrep.split('|');
  csRebuild((t.checked ? 'Prepared ' : 'Unprepared ') + name, b => {
    const lst = +mi < 0 ? b : (b.multi || [])[+mi]; if (!lst) return;
    lst[kind] = (lst[kind] || []).slice();
    const at = lst[kind].indexOf(name);
    if (t.checked && at < 0) lst[kind].push(name);
    if (!t.checked && at >= 0) lst[kind].splice(at, 1);
    if (kind === 'spellbook') lst.spells = (lst.spells || []).filter(n => lst.spellbook.includes(n));
  }, CS_QUIET);   // a tick box: ticking it again is the undo
  return true;
}
