// ============================================================
// COMBAT PANEL
// ============================================================
// Card-based tracker. Order is manually controlled by the user
// (drag to reorder), not auto-sorted by initiative. Bestiary cards
// can be dragged into the panel to add monsters; monster cards
// show a duplicate button beneath the delete button so groups of
// the same creature can be added quickly.

registerPanel('combat',{
  title:'Combat Tracker',icon:'⚔',
  mount(body){
    this._body=body;
    this._wireDelegated();
    this._wireBestiaryDrop();
    this._render();
  },

  // Delegated handlers attached ONCE per mount — the body element survives
  // _render() (only its children are swapped by innerHTML), so routing events
  // here replaces re-attaching dozens of per-card listeners on every render.
  _wireDelegated(){
    const b = this._body;
    if (!b) return;
    // WeakSet, not a single last-body field: PiP/pop-out swaps _body to a
    // node in ANOTHER document and back again — each body must be wired
    // exactly once, and re-wiring the restored original must be a no-op.
    this._delegatedBodies = this._delegatedBodies || new WeakSet();
    if (this._delegatedBodies.has(b)) return;
    this._delegatedBodies.add(b);
    b.addEventListener('click', e => {
      // Clicks on form fields never dispatch actions — same net effect as the
      // old per-input stopPropagation.
      if (e.target.matches('input,select,textarea')) return;
      const el = e.target.closest('[data-act]');
      if (el) this._onAction(el, e);
    });
    b.addEventListener('change', e => this._onFieldChange(e));
    // Ctrl/Cmd+click on a monster name input opens its stat block. Mousedown
    // (not click) so the preventDefault lands before the input takes focus.
    b.addEventListener('mousedown', e => {
      const inp = e.target.closest('input.card-name-input[data-bestiary-link="1"]');
      if (inp && (e.ctrlKey || e.metaKey)){
        e.preventDefault();
        const card = inp.closest('.combatant-card');
        const i = parseInt(card?.dataset.idx);
        if (!isNaN(i)) this._openBestiaryDetail(i);
      }
    });
  },

  _onFieldChange(e){
    const t = e.target;
    if (t.matches('.hp-dmg-amt')){
      // Persist the typed value so the next render starts from it.
      const v = parseInt(t.value) || 0;
      if (v > 0) this._lastDmgAmount = v;
      return;
    }
    if (t.matches('input[data-cf]')){
      // Combatant fields (hp, ac, initiative, name) — clamped to sane ranges
      // to prevent fat-finger inputs and 9-digit overflow values sticking.
      const CLAMP = {
        // HP floors at 0. This used to allow -9999, justified in a comment as
        // "downed PCs can dip below 0 from massive hits" — the behavior the
        // damage path no longer produces, because a negative pool silently
        // swallows healing (see AUDIT). Hand-typing one was the last way back
        // into that state: -10 stuck, and an 8-point heal left the PC at -2.
        hp:         {min:    0, max: 99999},
        hpMax:      {min:    1, max: 99999},
        ac:         {min:    0, max:    99},
        initiative: {min:  -99, max:    99},
        initBonus:  {min:  -20, max:    20},
      };
      const i=+t.dataset.ci, f=t.dataset.cf;
      const isText = f === 'name';
      let val = isText ? String(t.value).trim() : (parseInt(t.value)||0);
      if (!isText && CLAMP[f]){
        const {min, max} = CLAMP[f];
        if (val < min) val = min;
        if (val > max) val = max;
        // Reflect the clamp in the field so the user sees what was actually saved.
        if (String(val) !== t.value) t.value = val;
      }
      state.combatants[i]={...state.combatants[i],[f]:val};
      // PC came back above 0 HP — wipe ALL downed-related state: death
      // saves, stable flag, dead flag. (Direct edit is rarer than the
      // strip, but a DM raising an HP value is an explicit revive.)
      if (f === 'hp' && state.combatants[i].isPC && val > 0){
        const next = {...state.combatants[i]};
        if (next.deathSaves) next.deathSaves = undefined;
        if (next.stable)     next.stable = undefined;
        if (next.dead)       next.dead = undefined;
        state.combatants[i] = next;
      }
      if (f === 'hp' && !state.combatants[i].isPC && val > 0 && state.combatants[i].dead){
        const next = {...state.combatants[i]}; delete next.dead; state.combatants[i] = next;
      }
      // Mirror to the party slot BEFORE saving so localStorage (and the
      // resulting Firebase push) captures both halves in one consistent
      // write — see the matching comment in party.js.
      // (an AC typed here is the build's custom bonus, as on the party card:
      // on the sheet alone, the next switch turned undid it)
      if (f === 'ac' && state.combatants[i]?.isPC){
        const pi = _findPartyMemberForCombatant(state.combatants[i]);
        if (pi >= 0) state.party[pi] = sktTypedStat(state.party[pi], state.party[pi], 'ac', val - (+state.combatants[i].shieldAc || 0));
      }
      if((f==='hp'||f==='ac')&&state.combatants[i]?.isPC) syncCombatToParty(state.combatants[i].id);
      save();
      this._render();
      return;
    }
    if (t.matches('.group-init-input')){
      // Group init — grouped monsters act on one count, so the group card
      // exposes a single editable value that stamps every member.
      const base = t.dataset.group;
      let v = parseInt(t.value) || 0;
      if (v < -99) v = -99;
      if (v > 99) v = 99;
      state.combatants.forEach((c, i) => {
        if (!c.isPC && c.baseName === base) state.combatants[i] = {...c, initiative: v};
      });
      save(); this._render();
      return;
    }
    if (t.matches('select.card-name-quick')){
      const v = t.value;
      if (!v) return;
      if (v === '__manage__'){ t.value=''; this._manageQuickNames(); return; }
      const i = +t.dataset.ci;
      state.combatants[i] = {...state.combatants[i], name: v};
      save(); this._render();
    }
  },
  unmount(){
    // Close any open PiP window when the panel unmounts (full layout reset).
    // This passed silent:true, which is the one flag that tells _closePiP NOT
    // to close the window — so the comment described the opposite of what
    // happened. The orphan stayed open showing a frozen tracker whose buttons
    // still mutated state and saved it, while the render went nowhere because
    // _body had just been nulled.
    try { this._closePiP(); } catch(e){}
    this._body=null;
  },

  // (PiP menu item is merged into the main `menuItems()` further down so the
  // two definitions don't clobber each other.)

  // ─── Picture-in-Picture ───────────────────────────────────────────────────
  // Document PiP lets the combat tracker float in a small always-on-top
  // window so the DM can tab to D&D Beyond / Reddit / wherever without
  // losing initiative. Falls back to a toast when the browser doesn't
  // support the API. While PiP is active, the main panel window shows a
  // placeholder + "bring back" button so the panel isn't a black hole.
  _openPiP(){
    if (this._pipWin) return; // already open
    // Some Chromium-derivatives (Opera GX, Brave with shields) hide
    // `documentPictureInPicture` from the global even though the underlying
    // engine supports it. Probe defensively — check the property AND that
    // requestWindow is callable — and fall back to a regular popup if not.
    const pip = (typeof window !== 'undefined') ? window.documentPictureInPicture : null;
    const supportsPiP = pip && typeof pip.requestWindow === 'function';
    if (!supportsPiP){
      this._openPiPFallback();
      return;
    }
    pip.requestWindow({ width: 420, height: 560 }).then(pipWin => {
      this._pipWin = pipWin;
      // Mirror the app stylesheets into the PiP document so theme vars,
      // panel layout, and combat-specific styles all carry over.
      Array.from(document.querySelectorAll('link[rel="stylesheet"], style')).forEach(node => {
        try {
          if (node.tagName === 'LINK'){
            const l = pipWin.document.createElement('link');
            l.rel = 'stylesheet';
            l.href = node.href;
            pipWin.document.head.appendChild(l);
          } else {
            const s = pipWin.document.createElement('style');
            s.textContent = node.textContent;
            pipWin.document.head.appendChild(s);
          }
        } catch(e){}
      });
      // Carry the app's body classes so theme + player-mode styles apply.
      try { pipWin.document.body.className = document.body.className + ' combat-pip-mode'; } catch(e){}
      pipWin.document.body.style.cssText = 'margin:0;padding:8px;background:var(--bg);min-height:100vh;overflow:auto';
      // Container for the combat panel inside PiP.
      const pipBody = pipWin.document.createElement('div');
      pipBody.id = 'panel-body-combat-pip';
      pipBody.style.cssText = 'height:100%';
      pipWin.document.body.appendChild(pipBody);
      // Swap render target. Re-rendering now paints into PiP. The delegated
      // click/change/mousedown listeners live on the OLD body in the main
      // document — events in the PiP document never reach them, so wire the
      // new body too or every control in the popout is dead.
      this._originalBody = this._body;
      this._body = pipBody;
      this._wireDelegated();
      this._render();
      // Placeholder in the panel window so it isn't a void.
      if (this._originalBody){
        this._originalBody.innerHTML = '<div class="combat-pip-placeholder">'
          + '<div style="font-size:32px;margin-bottom:6px">⧉</div>'
          + '<div style="margin-bottom:10px">Combat tracker is in Picture-in-Picture</div>'
          + '<button class="btn primary" id="combat-pip-bring-back">Bring back</button>'
          + '</div>';
        this._originalBody.querySelector('#combat-pip-bring-back')?.addEventListener('click', () => this._closePiP());
      }
      // User closes the PiP window via the OS chrome — clean up.
      pipWin.addEventListener('pagehide', () => this._closePiP(/*silent*/true));
    }).catch(err => {
      console.warn('PiP open failed, falling back to popup window', err);
      this._openPiPFallback();
    });
  },

  // Fallback when `documentPictureInPicture` isn't available (Opera GX with
  // PiP disabled, older Chromium, Firefox). Opens a plain popup window via
  // `window.open()` — not "always-on-top" like real Document PiP, but the
  // user CAN drag it to a second monitor or pin it via OS-level "always on
  // top" (Windows PowerToys, macOS BetterTouchTool, etc.) so it's still
  // useful. Same render-swap logic as the PiP path.
  _openPiPFallback(){
    const pop = window.open('', 'skt-combat-pip-' + Date.now(), 'width=420,height=600,resizable=yes,scrollbars=yes');
    if (!pop){
      if (typeof showToast === 'function') showToast('Allow popups to use the pop-out combat tracker');
      return;
    }
    // Stand up a minimal HTML shell so we can append our content + styles.
    try {
      pop.document.open();
      pop.document.write('<!doctype html><html><head><meta charset="utf-8"><title>Combat Tracker</title></head><body></body></html>');
      pop.document.close();
    } catch(e){}
    // Mirror app stylesheets (same as the PiP path).
    Array.from(document.querySelectorAll('link[rel="stylesheet"], style')).forEach(node => {
      try {
        if (node.tagName === 'LINK'){
          const l = pop.document.createElement('link');
          l.rel = 'stylesheet';
          // Absolute URL — relative paths won't resolve correctly in the
          // about:blank document the popup starts on.
          l.href = node.href;
          pop.document.head.appendChild(l);
        } else {
          const s = pop.document.createElement('style');
          s.textContent = node.textContent;
          pop.document.head.appendChild(s);
        }
      } catch(e){}
    });
    try { pop.document.body.className = document.body.className + ' combat-pip-mode'; } catch(e){}
    pop.document.body.style.cssText = 'margin:0;padding:8px;background:var(--bg);min-height:100vh;overflow:auto';
    const pipBody = pop.document.createElement('div');
    pipBody.id = 'panel-body-combat-pip';
    pipBody.style.cssText = 'height:100%';
    pop.document.body.appendChild(pipBody);
    this._pipWin = pop;
    this._originalBody = this._body;
    this._body = pipBody;
    this._wireDelegated(); // popup document — same reasoning as the PiP path
    this._render();
    if (this._originalBody){
      this._originalBody.innerHTML = '<div class="combat-pip-placeholder">'
        + '<div style="font-size:32px;margin-bottom:6px">⧉</div>'
        + '<div style="margin-bottom:10px">Combat tracker is in pop-out window</div>'
        + '<button class="btn primary" id="combat-pip-bring-back">Bring back</button>'
        + '</div>';
      this._originalBody.querySelector('#combat-pip-bring-back')?.addEventListener('click', () => this._closePiP());
    }
    // Popup closed → restore. `beforeunload` covers Cmd-W / X-button.
    pop.addEventListener('beforeunload', () => this._closePiP(/*silent*/true));
    pop.addEventListener('pagehide', () => this._closePiP(/*silent*/true));
    if (typeof showToast === 'function') showToast('Combat popped out — drag to a second monitor or pin it on top');
  },
  _closePiP(silent){
    if (!this._pipWin && !this._originalBody) return;
    // Restore the original body as the active render target.
    if (this._originalBody){
      this._body = this._originalBody;
      this._originalBody = null;
    }
    // Close the PiP window (pagehide listener calls this again with silent
    // — guarded by the early-out below).
    if (this._pipWin){
      const w = this._pipWin;
      this._pipWin = null;
      if (!silent){ try { w.close(); } catch(e){} }
    }
    // Repaint the (now active) main panel.
    try { this._render(); } catch(e){}
  },

  // Tri-state monster stats reveal: show (real numbers), conceal (qualitative
  // tier like "Bloodied"), hide ("?"). Reads old hideMonsterStats=true as 'hide'
  // for backward-compat.
  _statsMode(){
    const m = state.settings?.monsterStatsMode;
    if (m === 'show' || m === 'conceal' || m === 'hide') return m;
    return state.settings?.hideMonsterStats ? 'hide' : 'show';
  },
  _setStatsMode(mode){
    state.settings.monsterStatsMode = mode;
    state.settings.hideMonsterStats = (mode === 'hide'); // keep legacy field in sync
    save(); this._render();
  },

  // Items added to the window's ⋯ menu. Evaluated each time the menu opens.
  // All entries are DM-only — players have no business changing what their
  // own view shows or editing combat structure.
  menuItems(){
    if (document.body.classList.contains('player-mode')) return [];
    const m = this._statsMode();
    const items = [];
    // PiP toggle goes first so it's easy to find. Shown even when the
    // Document PiP API isn't present — the click handler prints a clear
    // toast in that case rather than silently hiding the feature.
    items.push(this._pipWin
      ? { label: 'Bring back from picture-in-picture', icon: 'i-monitor', run: () => this._closePiP() }
      : { label: 'Pop out — always on top', icon: 'i-monitor', run: () => this._openPiP() });
    items.push(
      { label: 'Players see monster HP / AC', icon: 'i-eye', checked: m === 'show',
        run: () => this._setStatsMode('show') },
      { label: 'Players see a health tier (Bloodied, …)', icon: 'i-heart', checked: m === 'conceal',
        run: () => this._setStatsMode('conceal') },
      { label: 'Players see nothing', icon: 'i-eye-off', checked: m === 'hide',
        run: () => this._setStatsMode('hide') },
      { label: 'Health tiers…', icon: 'i-shield',
        run: () => this._manageHealthTiers() },
      { label: 'Quick-pick names…', icon: 'i-tag',
        run: () => this._manageQuickNames() },
    );
    // HP bar visibility toggle — default ON. Stored on settings so it
    // persists across reloads and syncs across tabs via the existing
    // workspace-key path. Pure visual toggle — HP numerals always render.
    // How the cards look — these were two icon buttons in the toolbar.
    const compactOn = !!(state.settings && state.settings.combatCompact);
    const groupOn = !!(state.settings && state.settings.combatGroupSimilar);
    items.push(
      { label: 'Compact cards', icon: 'i-minus', checked: compactOn,
        run: () => { state.settings.combatCompact = !compactOn; save(); this._render(); } },
      { label: 'Group identical monsters', icon: 'i-grid', checked: groupOn,
        run: () => { state.settings.combatGroupSimilar = !groupOn; save(); this._render(); } },
    );
    const hpBarOn = (state.settings && state.settings.combatHpBar !== false);
    items.push({
      label: 'HP bars', icon: 'i-heart', checked: hpBarOn,
      run: () => {
        if (!state.settings) state.settings = {};
        state.settings.combatHpBar = !hpBarOn;
        save(); this._render();
      }
    });
    return items;
  },

  // Qualitative HP tier for "Conceal" mode. Tiers are user-configurable
  // via "Manage health tiers…" — array of {threshold, label} where threshold
  // is the HP% FLOOR for that label. Walks the list highest→lowest and uses
  // the first one whose threshold ≤ current pct.
  _hpTier(c){
    const max = c.hpMax || 0;
    if (max <= 0) return '—';
    const pct = (c.hp / max) * 100;
    const tiers = (state.settings && Array.isArray(state.settings.healthTiers) && state.settings.healthTiers.length)
      ? state.settings.healthTiers
      : DEFAULT_SETTINGS.healthTiers;
    const sorted = [...tiers].sort((a,b) => (b.threshold||0) - (a.threshold||0));
    // Special-case actually-dead: hp <= 0 always gets the lowest-threshold
    // tier (e.g. "Defeated"). Otherwise — if HP is still positive but a
    // fractional percent — the creature must be at least the lowest
    // NON-ZERO-threshold tier ("Near Death"). A giant at 1/138 HP is alive,
    // not defeated, even though 1/138 = 0.72% < 1%.
    if (c.hp <= 0) return (sorted[sorted.length-1].label || '?');
    // Pick the highest threshold the current pct still meets, but never
    // return the 0-threshold "defeated" tier when HP > 0.
    const nonZero = sorted.filter(t => (t.threshold ?? 0) > 0);
    for (const t of nonZero){
      if (pct >= (t.threshold ?? 0)) return t.label || '?';
    }
    // HP positive but below every non-zero threshold (e.g. 0.72% < 1%) →
    // show the lowest non-zero tier rather than rolling over to "Defeated".
    return nonZero.length
      ? (nonZero[nonZero.length-1].label || '?')
      : (sorted[sorted.length-1]?.label || '—');
  },

  // Render the collapsible round-log strip at the bottom of the panel.
  // Shown only when there's at least one entry; persists `_logOpen` on
  // the panel so the user's open/closed preference survives re-renders.
  _renderLog(){
    const log = Array.isArray(state.combatLog) ? state.combatLog : [];
    if (!log.length) return '';
    const open = this._logOpen !== false; // default open
    // Show newest at the bottom (chronological), tail-trimmed to 25 most
    // recent so the strip doesn't dominate the panel. Click "Show all" in
    // the header to bypass the cap.
    const showAll = !!this._logShowAll;
    const recent = showAll ? log : log.slice(-25);
    const rows = recent.map(e => `<div class="combat-log-row">
      <span class="combat-log-round">R${e.round || '·'}</span>
      <span class="combat-log-text">${esc(e.text)}</span>
    </div>`).join('');
    return `<div class="combat-log ${open?'open':'collapsed'}">
      <div class="combat-log-head" data-act="toggle-log">
        <span class="combat-log-caret">${open?'▾':'▸'}</span>
        <span class="combat-log-title">Round log</span>
        <span class="combat-log-count">${log.length}</span>
        <span style="flex:1"></span>
        ${(open && log.length > 25) ? `<button class="combat-log-mini" data-act="log-toggle-all" title="${showAll?'Show only the last 25':'Show every entry'}">${showAll?'Show recent':'Show all'}</button>` : ''}
        ${open ? '<button class="combat-log-mini" data-act="log-clear" title="Clear the log">Clear</button>' : ''}
      </div>
      ${open ? `<div class="combat-log-body">${rows}</div>` : ''}
    </div>`;
  },

  // A character's creature from their Extras, into the fight right after
  // them, on their side, with the hit points the sheet has. → the combatant.
  addExtra(pcId, i){
    const p = (state.party || []).find(x => x.id === pcId), x = p && (p.extras || [])[i];
    if (!x || state.combatants.some(c => c.extraOf && c.extraOf.pc === pcId && c.extraOf.name === x.name)) return null;
    const m = typeof csMonster === 'function' ? csMonster(x.name) : null;
    // (it goes after its character, at their initiative: no roll of its own —
    // and taken out by itself, not as the last in the list)
    if (m) this.addMonster(m, { noJoin: true });
    else state.combatants.push({ id: uid(), name: x.name, baseName: x.name, isPC: false, hp: 0, hpMax: 0, ac: 10, initiative: 0, conditions: [] });
    const c = state.combatants.pop();
    Object.assign(c, { name: p.name + '’s ' + x.name, hp: x.hp ?? c.hp, hpMax: x.hpMax ?? c.hpMax, ac: x.ac ?? c.ac,
      ally: true, extraOf: { pc: pcId, name: x.name } });
    const at = state.combatants.findIndex(o => o.id === pcId);
    if (at >= 0){ c.initiative = state.combatants[at].initiative; state.combatants.splice(at + 1, 0, c); }
    else state.combatants.push(c);
    if (!state.combatRound) state.combatRound = 1;
    this._log(c.name + ' joins the fight');
    save(); this._render();
    return c;
  },
  // What a character's spell calls into the fight: right after the caster
  // (and anything they summoned before), on their side, a spirit's numbers
  // from the casting — its level, the caster's spell attack and save DC.
  // o: { ownerId, spell, name, source, level, count, conc } → the added.
  addSummon(o){
    const p = (state.party || []).find(x => x.id === o.ownerId), sh = (p && p.sheet) || {};
    const ed = p ? ((p.build && p.build.edition) || p.rules || '2024') : '2024';
    const m = typeof sktMonsterByName === 'function' ? sktMonsterByName(o.name, o.source, ed) : null;
    if (!m) return [];
    const atk = parseInt(sh.spellAtkBonus, 10), dc = +sh.spellSaveDc;
    const given = { level: +o.level || undefined, atk: isNaN(atk) ? undefined : atk, dc: dc || undefined };
    Object.keys(given).forEach(k => given[k] === undefined && delete given[k]);
    const n = Math.max(1, Math.min(40, +o.count || 1)), added = [];
    for (let k = 0; k < n; k++){
      this.addMonster(m, { summon: given, quiet: true });
      const c = state.combatants.pop();
      Object.assign(c, { name: (p ? p.name + '’s ' : '') + c.name, ally: true,
        summonedBy: { id: o.ownerId, name: p ? p.name : '', spell: o.spell || '', conc: !!o.conc } });
      // after the caster and whatever they already summoned
      let at = state.combatants.findIndex(x => x.id === o.ownerId);
      if (at >= 0){
        c.initiative = state.combatants[at].initiative;
        while (state.combatants[at + 1] && state.combatants[at + 1].summonedBy && state.combatants[at + 1].summonedBy.id === o.ownerId) at++;
        state.combatants.splice(at + 1, 0, c);
      } else state.combatants.push(c);
      added.push(c);
    }
    if (!state.combatRound) state.combatRound = 1;
    this._log((p ? p.name : 'A character') + ' casts ' + (o.spell || 'a spell') + ' — ' + added.map(c => c.name).join(', ') + (added.length > 1 ? ' join' : ' joins') + ' the fight');
    save(); this._render();
    if (typeof showToast === 'function') showToast(added.map(c => c.name).join(', ') + ' — in the fight, after ' + (p ? p.name : 'the caster'));
    return added;
  },
  // A player's phone can't write the fight; it leaves the summon on their
  // own character (p.summonReq), and the DM's screen brings it in.
  _takeSummonRequests(){
    if (document.body.classList.contains('player-mode') || this._takingSummons) return false;
    const reqs = (state.party || []).filter(p => p && Array.isArray(p.summonReq) && p.summonReq.length);
    if (!reqs.length) return false;
    this._takingSummons = true;
    try {
      reqs.forEach(p => { const list = p.summonReq; p.summonReq = [];
        list.forEach(r => { if (state.combatants.some(c => c.id === p.id)) this.addSummon(Object.assign({}, r, { ownerId: p.id })); }); });
      save();
    } finally { this._takingSummons = false; }
    return true;
  },
  // Incapacitated is the end of concentration ("if you are incapacitated or
  // die"): stunned, paralysed, petrified, unconscious all are. Dropping to 0
  // was handled with the damage; a condition put on by hand or by a hit
  // wasn't, and Hold Person kept going on a stunned cleric.
  _endConcOnIncap(){
    if (document.body.classList.contains('player-mode')) return false;
    const INC = ['incapacitated', 'paralyzed', 'petrified', 'stunned', 'unconscious'];
    let changed = false;
    (state.combatants || []).forEach(c => {
      if (!c || !(c.conditions || []).some(x => INC.includes(String(x).toLowerCase()))) return;
      const p = c.isPC ? (state.party || []).find(x => x.id === c.id) : null;
      const conc = c.isPC ? (p && p.concentration) : c.concentration;
      if (!conc) return;
      if (p) p.concentration = null; else c.concentration = null;
      const why = (c.conditions || []).find(x => INC.includes(String(x).toLowerCase()));
      this._log(c.name + ' is ' + String(why).toLowerCase() + ' — ' + conc + ' ends');
      if (typeof showToast === 'function') showToast(conc + ' ends — ' + c.name + ' is ' + String(why).toLowerCase());
      if (c.isPC) setTimeout(() => panelDefs.party?._render?.(), 0);
      changed = true;
    });
    if (changed) save();
    return changed;
  },
  // A condition held by someone's concentration (a cult fanatic's Hold
  // Person) ends when they stop concentrating on that spell, or leave.
  // Invisibility (2nd level) ends on a target that "makes an attack roll,
  // deals damage, or casts a spell"; Greater Invisibility doesn't (its timer
  // has no `breaks`). `x` is changed in place: a roll in progress holds it.
  // Sanctuary: over once the creature under it attacks, casts or deals damage.
  _breakSanct(x, why){
    if (!x || !(x.conditions || []).includes('Sanctuary')) return false;
    this._removeCond(state.combatants.findIndex(c => c.id === x.id), 'Sanctuary');
    this._log(x.name + ' — Sanctuary ends (' + why + ')'); if (typeof showToast === 'function') showToast(x.name + ' — Sanctuary ends: ' + why);
    return true;
  },
  _breakInvis(x, why){
    const t = x && (x.condTimers || {}).Invisible; if (!t || !t.breaks) return false;
    const left = Object.assign({}, x.condTimers); delete left.Invisible;
    x.conditions = (x.conditions || []).filter(k => k !== 'Invisible'); x.condTimers = Object.keys(left).length ? left : undefined;
    this._log(x.name + ' — no longer Invisible (' + why + ')');
    const cc = t.conc, by = cc && ((state.party || []).find(p => p.id === cc.id) || state.combatants.find(c => c.id === cc.id));
    if (by && sktConcOn(by.concentration, cc.spell) && !state.combatants.some(c => ((((c.condTimers || {}).Invisible) || {}).conc || {}).id === cc.id)) by.concentration = sktConcLess(by.concentration, cc.spell);
    return true;
  },
  // …seen from what their player did on the sheet since: a spell cast, an
  // attack or damage rolled.
  _invisDeeds(x, cond){
    const t = x && (x.condTimers || {})[cond || 'Invisible'], p = t && t.breaks && x.isPC ? (state.party || []).find(q => q.id === x.id) : null; if (!p) return '';
    // (2014's Sanctuary: only one that affects an enemy, the DM's to say)
    if ((+p.lastCast || 0) !== (+t.cast0 || 0) && !(cond === 'Sanctuary' && (p.rules || (p.build || {}).edition) === '2014')) return 'cast a spell';
    return (p.rolls || []).some(r => r && (r.kind === 'attack' || (r.kind === 'damage' && r.type !== 'hit points')) && (+r.at || 0) > (+t.roll0 || 0)) ? 'attacked' : '';
  },
  // A spell with a switch, put on someone by the DM's card: a sheet's switch
  // where there is one, a chip in the tracker (with Aid's hit points) where
  // there isn't — a character from a PDF, a creature on their side.
  _applyOn(tid, spell, lvl, by, opt){
    const i = state.combatants.findIndex(c => c.id === tid); if (i < 0) return '';
    if (/^(?:Healer|Spare the Dying)/i.test(spell)) return this._stabilize(i) ? 'stable at 0 hit points: no more death saves' : '';
    if (spell === 'Protection from Poison' && (state.combatants[i].conditions || []).some(x => /^poisoned$/i.test(x))) this._removeCond(i, state.combatants[i].conditions.find(x => /^poisoned$/i.test(x)));
    const c = state.combatants[i], pi = c.isPC ? state.party.findIndex(q => q.id === tid) : -1, p = state.party[pi];
    // (the ones kept as a condition: SKT_SPELL_STATES. In rounds; held by the caster's concentration where it is one)
    const as = { 'Fly': ['Flying', 100, 1], 'Haste': ['Hasted', 10, 1], 'Stoneskin': ['Stoneskin', 600, 1], 'Heroism': ['Heroic', 10, 1], 'Mirror Image': ['Mirrored', 10], 'Freedom of Movement': ['Unhindered', 600], 'Jump': ['Leaping', 10], 'Sanctuary': ['Sanctuary', 10], 'Enlarge/Reduce': [opt === 'Reduce' ? 'Reduced' : 'Enlarged', 10, 1] }[spell];
    if (as){
      const bp = state.party.find(q => q.id === by), ab = bp && spell === 'Heroism' ? (bp.abilities || {})[csSpellAbility(bp)] : null;
      if (spell === 'Heroism' && (c.conditions || []).includes('Frightened')) this._removeCond(i, 'Frightened');
      this._setCondTimer(i, as[0], Object.assign({ kind: 'rounds', left: as[1] }, as[2] ? { conc: { id: by, spell } } : {}, ab != null ? { mod: Math.floor((ab - 10) / 2) } : {}));
      if (spell === 'Mirror Image') state.combatants[i].images = 3;
      if (spell === 'Sanctuary'){ const t = state.combatants[i].condTimers.Sanctuary; t.dc = +(((bp || {}).sheet || {}).spellSaveDc) || 13; t.breaks = true; t.cast0 = p ? +p.lastCast || 0 : 0; t.roll0 = p ? Math.max(0, ...(p.rolls || []).map(r => +(r && r.at) || 0)) : 0; }
      this._log(c.name + ' — ' + spell); return SKT_SPELL_STATES[as[0]].line;
    }
    // (dead within the last minute: back with 1 hit point)
    if (spell === 'Revivify'){
      if (!c.dead) return '';
      const nh = state.combatants[i]; nh.hp = 0; this._applyHpDelta(i, 1, null);
      if (p){ const q = state.party[pi]; if (!(q.hp > 0)) q.hp = 1; ['dead', 'deathSaves', 'stable'].forEach(k => delete q[k]); }
      this._log(c.name + ' — Revivify: alive, with 1 hit point'); return 'alive, 1 hit point';
    }
    // (a bond ends when it's cast again on either of the two)
    if (spell === 'Warding Bond'){
      state.combatants.slice().forEach(x => { const o = (x.isPC && state.party.find(q => q.id === x.id)) || x; if (o.bondBy && [o.bondBy, x.id].some(k => k === by || k === tid)) this._bondEnd(x, 'cast again'); });
      (p || state.combatants[i]).bondBy = by;
    }
    const hp = spell === 'Aid' ? 5 * Math.max(1, (+lvl || 2) - 1) : 0;
    const caster = (state.party || []).find(q => q.id === by), held = caster && sktConcOn(caster.concentration, spell) ? by : null;
    // (their own, and one their concentration is the switch for: on again)
    if (p && held === tid && ((p.sheet || {}).states || []).some(x => x.key === spell && x.conc)){ delete p.concWho; sktStatesSyncAll(); syncPartyToCombat(pi); }
    else if (p && p.build){ sktStateOn(p, spell, lvl, opt, held); sktStatesSyncAll(); syncPartyToCombat(pi); }
    else if (!(state.combatants[i].buffs || []).some(b => b && b.label === spell)){
      const bf = { label: spell, ac: spell === 'Shield of Faith' ? 2 : spell === 'Warding Bond' ? 1 : spell === 'Mage Armor' ? this._mageArmor(c, p) : 0, hp, rounds: null, ...(opt ? { note: opt } : spell === 'Warding Bond' ? { note: '+1 to saving throws, resistance to all damage' } : {}), ...(held ? { by: held } : {}) };
      state.combatants[i] = {...state.combatants[i], buffs: (state.combatants[i].buffs || []).concat([bf])};
      this._applyBuffDelta(i, bf, +1);
    }
    this._log(c.name + ' — ' + spell);
    return hp ? '+' + hp + ' hit points, and maximum' : opt || '';
  },
  // Mage Armor on someone with no sheet of ours to work it out (a character
  // from a PDF, an ally): what 13 + Dexterity, and the shield if they say one,
  // adds to the AC they have. Nothing over armor, or when it's in there already.
  _mageArmor(c, p){
    const g = (p || {}).acGear || {}, d = g.decl || {}; if (d.armor) return 0;
    const e = p ? null : this.statBlockFor(c), dex = +(((p || {}).abilities || {}).dex) || +(((e || {})._raw || e || {}).dexterity) || 10;
    return Math.max(0, 13 + Math.floor((dex - 10) / 2) + (d.shield ? 2 + (+d.shieldBonus || 0) : 0) + (+g.misc || 0) - (+c.ac || 10));
  },
  _applyInvis(tid, by, spell){
    const i = state.combatants.findIndex(c => c.id === tid); if (i < 0) return;
    const p = state.combatants[i].isPC ? (state.party || []).find(q => q.id === tid) : null, plain = spell === 'Invisibility';
    this._setCondTimer(i, 'Invisible', Object.assign({ kind: 'rounds', left: plain ? 600 : 10, conc: { id: by, spell } },
      plain ? { breaks: true, cast0: p ? +p.lastCast || 0 : 0, roll0: p ? Math.max(0, ...(p.rolls || []).map(r => +(r && r.at) || 0)) : 0 } : {}));
    this._log(state.combatants[i].name + ' turns Invisible — ' + spell);
  },
  _endConcConditions(){
    if (document.body.classList.contains('player-mode')) return false;
    let changed = false;
    (state.combatants || []).slice().forEach(x => { const why = this._invisDeeds(x, 'Sanctuary'); if (why && this._breakSanct(x, why)) changed = true; });
    (state.combatants || []).forEach(x => { const why = this._invisDeeds(x); if (why && this._breakInvis(x, why)){ changed = true; if (typeof showToast === 'function') showToast(x.name + ' — no longer Invisible: ' + why); } });
    (state.combatants || []).forEach((x, i) => {
      const timers = x && x.condTimers; if (!timers) return;
      const ended = Object.keys(timers).filter(k => {
        const t = timers[k], cc = t && t.conc; if (!cc) return false;
        const by = state.combatants.find(y => y.id === cc.id);
        const p = by && by.isPC ? (state.party || []).find(y => y.id === by.id) : null;
        const on = by ? (by.isPC ? p && p.concentration : by.concentration) : null;
        return !sktConcOn(on, cc.spell);   // (dropping to 0 HP ends the concentration itself)
      });
      if (!ended.length) return;
      const left = Object.assign({}, timers); ended.forEach(k => delete left[k]);
      state.combatants[i] = { ...x, conditions: (x.conditions || []).filter(k => !ended.includes(k)), condTimers: Object.keys(left).length ? left : undefined };
      this._lethargy(state.combatants[i], ended);
      ended.forEach(k => this._log(x.name + ' — ' + k + ' ends (' + timers[k].conc.spell + ': concentration ended)' + (k === 'Flying' ? ' — falls, if in the air' : '')));
      if (typeof showToast === 'function') showToast(x.name + ': ' + ended.join(', ') + ' ended — concentration on ' + timers[ended[0]].conc.spell + ' ended' + (ended.includes('Flying') ? '. In the air? Then ' + x.name + ' falls.' : ''));
      if (x.isPC) setTimeout(() => panelDefs.party?._render?.(), 0);
      changed = true;
    });
    if (this._endHeld((by, spell) => { const q = (state.party || []).find(y => y.id === by); return !q || !sktConcOn(q.concentration, spell); })) changed = true;
    if (changed) save();
    return changed;
  },
  // What a cast's card put on someone as a switch of the sheet, or a chip
  // (Bless, Enhance Ability), taken off where over(caster's id, spell).
  _endHeld(over){
    let changed = false;
    const off = (who, k) => { changed = true; this._log(who.name + ' — ' + k + ' ends (concentration ended)'); if (typeof showToast === 'function') showToast(who.name + ': ' + k + ' ended — its caster stopped concentrating'); };
    let sync = false;
    (state.party || []).forEach(p => Object.keys((p && p.activeBy) || {}).forEach(k => {
      if (!over(p.activeBy[k], k)) return;
      const on = !!(p.active || {})[k], a = Object.assign({}, p.active), b = Object.assign({}, p.activeBy); delete a[k]; delete a[k + ':opt']; delete b[k];
      p.active = a; if (Object.keys(b).length) p.activeBy = b; else delete p.activeBy;
      if (on){ off(p, k); sync = true; } changed = true;
    }));
    if (sync){ sktStatesSyncAll(); (state.party || []).forEach((p, i) => syncPartyToCombat(i)); setTimeout(() => panelDefs.party?._render?.(), 0); }
    (state.combatants || []).forEach((x, i) => ((x && x.buffs) || []).filter(b => b && b.by && over(b.by, b.label)).forEach(b => {
      state.combatants[i] = { ...state.combatants[i], buffs: state.combatants[i].buffs.filter(y => y !== b) }; this._applyBuffDelta(i, b, -1); off(x, b.label);
    }));
    return changed;
  },
  // Ending the fight, asked first: the ⏹ End button, and Turn View's
  // "End the fight" once every foe is down.
  _askEndCombat(){
    const proceed = ok => {
      if (!ok) return;
      // The map comes along: ending combat sweeps the tracker's tokens
      // off the board, and an undo that brought the combatants back but
      // left the board empty would be worse than no undo at all.
      sktUndoable('Combat ended', () => {
        state.combatants.forEach(c => this._returnConditions(c)); this._syncExtras();
        state.combatants = [];
        state.combatRound = 0;
        state.activeCombatantId = null;
        save(); this._render();
      }, { keys: ['skt-combat-v1', 'skt-party-v1', 'skt-battlemap-v1'] });
    };
    if (typeof showConfirm === 'function'){
      showConfirm('End combat? All combatants will be removed, along with the tokens the tracker placed for them. Tokens you placed yourself stay.',
        {title:'End combat', confirmLabel:'End', danger:true}).then(proceed);
    } else {
      // Fallback if utils.js failed to load — at least don't crash.
      proceed(window.confirm('End combat? All combatants will be removed, along with the tokens the tracker placed for them. Tokens you placed yourself stay.'));
    }
  },
  // A concentration summon leaves when the caster's concentration on that
  // spell ends (Summon Beast's spirit "disappears"), and with its caster.
  _endSummons(){
    if (document.body.classList.contains('player-mode')) return false;
    const gone = (state.combatants || []).filter(c => {
      const s = c && c.summonedBy; if (!s || !s.conc) return false;
      const p = (state.party || []).find(x => x.id === s.id);
      return !p || !sktConcOn(p.concentration, s.spell) || !state.combatants.some(x => x.id === s.id);
    });
    if (!gone.length) return false;
    gone.forEach(c => {
      const i = state.combatants.indexOf(c); if (i < 0) return;
      this._removeCombatantAt(i);
      this._log(c.name + ' disappears — ' + c.summonedBy.name + '’s concentration on ' + c.summonedBy.spell + ' ended');
    });
    if (typeof showToast === 'function') showToast(gone.map(c => c.name).join(', ') + ' disappeared (concentration ended)');
    save();
    return true;
  },
  // ─── Polymorph ───────────────────────────────────────────────────────────
  // The target takes a beast's statistics and keeps its own hit points, with
  // the beast's as temporary ones (2014: the beast's instead, a pool ahead of
  // its own). A character's form is their wildshape record, marked `poly`; a
  // monster's its combatant's stat block, with what it was kept in `poly.was`.
  // It ends with the caster's concentration, or with those hit points gone.
  POLY_KEEP: ['name', '_slug', '_source', 'ac', 'size', 'portrait', '_immune', '_resist', '_vulnerable', 'legendaryMax', 'legendaryUsed', 'lrMax', 'lrUsed', 'lairCapable', 'summon', 'tempHp'],
  _polyCap(id){
    const p = (state.party || []).find(x => x.id === id); if (p) return +p.level || 1;
    const c = state.combatants.find(x => x.id === id); if (!c) return 0;
    const cr = this._crNum(c.poly ? Object.assign({}, c, c.poly.was) : c); return cr == null ? 0 : cr;
  },
  // Beasts the target can become (no swarms), strongest first.
  _polyForms(cap){
    if (typeof _5eData === 'undefined' || !_5eLoaded) return null;
    const hid = s => typeof window.SKT_IS_SOURCE_HIDDEN === 'function' && window.SKT_IS_SOURCE_HIDDEN('wildshape', s);
    const n = d => { const m = /^(\d+)(?:\/(\d+))?$/.exec(String((d._raw || {}).challenge_rating ?? '').trim()); return m ? +m[1] / (+m[2] || 1) : NaN; };
    return _5eData.filter(d => d.cat === 'monster' && /beast/i.test((d._raw || {}).type || '') && !/swarm/i.test(d.name + ' ' + ((d._raw || {}).type || '')) && !hid(d._source))
      .map(d => ({ d, cr: n(d) })).filter(x => x.cr <= cap).sort((a, b) => b.cr - a.cr || a.d.name.localeCompare(b.d.name)).map(x => x.d);
  },
  // Who, and into what. o: { by, target?, done? }
  openPolymorph(o){
    const who = (state.party || []).find(p => p.id === o.by) || state.combatants.find(c => c.id === o.by); if (!who) return;
    if (this._polyForms(0) == null){ showToast('5e bestiary still loading — try again in a moment'); return; }
    document.getElementById('poly-back')?.remove();
    const all = state.combatants.filter(c => c.isPC || (c.hp || 0) > 0).map(c => ({ id: c.id, name: c.name })).concat((state.party || []).filter(p => !p.foe && !state.combatants.some(c => c.id === p.id)).map(p => ({ id: p.id, name: p.name })));
    let tid = o.target || (all.find(x => x.id !== o.by) || all[0] || {}).id;
    const crTxt = v => v === 0.125 ? '1/8' : v === 0.25 ? '1/4' : v === 0.5 ? '1/2' : String(v);
    const back = document.createElement('div'); back.className = 'modal-backdrop'; back.id = 'poly-back';
    const name = () => (all.find(x => x.id === tid) || {}).name || '';
    back.innerHTML = `<div class="modal poly-modal" role="dialog" aria-modal="true" aria-label="Polymorph">
      <h3>Polymorph <span class="dim">— ${esc(who.name)}</span></h3>
      ${o.target ? `<div class="poly-who"><b>${esc(name())}</b> becomes…</div>` : `<label class="poly-who">Who changes <select id="poly-who">${all.map(x => `<option value="${esc(x.id)}"${x.id === tid ? ' selected' : ''}>${esc(x.name)}</option>`).join('')}</select></label>`}
      <div class="dim poly-cap" id="poly-cap"></div>
      <input type="search" id="poly-q" placeholder="Search beasts…" autocomplete="off">
      <div id="poly-list" class="poly-list"></div>
      <div class="modal-actions"><button class="btn" id="poly-x">Cancel</button></div></div>`;
    document.body.appendChild(back);
    const paint = () => {
      const isPc = (state.party || []).some(p => p.id === tid), cap = this._polyCap(tid), q = back.querySelector('#poly-q').value.trim().toLowerCase();
      back.querySelector('#poly-cap').textContent = 'Any beast of CR ' + crTxt(cap) + ' or lower (' + (isPc ? 'their level' : 'its CR') + ')';
      const list = this._polyForms(cap).filter(d => !q || d.name.toLowerCase().includes(q));
      back.querySelector('#poly-list').innerHTML = list.slice(0, 200).map(d => `<button class="bestiary-pick-row poly-row" data-slug="${esc(d._slug)}" data-src="${esc(d._source || '')}">
        <span class="bestiary-pick-left"><span class="bestiary-pick-name">${esc(d.name)}</span> <span class="detail-source-badge">${esc(typeof _formatSource === 'function' ? _formatSource(d._source || '') : d._source || '')}</span></span>
        <span class="bestiary-pick-meta">CR ${esc(String(d._raw.challenge_rating))} · HP ${esc(String(d.hp))} · AC ${esc(String(d.ac))}</span></button>`).join('') || '<div class="as-empty">No beast like that.</div>';
    };
    paint();
    const close = () => { back.remove(); document.removeEventListener('keydown', onKey); };
    const onKey = e => { if (e.key === 'Escape') close(); };
    document.addEventListener('keydown', onKey);
    back.querySelector('#poly-q').addEventListener('input', paint);
    back.querySelector('#poly-who')?.addEventListener('change', e => { tid = e.target.value; paint(); });
    back.addEventListener('click', e => {
      if (e.target === back || e.target.id === 'poly-x') return close();
      const b = e.target.closest('.poly-row'); if (!b) return;
      const d = this._polyForms(99).find(x => x._slug === b.dataset.slug && (x._source || '') === b.dataset.src); if (!d) return;
      close();
      const go = () => this._applyPoly(tid, d, o.by);
      if (typeof sktUndoable === 'function') sktUndoable(name() + ' becomes a ' + d.name, go, { keys: ['skt-combat-v1', 'skt-party-v1', 'skt-battlemap-v1'] }); else go();
      if (o.done) o.done();
    });
    setTimeout(() => back.querySelector('#poly-q').focus(), 30);
  },
  _applyPoly(tid, d, by){
    const P = panelDefs.party, raw = d._raw || {}, caster = (state.party || []).find(p => p.id === by) || state.combatants.find(c => c.id === by);
    if (!caster) return;
    const r24 = !(P && typeof P._rulesOf === 'function' && (state.party || []).includes(caster)) || P._rulesOf(caster) === '2024';
    this._polyOff(tid);   // (one form at a time)
    // Cast again, the last one ends: the spell holds one target (a 2014 Twinned Spell, two).
    if (r24 || !/twinned spell/i.test(JSON.stringify([caster.sheet || '', caster.build || '']))) (state.party || []).filter(p => p.wildshape && p.wildshape.poly && p.wildshape.poly.by === by)
      .concat(state.combatants.filter(c => c.poly && c.poly.by === by)).forEach(x => this._polyOff(x.id));
    const src = { by, byName: caster.name, spell: 'Polymorph' }, hp = Math.max(1, +d.hp || 1);
    caster.concentration = 'Polymorph';
    const pi = (state.party || []).findIndex(p => p.id === tid);
    if (pi >= 0){
      const p = state.party[pi], T = a => P._damageTypesFrom(a);
      state.party[pi] = { ...p, wildshape: { name: d.name, slug: d._slug, source: d._source, hp: r24 ? 0 : hp, hpMax: r24 ? 0 : hp, ac: +d.ac || 10, resistances: T(raw.damage_resistances), immunities: T(raw.damage_immunities),
        vulnerabilities: T(raw.damage_vulnerabilities), cr: raw.challenge_rating ?? null, poly: src, ...(r24 ? { tempModel: true } : {}) }, ...(r24 ? { tempHp: Math.max(hp, +p.tempHp || 0) } : {}) };
    } else {
      const i = state.combatants.findIndex(c => c.id === tid); if (i < 0) return;
      const c = state.combatants[i], was = {}; this.POLY_KEEP.forEach(k => { if (c[k] !== undefined) was[k] = c[k]; });
      const n = { ...c, poly: { ...src, was }, name: c.name + ' (' + d.name + ')', _slug: d._slug, _source: d._source, ac: +d.ac || 10, size: raw.size ? String(raw.size) : c.size, portrait: sktMonsterPortrait(d), tempHp: hp };
      ['_immune', '_resist', '_vulnerable'].forEach(k => { if (d[k]) n[k] = d[k]; else delete n[k]; });
      ['legendaryMax', 'legendaryUsed', 'lrMax', 'lrUsed', 'lairCapable', 'summon'].forEach(k => { delete n[k]; });
      state.combatants[i] = n;
    }
    this._log((pi >= 0 ? state.party[pi].name : state.combatants.find(c => c.id === tid).poly.was.name) + ' becomes a ' + d.name + ' — ' + caster.name + '’s Polymorph, ' + hp + (r24 ? ' temporary' : '') + ' hit points');
    save(); this._render(); P?._render?.();
  },
  // Themselves again. → the name, or '' when they weren't changed.
  _polyOff(tid){
    const p = (state.party || []).find(x => x.id === tid);
    if (p){
      if (!(p.wildshape && p.wildshape.poly)) return '';
      if (p.wildshape.tempModel) p.tempHp = 0;   // ("These Temporary Hit Points vanish")
      p.wildshape = null; return p.name;
    }
    const i = state.combatants.findIndex(c => c.id === tid), c = state.combatants[i]; if (!c || !c.poly) return '';
    const n = { ...c }, was = c.poly.was || {}; this.POLY_KEEP.forEach(k => { if (k in was) n[k] = was[k]; else delete n[k]; });
    delete n.poly; state.combatants[i] = n; return n.name;
  },
  _endPolymorphs(){
    if (document.body.classList.contains('player-mode')) return false;
    const conc = s => { const x = (state.party || []).find(p => p.id === s.by) || state.combatants.find(c => c.id === s.by); return !!x && sktConcOn(x.concentration, s.spell); };
    const all = (state.party || []).filter(p => p && p.wildshape && p.wildshape.poly).map(p => ({ id: p.id, s: p.wildshape.poly, out: !!p.wildshape.tempModel && !(+p.tempHp > 0) }))
      .concat(state.combatants.filter(c => c && c.poly).map(c => ({ id: c.id, s: c.poly, out: !(+c.tempHp > 0) })));
    const end = all.filter(x => x.out || !conc(x.s)); if (!end.length) return false;
    end.forEach(x => {
      const n = this._polyOff(x.id); if (!n) return;
      const txt = n + ' is back in their own form — ' + (x.out ? 'the beast’s hit points are gone' : x.s.byName + '’s concentration on Polymorph ended');
      this._log(txt); if (typeof showToast === 'function') showToast(txt, { alert: true });
      // (nothing left to concentrate on)
      const by = (state.party || []).find(p => p.id === x.s.by) || state.combatants.find(c => c.id === x.s.by);
      if (by && sktConcOn(by.concentration, x.s.spell) && !all.some(y => y.s.by === x.s.by && !end.includes(y))) by.concentration = sktConcLess(by.concentration, x.s.spell);
    });
    save(); setTimeout(() => panelDefs.party?._render?.(), 0);
    return true;
  },
  // Its hit points, kept on the sheet while it fights — the sheet's Extras
  // and the tracker say the same number. → true when one changed.
  // Slowed or Confused by a spell: no reactions, whoever's turn has come round
  // since. The one it had left comes back when the spell lets go.
  _syncNoReact(){
    if (document.body.classList.contains('player-mode')) return;
    state.combatants.forEach(c => {
      const on = Object.keys(SKT_SPELL_STATES).some(n => SKT_SPELL_STATES[n].noRx && sktInState(c, n)) || sktTagsOf(c.conditions).noRx;
      if (on){ if (!c.noRx) c.noRx = c.reactionUsed ? 'used' : 'held'; else if (!c.reactionUsed) c.noRx = 'held'; c.reactionUsed = true; }
      else if (c.noRx){ if (c.noRx === 'held') c.reactionUsed = false; c.noRx = undefined; }
    });
  },
  _syncExtras(){
    if (document.body.classList.contains('player-mode')) return false;
    let changed = false;
    (state.combatants || []).forEach(c => {
      const o = c && c.extraOf; if (!o) return;
      const p = (state.party || []).find(x => x.id === o.pc), x = p && (p.extras || []).find(e => e.name === o.name);
      const hp = Math.max(0, c.hp || 0);
      if (x && x.hp !== hp){ x.hp = hp; changed = true; }
    });
    if (changed) save();
    return changed;
  },
  // A grapple ends when the grappler can't hold it: gone from the fight, at
  // 0 HP, or incapacitated (paralysed, stunned, unconscious…). And taking
  // Grappled off by hand ends what came with it — the restrained "until this
  // grapple ends". → true when something changed.
  _releaseGrapples(){
    if (document.body.classList.contains('player-mode')) return false;   // the DM's to change
    if (!sktRuleOn('grapple')) return false;
    const INC = ['incapacitated', 'paralyzed', 'petrified', 'stunned', 'unconscious'];
    const lc = a => (a || []).map(x => String(x).toLowerCase());
    let changed = false, noted = false;
    (state.combatants || []).forEach((c, i) => {
      const gb = c && c.grappledBy; if (!gb) return;
      const conds = c.conditions || [], held = lc(conds).includes('grappled');
      const g = state.combatants.find(o => o.id === gb.id);
      let why = !held ? '' : !g ? gb.name + ' is gone' : (g.hp || 0) <= 0 ? gb.name + ' is down'
        : lc(g.conditions).some(x => INC.includes(x)) ? gb.name + ' can’t hold on' : null;
      // …or it was moved out of the grappler's reach (shoved, teleported, or
      // carried off by hand). The grappler dragging it keeps them together.
      // Measured against where it was held from too: a grapple that landed
      // with the tokens 20 ft apart (the map not kept up) isn't undone by it.
      if (why === null){
        const T = panelDefs.turnview;
        if (T && typeof T._ftBetween === 'function'){
          T._mapCache = null;
          const ft = T._ftBetween(g, c), reach = T._reachOf(g);
          if (ft != null){
            if (gb.ft0 == null){ gb.ft0 = ft; noted = true; }
            else if (ft > Math.max(reach, gb.ft0)) why = 'out of ' + gb.name + '’s reach (' + ft + ' ft)';
          }
        }
        if (why === null) return;
      }
      const drop = ['grappled'].concat(gb.also ? [String(gb.also).toLowerCase()] : []);
      const timers = Object.assign({}, c.condTimers);
      conds.forEach(x => { if (drop.includes(String(x).toLowerCase())) delete timers[x]; });
      state.combatants[i] = { ...c, grappledBy: null, conditions: conds.filter(x => !drop.includes(String(x).toLowerCase())),
        condTimers: Object.keys(timers).length ? timers : undefined };
      changed = true;
      this._log(c.name + (held ? ' is no longer grappled — ' + why : ' — the grapple is over') + (gb.also ? ' (and no longer ' + String(gb.also).toLowerCase() + ')' : ''));
      if (c.isPC) setTimeout(() => panelDefs.party?._render?.(), 0);
    });
    if (changed || noted) save();
    return changed;
  },

  // Swallowed (sktSwallowOf): blinded (as most say) and restrained, the
  // grapple that came first over, and what the gullet deals each turn as a
  // damage card on the swallower's turns (condDots, on Restrained). → t.
  _swallow(t, sw, src, name){
    if (!t || !sw || !src) return t;
    const lc = k => String(k).toLowerCase();
    const timers = Object.assign({}, t.condTimers);
    Object.keys(timers).forEach(k => { if (['grappled', 'restrained', 'blinded'].includes(lc(k))) delete timers[k]; });
    t.conditions = (t.conditions || []).filter(k => lc(k) !== 'grappled');
    if (!t.conditions.some(k => lc(k) === 'restrained')) t.conditions.push('Restrained');
    if (sw.blinded && !t.conditions.some(k => lc(k) === 'blinded') && !this._condImmune(t, 'blinded')) t.conditions.push('Blinded');
    t.condTimers = Object.keys(timers).length ? timers : undefined;
    t.grappledBy = null;
    // (engulfed, trapped: sktEngulfOf — out by its escape, not prone)
    t.swallowedBy = Object.assign({ id: src.id, name: src.name, blinded: !!sw.blinded, regurg: sw.regurg || null, escapeFt: sw.escapeFt || null },
      sw.verb ? { verb: sw.verb, escape: sw.escape ? Object.assign({}, sw.escape) : null } : {});
    if ((sw.parts || []).length) t.condDots = Object.assign({}, t.condDots, { Restrained: { name: name || (src.name + '’s ' + (sw.verb ? 'Engulf' : 'Swallow')), byId: src.id, by: src.name,
      parts: sw.parts.map(p => Object.assign({}, p)), whose: sw.whose, at: sw.at, once: sw.once || undefined, label: sw.verb || 'swallowed', cond: 'Restrained', save: sw.saveEach ? Object.assign({}, sw.saveEach) : undefined } });
    this._log(t.name + ' is ' + (sw.verb || 'swallowed') + ' by ' + src.name + ((sw.parts || []).length ? ' — ' + sw.parts.map(p => p.avg + ' ' + p.type).join(' + ') + ' at the ' + sw.at + ' of each of ' + (sw.whose === 'target' ? 'its' : src.name + '’s') + ' turns' : ''));
    return t;
  },
  // Damage that goes on each turn until something ends it (sktOngoingOf): on
  // fire, Burning, covered in acid. A card on the turn it names (_grappleDots);
  // Put out on the card or the creature's own turn ends it. → t.
  _ongoing(t, og, src, name){
    if (!t || !og || !og.key || t.dead || (!t.isPC && (t.hp || 0) <= 0)) return t;
    t.ongoing = Object.assign({}, t.ongoing, { [og.key]: Object.assign(JSON.parse(JSON.stringify(og)), { name: name || og.label, byId: src ? src.id : null, by: src ? src.name : '', turns: 0 }) });
    this._log(t.name + ' — ' + og.label + ': ' + og.parts.map(p => p.avg + ' ' + p.type).join(' + ') + ' at the ' + (og.shot ? 'end of its next turn' : 'start of each of its turns') + (og.left && !og.shot ? ', for 1 minute' : ''));
    return t;
  },
  // Latched on (sktAttachOf): the target carries what it takes on the
  // attacker's turns (ongoing, 'att:' + its id), the attacker what it's on.
  _attach(t, at, src, name){
    if (!t || !at || !src || t.dead || (!t.isPC && (t.hp || 0) <= 0)) return t;
    const s = state.combatants.find(x => x.id === src.id); if (!s) return t;
    if (s.attachedTo && s.attachedTo.id !== t.id) this._detach(s, 'moved on');
    const key = 'att:' + s.id;
    t.ongoing = Object.assign({}, t.ongoing, { [key]: { key, label: s.name + ' attached', attach: true, name: name || (s.name + ' attached'), parts: (at.parts || []).map(p => Object.assign({}, p)),
      whose: 'source', at: 'start', byId: s.id, by: s.name, lose: at.lose || undefined, cap: at.cap || undefined, drained: 0, check: at.check || undefined } });
    s.attachedTo = { id: t.id, name: t.name, adv: !!at.adv, noAtk: at.noAtk || '' };
    this._log(s.name + ' attaches to ' + t.name + ((at.parts || []).length ? ' — ' + at.parts.map(p => p.avg + ' ' + (p.type || 'hit points')).join(' + ') + ' at the start of each of its turns' : ''));
    return t;
  },
  // Off: pulled off, let go, drained its fill, or either of them gone.
  _detach(s, why){
    if (!s || !s.attachedTo) return;
    const t = state.combatants.find(x => x.id === s.attachedTo.id), key = 'att:' + s.id;
    if (t && t.ongoing){ delete t.ongoing[key]; if (!Object.keys(t.ongoing).length) t.ongoing = undefined; }
    this._log(s.name + ' detaches from ' + s.attachedTo.name + (why ? ' (' + why + ')' : ''));
    s.attachedTo = null;
  },
  _releaseAttached(){
    if (document.body.classList.contains('player-mode')) return false;
    let changed = false;
    const down = x => !x || x.dead || (!x.isPC && (x.hp || 0) <= 0);
    (state.combatants || []).forEach(s => {
      if (!s || !s.attachedTo) return;
      const t = state.combatants.find(x => x.id === s.attachedTo.id);
      if (down(s) || !t || t.dead || (!t.isPC && (t.hp || 0) <= 0) || !(t.ongoing && t.ongoing['att:' + s.id])){ this._detach(s, down(s) ? s.name + ' is down' : !t ? t === undefined ? 'gone' : '' : (t.dead || (t.hp || 0) <= 0) ? t.name + ' is down' : 'pulled off'); changed = true; }
    });
    // (a target's leftover, its attacker gone)
    (state.combatants || []).forEach(t => {
      if (!t || !t.ongoing) return;
      Object.keys(t.ongoing).forEach(k => { if (!/^att:/.test(k)) return; const s = state.combatants.find(x => x.id === k.slice(4)); if (!s || !s.attachedTo || s.attachedTo.id !== t.id){ delete t.ongoing[k]; changed = true; } });
      if (t.ongoing && !Object.keys(t.ongoing).length) t.ongoing = undefined;
    });
    if (changed) save();
    return changed;
  },
  _endOngoing(t, key, why){
    if (t && /^att:/.test(String(key))){ const s = state.combatants.find(x => x.id === String(key).slice(4)); if (s && s.attachedTo && s.attachedTo.id === t.id){ this._detach(s, why); return; } }
    if (!t || !t.ongoing || !t.ongoing[key]) return;
    const d = t.ongoing[key];
    delete t.ongoing[key];
    if (!Object.keys(t.ongoing).length) t.ongoing = undefined;
    this._log(t.name + ' — no longer ' + d.label + (why ? ' (' + why + ')' : ''));
  },
  // Out of it: regurgitated, disgorged, or crawled out of the corpse. No
  // longer blinded or restrained by it, and prone.
  _unswallow(t, why){
    if (!t || !t.swallowedBy) return;
    const lc = k => String(k).toLowerCase(), sb = t.swallowedBy;
    const drop = ['restrained'].concat(sb.blinded ? ['blinded'] : []);
    const timers = Object.assign({}, t.condTimers);
    Object.keys(timers).forEach(k => { if (drop.includes(lc(k))) delete timers[k]; });
    t.conditions = (t.conditions || []).filter(k => !drop.includes(lc(k)));
    if (!sb.verb && (t.hp || 0) > 0 && !t.dead && !t.conditions.some(k => lc(k) === 'prone') && !this._condImmune(t, 'prone')) t.conditions.push('Prone');
    t.condTimers = Object.keys(timers).length ? timers : undefined;
    if (t.condDots){ delete t.condDots.Restrained; if (!Object.keys(t.condDots).length) t.condDots = undefined; }
    t.swallowedBy = null;
    this._log(t.name + ' — out of ' + sb.name + (why ? ' (' + why + ')' : '') + (sb.verb ? '' : ', prone'));
  },
  // "If the behir dies, a swallowed creature is no longer restrained by it
  // and can escape from the corpse by using 15 feet of movement, exiting
  // prone." Down: no longer restrained (nor hurt by it); out is the DM's
  // (or the player's) Get out. → true when something changed.
  _releaseSwallowed(){
    if (document.body.classList.contains('player-mode')) return false;
    let changed = false;
    (state.combatants || []).forEach(c => {
      const sb = c && c.swallowedBy; if (!sb || sb.dead) return;
      const g = state.combatants.find(o => o.id === sb.id);
      if (g && (g.hp || 0) > 0 && !g.dead) return;
      // (engulfed, trapped: nothing holds it now — out, as it was)
      if (sb.verb){ this._unswallow(c, sb.name + ' is ' + (g ? 'down' : 'gone')); changed = true; if (c.isPC) setTimeout(() => panelDefs.party?._render?.(), 0); return; }
      const timers = Object.assign({}, c.condTimers); delete timers.Restrained;
      c.conditions = (c.conditions || []).filter(k => String(k).toLowerCase() !== 'restrained');
      c.condTimers = Object.keys(timers).length ? timers : undefined;
      if (c.condDots){ delete c.condDots.Restrained; if (!Object.keys(c.condDots).length) c.condDots = undefined; }
      sb.dead = true; changed = true;
      this._log(c.name + ' is no longer restrained — ' + sb.name + ' is ' + (g ? 'down' : 'gone') + (sb.escapeFt ? '; out of it with ' + sb.escapeFt + ' ft of movement, exiting prone' : ''));
      if (c.isPC) setTimeout(() => panelDefs.party?._render?.(), 0);
    });
    if (changed) save();
    return changed;
  },

  _render(){
    this._releaseGrapples();
    this._releaseSwallowed();
    this._releaseAttached();
    this._syncExtras();
    this._takeSummonRequests();
    this._endConcOnIncap();
    this._endSummons();
    this._endPolymorphs();
    this._endConcConditions();
    if (!document.body.classList.contains('player-mode') && this._bondSweep()) save();
    this._syncNoReact();
    // A save card answered elsewhere (a player's phone, the condition taken
    // off by hand) goes.
    if ((this._condSaves || []).some(p => !this._condSaveLive(p))) setTimeout(() => this._renderCondSaves(), 0);
    const b=this._body;if(!b)return;
    const inCombat=state.combatants.length>0;
    const compact = !!(state.settings && state.settings.combatCompact);
    const grouped = !!(state.settings && state.settings.combatGroupSimilar);
    b.innerHTML=`
      <div class="combat-controls">
        <div class="cc-row">
          ${inCombat?'<button class="btn icon-btn" data-act="prev" title="Step back one turn (undo turn advance)">◀</button>':''}
          <button class="btn icon-btn" data-act="next" title="${inCombat && state.activeCombatantId ? 'Advance turn' : 'Start the fight: the monsters roll their initiative (if they haven’t), and the first goes'}">▶${inCombat && state.activeCombatantId ? '' : '<span class="cc-word">Start</span>'}</button>
          ${inCombat?`<span class="round-display">Round ${state.combatRound||1}</span>`:''}
          <span style="flex:1"></span>
          ${(() => {
            // What the players see of monster HP, as one small icon rather than
            // a banner across the panel. The ⋯ menu changes it.
            if (document.body.classList.contains('player-mode')) return '';
            const m = this._statsMode();
            if (m === 'hide')    return '<span class="combat-stats-ind" title="Monster HP &amp; AC are hidden from players — change it in the ⋯ menu">'+ICO('i-eye-off')+'</span>';
            if (m === 'conceal') return '<span class="combat-stats-ind" title="Players see monster HP as a health tier (Healthy / Bloodied / …) — change it in the ⋯ menu">'+ICO('i-eye')+'</span>';
            return '';
          })()}
          ${inCombat?'<button class="btn icon-btn danger" data-act="end" title="End combat (clears all combatants)">⏹ End</button>':''}
        </div>
        <div class="cc-row">
          <button class="btn combat-add-btn" data-act="add-menu" title="Add to the fight — a monster, a party member, or a creature with no stat block">＋ Add</button>
          ${state.party.some(p => !p.foe)?'<button class="btn icon-btn" data-act="ask-init" title="Ask the players to roll — initiative, a save or a check — on their phones">'+ICO('i-phone')+'<span class="cc-word">Ask</span></button>':''}
          ${inCombat?'<button class="btn icon-btn" data-act="area-save" title="Area save — roll one saving throw for each of several creatures (Fireball, a breath weapon, a trap)">'+ICO('i-burst')+'<span class="cc-word">Area save</span></button>':''}
          ${inCombat?'<button class="btn icon-btn" data-act="roll-init" title="Roll initiative for every NPC (d20 + their bonus; PCs keep their own rolls)">'+ICO('i-dice')+'<span class="cc-word">Initiative</span></button>':''}
          ${inCombat?'<button class="btn icon-btn" data-act="sort-init" title="Sort by initiative — highest first, Dex breaks ties">⇅<span class="cc-word">Sort</span></button>':''}
        </div>
        ${(() => { const old = document.body.classList.contains('player-mode') ? 0 : sktFightStale(); return old
        ? `<div class="lair-banner fight-old" role="status"><span>Last played ${esc(sktFightDay(old))}</span><button class="btn small" data-act="end">End the fight</button></div>` : ''; })()}
      </div>

      ${(inCombat && this._lairDue) ? `<div class="lair-banner" role="status">🏰 <b>Lair action</b> — initiative 20: ${this._lairDue.names.map(esc).join(', ')}
          <button class="btn small" data-act="lair-done">Done</button></div>` : ''}
      ${inCombat
        ? `<div class="combatant-list${compact?' compact':''}${grouped?' grouped':''}${(state.settings&&state.settings.combatHpBar===false)?' no-hp-bar':''}" id="combat-list">`+this._renderCombatants()+'</div>'
        : emptyState({ icon:'i-combat', title:'No one in the fight yet',
            // One window at a time (a phone, an upright tablet): nothing to drag from.
            hint:'＋ Add above brings in the party and the monsters' + ((typeof _isMobileLayout === 'function' && _isMobileLayout()) ? '.' : ' — or drag them in from the Party Tracker and the Bestiary.') })}

      ${inCombat ? this._renderLog() : ''}

      <div class="combat-droptip" id="combat-droptip">Drop to add to combat</div>`;
    this._wire();
    // Whoever's turn it is, in view: when the turn moved on to someone below
    // the fold (or the window opened on a long fight), the DM had to scroll to
    // find them. Only on a new turn, so it never fights the DM's own scroll.
    const turnKey = state.activeCombatantId + '#' + (state.combatRound || 0);
    if (inCombat && this._seenTurn !== turnKey){ this._seenTurn = turnKey; this._scrollActive(); }
  },
  // Scroll the tracker — never anything outside its window — so the active
  // card (or a grouped card's active row) is fully on screen.
  _scrollActive(){
    const b = this._body; if (!b) return;
    const el = b.querySelector('.group-row.active') || b.querySelector('.combatant-card.active'); if (!el) return;
    let sc = el.parentElement;
    while (sc && sc !== b && !(sc.scrollHeight > sc.clientHeight + 1 && /(auto|scroll)/.test(getComputedStyle(sc).overflowY))) sc = sc.parentElement;
    if (!sc) return;
    if (sc === b && !(b.scrollHeight > b.clientHeight + 1)) return;
    const r = el.getBoundingClientRect(), s = sc.getBoundingClientRect(), pad = 8;
    if (r.top < s.top + pad) sc.scrollTop -= (s.top + pad) - r.top;
    else if (r.bottom > s.bottom - pad) sc.scrollTop += Math.min(r.bottom - (s.bottom - pad), r.top - (s.top + pad));
  },

  _renderCombatants(){
    const grouped = !!(state.settings && state.settings.combatGroupSimilar);
    if (!grouped) return state.combatants.map((c,i)=>this._renderCard(c,i,false)).join('');
    // Group adjacent same-baseName monsters into one card with N HP rows.
    // PCs and ungrouped monsters render normally. Groups respect the
    // existing combatant order — we don't reshuffle, just collapse runs.
    const out = [];
    const used = new Set();
    state.combatants.forEach((c, i) => {
      if (used.has(i)) return;
      if (c.isPC || !c.baseName){ out.push(this._renderCard(c, i, false)); used.add(i); return; }
      // Find every same-baseName monster across the list (not just adjacent
      // — DM may have reordered). Active turn highlights the right row.
      const members = [];
      state.combatants.forEach((c2, j) => {
        if (!c2.isPC && c2.baseName === c.baseName) { members.push({c:c2, i:j}); used.add(j); }
      });
      if (members.length === 1) out.push(this._renderCard(c, i, false));
      else out.push(this._renderGroupCard(c.baseName, members));
    });
    return out.join('');
  },

  // Group-card render: one header (avatar/name/init), then N stacked rows,
  // each row = one combatant with its own HP bar + heal/damage strip.
  // The card itself has no `draggable` — group reorder is out of scope; the
  // user can disable grouping to drag.
  _renderGroupCard(baseName, members){
    const anyActive = members.some(m => m.c.id === state.activeCombatantId);
    const allDead = members.every(m => (m.c.hp||0) <= 0);
    const first = members[0].c;
    const portrait = first.portrait || CLASS_ICONS[first.cls] || CLASS_ICONS.enemy;
    const init = first.initiative || 0;
    return `<div class="combatant-card group ${anyActive?'active':''} ${allDead?'dead':''} npc" data-group="${esc(baseName)}">
      <div class="drag-handle" style="visibility:hidden">⋮⋮</div>
      <div class="card-avatar npc">${renderIcon(portrait, baseName)}</div>
      <div class="card-body">
        <div class="card-name">${esc(baseName)} <span style="color:var(--text-muted);font-weight:400">×${members.length}</span></div>
        <div class="group-rows">
          ${members.map(m => this._renderGroupRow(m.c, m.i)).join('')}
        </div>
        <div class="group-init" title="Initiative — grouped monsters act together; editing sets every member">⚡ Init
          <input type="number" class="group-init-input" data-group="${esc(baseName)}" value="${init}">
        </div>
      </div>
      <div class="card-actions"></div>
    </div>`;
  },

  _renderGroupRow(c, i){
    const active = c.id === state.activeCombatantId;
    const dead = (c.hp||0) <= 0;
    const hpPct = this._hpPct(c);
    const hpColor = this._hpColor(hpPct);
    // Grouped entries are always monsters (PCs never group). In player view
    // they must respect the monster-stats mode just like single cards do —
    // otherwise exact HP (e.g. "9/9") leaks even when single monsters show a
    // concealed "Healthy" tier or a hidden "?".
    const isPlayerView = document.body.classList.contains('player-mode');
    const mode = isPlayerView ? this._statsMode() : 'show';
    const hpReadout = mode === 'show'
      ? `<div class="group-row-bar" style="--hp-pct:${hpPct}%;--hp-color:${hpColor}">
          <span class="group-row-bar-fill"></span>
          <span class="group-row-bar-text">${c.hp}/${c.hpMax||c.hp}</span>
        </div>`
      : `<div class="group-row-bar group-row-tier"><span class="group-row-bar-text">${mode === 'conceal' ? esc(this._hpTier(c)) : '?'}</span></div>`;
    // Heal/damage + remove controls are DM-only — never expose them (or the
    // stat-block link) to players.
    const controls = isPlayerView ? '' :
      // Damage on the left, heal on the right — as on every other card and in
      // the Party Tracker. This row had them the other way round, so a DM
      // reaching for the left button healed the goblin instead.
      `<button class="hp-dmg-btn dmg" data-act="hp-damage" data-idx="${i}" title="Damage">−</button>
      <input type="number" class="hp-dmg-amt" data-idx="${i}" value="${this._lastDmgAmount || 5}" min="0" max="999" title="Amount">
      <button class="hp-dmg-btn heal" data-act="hp-heal" data-idx="${i}" title="Heal">+</button>
      <button class="icon-btn danger" data-act="remove" data-idx="${i}" title="Remove">×</button>`;
    // The group's name is its header ("Ogre ×6"): a row is its number, "3"
    // (a renamed one, its name). The whole name in a narrow tracker was cut
    // to its first letter — six rows of "O", no telling Ogre 3 from Ogre 5.
    const base = String(c.baseName || '');
    const short = base && String(c.name || '').startsWith(base + ' ') ? String(c.name).slice(base.length + 1) : String(c.name || '');
    const nameAttrs = isPlayerView ? ` title="${esc(c.name)}"` : ` data-act="open-bestiary" data-idx="${i}" title="${esc(c.name)} — open stat block"`;
    // Its conditions, under it — a prone ogre or a frightened goblin showed
    // nothing in a group (and the row had no menu to put one on).
    const lv = this._exhLevel(c);
    const tags = [];
    if (c.surprised) tags.push(`<span class="condition-tag timed" title="Surprised; ends after its first turn">Surprised</span>`);
    (c.conditions || []).forEach(cd => { const tl = this._condTimerText(c, cd);
      tags.push(isPlayerView ? `<span class="condition-tag${tl ? ' timed' : ''}">${esc(cd)}</span>`
        : `<span class="condition-tag${tl ? ' timed' : ''}" data-act="rmcond" data-idx="${i}" data-cond="${esc(cd)}" title="${tl ? esc(tl) + ' — ' : ''}click to remove">${esc(cd)}${tl ? ' <i class="cond-timer">⏱' + esc(this._condTimerShort(c, cd)) + '</i>' : ''} ×</span>`); });
    if (lv) tags.push(`<span class="condition-tag" title="Exhaustion level ${lv}">Exhaustion ${lv}</span>`);
    return `<div class="group-row ${active?'active':''} ${dead?'dead':''}" data-idx="${i}"${isPlayerView ? '' : ' title="Right-click for conditions"'}>
      <span class="group-row-name"${nameAttrs}>${esc(short)}</span>
      ${hpReadout}
      ${controls}
      ${tags.length ? `<div class="conditions group-row-conds">${tags.join('')}</div>` : ''}
    </div>`;
  },

  // Class-color helper — mirrors the party tracker's palette. Reads c.cls
  // from the matching party member so monsters fall through to the default
  // accent (no class stripe).
  _pcClassColor(p){
    const COLORS = {
      barbarian:'#c25450', bard:'#c08fde', cleric:'#e8c75f', druid:'#6b9e6b',
      fighter:'#a0a0a8', monk:'#c9a050', paladin:'#d4d4dc', ranger:'#6b8f6b',
      rogue:'#6a6a72', sorcerer:'#e892a0', warlock:'#8a4fa0', wizard:'#5e8fc8',
      artificer:'#c47a52', blood_hunter:'#7c1f1f',
    };
    const cls = String(p.cls || p.sheet?.class || '').toLowerCase();
    for (const k of Object.keys(COLORS)){
      if (cls.includes(k.replace('_',' '))) return COLORS[k];
    }
    return '';
  },

  // Surgical HP repaint for ONE combatant card — the counterpart to
  // party._patchHp(). Returns true if handled, false to fall back to
  // _render(). Structural changes (death saves appearing, dead/stable
  // banners, alive↔downed styling, grouped cards) need the full path.
  _patchHp(i){
    const b = this._body; if (!b) return true;          // panel closed
    const c = state.combatants[i]; if (!c) return false;
    if (state.settings && state.settings.combatGroupSimilar) return false; // grouped rows differ
    const card = b.querySelector('.combatant-card[data-idx="'+i+'"]');
    if (!card) return false;
    const wasDead = card.classList.contains('dead') || card.classList.contains('down');
    const isDead  = (c.hp||0) <= 0;
    if (wasDead !== isDead) return false;               // toggles death-save UI / .dead styling
    if (isDead) return false;                           // death-save pips are structural
    const pct = this._hpPct(c);
    const col = this._hpColor(pct);
    const geo = this._hpBar(c);
    // A lowered maximum appearing or going away changes the markup.
    if (!!card.querySelector('.card-hp-bar-lost') !== !!geo.lost) return false;
    const bar = card.querySelector('.card-hp-bar');
    if (bar){
      bar.style.setProperty('--hp-pct', geo.pct + '%');
      bar.style.setProperty('--hp-lost', geo.lost + '%');
      bar.style.setProperty('--hp-color', col);
      bar.title = c.hp + '/' + (c.hpMax || c.hp) + ' HP';
    }
    // activeElement must come from the document the card actually lives in.
    // While popped out, `document.activeElement` is the MAIN window's focus,
    // never the PiP input being typed into, so the guard below always passed
    // and a sync could overwrite the HP value mid-edit.
    const act = (b.ownerDocument || document).activeElement;
    const hpInp = card.querySelector('input[data-cf="hp"][data-ci="'+i+'"]');
    if (hpInp && hpInp !== act && String(c.hp) !== hpInp.value) hpInp.value = c.hp;
    const acInp = card.querySelector('input[data-cf="ac"][data-ci="'+i+'"]');
    if (acInp && acInp !== act && String(c.ac) !== acInp.value) acInp.value = c.ac;
    return true;
  },

  // HP bar math — returns 0-100 percent of current/max.
  _hpPct(c){
    const max = c.hpMax || c.hp || 1;
    return Math.max(0, Math.min(100, Math.round((c.hp / max) * 100)));
  },
  // Width against the NORMAL maximum while it is lowered (see sktHpBarParts);
  // the colour still comes from _hpPct, the maximum in force.
  _hpBar(c){
    const parts = (typeof sktHpBarParts === 'function') ? sktHpBarParts(c) : null;
    if (!parts || !parts.loss) return { pct: this._hpPct(c), lost: 0 };
    return { pct: Math.round(parts.pct), lost: Math.round(parts.lostPct * 10) / 10 };
  },
  // HP-bar color ramp: green (75+) → yellow (35-75) → red (under 35).
  // Tokens, not literals: these feed inline style="background:..." so a
  // var() resolves normally, and the HP bar now follows the theme instead of
  // staying the dark theme's green on a light one. The 0-HP grey has no token.
  _hpColor(pct){
    if (pct <= 0) return '#5a3a3a';
    if (pct < 35) return 'var(--danger)';
    // Amber, not the theme's accent: on Sanguine the accent is red and a
    // character at half health read as near death; on Royal, purple.
    if (pct < 75) return 'var(--warning)';
    return 'var(--success)';
  },

  _renderCard(c, i, isParty){
    const active = c.id === state.activeCombatantId;
    // A monster at 0 is dead; a character at 0 is dying — unconscious, making
    // death saves — and was drawn exactly like the dead: greyed, name struck
    // through. Only a character who has died (c.dead) gets that now.
    const down = c.hp <= 0;
    const dead = c.isPC ? !!c.dead : down;
    const isPC = c.isPC;
    const portrait = c.portrait
      || (isPC ? (state.party.find(p=>p.id===c.id) ? sktPcIcon(state.party.find(p=>p.id===c.id)) : '⚔')
               : (CLASS_ICONS[c.cls] || CLASS_ICONS.enemy));
    // Tri-state reveal for monsters in player view: show / conceal / hide.
    // DM tab always shows real values regardless of the setting.
    const isPlayerView = document.body.classList.contains('player-mode');
    const mode = (!isPC && isPlayerView) ? this._statsMode() : 'show';
    // Temp HP for PCs is mirrored from state.party (the party tracker owns
    // the field). Shown as a small "+N" pill next to the HP value when > 0.
    const partyMatch = isPC ? state.party.find(p => p.id === c.id) : null;
    const tempHp = (isPC ? partyMatch?.tempHp : c.tempHp) || 0;
    // Heal/damage controls — a permanent vertical strip sitting in its own
    // grid column to the LEFT of the HP cell. Stacks [+]/amount/[−]
    // top-to-bottom (up = heal, down = damage). Always visible (no hover),
    // since the old hover-popup added a 250ms delay to every HP change and
    // didn't work at all on touch. Conditionally suppressed only when the
    // HP itself is hidden/concealed (monsters in player view at non-show
    // stats mode).
    // The damage-type select and the attack-property chip that used to sit on
    // this row are gone — the strip is now just − / amount / +, and manual
    // damage is untyped. Typed damage still happens: the Turn View passes
    // a real type per damage part to _applyHpDelta (and sets _lastAtkProp
    // around the call), so resist/vuln/immune math is unchanged on that path.
    // Heal/damage strip is now a HORIZONTAL row that sits between the stats
    // grid and the HP bar (rendered separately below — see `dmgStripRow`).
    // We keep `dmgStrip` empty here so the stats grid stays a clean 3-column
    // ♥ ⛨ ⚡ layout at its natural height.
    const dmgStrip = '';
    const dmgStripRow = (mode !== 'show')
      ? ''
      : `<div class="hp-dmg-bar" data-idx="${i}" title="Type amount, click − to damage (drains temp HP first) or + to heal">
          <button class="hp-dmg-btn dmg" data-act="hp-damage" data-idx="${i}" title="Damage: take this many off (temporary hit points first)"><span class="hp-dmg-word">Damage</span><span class="hp-dmg-sym">−</span></button>
          <input type="number" class="hp-dmg-amt" data-idx="${i}" value="${this._lastDmgAmount || 5}" min="0" max="999" title="Heal / damage amount" aria-label="${esc(c.name)}: amount to damage, heal or give as temporary hit points">
          <button class="hp-dmg-btn heal" data-act="hp-heal" data-idx="${i}" title="Heal this many (up to max HP)"><span class="hp-dmg-word">Heal</span><span class="hp-dmg-sym">+</span></button>
          <button class="hp-dmg-btn temp" data-act="hp-temp" data-idx="${i}" title="Temporary hit points: this many (they don't stack — the higher stays; 0 clears them)"><span class="hp-dmg-word">Temp</span><span class="hp-dmg-sym">T</span></button>
        </div>`;
    const tempBadge = tempHp > 0 ? `<span class="hp-temp-badge" title="Temporary HP (absorbs damage first)">+${tempHp}</span>` : '';
    const hpField = mode === 'hide'
      ? '<span class="card-stat-hidden">?</span>'
      : mode === 'conceal'
        ? `<span class="card-stat-tier" title="Concealed health">${esc(this._hpTier(c))}</span>`
        : `<input type="number" value="${c.hp}" data-ci="${i}" data-cf="hp" aria-label="${esc(c.name)} hit points">${tempBadge}`;
    // While a PC is wild shaped the AC in play is the BEAST's — attacks resolve
    // against the form you're wearing. The mirrored c.ac is the druid's own and
    // was what the card showed, so the DM was rolling against the wrong number
    // for the whole transformation.
    //
    // Shown read-only rather than mirrored into c.ac on purpose:
    // syncCombatToParty copies AC back the other way, so writing the beast's
    // value into the shared field would overwrite the druid's real AC the
    // moment anything synced.
    const wsForAc = isPC && partyMatch?.wildshape?.ac ? { name: partyMatch.wildshape.name, ac: sktAcOf(partyMatch) } : null;
    const acNow = wsForAc ? null : sktAcNow(c);
    const acField = mode !== 'show'
      ? '<span class="card-stat-hidden">?</span>'
      : wsForAc
        ? `<span title="${esc(wsForAc.name)} form — AC ${wsForAc.ac} (${esc(c.name)}'s own AC is ${c.ac})">${wsForAc.ac}</span>`
        : acNow
        ? `<span title="${esc(acNow.title)}">${acNow.n}</span>`
        : `<input type="number" value="${c.ac}" data-ci="${i}" data-cf="ac" aria-label="${esc(c.name)} armor class">`;

    // HP bar — thin gradient fill across the card. Hidden in player-view
    // hide/conceal modes to avoid leaking remaining HP visually.
    const hpPct = this._hpPct(c);
    const hpColor = this._hpColor(hpPct);
    const geo = this._hpBar(c);
    const lossTitle = (typeof sktMaxHpTitle === 'function') ? sktMaxHpTitle(c) : '';
    const hpBar = (mode !== 'show')
      ? ''
      : `<div class="card-hp-bar" style="--hp-pct:${geo.pct}%;--hp-color:${hpColor};--hp-lost:${geo.lost}%" title="${c.hp}/${c.hpMax||c.hp} HP${lossTitle ? ' — ' + esc(lossTitle) : ''}"><span class="card-hp-bar-fill"></span>${geo.lost ? '<span class="card-hp-bar-lost"></span>' : ''}</div>`;
    // A lowered maximum, flagged beside the HP — hidden from players like the
    // HP itself when monster stats are concealed.
    const maxLossBadge = (mode === 'show' && geo.lost)
      ? `<span class="hp-maxloss-badge" title="${esc(lossTitle)}">▼${sktMaxHpLoss(c)}</span>` : '';

    // Status row — only renders chips for items that ARE active. A single
    // "+ ⋯" trailing button opens the status menu (set concentration / mark
    // reaction / add buff). When nothing's active and the row is collapsed
    // to just the "+", the whole row uses ~14 px instead of the old ~22 px.
    // For PCs, concentration comes from the party slot (single source of
    // truth); for monsters, it lives on the combatant itself.
    // A rival is sheet-backed like a party member and renders like one, so
    // without this it reads as a party member who wandered into the wrong
    // row — the one thing a DM must not misread mid-fight.
    const isFoePc = isPC && !!partyMatch?.foe;
    const conc = isPC ? (partyMatch?.concentration || '') : (c.concentration || '');
    // Rage / Wild Shape — PC-only, mirrored from the party slot. Chips are
    // visual mirrors; toggling them still happens in the party tracker
    // (single source of truth for these states). Damage routing for both
    // states is implemented further down in _applyHpDelta.
    const ragingPc = !!(isPC && partyMatch?.rage);
    const wildshape = isPC && partyMatch?.wildshape && partyMatch.wildshape.name ? partyMatch.wildshape : null;
    const chips = [];
    // First in the row on purpose. Everything else on this card is a state
    // that changes during a fight; this one says which side the creature is
    // on, and it is the fact a DM most needs at a glance.
    if (isFoePc){
      chips.push(`<span class="status-pill foe-pill" title="A rival — a character with a full sheet who fights against the party. Provokes opportunity attacks from the party rather than alongside it, and is hidden from the player view. Change it in Manage Party → Edit details.">☠ RIVAL</span>`);
    }
    if (ragingPc){
      const rLeft = partyMatch && partyMatch.rageRounds;
      chips.push(`<span class="status-pill rage-pill" title="Raging — Advantage on STR checks/saves · Resistance to bludgeoning/piercing/slashing · Can't cast or concentrate${rLeft ? ' · ' + rLeft + ' round' + (rLeft===1?'':'s') + ' left' : ''} · Toggle in the Party tracker">${ICO('i-burst')} Raging${rLeft ? ' <span class="rage-rounds">'+rLeft+'</span>' : ''}</span>`);
    }
    if (wildshape){
      // Beast HP visible on the chip itself so the DM doesn't have to hover
      // to see how close the form is to dropping. Format: "🐺 Bear 22/34".
      const wsHpMax = wildshape.hpMax || wildshape.hp || 1;
      chips.push(`<span class="status-pill wildshape-pill" title="${sktFormWord(wildshape)} as ${esc(wildshape.name)} — ${wildshape.tempModel ? 'their own hit points, with temporary ones on top' : 'damage routes to the beast HP pool. When the beast hits 0 HP the form auto-drops'}.${wildshape.poly ? ' ' + esc(wildshape.poly.byName) + '’s spell: it ends with their concentration.' : ' Toggle in the Party tracker.'}">${ICO('i-paw')} ${esc(wildshape.name)}${wildshape.tempModel ? '' : ` <strong>${wildshape.hp}/${wsHpMax}</strong>`}</span>`);
    }
    if (conc){
      chips.push(`<span class="status-pill conc-pill" data-act="clear-conc" data-idx="${i}" title="Concentrating on ${esc(conc)} — click to drop">${ICO('i-conc')} ${esc(conc)} ×</span>`);
    }
    // Reaction is no longer a conditional chip — it's an always-visible toggle
    // in the controls cluster below, so the DM can scan who still has one.
    const buffs = Array.isArray(c.buffs) ? c.buffs : [];
    buffs.forEach((bf, bi) => {
      const acStr = bf.ac ? ` ${bf.ac>0?'+':''}${bf.ac}AC` : '';
      const hpStr = bf.hp ? ` ${bf.hp>0?'+':''}${bf.hp}HP` : '';
      const dur   = (bf.rounds!=null && bf.rounds>=0) ? ` ${bf.rounds}r` : '';
      chips.push(`<span class="status-pill buff-pill" data-act="rm-buff" data-idx="${i}" data-bi="${bi}" title="${esc(bf.label||'Buff')}${esc(acStr)}${esc(hpStr)}${esc(dur)} — click to remove">✦ ${esc(bf.label||'buff')}${acStr}${hpStr}${dur} ×</span>`);
    });
    // Three always-visible direct controls — no intermediate menu. Reaction is
    // a one-click toggle; concentration + buff jump straight to their prompt /
    // modal. Active states still surface as the pills on the left (× to clear);
    // these are just the fast entry points (mirrors the handlers at toggle-
    // reaction / set-conc / add-buff).
    const ctrls =
        `<button class="status-ctrl react-toggle${c.reactionUsed?' spent':''}" data-act="toggle-reaction" data-idx="${i}" aria-pressed="${c.reactionUsed?'true':'false'}" title="${c.reactionUsed?'Reaction used this round — click to refund':'Reaction available — click to mark used'}">↩<span class="sc-w">Reaction</span></button>`
      + `<button class="status-ctrl conc-ctrl${conc?' on':''}" data-act="set-conc" data-idx="${i}" title="${conc?('Concentrating on '+esc(conc)+' — click to change'):'Set concentration spell'}">${ICO('i-conc')}<span class="sc-w">Conc.</span></button>`
      + `<button class="status-ctrl buff-ctrl" data-act="add-buff" data-idx="${i}" title="Add a buff (AC / HP / duration)">✦<span class="sc-w">Buff</span></button>`
      // The card's menu — conditions, Surprised, exhaustion, legendary
      // actions and resistance, its lair, max HP — was only a right-click or
      // a held finger away, and nothing on the card said so.
      + `<button class="status-ctrl more-ctrl" data-act="card-menu" data-idx="${i}" title="Conditions, surprised, exhaustion, legendary and lair actions… (or right-click the card)" aria-label="More for ${esc(c.name)}">⋯</button>`;
    const statusRow = (mode === 'show')
      ? `<div class="combat-status-row">${chips.join('')}<span class="status-ctrls">${ctrls}</span></div>`
      : '';

    // Name rendered as a span with data-act="open-bestiary" for monsters so
    // clicking pops the stat block. PCs already get a quick-ref popout on
    // click elsewhere — keep their existing path.
    const nameClickable = !isPC && c.baseName;
    // Class-color accent stripe for PCs — pulled from the party tracker's
    // class palette so the two panels read as one design language. Monsters
    // get a neutral accent (no class) so the two are also visually distinct.
    const classColor = isPC && partyMatch ? this._pcClassColor(partyMatch) : '';
    const cardStyle = classColor ? ` style="--class-color:${classColor}"` : '';
    return `<div class="combatant-card ${active?'active':''} ${dead?'dead':down?'down':''} ${isPC?'pc':'npc'}" data-idx="${i}" draggable="true"${cardStyle}>
      ${isPC?'<div class="card-class-stripe"></div>':''}
      <div class="drag-handle" title="Drag to reorder">⋮⋮</div>
      <div class="card-avatar ${isPC?'pc':'npc'}" data-act="upload-portrait" data-idx="${i}" title="Click to upload portrait">${renderIcon(portrait, c.name)}</div>
      <div class="card-body">
        ${isPC
          ? `<div class="card-name">${esc(c.name)}${active?' <span class="turn-marker">◀</span>':''}</div>`
          : `<div class="card-name-row">
              <input class="card-name-input ${nameClickable?'clickable':''}" type="text" value="${esc(c.name)}" data-ci="${i}" data-cf="name" ${nameClickable?'data-bestiary-link="1"':''} title="${nameClickable?'Edit name (Ctrl+click to open stat block)':'Edit name'}">
              ${(()=>{
                const opts = (state.settings && state.settings.combatNameOptions) || ['spear','hands','rock','small'];
                return `<select class="card-name-quick" data-ci="${i}" title="Quick-pick name">
                  <option value="">⌄</option>
                  ${opts.map(v=>`<option value="${esc(v)}">${esc(v)}</option>`).join('')}
                  <option disabled>─────</option>
                  <option value="__manage__">⚙ Manage…</option>
                </select>`;
              })()}
              ${nameClickable?`<button class="btn icon-btn" data-act="open-bestiary" data-idx="${i}" title="Open ${esc(c.baseName)} stat block in bestiary popout">${ICO('i-book-open')}</button>`:''}
              ${sktSideOf(c) === 'party' ? '<span class="card-ally" title="On the party’s side (right-click to change)">Ally</span>' : ''}
              ${active?'<span class="turn-marker">◀</span>':''}
            </div>`}
        <div class="card-stats">
          <div class="card-stat" title="HP"><span class="lab">${ICO('i-heart')}</span>${hpField}${maxLossBadge}</div>
          <div class="card-stat" title="AC"><span class="lab">${ICO('i-shield')}</span>${acField}</div>
          <div class="card-stat" title="Initiative"><span class="lab">${ICO('i-bolt')}</span><input type="number" value="${c.initiative||0}" data-ci="${i}" data-cf="initiative" aria-label="${esc(c.name)} initiative"></div>
        </div>
        ${dmgStripRow}
        ${hpBar}
        ${statusRow}
        ${c.surprised ? `<div class="conditions"><span class="condition-tag timed" title="Surprised — ${(state.settings && state.settings.builderEdition) === '2014' ? 'no move, action or reaction on its first turn' : 'initiative at disadvantage'}; ends after its first turn">Surprised</span></div>` : ''}
        ${c.conditions&&c.conditions.length?`<div class="conditions">${c.conditions.map(cd=>{ const tl = this._condTimerText(c, cd);
          return `<span class="condition-tag${tl ? ' timed' : ''}" data-act="rmcond" data-idx="${i}" data-cond="${esc(cd)}" title="${tl ? esc(tl) + ' — ' : ''}click to remove">${esc(cd)}${tl ? ' <i class="cond-timer">⏱' + esc(this._condTimerShort(c, cd)) + '</i>' : ''} ×</span>`; }).join('')}</div>`:''}
        ${(lv => lv ? `<div class="conditions"><span class="condition-tag" title="Exhaustion level ${lv} — right-click the card to change it">Exhaustion ${lv}</span></div>` : '')(this._exhLevel(c))}
        ${(!isPC && (c.legendaryMax || c.legendaryMax === 0)) ? this._renderLegendary(i, c) : ''}
        ${(!isPC && c.lrMax) ? this._renderLegendaryResist(i, c) : ''}
        ${(!isPC && c.lair) ? '<div class="lair-row" title="Fighting in its lair: a lair action on initiative 20 each round (losing ties)">🏰 In its lair</div>' : ''}
        ${(isPC && (c.hp||0) <= 0 && !c.dead && !c.stable) ? this._renderDeathSaves(i, c) : ''}
        ${(isPC && c.dead)   ? '<div class="death-saves dead-banner" title="The PC is dead. Heal them above 0 HP (revivify, etc.) to bring them back.">'+ICO('i-skull')+' Dead</div>' : ''}
        ${(isPC && c.stable && (c.hp||0) <= 0) ? '<div class="death-saves stable-banner" title="Stable at 0 HP — no more death saves unless they take damage (which will start fresh saves with one failure, per RAW).">⚕ Stable</div>' : ''}
      </div>
      <div class="card-actions">
        ${isPlayerView ? '' : `<button class="btn icon-btn danger" data-act="remove" data-idx="${i}" title="Remove">×</button>`}
        ${(isPC || isPlayerView) ? '' : `<button class="btn icon-btn" data-act="duplicate" data-idx="${i}" title="Duplicate">⎘</button>`}
      </div>
    </div>`;
  },

  // Single dispatch for every [data-act] click, routed from the delegated
  // body listener in _wireDelegated(). `el` is the closest [data-act] element
  // to the click target, so nested action buttons resolve innermost-first.
  _onAction(el, e){
      const act=el.dataset.act;
      if(act==='next')                this._nextTurn();
      else if(act==='prev')           this._prevTurn();
      else if(act==='toggle-compact'){ state.settings.combatCompact = !state.settings.combatCompact; save(); this._render(); }
      else if(act==='toggle-group')  { state.settings.combatGroupSimilar = !state.settings.combatGroupSimilar; save(); this._render(); }
      // (and put in order, as the Turn View's Initiative button does — the
      // monsters' new numbers sat where they were until ⇅)
      else if(act==='roll-init'){ const said = this._rollInitiative({ quiet: true }); if (said.length){ this._sortByInitiative(true); showToast('🎲 Initiative — ' + said.join(', ')); } else showToast('No NPCs to roll for'); }
      else if(act==='sort-init')      this._sortByInitiative();
      else if(act==='toggle-reaction'){
        const i = parseInt(el.dataset.idx);
        const c = state.combatants[i]; if (!c) return;
        state.combatants[i] = {...c, reactionUsed: !c.reactionUsed};
        save(); this._render();
      }
      else if(act==='set-conc')      this._promptConcentration(parseInt(el.dataset.idx));
      else if(act==='card-menu'){
        const card = el.closest('.combatant-card'), r = el.getBoundingClientRect();
        if (card && typeof card._openMenu === 'function') card._openMenu(r.left, r.bottom + 2);
      }
      else if(act==='clear-conc'){
        // (dropping it also sends its summons away: undoable, as on the
        // party card and the sheet)
        const i = parseInt(el.dataset.idx), c = state.combatants[i];
        sktUndoable((c ? c.name + ': ' : '') + 'concentration dropped', () => { this._setConcentration(i, null); this._render(); }, { keys: ['skt-combat-v1', 'skt-party-v1', 'skt-battlemap-v1'] });
      }
      else if(act==='add-buff')      this._promptAddBuff(parseInt(el.dataset.idx));
      else if(act==='rm-buff'){
        const i  = parseInt(el.dataset.idx);
        const bi = parseInt(el.dataset.bi);
        const c = state.combatants[i]; if (!c || !Array.isArray(c.buffs)) return;
        const bf = c.buffs[bi]; if (!bf) return;
        // Reverse the AC/HP delta when removing — symmetrical to _promptAddBuff.
        const next = c.buffs.slice(); next.splice(bi, 1);
        state.combatants[i] = {...c, buffs: next};
        if (this._applyBuffDelta(i, bf, -1)) panelDefs.party?._render?.();
        save(); this._render();
      }
      else if(act==='open-bestiary') this._openBestiaryDetail(parseInt(el.dataset.idx));
      else if(act==='end') this._askEndCombat();
      else if(act==='add')            this._addPrompt();
      else if(act==='add-menu')       this._openAddMenu(el);
      else if(act==='add-monster')    this._openMonsterPicker();
      else if(act==='remove'){
        const i = parseInt(el.dataset.idx);
        const who = state.combatants[i]?.name || 'Combatant';
        sktUndoable('Removed ' + who, () => this._remove(i),
                    { keys: ['skt-combat-v1', 'skt-party-v1', 'skt-battlemap-v1'] });
      }
      else if(act==='duplicate'){
        // (one Undo: the copy and the token the map puts down for it)
        const i = parseInt(el.dataset.idx), who = state.combatants[i]?.name || 'Combatant';
        if (typeof sktUndoable === 'function') sktUndoable('Duplicated ' + who, () => this._duplicate(i), { keys: ['skt-combat-v1', 'skt-party-v1', 'skt-battlemap-v1'] });
        else this._duplicate(i);
      }
      else if(act==='rmcond'){
        const i = parseInt(el.dataset.idx), cond = el.dataset.cond;
        const who = state.combatants[i]?.name || 'Combatant';
        sktUndoable(who + ' — ' + cond + ' removed', () => this._removeCond(i, cond));
      }
      else if(act==='upload-portrait')this._uploadPortrait(parseInt(el.dataset.idx));
      else if(act==='toggle-log'){
        // Toggle when clicking the header — but not when clicking one of
        // the inline action buttons inside the header (which have their
        // own data-act values).
        if (e.target.closest('.combat-log-mini')) return;
        this._logOpen = !(this._logOpen !== false);
        this._render();
      }
      else if(act==='log-toggle-all'){
        this._logShowAll = !this._logShowAll;
        this._render();
      }
      else if(act==='log-clear'){
        if (typeof showConfirm === 'function'){
          showConfirm('Clear the round log? This can\'t be undone.', {title:'Clear log', confirmLabel:'Clear', danger:true}).then(ok => {
            if (!ok) return;
            state.combatLog = [];
            save(); this._render();
          });
        } else {
          state.combatLog = [];
          save(); this._render();
        }
      }
      else if(act==='lr-pip'){
        const i = parseInt(el.dataset.idx), n = parseInt(el.dataset.n);
        const c = state.combatants[i]; if (!c || !c.lrMax) return;
        const used = c.lrUsed || 0;
        c.lrUsed = n < used ? n : (n + 1);
        if (c.lrUsed > used) this._log(`${c.name} uses Legendary Resistance (${c.lrMax - c.lrUsed} left)`);
        save(); this._render();
      }
      else if(act==='lair-done'){ this._lairDue = null; this._render(); }
      else if(act==='area-save'){ this.openAreaSave({}); }
      else if(act==='ask-init'){ if (typeof sktOpenAskRoll === 'function') sktOpenAskRoll(state.combatants.some(c => c.isPC) ? { kind: 'init' } : {}); }
      else if(act==='legendary-pip'){
        const i = parseInt(el.dataset.idx);
        const n = parseInt(el.dataset.n);
        const c = state.combatants[i]; if (!c || !c.legendaryMax) return;
        const used = c.legendaryUsed || 0;
        // Clicking pip N: if it's empty (N >= used), spend up to & including N
        // (used = N+1). If it's filled (N < used), refund (used = N).
        c.legendaryUsed = n < used ? n : (n + 1);
        save(); this._render();
      }
      else if(act==='hp-temp'){
        // Monsters had nowhere to keep temporary hit points (a spell's, a
        // lair's); a character's live on its party slot as before.
        const i = parseInt(el.dataset.idx), c = state.combatants[i]; if (!c) return;
        const card = el.closest('.combatant-card');
        const amtInp = card?.querySelector(`.hp-dmg-amt[data-idx="${i}"]`) || card?.querySelector('.hp-dmg-amt');
        const amt = Math.max(0, parseInt(amtInp?.value) || 0);
        const slot = c.isPC ? state.party.find(p => p.id === c.id) : null;
        const cur = (slot ? slot.tempHp : c.tempHp) || 0;
        const next = amt === 0 ? 0 : Math.max(cur, amt);
        sktUndoable(c.name + (next ? ' has ' + next + ' temporary hit points' : '’s temporary hit points cleared'), () => {
          if (slot) slot.tempHp = next; else state.combatants[i] = Object.assign({}, state.combatants[i], { tempHp: next });
          save(); this._render(); panelDefs.party?._render?.();
        });
      }
      else if(act==='hp-damage' || act==='hp-heal'){
        const i = parseInt(el.dataset.idx);
        // Read the amount from THIS row's input. Group rows have their own
        // amt input; single-card rows put it inside .hp-dmg-strip. We scope
        // via the same data-idx attribute on the input.
        const card = el.closest('.combatant-card');
        const amtInp = card?.querySelector(`.hp-dmg-amt[data-idx="${i}"]`) || card?.querySelector('.hp-dmg-amt');
        const amt = Math.max(0, parseInt(amtInp?.value) || 0);
        if (!amt) return;
        this._lastDmgAmount = amt;
        // No damage type — the strip's type select is gone, so manual damage
        // lands raw. The Turn View still passes a type on its own path.
        // Wrapped so a number typed into the wrong card is one click to
        // put back, with the creature's name in the toast so you can see
        // which card it went into.
        const who = state.combatants[i]?.name || 'Combatant';
        const label = act === 'hp-damage' ? `${who} took ${amt} damage` : `${who} healed ${amt}`;
        sktUndoable(label, () => this._applyHpDelta(i, act === 'hp-damage' ? -amt : +amt));
      }
      else if(act==='death-save'){
        const i = parseInt(el.dataset.idx);
        const kind = el.dataset.kind; // 'success' | 'fail'
        const n = parseInt(el.dataset.n);
        const c = state.combatants[i]; if (!c) return;
        // Dead PCs can't roll. Without this guard, clicking the 3rd-fail
        // pip on a dead PC un-fills it (the toggle below would read
        // ds[kind]=3 >= n=3 → true → set to 2), effectively un-killing them.
        if (c.dead) return;
        const ds = {...(c.deathSaves || {success:0, fail:0})};
        // Click N: if already at >=N, set to N-1 (un-click); else set to N.
        ds[kind] = (ds[kind] >= n) ? (n-1) : n;
        state.combatants[i] = {...c, deathSaves: ds};
        if (ds.success >= 3){
          // Stabilize: HP stays at 0 (RAW), but no more death saves until
          // the PC takes new damage. Set c.stable so _applyHpDelta knows
          // not to re-initialize {success:0, fail:0} on the next damage
          // — instead it should flip stable→false AND record one failure
          // (or two, on crit). Clear the deathSaves struct so the pip row
          // doesn't render anymore.
          state.combatants[i] = {...state.combatants[i], deathSaves: null, stable: true};
          showToast(c.name + ' stabilized', { alert: true });
        } else if (ds.fail >= 3){
          // Dead: lock the state so re-clicking the 3rd pip can't undo it,
          // and so future damage doesn't re-initialize saves. The death
          // pip row stops rendering; the card stays in its dead visual
          // (.dead class is added because c.hp is still ≤ 0).
          state.combatants[i] = {...state.combatants[i], deathSaves: null, dead: true};
          showToast(c.name + ' has died', { alert: true });
        }
        save(); this._render();
      }
  },

  _wire(){
    const b=this._body;if(!b)return;

    // Combatant field edits, damage inputs, and quick-pick dropdowns are
    // handled by the delegated change listener from _wireDelegated().

    // Right-click (or long-press on mobile): conditions menu / PC quick-ref
    // (a grouped monster's row has its own menu: the group card has no one
    // combatant of its own)
    b.querySelectorAll('.combatant-card:not(.group), .combatant-card.group .group-row').forEach(card=>{
      const openMenu = (x, y) => {
        const i0=+card.dataset.idx;
        const c=state.combatants[i0]; if(!c) return;
        // Menu clicks land LATER — a remote reorder/removal while the menu
        // is open would make a captured index hit the wrong combatant (same
        // fix the party actions-menu already got). Resolve by id per click.
        const cid = c.id;
        const resolve = () => state.combatants.findIndex(x => x.id === cid);
        const have=new Set(c.conditions||[]);
        const items = [];
        // Surprised at the start of the fight: 2024, initiative at
        // disadvantage; 2014, no move, action or reaction on its first turn.
        items.push({ label:'😲 Surprised', checked: !!c.surprised, onClick:()=>{
          const i = resolve(); if (i < 0) return;
          const cur = state.combatants[i];
          state.combatants[i] = {...cur, surprised: cur.surprised ? undefined : true};
          save(); this._render(); panelDefs.turnview?._render?.();
        }});
        // Monsters get a "Legendary actions" sub-section at the top: enable
        // with a default of 3, or adjust to 0/1/2/3/4/5 once enabled.
        if (!c.isPC){
          if (c.legendaryMax == null){
            items.push({ label:'➕ Enable legendary actions (3/turn)', onClick:()=>{
              const i = resolve(); if (i < 0) return;
              state.combatants[i] = {...state.combatants[i], legendaryMax:3, legendaryUsed:0};
              save(); this._render();
            }});
          } else {
            items.push({ label:'⚜ Legendary uses ─────', disabled:true });
            for (let n = 0; n <= 5; n++){
              items.push({
                label: '   ' + n + ' / turn',
                checked: c.legendaryMax === n,
                onClick: () => {
                  const i = resolve(); if (i < 0) return;
                  const cur = state.combatants[i];
                  state.combatants[i] = {...cur, legendaryMax:n, legendaryUsed:Math.min(cur.legendaryUsed||0, n)};
                  save(); this._render();
                }
              });
            }
            items.push({ label:'✕ Disable legendary tracker', onClick:()=>{
              const i = resolve(); if (i < 0) return;
              state.combatants[i] = {...state.combatants[i]};
              delete state.combatants[i].legendaryMax;
              delete state.combatants[i].legendaryUsed;
              save(); this._render();
            }});
            items.push({ label:'─────', disabled:true });
          }
        }
        // Legendary resistance (N/day) and lair actions — monsters.
        if (!c.isPC){
          if (c.lrMax == null){
            items.push({ label:'➕ Legendary resistance (3/day)', onClick:()=>{
              const i = resolve(); if (i < 0) return;
              state.combatants[i] = {...state.combatants[i], lrMax:3, lrUsed:0};
              save(); this._render();
            }});
          } else {
            items.push({ label:'⛨ Legendary resistance ─────', disabled:true });
            for (let n = 0; n <= 5; n++){
              items.push({ label:'   ' + n + ' / day', checked: c.lrMax === n, onClick:()=>{
                const i = resolve(); if (i < 0) return;
                const cur = state.combatants[i];
                state.combatants[i] = {...cur, lrMax:n, lrUsed:Math.min(cur.lrUsed||0, n)};
                save(); this._render();
              }});
            }
            items.push({ label:'↺ Refresh legendary resistance', onClick:()=>{
              const i = resolve(); if (i < 0) return;
              state.combatants[i] = {...state.combatants[i], lrUsed:0}; save(); this._render();
            }});
            items.push({ label:'✕ Remove legendary resistance', onClick:()=>{
              const i = resolve(); if (i < 0) return;
              const n = {...state.combatants[i]}; delete n.lrMax; delete n.lrUsed;
              state.combatants[i] = n; save(); this._render();
            }});
          }
          // Harshnag at the party's side, a summoned spirit, a charmed ogre: whose
          // side it is on decides Pack Tactics, Help, opportunity attacks.
          items.push({ label:'On the party’s side', checked: sktSideOf(c) === 'party', onClick:()=>{
            const i = resolve(); if (i < 0) return;
            const cur = state.combatants[i];
            state.combatants[i] = {...cur, ally: sktSideOf(cur) !== 'party'};
            save(); this._render();
          }});
          items.push({ label:'In its lair — lair action on initiative 20', checked: !!c.lair, onClick:()=>{
            const i = resolve(); if (i < 0) return;
            const cur = state.combatants[i], on = !cur.lair;
            // "3 (4 in Lair)": the pool follows where the fight is.
            const raw = ((this.statBlockFor && this.statBlockFor(cur)) || {})._raw || {};
            const pool = cur.legendaryMax && +raw.legendary_lair ? { legendaryMax: on ? +raw.legendary_lair : (+raw.legendary_count || 3) } : {};
            state.combatants[i] = {...cur, lair: on, ...pool, ...(pool.legendaryMax ? { legendaryUsed: Math.min(cur.legendaryUsed || 0, pool.legendaryMax) } : {})};
            save(); this._render();
          }});
          items.push({ label:'─────', disabled:true });
        }
        // Lowered maximum HP (Life Drain, Harm…). PCs go through the party
        // sheet so both records agree.
        items.push({ label:'🩸 Reduce max HP…', onClick:()=>{ const i = resolve(); if (i >= 0) this._promptReduceMaxHp(i); }});
        if (typeof sktMaxHpLoss === 'function' && sktMaxHpLoss(c)){
          items.push({ label:'↺ Restore max HP (normally ' + c.hpMaxNormal + ')', onClick:()=>{
            const i = resolve(); if (i >= 0) this._restoreMaxHpAt(i);
          }});
        }
        items.push({ label:'⏱ Condition with a duration…', onClick:()=>{ const i = resolve(); if (i >= 0) this._promptTimedCondition(i); }});
        // Exhaustion has levels, and a character's lives on their sheet: a
        // bare "Exhaustion" label here changed nothing anywhere.
        { const lvl = this._exhLevel(c);
          items.push({ label:'😩 Exhaustion…' + (lvl ? ' (level ' + lvl + ')' : ''), onClick:()=>{ const i = resolve(); if (i >= 0) this._promptExhaustion(i); }}); }
        items.push({ label:'─────', disabled:true });
        SEARCH_DATA
          .filter(d=>d.cat==='condition' && d.name !== 'Exhaustion')
          .forEach(d => items.push({label:d.name, checked:have.has(d.name), onClick:()=>{
            const i = resolve(); if (i < 0) return;
            this._toggleCondAtIdx(i, d.name);
          }}));
        showContextMenu(x, y, items);
      };
      card._openMenu = openMenu;   // (the card's ⋯ button)
      card.addEventListener('contextmenu',e=>{
        if(e.target.matches('input,textarea,select')) return;
        e.preventDefault(); e.stopPropagation();
        openMenu(e.clientX, e.clientY);
      });
      // Long-press on touch devices (no right-click).
      addLongPress(card, (x, y) => openMenu(x, y));
    });

    this._wireDragReorder();
  },

  // HTML5 drag-and-drop — reorder combatant cards by dragging.
  _wireDragReorder(){
    const b=this._body;if(!b)return;
    const list = b.querySelector('#combat-list');
    if (!list) return;
    list.querySelectorAll('.combatant-card').forEach(card=>{
      // Skip group containers — they have no data-idx (the per-row
      // .group-row children own their own indices, but those aren't
      // .combatant-card and therefore aren't selected here). Without this
      // guard, the drop handler runs parseInt(undefined) → NaN, then
      // state.combatants.splice(NaN, …) coerces to splice(0, …) and
      // silently scrambles initiative whenever grouping is on. Group
      // cards aren't draggable anyway; ignoring them entirely is correct.
      if (!card.dataset.idx) return;
      card.addEventListener('dragstart', e=>{
        // Suppress drag if user grabbed an input/select (they need text drag)
        if (e.target.closest('input,select,textarea,button')) { e.preventDefault(); return; }
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('application/x-skt-combat-idx', card.dataset.idx);
        card.classList.add('dragging');
      });
      card.addEventListener('dragend', ()=>card.classList.remove('dragging'));
      card.addEventListener('dragover', e=>{
        if (!e.dataTransfer.types.includes('application/x-skt-combat-idx')) return;
        e.preventDefault();
        const r = card.getBoundingClientRect();
        const before = e.clientY < r.top + r.height/2;
        card.classList.toggle('drop-before', before);
        card.classList.toggle('drop-after', !before);
      });
      card.addEventListener('dragleave', ()=>{
        card.classList.remove('drop-before','drop-after');
      });
      card.addEventListener('drop', e=>{
        const fromStr = e.dataTransfer.getData('application/x-skt-combat-idx');
        if (!fromStr) return;
        e.preventDefault();
        const from = parseInt(fromStr);
        const r = card.getBoundingClientRect();
        const before = e.clientY < r.top + r.height/2;
        let to = parseInt(card.dataset.idx);
        // Defensive: if either index didn't parse (group card sneaks in,
        // unexpected DOM, etc.) bail rather than splicing(NaN) which would
        // coerce to splice(0, …) and silently scramble combat order.
        if (Number.isNaN(from) || Number.isNaN(to)){
          card.classList.remove('drop-before','drop-after');
          return;
        }
        if (!before) to += 1;
        // Adjust because removing from earlier index shifts indices down
        if (from < to) to -= 1;
        card.classList.remove('drop-before','drop-after');
        if (from === to) return;
        const [moved] = state.combatants.splice(from, 1);
        state.combatants.splice(to, 0, moved);
        save(); this._render();
      });
    });
  },

  // External drop zone — accepts bestiary monsters and party members dragged
  // in from their respective panels. Listens on the whole panel body so the
  // user can drop anywhere inside the tracker, not just on an existing card.
  // Wired exactly once per mount — _render() rebuilds innerHTML but keeps
  // the body element, so re-attaching here on every render would stack
  // duplicate listeners and a single drop would fire multiple times.
  _wireBestiaryDrop(){
    const b=this._body;if(!b)return;
    if (b._bestiaryDropWired) return;
    b._bestiaryDropWired = true;
    const externalTypes = ['application/x-skt-bestiary-mid','application/x-skt-party-pi'];
    const hasExternal = e => externalTypes.some(t => e.dataTransfer.types.includes(t));
    b.addEventListener('dragover', e=>{
      if (!hasExternal(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
      b.classList.add('drop-active');
    });
    b.addEventListener('dragleave', e=>{
      // relatedTarget is what the pointer moved ONTO. Checking `e.target === b`
      // instead meant leaving the panel from over a card — which is most of
      // its area — fired dragleave on the card, failed the test, and left the
      // drop highlight stuck on until the next dragover or drop.
      if (!b.contains(e.relatedTarget)) b.classList.remove('drop-active');
    });
    b.addEventListener('drop', e=>{
      b.classList.remove('drop-active');
      const mid = e.dataTransfer.getData('application/x-skt-bestiary-mid');
      const pi  = e.dataTransfer.getData('application/x-skt-party-pi');
      if (mid){
        e.preventDefault();
        const bData = panelDefs.bestiary?._data;
        const m = bData?.monsters.find(x=>x.id===mid);
        if (!m){ showToast('Monster not found'); return; }
        // Match the source too. The bestiary saves one on every monster, and
        // without it a slug-only lookup drops a different book's stat block
        // into combat for any of the 273 colliding pairs — see sktFindMonster.
        const entry = (_5eLoaded ? sktFindMonster(m.slug, m.source) : null);
        // …with the bestiary card's own HP and AC (Edit HP / AC / CR — an
        // elite goblin): they never reached the fight.
        if (entry) this.addMonster(Object.assign({}, entry, m.hp != null && !isNaN(+m.hp) ? { hp: +m.hp } : {}, m.ac != null && !isNaN(+m.ac) ? { ac: +m.ac } : {}));
        else       this.addMonster({name:m.name, hp:m.hp||10, ac:m.ac||10, dex:10, _img:m.img||null});
      } else if (pi !== ''){
        e.preventDefault();
        const idx = parseInt(pi);
        // A malformed payload used to reach _addPartyToCombat as NaN, where
        // state.party[NaN] is undefined and the very next line reads p.id.
        if (Number.isInteger(idx) && state.party[idx]) this._addPartyToCombat(idx);
      }
    });
  },

  _addPartyToCombat(pi){
    const p=state.party[pi];
    if(state.combatants.find(c=>c.isPC&&c.id===p.id)){showToast(p.name+' already in combat');return;}
    const dexMod = (p.abilities && typeof p.abilities.dex === 'number') ? Math.floor((p.abilities.dex - 10)/2) : null;
    const initBonus = (typeof p.init === 'number' ? p.init : null) ?? dexMod ?? 0;
    // The character's conditions come with them. They started the fight with
    // none, so a character poisoned before it began showed no chip here and
    // was attacked as if healthy. The combat slot holds them from now on
    // (party._toggleCondition writes there while there is one).
    const carried = Array.isArray(p.conditions) ? p.conditions.slice() : [];
    if (carried.length) p.conditions = [];
    state.combatants.push({id:p.id,name:p.name,isPC:true,cls:p.cls||'fighter',hp:p.hp,hpMax:p.hpMax,ac:p.ac,initBonus,initiative:p.init||0,conditions:carried});
    if(!state.combatRound) state.combatRound=1;
    save();this._render();
  },

  _removeFromCombatById(id){
    const i=state.combatants.findIndex(c=>c.id===id);
    if(i>=0){this._removeCombatantAt(i);save();this._render();}
  },

  // "＋ Add": the same three ways in as Turn View's Add row.
  _openAddMenu(anchor){
    const r = anchor ? anchor.getBoundingClientRect() : { left: 100, bottom: 100 };
    const inFight = new Set(state.combatants.map(c => c.id));
    const items = [{ label: '🐾 Monsters…', onClick: () => this._openMonsterPicker() }];
    // The party, all at once: a fight's start was one trip to this menu
    // for each of them.
    const out = state.party.map((p, pi) => (!p.foe && !inFight.has(p.id)) ? pi : -1).filter(pi => pi >= 0);
    // (one who's away is still there to add by name, not with the party)
    const whole = out.filter(pi => sktWithParty(state.party[pi]));
    if (whole.length > 1) items.push({ label: '＋ The whole party (' + whole.length + ')', onClick: () => { whole.forEach(pi => { if (state.party[pi] && !state.combatants.some(c => c.isPC && c.id === state.party[pi].id)) this._addPartyToCombat(pi); }); showToast(out.length + ' joined the fight'); } });
    out.forEach(pi => items.push({ label: '＋ ' + state.party[pi].name + (state.party[pi].away ? ' (away)' : ''), onClick: () => this._addPartyToCombat(pi) }));
    items.push({ label: '＋ Other — no stat block…', onClick: () => this._addPrompt() });
    if (typeof showContextMenu === 'function') showContextMenu(r.left, r.bottom + 4, items);
  },

  _addPrompt(){
    showModal('⚔ Add Combatant',[
      {id:'name',  label:'Name',       type:'text',   value:'',  placeholder:'Bandit, Ogre...'},
      {id:'hp',    label:'HP',         type:'number', value:20,  min:1},
      {id:'ac',    label:'AC',         type:'number', value:12,  min:1},
      {id:'init',  label:'Initiative', type:'number', value:0},
    ],'Add to combat').then(r=>{
      if(!r||!String(r.name||'').trim())return;
      // As typed, these went in raw: HP −5 made a maximum of −5, a blank
      // initiative a string the sort and the turn order compared as text.
      const n = (v, d) => { const x = parseInt(v, 10); return isNaN(x) ? d : x; };
      const hp = Math.max(1, n(r.hp, 1)), ac = n(r.ac, 0) > 0 ? n(r.ac, 0) : 10;
      state.combatants.push({id:uid(),name:String(r.name).trim(),isPC:false,cls:'enemy',hp,hpMax:hp,ac,initBonus:0,initiative:n(r.init, 0),conditions:[]});
      if(!state.combatRound) state.combatRound=1;
      save();this._render();
    });
  },

  // The shared monster picker (js/features/monster-picker.js), adding
  // straight into the fight — as many as asked, each with its own number.
  _openMonsterPicker(){
    if (typeof sktPickMonster !== 'function') return;
    sktPickMonster({
      title: 'Add monsters to the fight', action: 'Add to combat', scope: 'encounter', count: true,
      onPick: (d, n) => {
        for (let k = 0; k < n; k++) this.addMonster(d);
        return 'Added ' + (n > 1 ? n + ' × ' : '') + d.name + ' to the fight';
      },
    });
  },

  _remove(i){this._removeCombatantAt(i);save();this._render();},

  // Members of a same-named group: "Goblin", or anything the group renamed to
  // "Goblin 1" / "Goblin 2" and stamped with baseName.
  _inGroup(base){ return x => x.baseName === base || x.name === base; },

  // Lowest unused "<base> N" suffix. Counting the group and adding one
  // collides the moment anything is removed from the middle: from
  // Goblin 1/3/4 it proposes 4 again, and the group card labels its HP rows by
  // name, so the DM gets two identical rows with no way to tell them apart.
  // Taking the lowest free number also reuses the gaps left by casualties.
  // Shared by _duplicate and addMonster — the two had the same bug, and fixing
  // only the first one left the more common path (adding another of the same
  // monster from the picker) still broken.
  _nextGroupSuffix(base){
    const taken = new Set(state.combatants.filter(this._inGroup(base)).map(x => {
      const m = String(x.name || '').match(/\s(\d+)$/);
      return m ? parseInt(m[1]) : 1;
    }));
    let n = 1;
    while (taken.has(n)) n++;
    return n;
  },

  // On the SECOND member, retroactively number the first so the group reads
  // "Goblin 1 / Goblin 2" rather than "Goblin / Goblin 2".
  _numberFirstOfGroup(base){
    const members = state.combatants.filter(this._inGroup(base));
    if (members.length !== 1) return;
    const oi = state.combatants.findIndex(this._inGroup(base));
    if (oi < 0) return;
    // Only a bare "Goblin" becomes "Goblin 1"; one already numbered keeps it.
    const o = state.combatants[oi];
    state.combatants[oi] = {...o, name: o.name === base ? base + ' 1' : o.name, baseName: base};
  },

  // Duplicate a monster card. Re-uses the same baseName logic addMonster
  // uses so a second Goblin becomes "Goblin 2" (and the original gets
  // renamed to "Goblin 1" so the group is unambiguous).
  _duplicate(i){
    const c = state.combatants[i]; if (!c || c.isPC) return;
    // The group's name is the creature's name WITHOUT a trailing number. A
    // card named "hill giant 1" by hand used the whole name, and its copy
    // became "hill giant 1 1".
    const base = c.baseName || String(c.name || '').replace(/\s+\d+$/, '') || c.name;
    if (!c.baseName) state.combatants[i] = {...c, baseName: base};
    this._numberFirstOfGroup(base);
    state.combatants.splice(i+1, 0, {
      ...c,
      id: uid(),
      name: base + ' ' + this._nextGroupSuffix(base),
      baseName: base,
      hp: c.hpMax || c.hp,
      conditions: [],
      // Fresh legendary pool on the duplicate — the original's spent count
      // shouldn't carry over to the new instance.
      legendaryUsed: c.legendaryMax ? 0 : c.legendaryUsed,
    });
    save(); this._render();
  },

  // Everything that happens when the initiative order wraps. Split out of
  // _nextTurn because removing the last combatant in the order also ends the
  // round, and that path used to skip all of it.
  _startRound(round){
    state.combatRound = round;
    this._lairDue = null;
    this._log('— Round ' + round + ' —');
    // Legendary actions do NOT refresh here — see _refreshTurnEconomy, same
    // reasoning as reactions below. The round tick was said to be equivalent
    // for a solo legendary creature, but that only holds if the creature also
    // has the highest initiative. A dragon at initiative 12 in a party that
    // rolls 20 and 15 spends its three legendary actions before its own turn
    // ever arrives, and then gets nothing back until the top of the next
    // round — the rule is "regains at the START OF ITS TURN", so it should be
    // holding three again for the rest of the round. The round tick
    // under-granted them to every legendary creature that isn't first.
    //
    // Reactions don't refresh here either. Doing it on the round tick
    // refunded a reaction spent between the tick and the creature's own turn,
    // which was an invisible approximation while reactions were a toggle and
    // a visible one now that the Turn View offers them by name and spends
    // real resources for them.
    // Tick down buff durations. A buff at rounds==0 expires after this
    // round's start — drop it. Negative/undefined durations are permanent
    // (until manually removed) and don't tick.
    // Rage runs on the same clock as buffs: 1 minute, so 10 rounds. Ticked
    // here rather than in the party panel because rounds only exist in combat
    // — outside it a rage has no clock and stays up until it's ended by hand,
    // by a rest, or by dropping to 0.
    //
    // Only PCs who are actually in this fight tick. A barbarian raging in the
    // party tracker but not added to the tracker isn't in the initiative
    // order, and counting down their rage from rounds they aren't taking part
    // in would be wrong.
    let ragePartyTouched = false;
    state.combatants.forEach(cb => {
      if (!cb.isPC) return;
      const pi = state.party.findIndex(p => p.id === cb.id);
      const p = pi >= 0 ? state.party[pi] : null;
      if (!p || !p.rage || p.rageRounds == null) return;
      const left = p.rageRounds - 1;
      if (left <= 0){
        p.rage = false; p.rageRounds = null;
        this._log(`${p.name} — the rage ends (1 minute)`);
        showToast(`💢 ${p.name}'s rage ends`);
      } else {
        p.rageRounds = left;
      }
      ragePartyTouched = true;
    });

    let partyTouched = ragePartyTouched;
    state.combatants.forEach((c, ci) => {
      if (!Array.isArray(c.buffs) || !c.buffs.length) return;
      const next = [], expired = [];
      for (const bf of c.buffs){
        if (bf.rounds == null || bf.rounds < 0) { next.push(bf); continue; }
        // rounds is "ticks remaining". rounds<=1 → expires at THIS round
        // tick. rounds>1 → decrement and keep.
        if (bf.rounds <= 1){ expired.push(bf); continue; }
        next.push({...bf, rounds: bf.rounds - 1});
      }
      // Trim the list BEFORE reversing any deltas: _applyBuffDelta replaces
      // the combatant object, so the old code's `c.buffs = next` at the end
      // would have written to an orphan once expiry stopped mutating in place.
      state.combatants[ci] = {...c, buffs: next};
      expired.forEach(bf => {
        this._log(`${c.name} — buff "${bf.label||'buff'}" expired`);
        // Reverse the AC/HP delta on expiry so it mirrors a manual ×-click.
        if (this._applyBuffDelta(ci, bf, -1)) partyTouched = true;
      });
    });
    if (partyTouched) panelDefs.party?._render?.();
  },

  // Add to a PC's death saves and apply the two transitions that follow.
  // The pip row in this panel toggles one specific pip; the Turn View rolls a
  // d20 and adds one or two. Both end in the same stabilise-at-3-successes and
  // die-at-3-failures rules, and those rules are the part that must not be
  // written twice — see the 'death-save' handler for the toggle semantics.
  // Returns 'stable', 'dead', or null.
  _addDeathSave(id, kind, n){
    const i = state.combatants.findIndex(c => c.id === id);
    const c = state.combatants[i];
    if (!c || c.dead) return null;
    const ds = {...(c.deathSaves || {success:0, fail:0})};
    ds[kind] = Math.max(0, Math.min(3, (ds[kind] || 0) + n));
    state.combatants[i] = {...c, deathSaves: ds};
    if (ds.success >= 3){
      state.combatants[i] = {...state.combatants[i], deathSaves: null, stable: true};
      return 'stable';
    }
    if (ds.fail >= 3){
      state.combatants[i] = {...state.combatants[i], deathSaves: null, dead: true};
      return 'dead';
    }
    return null;
  },

  // 5e: a creature gets its action, bonus action and reaction back at the
  // start of its OWN turn, not on a shared round tick. Every path that changes
  // whose turn it is comes through here so they can't drift. Dodging ends here
  // too — it lasts "until the start of your next turn", which is this moment.
  _refreshTurnEconomy(id){
    const c = state.combatants.find(x => x.id === id);
    if (!c) return;
    // "Once per turn" (Sneak Attack) means once on each turn, anyone's: a
    // rogue's reaction attack on an enemy's turn can sneak attack again. So
    // every character's once-a-turn tracker comes back as any turn begins;
    // nothing did, and a marked Sneak Attack stayed spent until a rest.
    for (const p of state.party || []) for (const r of (p && p.resources) || []) if (r.recharge === 'turn' && (r.current || 0) < (r.max || 1)) r.current = r.max || 1;
    c.reactionUsed = false;
    // Sap lasts "before the start of your next turn": the sapper's turn begins.
    (state.combatants || []).forEach(x => { if (x.zealous && x.zealous.by === id) x.zealous = undefined; });
    // A frost giant's War Cry: advantage on attack rolls until the start of its next turn.
    (state.combatants || []).forEach(x => { if (x.warCry && x.warCry.by === id) x.warCry = undefined; });
    // A monster's Reckless lasts until the start of its next turn.
    if (c.reckless) c.reckless = undefined;
    // Ancestral Protectors lasts until the start of the guardian's next turn.
    (state.combatants || []).forEach(x => { if (x.ancestral && x.ancestral.by === id) x.ancestral = undefined; });
    (state.combatants || []).forEach(x => { if (x.sapped && x.sapped.by === id) x.sapped = undefined; if (x.slowed && x.slowed.by === id) x.slowed = undefined; if (x.distracted && x.distracted.by === id && !x.distracted.left) x.distracted = undefined; });
    c.actionUsed = false;
    c.bonusUsed = false;
    c.dodging = false;
    // A Dash is for the turn it was taken in. (The feet walked are kept on the
    // token, keyed by turn, so they start over by themselves.)
    c.dashes = 0;
    // Standing up from prone cost half its Speed — this turn's movement.
    c.stood = 0;
    c.aimed = null;
    // A readied action is held "until the start of your next turn".
    c.readied = null;
    // A Help given last turn lapses now, used or not.
    c.helping = null;
    // Normally already cleared by _endTurnEconomy when this creature's
    // previous turn ended. Cleared again here so a skipped turn, a
    // reordered initiative or a restore cannot leave it stuck on.
    c.disengaged = false;
    // A harvester devil's Diabolic Ward, suppressed by its attack roll "until the start of its next turn".
    c.dispAtk = undefined;
    // "The creature regains spent legendary actions at the start of its
    // turn." Same moment as the rest of its economy, so the same place.
    if (c.legendaryMax) c.legendaryUsed = 0;
    // (and the ones it can take only once between its turns are back)
    c.legOnce = undefined;
    this._tickCondTimers(c, 'start');
    this._tickByTimers(c, 'start');
    this._grappleDots(c);
    this._zoneTurn(c, 'start');
    // A Shield cast through the Turn View on someone without a sheet switch
    // for it: its +5 ends now.
    if (c.shieldAc){ c.ac = Math.max(0, (+c.ac || 0) - c.shieldAc); c.shieldAc = undefined; }
    this._heroicTemp(c);
    if (c.isPC){
      const p = typeof _findPartyMemberForCombatant === 'function' ? state.party[_findPartyMemberForCombatant(c)] : null;
      this._turnStartFeatures(c, p);
      if (p && p.active && (p.active['Reckless Attack'] || p.active.Shield)){
        const a = Object.assign({}, p.active); delete a['Reckless Attack']; delete a.Shield;
        p.active = Object.keys(a).length ? a : null;
      }
    }
  },

  // Heroism: "gains Temporary Hit Points equal to your spellcasting ability
  // modifier at the start of each of its turns" (they don't add up).
  _heroicTemp(c){
    const n = sktInState(c, 'Heroic') ? +(((c.condTimers || {}).Heroic || {}).mod) || 0 : 0; if (!(n > 0)) return;
    const p = c.isPC ? state.party.find(x => x.id === c.id) : null, r = p || c; if ((+r.tempHp || 0) >= n) return;
    r.tempHp = n; this._log(c.name + ' — Heroism: ' + n + ' temporary hit points');
    if (typeof showToast === 'function') showToast(c.name + ' — Heroism: ' + n + ' temporary hit points');
  },
  // Haste over, however it went: "a wave of lethargy" until the end of its
  // next turn (2024: Incapacitated and Speed 0; 2014: no moving or acting).
  _lethargy(c, ended){
    if (!c || !(ended || []).includes('Hasted') || !((c.hp || 0) > 0)) return;
    const on = ['Lethargic'].concat(((state.settings && state.settings.builderEdition) || '2024') === '2014' ? [] : ['Incapacitated']), T = Object.assign({}, c.condTimers);
    const t = { kind: 'end-next', setRound: state.combatRound || 0, setActive: state.activeCombatantId || null };
    on.forEach(k => { if (!(c.conditions || []).includes(k)) T[k] = Object.assign({}, t, k === 'Lethargic' ? {} : { with: 'Lethargic' }); });
    c.conditions = [...new Set((c.conditions || []).concat(on))]; c.condTimers = T;
    this._log(c.name + ' — a wave of lethargy: it can’t move or act until the end of its next turn');
  },
  // What a character's features do as their turn starts, in a fight: a
  // Champion's Survivor (bloodied and still up: 5 + CON back), Elder
  // Champion while it is on (10 back), and Heroic Warrior (Heroic
  // Inspiration, if they haven't one). Each was a line on the sheet that
  // nobody applied.
  _turnStartFeatures(c, p){
    if (!c || !p || !p.sheet) return;
    const has = n => (p.sheet.featureList || []).some(f => f && f.name === n && !f.info);
    const said = [];
    if (has('Survivor') && (c.hp || 0) > 0 && (c.hp || 0) <= Math.floor((c.hpMax || 0) / 2)){
      const n = Math.max(0, 5 + Math.floor((((p.abilities || {}).con || 10) - 10) / 2)), i = state.combatants.indexOf(c), was = c.hp || 0;
      if (n && i >= 0){ this._applyHpDelta(i, n, null); said.push('Survivor: +' + Math.max(0, ((state.combatants[i] || c).hp || 0) - was) + ' hit points'); }
    }
    // (the heal can write a new party record: the one there now)
    p = (state.party || []).find(x => x && x.id === p.id) || p;
    // Elder Champion, while it is on: "At the start of each of your turns,
    // you regain 10 hit points."
    if ((p.active || {})['Elder Champion']){
      const i = state.combatants.indexOf(c), cc = state.combatants[i] || c, was = +cc.hp || 0;
      if (i >= 0 && was < (+cc.hpMax || 0)){ this._applyHpDelta(i, 10, null); said.push('Elder Champion: +' + Math.max(0, ((state.combatants[i] || c).hp || 0) - was) + ' hit points'); }
      p = (state.party || []).find(x => x && x.id === p.id) || p;
    }
    if (has('Heroic Warrior') && !p.inspiration){ p.inspiration = true; said.push('Heroic Warrior: Heroic Inspiration'); }
    if (!said.length) return;
    const TV = panelDefs.turnview;
    if (TV && Array.isArray(TV._log)) TV._log.unshift('<strong>' + esc(c.name) + '</strong> — ' + esc(said.join(' · ')));
    if (typeof showToast === 'function') showToast(c.name + ' — ' + said.join(' · '));
  },

  // Dodge lasts "until the start of your next turn", so it is cleared when
  // that turn begins. Disengage lasts only "until the end of your turn",
  // so it has to be cleared as the turn is left — otherwise a creature
  // that disengaged, then got shoved during somebody else's turn, would
  // still walk away free.
  _endTurnEconomy(id){
    const c = state.combatants.find(x => x.id === id);
    if (c) c.disengaged = false;
    // Surprise lasts until the end of its first turn.
    if (c && c.surprised) c.surprised = undefined;
    // Vex lasts "before the end of your next turn": this turn's end, then the next.
    if (c && c.vex){ c.vex.left = (c.vex.left || 1) - 1; if (c.vex.left <= 0) c.vex = undefined; }
    // A displacer beast's Displacement, disrupted by a hit "until the end of its next turn".
    if (c && c.dispOff){ c.dispOff.left = (c.dispOff.left || 1) - 1; if (c.dispOff.left <= 0) c.dispOff = undefined; }
    // Damage that comes at the end of a turn: a 2024 toad's acid "at the end
    // of each of the toad's turns" (_grappleDots).
    if (c) this._grappleDots(c, 'end');
    if (c) this._zoneTurn(c, 'end');
    // Aversion to Fire: "until the end of its next turn".
    if (c && c.averse){ c.averse.left = (c.averse.left || 1) - 1; if (c.averse.left <= 0) c.averse = undefined; }
    // Vicious Mockery's disadvantage lasts "before the end of its next turn".
    if (c && c.mocked) c.mocked = undefined;
    // A slowing hit that lasts "until the end of its next turn" (or the attacker's).
    (state.combatants || []).forEach(x => { if (x && x.slowed && x.slowed.endBy === id){ x.slowed.left = (x.slowed.left || 1) - 1; if (x.slowed.left <= 0) x.slowed = undefined; } });
    // Guiding Bolt's light: "before the end of your next turn".
    (state.combatants || []).forEach(x => { if (x && x.distracted && x.distracted.left && x.distracted.by === id){ x.distracted.left -= 1; if (x.distracted.left <= 0) x.distracted = undefined; } });
    // Starry Wisp's outline lasts "until the end of your next turn": the caster's.
    (state.combatants || []).forEach(x => { if (x && x.outlined && x.outlined.by === id){ x.outlined.left = (x.outlined.left || 1) - 1; if (x.outlined.left <= 0) x.outlined = undefined; } });
    if (c) this._tickCondTimers(c, 'end');
    if (c) this._tickByTimers(c, 'end');
    if (c && c.isPC) this._turnEndFeatures(c);
    if (c) this._regurgCheck(c);
  },
  // "If the behir takes 30 damage or more on a single turn from a creature
  // inside it, the behir must succeed on a DC 14 Constitution saving throw at
  // the end of that turn or regurgitate all swallowed creatures, which fall
  // prone": what the swallowed creature (whose turn it is) dealt it, counted…
  _noteInsideHit(g, n){
    const a = (state.combatants || []).find(x => x && x.id === state.activeCombatantId);
    const sb = a && a.swallowedBy;
    if (!sb || sb.id !== g.id || sb.verb || sb.dead || !sb.regurg) return;
    const was = g.insideHit && g.insideHit.by === a.id && g.insideHit.round === state.combatRound ? g.insideHit.dmg : 0;
    g.insideHit = { by: a.id, round: state.combatRound, dmg: was + n };
  },
  // …and, as its turn ends, the swallower's save: a card (rolled, or the table's).
  _regurgCheck(c){
    (state.combatants || []).forEach(g => {
      const h = g && g.insideHit; if (!h || h.by !== c.id) return;
      g.insideHit = undefined;
      const inside = (state.combatants || []).filter(o => o && o.swallowedBy && o.swallowedBy.id === g.id && !o.swallowedBy.dead && !o.swallowedBy.verb);
      const r = inside.length && inside[0].swallowedBy.regurg;
      if (!r || h.dmg < r.dmg || g.dead || (g.hp || 0) <= 0) return;
      this._condSaves = (this._condSaves || []).filter(q => !(q.regurg && q.cid === g.id));
      this._condSaves.push({ k: (typeof uid === 'function' ? uid() : String(Date.now()) + g.id), cid: g.id, ab: 'con', dc: r.dc, regurg: { dmg: h.dmg, min: r.dmg, by: c.name } });
      this._log(g.name + ' took ' + h.dmg + ' damage from ' + c.name + ', inside it: a DC ' + r.dc + ' Constitution save, or it regurgitates');
      setTimeout(() => this._renderCondSaves(), 0);
    });
  },
  // What a character's features do as their turn ends, in a fight: Protective
  // Spirit (Oath of Redemption) — "you regain hit points equal to 1d6 + half
  // your paladin level if you end your turn in combat with fewer than half of
  // your hit points remaining and you aren't incapacitated". A card beside the
  // end-of-turn saves: rolled here, or the player's own d6. It was a note.
  _turnEndFeatures(c){
    const p = (state.party || []).find(x => x && x.id === c.id); if (!p || !p.sheet) return;
    if (!(p.sheet.featureList || []).some(f => f && f.name === 'Protective Spirit' && !f.info)) return;
    const hp = +c.hp || 0, max = +c.hpMax || 0;
    const INC = ['incapacitated', 'paralyzed', 'petrified', 'stunned', 'unconscious'];
    if (!(hp > 0) || !(hp < max / 2) || (c.conditions || []).some(x => INC.includes(String(x).toLowerCase()))) return;
    const lvl = ((p.sheet.classLevels || []).find(x => x && x.cls === 'paladin') || {}).level || +p.level || 1;
    this._condSaves = (this._condSaves || []).filter(q => !(q.cid === c.id && q.heal));
    this._condSaves.push({ k: (typeof uid === 'function' ? uid() : String(Date.now())), cid: c.id, cond: '__heal', heal: { name: 'Protective Spirit', die: '1d6', plus: Math.floor(lvl / 2) } });
    setTimeout(() => this._renderCondSaves(), 0);
  },

  // ─── Regeneration ─────────────────────────────────────────────────────────
  // "The troll regains 10 hit points at the start of its turn. If the troll
  // takes acid or fire damage, this trait doesn't function at the start of
  // the troll's next turn." Applied as its turn begins (only going forward,
  // never stepping back); the damage that hampers it is noted as it lands.
  // What only the table can judge — sunlight, a spell, a silvered weapon — is
  // said in the log rather than guessed.
  _regenCache: new WeakMap(),
  _regenFor(c){
    const raw = c && !c.isPC && ((this.statBlockFor(c) || {})._raw);
    if (!raw || typeof sktRegenOf !== 'function') return null;
    if (!this._regenCache.has(raw)) this._regenCache.set(raw, sktRegenOf(raw));
    return this._regenCache.get(raw);
  },
  // Sunlight Hypersensitivity → { name, dmg, dis } (sktSunHyperOf) or null.
  _sunHyper(c){
    const raw = c && !c.isPC && ((this.statBlockFor(c) || {})._raw);
    return raw && typeof sktSunHyperOf === 'function' ? sktSunHyperOf(raw) : null;
  },
  // Its turn starting in the scene's sunlight (the Turn View's In sunlight
  // switch): the radiant damage it takes.
  _sunStart(id){
    if (!state.combatSunlight) return;
    const i = state.combatants.findIndex(x => x.id === id), c = state.combatants[i];
    if (!c || c.isPC || c.dead) return;
    const h = this._sunHyper(c); if (!h || !h.dmg) return;
    this._log(`${c.name} starts its turn in sunlight — ${h.dmg} radiant (${h.name})`);
    this._applyHpDelta(i, -h.dmg, 'radiant');
  },
  _noteRegenHamper(c, dmgType){
    const r = this._regenFor(c); if (!r) return;
    const t = String(dmgType || '').toLowerCase();
    if (r.types.includes(t) || (r.magic && this._lastAtkProp === 'magical') || (r.crit && this._lastAtkCrit)) c.regenHampered = true;
  },
  _regenerate(id){
    const c = state.combatants.find(x => x.id === id); if (!c || c.isPC) return;
    const r = this._regenFor(c); if (!r) return;
    const hampered = !!c.regenHampered; c.regenHampered = false;
    const hp = +c.hp || 0, max = +c.hpMax || 0;
    if (r.needHp && hp <= 0) return;
    if (r.bloodied && !(hp <= max / 2)) return;
    // ("isn't in sunlight": not while the scene's In sunlight switch is on)
    if (state.combatSunlight && /\bisn'?t in [^;]*\bsunlight\b/i.test(r.ifText || '')){ this._log(`${c.name} doesn't regenerate (${r.name}) — it's in sunlight`); return; }
    const amt = hampered ? r.reduced : r.hp;
    const by = [r.types.length && r.types.join(' or ') + ' damage', r.magic && 'a magic weapon', r.crit && 'a critical hit'].filter(Boolean).join(', ');
    if (hampered && !amt){
      this._log(`${c.name}'s ${r.name} doesn't work this turn — it took ${by || 'the damage that stops it'}`);
      if (hp <= 0 && r.atZero){
        // Dead for good: it doesn't get back up on a later turn.
        c.dead = true;
        this._log(`${c.name} starts its turn at 0 hit points and doesn't regenerate: it dies`);
        if (typeof showToast === 'function') showToast(`💀 ${c.name} dies — it couldn't regenerate`, { alert: true });
      }
      return;
    }
    if (!(max > 0) || hp >= max) return;
    const gain = Math.min(amt, max - hp);
    c.hp = hp + gain;
    const manual = [r.spell && 'a spell', r.silver && 'a silvered weapon'].filter(Boolean);
    this._log(`${c.name} regenerates ${gain} HP (${r.name}${hampered ? ', hampered' : ''})`
      + (r.ifText ? ` — ${r.ifText}` : '') + (manual.length ? ` — not if it took damage from ${manual.join(' or ')}` : ''));
    if (hp <= 0 && typeof showToast === 'function') showToast(`${c.name} regenerates — back up at ${c.hp} HP`, { alert: true });
  },

  // A monster's concentration save, rolled: kept, or the spell ends.
  _rollConcFor(id, dc, spell){
    const c = state.combatants.find(x => x.id === id);
    if (!c || c.isPC || !c.concentration || (spell && c.concentration !== spell)) return null;
    const sv = this.rollSave(c, 'con', dc, {});
    const what = c.concentration;
    if (sv.passed){
      this._log(`${c.name} keeps concentrating on ${what} (CON ${sv.auto ? sv.detail : sv.total + ' vs DC ' + dc + ': ' + sv.detail})`);
      showToast(`🌀 ${c.name} keeps ${what} — ${sv.total} vs DC ${dc}`);
    } else {
      c.concentration = null;
      this._log(`${c.name} loses concentration — ${what} ends (CON ${sv.auto ? sv.detail : sv.total + ' vs DC ' + dc + ': ' + sv.detail})`);
      showToast(`🌀 ${what} ends — ${c.name} rolled ${sv.auto ? 'an automatic failure' : sv.total + ' vs DC ' + dc}`, { alert: true });
    }
    save(); this._render(); panelDefs.turnview?._render?.();
    return sv;
  },

  _nextTurn(){
    if(!state.combatants.length){ showToast('No combatants yet'); return; }
    const id = state.activeCombatantId;
    // The turn being left ends here, so anything that lasts "until the
    // end of your turn" ends with it.
    this._endTurnEconomy(id);
    const cur = id ? state.combatants.findIndex(c => c.id === id) : -1;
    if (cur < 0){
      // Starting the fight (no one's turn yet): a monster still on the bonus it
      // came in with hasn't rolled. ▶ before Initiative (or Ask) started the
      // fight in bonus order — the Chuul at 0 first, the cultists at +1 ahead
      // of it. They roll now, and the order sorts; one the DM rolled or typed
      // keeps its number, and the characters keep theirs.
      if (!state.activeCombatantId){
        const said = this._rollInitiative({ unrolled: true, quiet: true });
        if (said.length){ this._sortByInitiative(true); showToast('🎲 Initiative — ' + said.join(', ')); }
      }
      // Either combat hasn't started, or the active combatant is no longer in
      // the list (a sync or a restore can drop it). Start at the top and leave
      // the round alone. This used to be reached by accident — findIndex
      // returned -1, +1 made it 0 — which is how removing the active creature
      // silently rewound the whole order to the first combatant.
      state.activeCombatantId = state.combatants[0].id;
      state.combatRound = Math.max(1, state.combatRound || 0);
      this._refreshTurnEconomy(state.activeCombatantId);
      this._regenerate(state.activeCombatantId); this._sunStart(state.activeCombatantId);
    } else {
      const prevInit = +state.combatants[cur].initiative || 0;
      // Past the dead: a monster at 0 HP has no turn to take (even a troll
      // regenerates only with 1 HP or more), and the DM was clicking past
      // every fallen one, every round. A character at 0 keeps theirs — it is
      // their death save.
      const n = state.combatants.length;
      let ni = cur, wrapped = false, steps = 0;
      do { ni++; if (ni >= n){ ni = 0; wrapped = true; } steps++; }
      while (steps < n && ni !== cur && this._noTurn(state.combatants[ni]));
      if (wrapped) this._startRound((state.combatRound || 1) + 1);
      state.activeCombatantId = state.combatants[ni].id;
      // Initiative count 20 falls between the last creature at 20 or above
      // and the first below it — or at the very top of a round in which
      // nobody rolled 20.
      const nextInit = +state.combatants[ni].initiative || 0;
      if ((wrapped || prevInit >= 20) && nextInit < 20) this._lairCheck();
      this._refreshTurnEconomy(state.activeCombatantId);
      this._regenerate(state.activeCombatantId); this._sunStart(state.activeCombatantId);
    }
    save();this._render();
  },

  // Remove a combatant without corrupting the turn order. Every removal path
  // funnels through here — the panel's ✕, the group card, and the party
  // panel's two "remove from combat" entry points. They previously did three
  // different things: two left `activeCombatantId` pointing at a creature that
  // no longer existed, and two reset it to combatants[0], which rewinds the
  // order to the top mid-round.
  //
  // When the removed creature was the active one its turn is over, so the turn
  // passes to whoever now occupies its slot. Falling off the end of the list
  // means the round ended with it, so the round has to tick — otherwise the
  // counter stalls forever if the last creature in the order keeps dying.
  // And they leave with them: a character still poisoned when the fight ends
  // (or when they're taken out of it) is still poisoned on their sheet. They
  // were dropped with the combat slot.
  _returnConditions(c){
    // Their buffs end with the fight: the AC and hit points come off with the
    // chip that said so (they stayed on the sheet, with nothing to take them off).
    if (c && c.isPC && (c.buffs || []).length){
      const i = state.combatants.indexOf(c), list = c.buffs;
      if (i >= 0){ state.combatants[i] = c = {...c, buffs: []}; let hit = false; list.forEach(bf => { if (this._applyBuffDelta(i, bf, -1)) hit = true; }); c = state.combatants[i]; if (hit) panelDefs.party?._render?.(); }
    }
    if (!c || !c.isPC || !(c.conditions || []).length) return;
    const p = state.party.find(x => x.id === c.id); if (!p) return;
    p.conditions = [...new Set([...(p.conditions || []), ...c.conditions])];
  },
  _removeCombatantAt(i){
    const c = state.combatants[i];
    if (!c) return;
    this._returnConditions(c);
    this._syncExtras();
    const wasActive = state.activeCombatantId === c.id;
    state.combatants.splice(i, 1);
    if (!wasActive) return;
    if (!state.combatants.length){
      state.activeCombatantId = null;
      return;
    }
    let ni = i;
    if (ni >= state.combatants.length){
      ni = 0;
      this._startRound((state.combatRound || 1) + 1);
    }
    state.activeCombatantId = state.combatants[ni].id;
    this._refreshTurnEconomy(state.activeCombatantId);
    this._regenerate(state.activeCombatantId); this._sunStart(state.activeCombatantId);
    this._log(`${c.name} removed — turn passes to ${state.combatants[ni].name}`);
  },

  // A creature with no turn to take: a monster (or any non-character) at
  // 0 HP or marked dead. Characters at 0 make death saves on their turn, and
  // a troll at 0 still has one: it "dies only if it starts its turn with 0
  // hit points and doesn't regenerate" (Regeneration that works at 0).
  _noTurn(c){
    if (!c || c.isPC || !sktRuleOn('skipDead')) return false;
    if (c.dead) return true;
    if ((c.hp || 0) > 0) return false;
    const r = this._regenFor(c);
    return !(r && r.atZero && !r.needHp);
  },

  // Step back one turn. Mirror of _nextTurn but in reverse. Crossing into
  // the previous round decrements the counter; doesn't undo buff/reaction/
  // legendary side-effects (those are state mutations, not the timeline).
  _prevTurn(){
    if (!state.combatants.length){ showToast('No combatants yet'); return; }
    const id = state.activeCombatantId;
    let round = state.combatRound || 1;
    const cur = id ? state.combatants.findIndex(c => c.id === id) : -1;
    if (cur < 0){
      // No active turn, or the active combatant is gone — go to the last one
      // and leave the round alone. Reaching this through findIndex returning
      // -1 used to fall into the wrap branch below and walk the round counter
      // backwards for no reason.
      state.activeCombatantId = state.combatants[state.combatants.length-1].id;
    } else {
      // Back past the dead too, as Next goes forward past them.
      const n = state.combatants.length;
      let pi = cur, steps = 0;
      do {
        pi--;
        if (pi < 0){
          if (round <= 1){ showToast('Already at start of round 1'); return; }
          pi = n - 1; round -= 1;
        }
        steps++;
      } while (steps < n && pi !== cur && this._noTurn(state.combatants[pi]));
      state.activeCombatantId = state.combatants[pi].id;
      state.combatRound = round;
    }
    save(); this._render();
  },

  // Roll 1d20 + initBonus for every NPC. Skips PCs entirely (their initiative
  // comes from the player's own roll at the table) and skips NPCs whose
  // initBonus is missing (caller should fix the data first). Toasts a summary.
  // opts.unrolled: only the monsters still on the bonus they came in with —
  // not one rolled already, nor one the DM typed a number for (asking the
  // players to roll rolls these: the monsters sat at +1 and sorted last).
  // opts.quiet: no toast. Returns who was rolled, as "Ogre 14".
  _rollInitiative(opts){
    opts = opts || {};
    if (!state.combatants.length){ if (!opts.quiet) showToast('No combatants yet'); return []; }
    let rolled = 0; const said = [], saidKey = {};
    // With "Group identical monsters" on, one roll for each group, as the
    // rules have it ("the DM makes one roll for an entire group of identical
    // creatures") and as its card says: they act together. Twenty goblins
    // were twenty rolls, strewn through the order under one card. (A member
    // rolling differently — surprised, invisible — rolls on its own.)
    const together = !!(state.settings && state.settings.combatGroupSimilar), shared = {};
    state.combatants.forEach((c, i) => {
      if (c.isPC) return;
      const bonus = c.initBonus || 0;
      // (a roll is never its bare bonus: d20 + bonus is at least 1 more)
      if (opts.unrolled && (+c.initiative || 0) !== bonus) return;
      // A block that rolls initiative with advantage (or disadvantage), and
      // in the 2024 rules an Invisible creature (advantage) or an
      // Incapacitated one (disadvantage).
      const mode = sktInitCondMode(c.initMode, (c.conditions || []).concat(c.surprised ? ['surprised'] : []), (state.settings && state.settings.builderEdition) || '2024');
      const key = together && c.baseName ? c.baseName + '|' + (c._source || '') + '|' + bonus + '|' + (mode || '') : null;
      let d20 = key && shared[key];
      if (!d20){
        const a = sktD(20), b2 = mode ? sktD(20) : a;
        d20 = mode === 'adv' ? Math.max(a, b2) : mode === 'dis' ? Math.min(a, b2) : a;
        if (key) shared[key] = d20;
      }
      state.combatants[i] = {...c, initiative: d20 + bonus};
      rolled++;
      // (a group once, by its name: "Goblins 12")
      if (key && saidKey[key]) return;
      if (key) saidKey[key] = 1;
      said.push((key && state.combatants.filter(x => !x.isPC && x.baseName === c.baseName).length > 1 ? c.baseName + 's' : c.name) + ' ' + (d20 + bonus));
    });
    if (!rolled){ if (!opts.quiet) showToast('No NPCs to roll for'); return []; }
    save(); this._render();
    return said;
  },

  // Sort combatants by initiative DESC, with Dex modifier as tiebreaker
  // (5e PHB ch.9: "If a tie occurs, the DM decides... or roll a d20").
  // We use Dex mod because it's the canonical tiebreaker most tables use.
  // Active combatant ID is preserved so the turn marker survives the sort.
  // `quiet` suppresses the toast and the confirmation, for callers that sort as
  // a side effect of something else the DM is already watching happen — the
  // Turn View re-sorts on every initiative edit, and a toast per keystroke
  // would bury the workspace in them.
  _sortByInitiative(quiet){
    if (!state.combatants.length){ if (!quiet) showToast('No combatants yet'); return; }
    const dexMod = c => {
      if (c.isPC){
        const p = state.party.find(pp => pp.id === c.id);
        const ab = p && p.abilities;
        return (ab && typeof ab.dex === 'number') ? Math.floor((ab.dex - 10) / 2) : 0;
      }
      // For monsters, initBonus is the stat block's initiative (the Dex mod,
      // plus proficiency on a 2024 block that has it): close enough to break a tie.
      return c.initBonus || 0;
    };
    state.combatants.sort((a, b) => {
      const di = (b.initiative || 0) - (a.initiative || 0);
      if (di !== 0) return di;
      return dexMod(b) - dexMod(a);
    });
    save(); this._render();
  },

  // Open the bestiary detail popout for a monster combatant. Looks up the
  // 5etools entry by slug — falls back to a toast if data isn't loaded.
  _openBestiaryDetail(i){
    const c = state.combatants[i];
    if (!c || c.isPC){ return; }
    if (typeof _5eData === 'undefined' || !_5eLoaded){
      showToast('5e data still loading — try again in a moment');
      return;
    }
    const entry = this.statBlockFor(c);
    if (!entry){ showToast('Stat block not found for ' + (c.baseName||c.name)); return; }
    if (typeof popOutDetail === 'function') popOutDetail(entry);
  },

  // The 5etools row a combatant came from. Prefers the slug+source recorded at
  // add time — a bare name match picks whichever book sorts first, which for
  // the 273 same-slug-different-stats pairs is a coin flip. Falls back to the
  // name (with any "Ogre 2" group suffix stripped) for combatants added before
  // the slug was stored, and for hand-typed ones.
  statBlockFor(c){
    if (!c || c.isPC) return null;
    if (typeof _5eData === 'undefined' || !_5eLoaded) return null;
    if (c._slug && typeof sktFindMonster === 'function'){
      const hit = sktFindMonster(c._slug, c._source);
      if (hit) return hit;
    }
    const cand = String(c.baseName || c.name || '').toLowerCase().trim();
    const stripped = cand.replace(/\s+\d+$/, '');
    return _5eData.find(d => d.cat === 'monster'
      && (d._n === cand || d.name.toLowerCase() === cand
          || (stripped && d.name.toLowerCase() === stripped))) || null;
  },

  // Concentration prompt — set or change the concentration spell. For PCs
  // this writes through to the party slot so both panels stay in sync.
  _promptConcentration(i){
    const c = state.combatants[i]; if (!c) return;
    // Re-resolve by id when the modal closes — see _promptAddBuff.
    const cid = c.id;
    const cur = c.isPC
      ? (state.party.find(p => p.id === c.id)?.concentration || '')
      : (c.concentration || '');
    showModal('🌀 Concentration spell — ' + c.name, [
      {id:'spell', label:'Spell name (leave blank to clear)', type:'text', value: cur, placeholder:'Bless, Hold Person, Hex…'},
    ], cur ? 'Update' : 'Concentrate').then(r => {
      if (!r) return; // cancel
      const idx = state.combatants.findIndex(x => x.id === cid);
      if (idx < 0) return;
      const trimmed = String(r.spell || '').trim();
      this._setConcentration(idx, trimmed || null);
    });
  },
  _setConcentration(i, spellName){
    const c = state.combatants[i]; if (!c) return;
    if (c.isPC){
      const pi = state.party.findIndex(p => p.id === c.id);
      if (pi >= 0) state.party[pi] = {...state.party[pi], concentration: spellName || null};
    } else {
      state.combatants[i] = {...c, concentration: spellName || null};
    }
    save(); this._render();
    // Party panel mirrors concentration; nudge it to re-render so the chip
    // updates immediately on its side.
    if (c.isPC) panelDefs.party?._render?.();
  },

  // Buff prompt — collects label / AC delta / HP delta / duration.
  // Stored on combatant as {label, ac, hp, rounds}. Duration in rounds:
  // 0 = expires at start of next round; -1 (or undefined) = permanent.
  // Apply (sign +1) or reverse (sign -1) a buff's AC/HP delta. Returns true if
  // a party slot was touched, so the caller can repaint the party panel once.
  //
  // PC stats are OWNED by the party slot: syncPartyToCombat overwrites the
  // combatant's hp/hpMax/ac on every party-side edit, so a delta written only
  // to the combatant is silently reverted the next time anything touches the
  // party. Adding a buff and removing one by hand both knew that; the timed
  // EXPIRY in _startRound did not, and reversed on the combatant alone. A
  // 10-round Bless on a PC therefore dropped the combatant's AC on schedule
  // while the party card kept the bonus forever — and the next party sync
  // pushed it back onto the combatant too, making the buff permanent.
  // One implementation now, three callers.
  _applyBuffDelta(idx, bf, sign){
    const c = state.combatants[idx];
    if (!c || !bf) return false;
    const ac = (bf.ac || 0) * sign;
    const hp = (bf.hp || 0) * sign;
    if (!ac && !hp) return false;
    const pi = c.isPC ? state.party.findIndex(p => p.id === c.id) : -1;
    if (pi >= 0){
      const p = state.party[pi];
      const newMax = Math.max(1, (p.hpMax || 0) + hp);
      state.party[pi] = {...p,
        ac: (p.ac || 0) + ac,
        hpMax: newMax,
        hp: Math.max(0, Math.min(newMax, (p.hp || 0) + hp)),
      };
      syncPartyToCombat(pi);
      return true;
    }
    const patch = {};
    if (ac) patch.ac = (c.ac || 0) + ac;
    if (hp){
      patch.hpMax = Math.max(1, (c.hpMax || c.hp || 0) + hp);
      patch.hp    = Math.max(0, Math.min(patch.hpMax, (c.hp || 0) + hp));
    }
    state.combatants[idx] = {...c, ...patch};
    return false;
  },

  _promptAddBuff(i){
    const c0 = state.combatants[i]; if (!c0) return;
    // Resolve by id when the modal closes — the list can be reordered,
    // sorted, or edited remotely while the dialog sits open, so a captured
    // index could point at a different combatant by then.
    const cid = c0.id;
    showModal('Add buff to ' + c0.name, [
      {id:'label',  label:'Name (e.g. Shield, Bless, Mage Armor)', type:'text',   value:''},
      {id:'ac',     label:'AC bonus (blank for none)',             type:'number', value:''},
      {id:'hp',     label:'HP bonus (blank for none)',             type:'number', value:''},
      {id:'rounds', label:'Duration in rounds (blank = permanent)', type:'number', value:''},
    ], 'Add buff').then(r => {
      if (!r || !String(r.label||'').trim()) return;
      const idx = state.combatants.findIndex(x => x.id === cid);
      if (idx < 0) return; // combatant removed while the modal was open
      const c = state.combatants[idx];
      const next = Array.isArray(c.buffs) ? c.buffs.slice() : [];
      const ac = r.ac === '' || r.ac == null ? 0 : (parseInt(r.ac) || 0);
      const hp = r.hp === '' || r.hp == null ? 0 : (parseInt(r.hp) || 0);
      const rounds = (r.rounds === '' || r.rounds == null) ? null : Math.max(0, parseInt(r.rounds) || 0);
      const buff = {label: String(r.label).trim(), ac, hp, rounds};
      next.push(buff);
      // Record the buff first — _applyBuffDelta replaces the combatant object,
      // so writing `buffs` afterwards would land on an orphaned copy.
      state.combatants[idx] = {...c, buffs: next};
      // Apply the AC/HP delta immediately so the visible stats reflect the
      // buff. We DON'T track an "original AC" anywhere — the DM uses the
      // buff chip's remove (×) to subtract it back manually OR re-edits AC.
      if (this._applyBuffDelta(idx, buff, +1)) panelDefs.party?._render?.();
      save(); this._render();
    });
  },

  // Append an entry to the shared combat log. Capped at 200 entries so the
  // log doesn't grow unbounded across long sessions. Persisted via the
  // normal save() path so refreshing preserves history.
  _log(text){
    if (!Array.isArray(state.combatLog)) state.combatLog = [];
    state.combatLog.push({ts: Date.now(), round: state.combatRound || 0, text: String(text)});
    if (state.combatLog.length > 200) state.combatLog = state.combatLog.slice(-200);
  },

  // Apply +/- HP to combatant `i`. Negative delta = damage; drains the PC's
  // temporary HP first (mirrored from the Party tracker) before chipping
  // into real HP. Positive delta = heal, clamped to hpMax. Mirrors to party
  // afterward so HP bars stay in sync.
  // How the current blow was delivered. _lastAtkProp carries 'magical' for
  // qualified resistances; _lastAtkCrit carries whether it was a critical hit,
  // which RAW doubles the death-save failure at 0 hp. Both are set by the
  // Turn View around its damage loops and restored in a
  // `finally`, so at rest a blow reads as an ordinary, nonmagical one.
  _lastAtkCrit: false,
  // Warding Bond: whoever cast it on this creature, still up and in the
  // fight. (Switched on by hand on a sheet: the one in the party who has the
  // spell, where there is one.)
  _bondOf(c){
    const p = c && c.isPC ? (state.party || []).find(x => x.id === c.id) : null, K = 'Warding Bond';
    if (!c || !(p && p.build ? (p.active || {})[K] : (c.buffs || []).some(b => b && b.label === K))) return null;
    let by = (p || c).bondBy; const knows = q => (((q || {}).sheet || {}).spells || []).includes(K);
    if (!by && !knows(p)){ const all = (state.party || []).filter(q => q.id !== c.id && knows(q)); if (all.length === 1) by = all[0].id; }
    const s = by && by !== c.id && state.combatants.find(x => x.id === by);
    return s && !s.dead && (+s.hp || 0) > 0 ? s : null;
  },
  // …takes what it took: once for the whole of a blow. From a player's phone
  // the DM's screen does it (their record is all a phone can write).
  _bondShare(c, n){
    if (!c || !(n > 0) || this._bondNow) return '';
    if (this._bondHold){ this._bondHold[c.id] = (this._bondHold[c.id] || 0) + n; return ''; }
    const s = this._bondOf(c); if (!s) return '';
    if (document.body.classList.contains('player-mode')){
      const p = (state.party || []).find(x => x.id === c.id);
      if (p) p.bondHits = (p.bondHits || []).filter(h => h && Date.now() - h.at < 120000).concat([{ id: typeof uid === 'function' ? uid() : String(Date.now()), n, at: Date.now() }]);
      return '';
    }
    const keep = ['_lastDamageTaken', '_lastDamageNote', '_lastAtkProp', '_lastAtkCrit', '_blow'].map(k => [k, this[k]]);
    this._lastAtkProp = null; this._lastAtkCrit = false; this._blow = null; this._bondNow = true;
    try { this._applyHpDelta(state.combatants.indexOf(s), -n, null); } finally { this._bondNow = false; keep.forEach(k => { this[k[0]] = k[1]; }); }
    const said = s.name + ' takes ' + n + ' too (Warding Bond)';
    this._log(said); if (typeof showToast === 'function') showToast(said);
    return said;
  },
  // What phones sent of it, and a bond that's over: its caster down, or more
  // than 60 feet off in a fight. → true when something changed.
  _bondSweep(){
    let changed = false; const seen = this._bondSeen = this._bondSeen || new Set();
    (state.combatants || []).slice().forEach(c => {
      const p = c && c.isPC ? (state.party || []).find(x => x.id === c.id) : null;
      // (Armor of Agathys: over with its last temporary hit point)
      if (p && (p.active || {})['Armor of Agathys'] && !(+p.tempHp > 0)){
        p.active = Object.assign({}, p.active); delete p.active['Armor of Agathys']; sktStatesSyncAll(); changed = true;
        this._log(c.name + ' — Armor of Agathys ends: no temporary hit points left'); setTimeout(() => panelDefs.party?._render?.(), 0);
      }
      if (p && p.bondHits){
        const hits = p.bondHits; delete p.bondHits; changed = true;
        hits.forEach(h => { if (h && !seen.has(h.id) && Date.now() - h.at < 120000){ seen.add(h.id); this._bondShare(c, +h.n || 0); } });
      }
      const o = p || c; if (!o || !o.bondBy) return;
      const s = state.combatants.find(x => x.id === o.bondBy), V = panelDefs.turnview, ft = s && state.activeCombatantId && V && V._ftBetween ? V._ftBetween(s, c) : null;
      const why = s && (s.dead || !((+s.hp || 0) > 0)) ? s.name + ' is down' : ft != null && ft > 60 ? 'more than 60 ft from ' + s.name : '';
      if (why){ this._bondEnd(c, why); changed = true; }
    });
    return changed;
  },
  _bondEnd(c, why){
    const K = 'Warding Bond', i = state.combatants.findIndex(x => x.id === c.id), pi = c.isPC ? state.party.findIndex(x => x.id === c.id) : -1, p = state.party[pi];
    if (p && p.build){ const on = !!(p.active || {})[K]; p.active = Object.assign({}, p.active); delete p.active[K]; delete p.bondBy; sktStatesSyncAll(); syncPartyToCombat(pi); setTimeout(() => panelDefs.party?._render?.(), 0); if (!on) return; }
    else {
      const b = (state.combatants[i].buffs || []).find(x => x && x.label === K); if (p) delete p.bondBy;
      state.combatants[i] = { ...state.combatants[i], buffs: (state.combatants[i].buffs || []).filter(x => x !== b) }; delete state.combatants[i].bondBy; if (!b) return; this._applyBuffDelta(i, b, -1);
    }
    this._log(c.name + ' — Warding Bond ends (' + why + ')'); if (typeof showToast === 'function') showToast(c.name + ': Warding Bond ended — ' + why);
  },
  _applyHpDelta(i, delta, dmgType){
    const id = (state.combatants[i] || {}).id;
    if (delta > 0 && ((state.combatants[i] || {}).conditions || []).includes('Unhealing')){ const n = state.combatants[i].name; this._log(n + ' — can’t regain hit points: not healed'); if (typeof showToast === 'function') showToast(n + ' can’t regain hit points now (Unhealing)'); return; }
    // Covered in oil: "if the target takes Fire damage… an extra 5 Fire damage", once.
    if (delta < 0 && /^fire$/i.test(dmgType || '') && ((state.combatants[i] || {}).conditions || []).includes('Oiled')){ this._removeCond(i, 'Oiled'); this._log(state.combatants[i].name + ' — the oil burns: 5 more fire damage'); delta -= 5; }
    this._applyHp(i, delta, dmgType);
    if (id && delta < 0) this._bondShare(state.combatants.find(x => x.id === id), this._lastDamageTaken);
  },
  _applyHp(i, delta, dmgType){
    const c = state.combatants[i]; if (!c) return;
    let remaining = delta;
    let logParts = [];
    let typeSuffix = '';
    let concDropped = false;
    let absorbHeal = 0;
    if (delta < 0){
      // Apply 5e resist / vulnerable / immune. For PCs, we union the party
      // slot's resist/immune/vuln (DM-authored) PLUS the beast's lists when
      // wildshape is active PLUS rage's B/P/S resist for raging barbarians.
      // For monsters, we use the 5etools _raw block as before.
      const partyIdx = c.isPC ? state.party.findIndex(p => p.id === c.id) : -1;
      const partySlot = partyIdx >= 0 ? state.party[partyIdx] : null;
      const ws = (partySlot && partySlot.wildshape && partySlot.wildshape.name) ? partySlot.wildshape : null;
      // A 2024 form keeps the druid's own hit points (with temporary ones
      // on top): no beast pool to drain, though the beast's resistances apply.
      const wsPool = ws && !ws.tempModel ? ws : null;
      if (dmgType){
        const t = dmgType.toLowerCase();
        // Qualifier-aware. A plain substring test made every entry
        // unconditional, so "bludgeoning, piercing, slashing from nonmagical
        // attacks" read as immunity to all three however the blow was
        // delivered — a Werewolf shrugged off a silvered longsword.
        //
        // _lastAtkProp is written only by the Turn View, which sets it from the
        // monster's own attack and restores the previous value in a
        // `finally` (see turnview.js). The cycling chip that used to set it by
        // hand is gone, so at rest this is empty and the attack reads as plain.
        const atk = this._lastAtkProp ? { [this._lastAtkProp]: true } : {};
        const has = (arr) => sktAnyResistApplies(arr, t, atk);
        // (a resistance the blow ignores — Pyromancer's Fury's fire; immunity still holds)
        const hasR = (arr) => c._ignoreRes !== t && has(arr);
        // Some stat blocks gate a resistance on something this code cannot
        // evaluate — the lighting, the attacker's alignment, a named weapon.
        // Those are applied in full (dropping a monster's defence silently
        // would be worse) but the DM is told which condition to check, so a
        // ruling that is theirs to make does not pass as arithmetic.
        const cav = (...arrs) => {
          for (const a of arrs){
            const e = sktFirstResistApplying(a, t, atk);
            if (e){ const c = sktResistCaveat(e); if (c) return ' · check: ' + c; }
          }
          return '';
        };
        const ragingBPS = partySlot?.rage && (t === 'bludgeoning' || t === 'piercing' || t === 'slashing');
        // Inside a 2024 paladin's Aura of Warding: necrotic, psychic, radiant.
        const auraRes = c.isPC ? this._auraGrants(c).resist[t] : null;
        // Petrified: "resistance to all damage".
        const petri = (c.conditions || []).some(x => /^petrified\b/i.test(String(x)));
        const stone = sktStoneskin(c, t, this._lastAtkProp === 'magical'), bonded = (c.buffs || []).some(b => b && b.label === 'Warding Bond') ? 'Warding Bond' : '';
        // A cut taken off before resistance (Heavy Armor Master): the rules
        // apply other modifiers first, resistance after.
        let cutNote = '';
        const dr = c.isPC ? ((partySlot || {}).sheet || {}).dmgReduce : null;
        if (dr && remaining < 0 && (dr.types || []).includes(t) && !(dr.nonmagical && this._lastAtkProp === 'magical')){
          const cut = Math.min(-remaining, +dr.amount || 0);
          if (cut){ remaining += cut; cutNote = ' · −' + cut + ' ' + dr.label; }
        }
        if (c.isPC){
          if (has(partySlot?.immunities) || has(ws?.immunities)){
            remaining = 0;
            typeSuffix = ` (${dmgType} — immune${ws ? ' [beast]' : ''})` + cav(partySlot?.immunities, ws?.immunities);
          } else if (hasR(partySlot?.resistances) || hasR(ws?.resistances) || ragingBPS || petri || stone || bonded || auraRes || c._resistOnce){
            // ceil, NOT floor, and that is deliberate: `remaining` here is a
            // NEGATIVE delta, so rounding the DAMAGE down means rounding this
            // number toward zero. 21 damage resisted is Math.ceil(-21/2) = -10.
            // party.js works with a positive amount and correctly uses floor —
            // the two look inconsistent and are not.
            remaining = Math.ceil(remaining / 2);
            typeSuffix = ` (${dmgType} — ${ragingBPS ? 'rage resist' : has(ws?.resistances) ? 'beast resist' : has(partySlot?.resistances) ? 'resisted' : auraRes ? 'Aura of Warding (' + auraRes + ')' : c._resistOnce ? c._resistOnce : stone ? 'Stoneskin' : bonded || 'petrified resist'}, ½)` + cav(partySlot?.resistances, ws?.resistances);
          } else if (has(partySlot?.vulnerabilities) || has(ws?.vulnerabilities)){
            remaining = remaining * 2;
            typeSuffix = ` (${dmgType} — vulnerable, ×2${has(ws?.vulnerabilities) ? ' [beast]' : ''})` + cav(partySlot?.vulnerabilities, ws?.vulnerabilities);
          } else {
            typeSuffix = ` (${dmgType})`;
          }
          typeSuffix += cutNote;
        } else {
          // Monster path. BUG FIX (2026-07-28): this used to read
          // raw.immune / raw.resist / raw.vulnerable off `_raw`, but `_raw`
          // is the CONVERTED monster object, whose fields are named
          // damage_immunities / damage_resistances / damage_vulnerabilities.
          // Those reads were always undefined, so monster resistance,
          // immunity and vulnerability NEVER applied — every monster took
          // full damage from everything. The loader now hoists the arrays
          // onto the row as _immune/_resist/_vulnerable, which also removes
          // the synchronous `_raw` dependency from this hot path.
          let src = c;   // combatants carry their own facets once added below
          if (c._immune === undefined && c._resist === undefined && c._vulnerable === undefined
              && typeof _5eData !== 'undefined' && _5eLoaded){
            // Combatants added before facets existed (or renamed by the DM)
            // fall back to an index lookup — slug+source when it was recorded,
            // otherwise the name with any "Ogre 2" group suffix stripped.
            const idx = this.statBlockFor(c);
            if (idx) src = idx;
          }
          const absorb = this._absorbOf(c, t);
          if (absorb){
            // No damage, and that much healed (below, once the blow is logged).
            absorbHeal = Math.floor(-delta * absorb.mult);
            remaining = 0;
            typeSuffix = ` (${dmgType} — ${absorb.name}: regains ${absorbHeal})`;
          } else if (has(src._immune)){
            remaining = 0;
            typeSuffix = ` (${dmgType} — immune)` + cav(src._immune);
          } else if (hasR(src._resist) || petri || stone || bonded || c._resistOnce){
            // ceil, NOT floor, and that is deliberate: `remaining` here is a
            // NEGATIVE delta, so rounding the DAMAGE down means rounding this
            // number toward zero. 21 damage resisted is Math.ceil(-21/2) = -10.
            // party.js works with a positive amount and correctly uses floor —
            // the two look inconsistent and are not.
            remaining = Math.ceil(remaining / 2);
            typeSuffix = ` (${dmgType} — ${has(src._resist) ? 'resisted' : c._resistOnce ? c._resistOnce : stone ? 'Stoneskin' : bonded || 'petrified resist'}, ½)` + cav(src._resist);
          } else if (has(src._vulnerable)){
            remaining = remaining * 2;
            typeSuffix = ` (${dmgType} — vulnerable, ×2)` + cav(src._vulnerable);
          } else {
            typeSuffix = ` (${dmgType})`;
          }
        }
      } else if ((c.conditions || []).some(x => /^petrified\b/i.test(String(x)))){
        // Untyped damage to a petrified creature: resisted all the same.
        remaining = Math.ceil(remaining / 2);
        typeSuffix = ' (petrified resist, ½)';
      } else if (partySlot?.rage){
        // Untyped damage in rage — the resist only applies to B/P/S, so we
        // can't know without a type. Leave a hint in the log.
        typeSuffix = ' (untyped — rage applies only to B/P/S)';
      }
      // Snapshot the damage that the CREATURE "took" per 5e RAW — after
      // resist/immune/vuln math but BEFORE pool absorption. Concentration
      // saves trigger on "taking damage", and that includes damage soaked
      // by temp HP or wild-shape beast HP. Using `damageDealt` (post-
      // absorption) silently swallowed every check when the beast or temp
      // HP ate all of it.
      const damageForConc = remaining < 0 ? -remaining : 0;
      // The same figure the Turn View means by "taken": after resist,
      // immunity and vulnerability, before anything absorbs it. Hit points
      // lost is a different number whenever temporary or beast hit points
      // are in the way, and reporting that one made a hit fully soaked by
      // temp HP read as "0 taken · 40 → 40" — as though nothing happened,
      // when 12 damage was taken and 12 temp HP spent absorbing it.
      this._lastDamageTaken = damageForConc;
      // Wild Shape: damage hits the BEAST pool first. Once beast HP ≤ 0,
      // form drops and overflow continues to druid HP / temp / death-save
      // territory. Mirrors party.js _applyHpDelta beast routing.
      if (c.isPC && wsPool && remaining < 0){
        const wsHp = wsPool.hp || 0;
        if (wsHp > 0){
          const beastTook = Math.min(wsHp, -remaining);
          ws.hp = wsHp - beastTook;
          remaining += beastTook; // remaining is negative → becomes less negative
          logParts.push(beastTook + ' ' + ws.name);
          if (ws.hp <= 0){
            const beastName = ws.name;
            partySlot.wildshape = null;
            logParts.push('form drops');
            if (typeof showToast === 'function') showToast(beastName + ' form drops — ' + c.name + ' reverts', { alert: true });
          }
        }
      }
      // Damage path — temp HP next (after a beast pool): a character's on
      // its party slot, a monster's on itself.
      if (c.isPC && remaining < 0){
        if (partySlot && (partySlot.tempHp || 0) > 0){
          const drain = Math.min(partySlot.tempHp, -remaining);
          partySlot.tempHp -= drain;
          remaining += drain; // remaining is negative → becomes less negative
          if (drain) logParts.push(drain + ' temp');
        }
      } else if (!c.isPC && remaining < 0 && (c.tempHp || 0) > 0){
        const drain = Math.min(c.tempHp, -remaining);
        c.tempHp -= drain;
        remaining += drain;
        if (drain) logParts.push(drain + ' temp');
      }
      const damageDealt = remaining < 0 ? -remaining : 0;
      if (damageDealt > 0) this._noteInsideHit(c, damageDealt);
      if (remaining < 0){
        const hpBefore = c.hp || 0;
        // Clamp at 0. HP used to run negative, and the damage was invisible
        // until someone tried to heal: a PC at 5 of 20 who took 15 sat at -10,
        // so a 10-point Cure Wounds brought them to 0 rather than 10, the
        // death-save state never cleared because `c.hp > 0` stayed false, and
        // the log still read "healed 10 HP" over a character who was still
        // unconscious. RAW there is no such thing as negative hit points —
        // excess damage is discarded (except for the massive-damage rule
        // below). Same defect party.js had; see AUDIT.
        c.hp = Math.max(0, hpBefore - damageDealt);
        // Death Ward: 1 hit point instead, whatever the damage, and it's over.
        // (one that kept it up holds for the whole blow: its fire, after its
        // slashing, took an orc up by Relentless Endurance down again)
        const stood = this._blow && this._blow.id === c.id ? this._blow : {};
        if (c.hp <= 0 && hpBefore > 0 && !c.dead && stood.stood) c.hp = 1;
        else if (c.hp <= 0 && hpBefore > 0 && !c.dead && sktDeathWard(partySlot, c)){
          c.hp = 1; stood.stood = true;
          logParts.push('Death Ward: 1 HP');
          this._log(`${c.name}'s Death Ward: it stays up at 1 HP, and the spell ends`);
          if (typeof showToast === 'function') showToast(`${c.name} stays up at 1 — Death Ward, now over`, { alert: true });
        }
        // Relentless Endurance: dropped to 0 but not killed outright — 1 hit
        // point instead, its once-a-rest use spent.
        if (c.isPC && c.hp <= 0 && hpBefore > 0 && !c.dead && partySlot && typeof sktRelentless === 'function'
            && !(sktRuleOn('massive') && (c.hpMax || 0) > 0 && damageDealt - hpBefore >= (c.hpMax || 0)) && sktRelentless(partySlot)){
          c.hp = 1; stood.stood = true;
          logParts.push('Relentless Endurance: 1 HP');
          this._log(`${c.name}'s Relentless Endurance: it stays up at 1 HP`);
          if (typeof showToast === 'function') showToast(`${c.name} stays up — Relentless Endurance`, { alert: true });
        }
        // A zombie's Undead Fortitude: brought to 0 by anything but radiant
        // damage or a critical hit, a CON save (DC 5 + the damage taken)
        // leaves it at 1. One save for the whole blow (_blow, set by the Turn
        // View around a hit's parts): a save made holds against its other parts.
        if (!c.isPC && c.hp <= 0 && hpBefore > 0 && !c.dead && this._hasTrait(c, /^Undead Fortitude\b/i)){
          const blow = this._blow && this._blow.id === c.id ? this._blow : null;
          const radiant = String(dmgType || '').toLowerCase() === 'radiant' || !!(blow && blow.radiant);
          if (blow && blow.saved) c.hp = 1;
          else if (!radiant && !this._lastAtkCrit){
            const dc = 5 + (blow ? blow.total : damageDealt), sv = this.rollSave(c, 'con', dc, {});
            const how = sv.auto ? sv.detail : sv.total + ' vs DC ' + dc + ' (' + sv.detail + ')';
            if (sv.passed){
              c.hp = 1; if (blow) blow.saved = true;
              logParts.push('Undead Fortitude: 1 HP');
              this._log(`${c.name}'s Undead Fortitude — CON ${how}: it stays up at 1 HP`);
              if (typeof showToast === 'function') showToast(`🧟 ${c.name} stays up — Undead Fortitude, CON ${sv.total} vs DC ${dc}`, { alert: true });
            } else this._log(`${c.name}'s Undead Fortitude — CON ${how}: it drops`);
          } else this._log(`${c.name}'s Undead Fortitude doesn't help — ${radiant ? 'radiant damage' : 'a critical hit'}`);
        }
        // A troll burned: no Regeneration at the start of its next turn.
        if (!c.isPC && damageDealt > 0) this._noteRegenHamper(c, dmgType);
        logParts.push(damageDealt + ' HP');
        // PC dropped to 0, or took damage while already there:
        //   • Already dead → stays dead, no death-save state changes.
        //   • Massive damage → instant death (see below).
        //   • Stable but downed → un-stabilize and record one failure.
        //   • Already at 0 → one more failed death save, per RAW.
        //   • Freshly dropped to 0 → start fresh saves at {0, 0}. Falling
        //     unconscious is not itself a failure.
        if (c.isPC && c.hp <= 0 && !c.dead){
          // PHB: "if damage reduces you to 0 hit points and there is damage
          // remaining, you die instantly if the remaining damage equals or
          // exceeds your hit point maximum." The overflow is measured after
          // temp HP and the wild-shape pool have absorbed their share, which
          // is why this is computed here and not off the raw delta.
          const overflow = damageDealt - Math.max(0, hpBefore);
          const cap = c.hpMax || 0;
          if (cap > 0 && overflow >= cap && sktRuleOn('massive')){
            c.deathSaves = null; c.stable = false; c.dead = true;
            this._log(`${c.name} — massive damage (${overflow} past 0 vs ${cap} max): dies instantly`);
            showToast(`💀 ${c.name} dies instantly — massive damage`, { alert: true });
          } else if (c.stable){
            c.stable = false;
            c.deathSaves = {success:0, fail: this._lastAtkCrit ? 2 : 1};
          } else if (hpBefore <= 0){
            // Damage to a creature already at 0 costs a death save. This used
            // to do nothing on the theory that the DM was mid-roll clicking
            // pips, which quietly made a downed PC the safest place on the
            // battlefield — the stable branch right above already charges a
            // failure for the same event.
            // PHB: "If you take any damage while you have 0 hit points, you
            // suffer a death saving throw failure. If the damage is from a
            // critical hit, you suffer two failures instead." Only the first
            // half of that was here, which is the same shape as the bug the
            // comment above describes — a downed PC being safer than RAW.
            const ds = {...(c.deathSaves || {success:0, fail:0})};
            ds.fail = Math.min(3, (ds.fail || 0) + (this._lastAtkCrit ? 2 : 1));
            if (ds.fail >= 3){
              c.deathSaves = null; c.dead = true;
              this._log(`${c.name} — third failed death save: dies`);
              showToast(`💀 ${c.name} has died`, { alert: true });
            } else {
              c.deathSaves = ds;
            }
          } else if (!c.deathSaves){
            c.deathSaves = {success:0, fail:0};
          }
        }
      }
      if (!logParts.length) logParts.push('0');
      // Why this number is what it is — "rage resist, ½", "immune",
      // "vulnerable, ×2". The tracker has always written it into its own
      // log, but the Turn View is the panel a DM watches during a fight,
      // and it was reporting "hit for 12" while taking 6 off with no
      // explanation anywhere the DM was looking. Published here so the
      // Turn View can say the same thing rather than deriving it again.
      this._lastDamageNote = String(typeSuffix || '').trim();
      this._log(c.name + ' took ' + logParts.join(' + ') + ' damage' + typeSuffix);
      if (absorbHeal > 0){
        const hb = Math.max(0, c.hp || 0);
        c.hp = Math.min(c.hpMax || hb, hb + absorbHeal);
        if (c.hp > 0 && c.dead) delete c.dead;
        this._log(c.name + ' healed ' + (c.hp - hb) + ' HP');
      }
      if (!c.isPC && damageForConc > 0 && dmgType) this._noteAversion(c, dmgType);
      // Concentration save prompt — 5e rule: when a concentrating creature
      // takes damage, they roll a Con save vs DC max(10, half the damage).
      // We just toast the reminder; rolling itself stays at the table.
      const conc = c.isPC
        ? (state.party.find(p => p.id === c.id)?.concentration || '')
        : (c.concentration || '');
      // Concentration ENDS at 0 HP — RAW you lose it when incapacitated or
      // when you die, and dropping to 0 knocks you unconscious. Nothing cleared
      // it, so the 🌀 chip stayed lit on an unconscious character indefinitely
      // and the hit that downed them still prompted a CON save that RAW never
      // happens. `partySlot` is mutated in place here for the same reason the
      // temp-HP drain above does: replacing the object would strand the
      // reference the rest of this branch still holds.
      if (conc && (c.hp || 0) <= 0){
        if (c.isPC){ if (partySlot) partySlot.concentration = null; }
        else c.concentration = null;
        concDropped = true;
        this._log(`${c.name} dropped to 0 HP — ${conc} ends`);
        showToast(`🌀 ${conc} ends — ${c.name} is down`, { alert: true });
      }
      // Use damageForConc (after resist/vuln math, before absorption) so
      // the check fires even when the beast pool / temp HP ate everything.
      // damageDealt is post-absorption and would show 0 in that case.
      else if (conc && damageForConc > 0 && sktRuleOn('concSave')){
        const dc = sktConcDc(damageForConc, partySlot);
        // On a player's phone the save itself pops up; no reminder on top of it.
        // A monster's save can be rolled from the reminder itself (its bonus,
        // its conditions); a character's is the player's to roll.
        // The player's phone asks them to roll it (player-app.js).
        if (c.isPC && partySlot) partySlot.concCheck = { id: uid(), dc, spell: conc, at: Date.now() };
        // The DM's: a card that stays until it's answered — in the Turn View
        // above End turn, or in its corner. It was a toast for 4.5 seconds,
        // one of three a Multiattack pushes out, and a monster's spell went
        // on when it was missed.
        if (!document.body.classList.contains('player-app')) this._queueConcSave(c, dc, conc, c.isPC && partySlot ? partySlot.concCheck.id : null);
      }
      // A condition that damage ends (Hypnotic Pattern, Sleep) or asks a new
      // save of (Tasha's Hideous Laughter).
      if (damageForConc > 0) this._condsOnDamage(c);
      // Rage ends on falling unconscious too, for the same reason and with the
      // same consequence if missed: the B/P/S resistance would go on halving
      // hits against a downed barbarian.
      //
      // Kept AFTER the if/else above, not between them. Slotting it in the
      // middle silently re-bound that `else if` to this condition instead of
      // to the concentration one — the two happened to agree because both test
      // `hp <= 0`, which is exactly the kind of accident that stops being true
      // the next time either is edited.
      if (partySlot && partySlot.rage && (c.hp || 0) <= 0){
        partySlot.rage = false;
        partySlot.rageRounds = null;
        concDropped = true;   // the rage chip is structural — force a repaint
        this._log(`${c.name} falls — the rage ends`);
      }
    } else if (delta > 0){
      // Healing routes to the beast pool first if the PC is wildshaped —
      // matches the party tracker's heal routing. Overflow above beast cap
      // spills onto the druid.
      let remainingHeal = delta;
      let logHealParts = [];
      if (c.isPC){
        const partyIdx = state.party.findIndex(p => p.id === c.id);
        const partySlot = partyIdx >= 0 ? state.party[partyIdx] : null;
        const ws = (partySlot && partySlot.wildshape && partySlot.wildshape.name) ? partySlot.wildshape : null;
        // 2014: the beast's hit points take the healing, and what's past
        // its maximum is lost (the druid's own hit points wait unchanged
        // until the form drops). 2024: no beast pool, so it heals the druid.
        if (ws && !ws.tempModel){
          const beastCap = ws.hpMax || ws.hp || 0;
          const beastBefore = ws.hp || 0;
          ws.hp = Math.min(beastCap, beastBefore + remainingHeal);
          const beastHealed = ws.hp - beastBefore;
          remainingHeal = 0;
          if (beastHealed > 0) logHealParts.push(beastHealed + ' ' + ws.name);
        }
      }
      // Math.max(0, …) heals UP from a negative pool rather than through it.
      // The damage path and the HP field both floor at 0 now, but combat state
      // saved before that could still hold a negative, and without this guard
      // such a combatant would keep swallowing every heal until the DM noticed.
      // Mirrors party.js, which does the same for the same reason.
      const before = Math.max(0, c.hp || 0);
      const cap = c.hpMax || c.hp || 0;
      c.hp = Math.min(cap, before + remainingHeal);
      const actual = c.hp - before;
      // No unit here — the template below appends " HP" to the joined string,
      // so including it made a plain heal log "healed 5 HP HP".
      if (actual > 0) logHealParts.push(String(actual));
      // Any heal above 0 wipes downed-related state — death saves, stable
      // flag, dead flag. Even dead PCs come back if revivified, so we
      // honor the heal rather than silently swallowing it.
      if (c.isPC && c.hp > 0){
        if (c.deathSaves) delete c.deathSaves;
        if (c.stable)     delete c.stable;
        if (c.dead)       delete c.dead;
      }
      // A monster brought back above 0 is back in the order too.
      if (!c.isPC && c.hp > 0 && c.dead) delete c.dead;
      this._log(c.name + ' healed ' + (logHealParts.join(' + ') || '0') + ' HP');
    }
    save();
    // Mirror HP changes to the party tracker for PCs. syncCombatToParty()
    // repaints the party card itself (surgically when it can) — don't
    // re-render party afterwards.
    if (c.isPC && typeof syncCombatToParty === 'function') syncCombatToParty(c.id);
    // Losing the concentration chip is structural, and the party card mirrors
    // it, so that case needs a real repaint on both sides rather than the
    // HP-only patch.
    if (concDropped && c.isPC) panelDefs.party?._render?.();
    // Surgical repaint of just this card when nothing structural changed.
    // A full _render() here re-serialized every combatant on every hit.
    const ci = state.combatants.indexOf(c);
    if (concDropped || ci < 0 || !this._patchHp(ci)) this._render();
  },

  // A condition taken off, and what came with it and lasts only while it
  // does (Hypnotic Pattern's Incapacitated with its Charmed, a chuul's
  // Paralyzed with its Poisoned). Its ✕ left the second on.
  _dropCondWith(c, cond){
    const linked = Object.keys((c && c.condTimers) || {}).filter(k => (c.condTimers[k] || {}).with === cond);
    let tm = this._withoutTimer(c, cond);
    linked.forEach(k => { if (tm){ tm = Object.assign({}, tm); delete tm[k]; if (!Object.keys(tm).length) tm = undefined; } });
    return { conditions: ((c && c.conditions) || []).filter(x => x !== cond && !linked.includes(x)), condTimers: tm };
  },
  _removeCond(i,cond){
    const c = state.combatants[i];
    state.combatants[i] = {...c, ...this._dropCondWith(c, cond)};
    save(); this._render();
    // Party panel renders condition chips by cross-referencing combatants by
    // id, but it doesn't subscribe to combat changes — without this nudge,
    // the chip lingers on the party card until something else triggers a
    // party re-render. Same fix already exists in _toggleCondAtIdx.
    if (c && c.isPC) panelDefs.party?._render?.();
  },

  // Per-monster legendary action tracker — N pip dots that toggle as the
  // DM spends each one between turns. Pool refreshes automatically at the
  // start of every new round (5e rule). Pip clicks both spend and refund
  // — clicking a filled pip empties it, clicking an empty pip spends one.
  _renderLegendary(i, c){
    const max = c.legendaryMax || 0;
    if (!max) return '';
    const used = Math.min(c.legendaryUsed || 0, max);
    let pips = '';
    for (let n = 0; n < max; n++){
      const spent = n < used;
      pips += `<span class="legendary-pip ${spent?'spent':'available'}" data-act="legendary-pip" data-idx="${i}" data-n="${n}" title="${spent?'Refund':'Spend'} legendary action ${n+1}"></span>`;
    }
    return `<div class="legendary-row" title="Legendary actions — pool refreshes each round">
      <span class="legendary-label">⚜ Legendary</span>
      ${pips}
      <span class="legendary-count">${max-used}/${max}</span>
    </div>`;
  },

  _renderLegendaryResist(i, c){
    const max = c.lrMax || 0; if (!max) return '';
    const used = Math.min(c.lrUsed || 0, max);
    let pips = '';
    for (let n = 0; n < max; n++){
      const spent = n < used;
      pips += `<span class="legendary-pip lr ${spent?'spent':'available'}" data-act="lr-pip" data-idx="${i}" data-n="${n}" title="${spent?'Refund':'Spend'} legendary resistance ${n+1}"></span>`;
    }
    return `<div class="legendary-row lr-row" title="Legendary resistance — choose to succeed on a failed save. Per day; refresh from the right-click menu.">
      <span class="legendary-label">⛨ Resist</span>${pips}<span class="legendary-count">${max-used}/${max}</span></div>`;
  },

  // The lair acts on initiative 20. Kept on the panel, not in synced state:
  // it is a reminder for whoever is running the turn order.
  _lairCheck(){
    if (!sktRuleOn('lair')) return;
    const who = state.combatants.filter(c => c.lair && !c.dead && (c.hp || 0) > 0);
    if (!who.length) return;
    this._lairDue = { round: state.combatRound || 1, names: who.map(c => c.name) };
    this._log('🏰 Lair action (initiative 20): ' + this._lairDue.names.join(', '));
    if (typeof showToast === 'function') showToast('🏰 Lair action — initiative 20: ' + this._lairDue.names.join(', '), { alert: true });
  },

  // ─── Saving throw bonus, for anyone in the fight ───────────────────────────
  // PCs from their sheet (or ability score), monsters from the stat block's
  // proficient saves (or ability score). Public: the Turn View's area saves
  // and the condition save prompts both use it.
  saveBonus(c, ab){
    ab = String(ab || '').slice(0, 3).toLowerCase();
    const mod = sc => (typeof sc === 'number') ? Math.floor((sc - 10) / 2) : null;
    if (!c) return 0;
    if (c.isPC){
      const p = state.party.find(x => x.id === c.id);
      if (!p) return 0;
      let v = p.sheet && p.sheet.saves ? p.sheet.saves[ab] : null;
      if (typeof v === 'string') v = parseInt(v, 10);
      if (!(typeof v === 'number' && !isNaN(v))){ const m = mod(p.abilities && p.abilities[ab]); v = m == null ? 0 : m; }
      // In Wild Shape, on the beast's STR, DEX and CON (or its own save bonus, if higher).
      const W = typeof sktWildStats === 'function' ? sktWildStats(p) : null;
      return W ? W.save(ab, v) : v;
    }
    const e = this.statBlockFor(c);
    const raw = e && (e._raw || e);
    if (raw){
      const FULL = {str:'STR',dex:'DEX',con:'CON',int:'INT',wis:'WIS',cha:'CHA'}[ab];
      const prof = (raw.proficiencies || []).find(p => p && p.proficiency && p.proficiency.name === 'Saving Throw: ' + FULL);
      if (prof) return +prof.value || 0;
      const NAMES = {str:'strength',dex:'dexterity',con:'constitution',int:'intelligence',wis:'wisdom',cha:'charisma'};
      const m = mod(raw[NAMES[ab]]);
      if (m != null) return m;
    }
    return 0;
  },

  // A saving throw rolled for anyone in the fight: the bonus, and what the
  // rules add. Paralyzed, Stunned, Unconscious or Petrified fail Strength and
  // Dexterity saves outright; Restrained is disadvantage on Dexterity; a
  // character's own from its sheet (Rage, Danger Sense, exhaustion); a
  // monster's Magic Resistance against a spell (opts.spell). These rolls were
  // a bare d20 + bonus — a held ogre made its Dexterity save against a fireball.
  // → { total, nat, passed, detail, auto }
  // What a creature has against being turned: "immune to effects that turn
  // undead" (a revenant's, a demilich's), "advantage on saving throws against
  // any effect that turns undead" (Turn Resistance) — its own, or another's
  // within reach of it: a death knight's Marshal Undead ("it and undead
  // creatures of its choice within 60 feet of it", unless incapacitated), a
  // ghast's Turn Defiance ("any ghouls within 30 feet"). → { name, immune? } or null.
  _turnMod(c){
    if (!c || c.isPC) return null;
    const TV = panelDefs.turnview, txt = t => String((t && (t.desc || t.text || (Array.isArray(t.entries) ? t.entries.join(' ') : ''))) || '').replace(/\{@\w+ ([^}|]+)[^}]*\}/g, '$1');
    const incap = x => ((x && x.conditions) || []).some(k => /^(incapacitated|paralyzed|petrified|stunned|unconscious)\b/i.test(String(k)));
    let best = null;
    for (const x of state.combatants || []){
      if (!x || x.isPC || x.dead || (x.hp || 0) <= 0) continue;
      const self = x.id === c.id, e = this.statBlockFor(x), raw = e && (e._raw || e);
      for (const t of [].concat((raw && raw.special_abilities) || [], (raw && raw.trait) || [])){
        const s = txt(t);
        const imm = /\bimmune to (?:effects|features) that turn undead\b/i.test(s), adv = /\badvantage on saving throws against (?:any effects?|effects|features) that turns? undead\b/i.test(s);
        if (!imm && !adv) continue;
        if (/\bUnless [^,]+ incapacitated\b/i.test(s) && incap(x)) continue;
        if (!self){
          const aura = /\bwithin (\d+) feet of (?:it|him|her|them)\b/i.exec(s); if (!aura) continue;
          if (/\bany ghouls\b/i.test(s) && !/ghoul/i.test(String(c.baseName || c.name))) continue;
          const ft = TV && typeof TV._ftBetween === 'function' ? TV._ftBetween(x, c) : null;
          if (ft != null && ft > +aura[1]) continue;
        }
        const name = String(t.name || 'Turn Resistance').replace(/\s*\(.*$/, '') + (self ? '' : ' (' + x.name + ')');
        if (imm) return { name, immune: true };
        if (!best) best = { name };
      }
    }
    return best;
  },
  // A monster's challenge rating, as a number ("1/4" → 0.25), or null.
  _crNum(c){
    const e = c && !c.isPC ? this.statBlockFor(c) : null, v = e && (e._cr != null ? e._cr : (e._raw || {}).challenge_rating);
    if (v == null || v === '') return null;
    const m = /^(\d+)\s*\/\s*(\d+)$/.exec(String(v).trim());
    return m ? +m[1] / +m[2] : (isFinite(+v) ? +v : null);
  },
  rollSave(c, ab, dc, opts){
    ab = String(ab || '').slice(0, 3).toLowerCase();
    const bonus = this.saveBonus(c, ab);
    const conds = ((c && c.conditions) || []).map(x => String(x).toLowerCase());
    const has = n => conds.some(x => x === n || x.startsWith(n + ' '));
    const adv = [], dis = []; let extra = 0, auto = '', concB = 0;
    const p = c && c.isPC ? state.party.find(x => x.id === c.id) : null;
    if (p && typeof csRollEffects === 'function'){
      // A concentration save (opts.conc) is the sheet's own kind of roll: War
      // Caster's and Eldritch Mind's advantage, Bladesong's and an item's
      // bonus to it. Rolled as a plain CON save here, it had none of them.
      const fx = csRollEffects(p, opts && opts.conc ? 'conc' : 'save:' + ab);
      adv.push(...fx.adv); dis.push(...fx.dis); extra = fx.bonus || 0; concB = opts && opts.conc ? +((p.sheet || {}).concBonus) || 0 : 0; auto = fx.autoFail || '';
    } else {
      if (sktRuleOn('condRolls')){
        if (ab === 'str' || ab === 'dex') auto = ['paralyzed', 'stunned', 'unconscious', 'petrified'].find(has) || '';
        if (ab === 'dex' && has('restrained')) dis.push('restrained');
      }
      { const sd = typeof sktSaveDisOf === 'function' ? sktSaveDisOf(c && c.conditions, ab) : ''; if (sd){ const tm = (c.condTimers || {})[sd]; dis.push(tm && tm.byName ? tm.byName + '’s hit' : sd); } }
      { const cu = sktRuleOn('condRolls') && sktCurseOf(c); if (cu && cu.curse === ab) dis.push('cursed'); }
      if (sktRuleOn('condRolls')){ if (ab === 'dex' && has('slowed')) extra -= 2; if (ab === 'dex' && has('hasted')) adv.push('hasted'); if (ab === 'str' && has('enlarged')) adv.push('Enlarge'); if (ab === 'str' && has('reduced')) dis.push('Reduce'); if (ab === 'str' && has('enfeebled')) dis.push('enfeebled'); }
      if (opts && opts.spell && this._hasTrait(c, /^Magic Resistance\b/i)) adv.push('Magic Resistance');
      // Against Turn Undead (opts.turn): Turn Resistance's advantage, Turn
      // Immunity's nothing — its own, or a death knight's or a ghast's nearby.
      if (opts && opts.turn){
        const tm = this._turnMod(c);
        if (tm && tm.immune) return { total: null, nat: null, passed: true, auto: '', detail: tm.name + ' — immune to turning' };
        if (tm) adv.push(tm.name);
      }
      { const bf = this._bloodiedAdv(c); if (bf && bf.save) adv.push(bf.name + ' (bloodied)'); }
      if (typeof sktMonsterExh === 'function'){ const ex = sktMonsterExh(c, 'save'); extra += ex.bonus; if (ex.dis) dis.push('exhaustion'); }
    }
    if (auto) return { total: null, nat: null, passed: false, auto, detail: auto + ' — fails automatically' };
    // A Zealot's Zealous Presence: advantage on saves until its next turn.
    if (c && c.zealous) adv.push('Zealous Presence');
    // A save against a condition (opts.cond): advantage the creature has
    // against that one — Fey Ancestry against being charmed, a halfling's
    // Brave against fright, a dwarf's against poison.
    const ca = opts && opts.cond ? this._condSaveAdv(c, p, opts.cond) : '';
    if (ca) adv.push(ca);
    const mode = adv.length && !dis.length ? 1 : dis.length && !adv.length ? -1 : 0;
    const luck = [];
    const a = sktD20Lucky(c, sktD, luck), b = mode ? sktD20Lucky(c, sktD, luck) : null;
    const nat = b == null ? a : mode > 0 ? Math.max(a, b) : Math.min(a, b);
    // Cover: +2 (half) or +5 (three-quarters) to a Dexterity save — the
    // caller knows the geometry, this only adds it.
    const cov = ab === 'dex' ? Math.max(0, +(opts && opts.cover) || 0) : 0;
    // Dice a character's switch adds to a save (Bless's d4) — the sheet's own
    // roll added them; a save rolled here didn't.
    const sdice = p ? ((((p.sheet || {}).rollDice) || []).filter(x => x && (x.on || []).some(t => t === 'save' || t === 'save:' + ab))
      .map(x => ({ label: x.label, n: sktD(+x.die || 4) }))) : [];
    if (sktRuleOn('condRolls') && has('baned')) sdice.push({ label: 'Bane', n: -sktD(4) });
    const sd = sdice.reduce((s, x) => s + x.n, 0);
    const aura = this._auraOfProtection(c);
    const total = nat + bonus + extra + cov + sd + (aura ? aura.n : 0) + concB;
    const why = [adv.length ? 'advantage: ' + adv.join(', ') : '', dis.length ? 'disadvantage: ' + dis.join(', ') : '', extra ? (ab === 'dex' && sktRuleOn('condRolls') && has('slowed') ? (extra + 2 ? 'exhaustion ' + (extra + 2) + ', ' : '') + 'slowed −2' : 'exhaustion ' + extra) : '',
      aura ? aura.label : '', concB ? 'concentration ' + (concB > 0 ? '+' : '') + concB : '', luck.join(', ')].filter(Boolean).join('; ');
    return { total, nat, passed: total >= dc, auto: '',
      detail: 'd20 ' + (b == null ? a : a + '/' + b) + (bonus ? (bonus > 0 ? ' + ' : ' − ') + Math.abs(bonus) : '') + (extra ? ' ' + extra : '') + (cov ? ' + ' + cov + ' (' + (cov >= 5 ? '¾' : '½') + ' cover)' : '') + sdice.map(x => (x.n < 0 ? ' − ' + -x.n : ' + ' + x.n) + ' ' + x.label).join('') + (why ? ' (' + why + ')' : '') };
  },
  // A paladin's Aura of Protection: allies within 10 ft (30 from the
  // paladin's 18th level) add its Charisma modifier (at least +1) to their
  // saves, while the paladin is up and not incapacitated. Only the paladin's
  // own saves had it (its sheet) — an ally beside it rolled without. The
  // best aura only (they don't stack); none without the map to measure.
  // → { n, label } or null.
  _auraOf(p){
    if (!p || !(((p.sheet || {}).featureList) || []).some(f => f && f.name === 'Aura of Protection' && !f.info)) return null;
    const cha = Math.floor((((p.abilities || {}).cha) || 10) / 2) - 5;
    const lv = ((((p.sheet || {}).classLevels) || []).find(x => x && x.cls === 'paladin') || {}).level || +p.level || 1;
    const has = n => (((p.sheet || {}).featureList) || []).some(f => f && f.name === n && !f.info);
    return { n: Math.max(1, cha), range: lv >= 18 ? 30 : 10, ed: (p.build && p.build.edition) || p.rules || '2024',
             courage: has('Aura of Courage'), devotion: has('Aura of Devotion'), warding: has('Aura of Warding') };
  },
  // The other paladins whose aura covers `c`: up, not incapacitated, on its
  // side, within range on the map. [{ o (combatant), a (_auraOf) }].
  _aurasOver(c){
    const T = panelDefs.turnview;
    if (!c || !T || typeof T._ftBetween !== 'function' || typeof sktSideOf !== 'function') return [];
    const INCAP = ['incapacitated', 'paralyzed', 'petrified', 'stunned', 'unconscious'];
    const out = [];
    (state.combatants || []).forEach(o => {
      if (!o || o.id === c.id || !o.isPC || (o.hp || 0) <= 0 || o.dead) return;
      if (((o.conditions || []).map(x => String(x).toLowerCase())).some(x => INCAP.some(n => x === n || x.startsWith(n + ' ')))) return;
      const a = this._auraOf(state.party.find(x => x.id === o.id)); if (!a) return;
      if (sktSideOf(o) !== sktSideOf(c)) return;
      const ft = T._ftBetween(o, c); if (ft == null || ft > a.range) return;
      out.push({ o, a });
    });
    return out;
  },
  // Inside a paladin's aura, what it grants beyond the save bonus: Aura of
  // Courage (can't be frightened), Aura of Devotion (charmed), 2024's Aura of
  // Warding (resistance to necrotic, psychic and radiant). 2014's Warding is
  // against spells' damage, which the damage here can't tell. { immune: {cond:
  // paladin's name}, resist: {type: name} }.
  _auraGrants(c){
    const g = { immune: {}, resist: {} };
    this._aurasOver(c).forEach(({ o, a }) => {
      if (a.courage) g.immune.frightened = o.name;
      if (a.devotion) g.immune.charmed = o.name;
      if (a.warding && a.ed !== '2014') ['necrotic', 'psychic', 'radiant'].forEach(t => { g.resist[t] = o.name; });
    });
    return g;
  },
  _auraOfProtection(c){
    const mine = this._auraOf(c && c.isPC ? state.party.find(x => x.id === c.id) : null);
    let best = null;
    this._aurasOver(c).forEach(({ o, a }) => { if (!best || a.n > best.n) best = { n: a.n, name: o.name }; });
    if (!best) return null;
    const n = best.n - (mine ? mine.n : 0);
    return n > 0 ? { n, label: 'Aura of Protection (' + best.name + ') +' + n } : null;
  },
  // What gives a creature advantage on a save against a condition, read off
  // its own features or traits: "advantage on saving throws to avoid or end
  // the Charmed condition", "…against being frightened", "…against poison".
  // The name of the first that does, or ''.
  _condSaveAdv(c, p, cond){
    const k = String(cond || '').toLowerCase(); if (!k) return '';
    const stem = k.replace(/ed$/, '(?:ed)?');   // ("poison" for poisoned too)
    const re = new RegExp('advantage on saving throws?[^.]*?\\b(?:to avoid or end (?:the )?|against (?:being )?|against (?:the )?)(?:[a-z]+ (?:or|and) )?' + stem + '\\b', 'i');
    const list = p ? (((p.sheet || {}).featureList) || []).filter(f => f && !f.info).map(f => ({ name: f.name, text: String(f.text || '') }))
      : (() => { const e = this.statBlockFor(c), raw = e && (e._raw || e); return [].concat((raw && raw.special_abilities) || [], (raw && raw.trait) || []).map(t => ({ name: t && t.name, text: String((t && (t.desc || t.text)) || '') })); })();
    const hit = list.find(f => re.test(f.text));
    return hit ? String(hit.name || 'trait') : '';
  },
  // ─── A character's failed save, and what might still turn it ───────────────
  // The dice a character holds for exactly this: a bard's die added to the
  // save, a Luck Point's second d20, Heroic Inspiration's reroll (2024), a
  // fighter's Indomitable reroll (2024: plus the fighter level), and a
  // feature that adds its die when "you fail a Constitution saving throw"
  // (Aberrant Dragonmark, a Reaction). `row`: { total, nat?, passed, used:[] }.
  _saveRescues(c, row, ab, dc){
    if (!c || !row || row.passed || typeof row.total !== 'number') return [];
    // A monster's: Legendary Resistance — "if it fails a saving throw, it
    // can choose to succeed instead".
    if (!c.isPC){
      const left = (c.lrMax || 0) - (c.lrUsed || 0);
      return left > 0 && !(row.used || []).includes('lr')
        ? [{ key: 'lr', label: 'Legendary Resistance', dice: '⛨', ok: true, why: 'it chooses to succeed instead (' + left + ' left)' }] : [];
    }
    const p = state.party.find(x => x.id === c.id);
    if (!p) return [];
    if (row.check != null) return this._checkRescues(c, p, row, dc);
    ab = String(ab || '').slice(0, 3).toLowerCase();
    const ed = (p.build && p.build.edition) || p.rules || '2024', need = dc - row.total, out = [];
    const used = row.used || [];
    if (p.bardicInspiration){
      const die = typeof p.bardicInspiration === 'string' ? p.bardicInspiration.replace(/^1?d/, 'd') : 'd6';
      const top = +die.slice(1) || 6;
      out.push({ key: 'bi', label: 'Bardic Inspiration', dice: die, ok: need <= top,
        why: need > top ? 'it needs ' + need + ' — more than a ' + die + ' can roll' : 'needs ' + need + ' or more on the ' + die + (p.bardicFrom ? ' (from ' + p.bardicFrom + ')' : '') });
    }
    const res = n => (p.resources || []).find(r => r.name === n);
    const res0 = (q, n) => (q.resources || []).find(r => r.name === n);
    const luck = res('Luck Points');
    // (2024: a Luck Point is Advantage, nothing on a roll that had it already)
    if (luck && (+luck.current || 0) >= 1 && !(row.adv && ed !== '2014'))
      out.push({ key: 'luck', label: 'Luck Point', dice: 'd20', ok: true, why: 'roll another d20 and keep the higher (' + luck.current + ' left)' });
    if (p.inspiration && ed !== '2014')
      out.push({ key: 'hero', label: 'Heroic Inspiration', dice: 'd20', ok: true, why: 'reroll the d20 — the new roll stands' });
    const ind = res('Indomitable');
    if (ind && (+ind.current || 0) >= 1){
      const cl = ((p.sheet || {}).classLevels || []).find(x => x && x.cls === 'fighter');
      const lv = cl ? +cl.level || 0 : (+p.level || 1);
      out.push({ key: 'indom', label: 'Indomitable', dice: 'd20' + (ed !== '2014' ? '+' + lv : ''), ok: true, plus: ed !== '2014' ? lv : 0,
        why: 'reroll the save' + (ed !== '2014' ? ' with +' + lv : '') + ' — the new roll stands (' + ind.current + ' left)' });
    }
    const AB = { strength: 'str', dexterity: 'dex', constitution: 'con', intelligence: 'int', wisdom: 'wis', charisma: 'cha' };
    // (what its own features add: sktSaveAdds, shared with the sheet's own save)
    (typeof sktSaveAdds === 'function' ? sktSaveAdds(p, ab, row.cond) : []).forEach(({ a, dice, flat, pool, top, react, hd, hdLeft, proneBar }) => {
      // ("You can't use this reaction if you're prone or your speed is 0")
      const prone = proneBar && (c.conditions || []).some(x => /^prone\b/i.test(String(x)));
      const ok = need <= top && !(react && c.reactionUsed) && !prone;
      const shown = dice || '+' + flat;
      out.push({ key: 'act:' + a.name, label: a.name, dice: shown, ok, act: a, react, flat, hd,
        why: react && c.reactionUsed ? 'its Reaction is used' : prone ? 'it is prone' : need > top ? 'it needs ' + need + ' — more than ' + (dice ? dice + ' can roll' : '+' + flat + ' gives') : 'add ' + shown + (hd ? ' (a Hit Die, ' + hdLeft + ' left)' : '') + (react ? ', as a Reaction' : '') + (pool ? ' (' + pool.current + ' left)' : '') });
    });
    // Mage Slayer's Guarded Mind (2024): "If you fail an Intelligence, a
    // Wisdom, or a Charisma saving throw, you can cause yourself to succeed
    // instead" — once a rest. It was a button that spent its use.
    ((p.sheet || {}).activations || []).forEach(a => {
      const gm = /\bIf you fail an? (Intelligence|Wisdom|Charisma)(?:, an? (Intelligence|Wisdom|Charisma))?,? or an? (Intelligence|Wisdom|Charisma) saving throw, you can cause yourself to succeed instead\b/i.exec(String(a.desc || ''));
      if (!gm || ![gm[1], gm[2], gm[3]].filter(Boolean).some(x => AB[x.toLowerCase()] === ab)) return;
      const pool = res(a.resource || a.name);
      if (pool && !((+pool.current || 0) >= 1)) return;
      out.push({ key: 'act:' + a.name, label: a.name, dice: '✓', ok: true, act: a, succeed: true, why: 'it succeeds instead' + (pool ? ' (' + pool.current + ' left)' : '') });
    });
    // An ally's reaction that adds to the save (Flash of Genius: its
    // Intelligence; Bend Luck, Helpful Premonition: a d4) — its Reaction and
    // its cost. Only the saving character's own were offered.
    const INC = /^(incapacitated|paralyzed|petrified|stunned|unconscious)\b/;
    (state.combatants || []).forEach(w => {
      if (!w || !w.isPC || (w.hp || 0) <= 0 || w.reactionUsed) return;
      if ((w.conditions || []).some(x => INC.test(String(x).toLowerCase()))) return;
      const wp = state.party.find(x => x.id === w.id); if (!wp) return;
      ((wp.sheet || {}).activations || []).filter(a => a && /reaction/i.test(a.action || '')).forEach(a => {
        const d = String(a.desc || '');
        if (!/\bsaving throw|\bsaves?\b/i.test(d) || !/\b(?:another creature|a creature|an ally)\b/i.test(d)) return;
        if (w.id === c.id && !/\byou or (?:another|a) creature\b/i.test(d)) return;
        if (out.some(x => x.key === 'act:' + a.name)) return;
        const dm = /\broll (?:a |one )?1?d(\d+) and (?:add|apply)/i.exec(d);
        const mm = /\b(?:equal to|add) your (strength|dexterity|constitution|intelligence|wisdom|charisma) modifier\b/i.exec(d);
        const die = dm ? +dm[1] : 0;
        const fx = /\badd \+(\d+) to (?:it|the roll)\b/i.exec(d);   // (a button that says the number: Flash of Genius)
        const flat = die ? 0 : fx ? +fx[1] : mm ? Math.max(1, Math.floor((((wp.abilities || {})[AB[mm[1].toLowerCase()]]) || 10) / 2) - 5) : 0;
        if (!die && !flat) return;
        const pool = a.resource ? res0(wp, a.resource) : null;
        if (a.resource && !(pool && (+pool.current || 0) >= (+a.amount || 1))) return;
        const top = die || flat;
        out.push({ key: 'ally:' + w.id + ':' + a.name, label: a.name + (w.id === c.id ? '' : ' (' + w.name + ')'), dice: die ? 'd' + die : '+' + flat, ok: need <= top, ally: { wid: w.id, act: a, die, flat },
          why: need > top ? 'it needs ' + need + ' — more than ' + (die ? 'a d' + die : '+' + flat) + ' gives' : (die ? 'd' + die : '+' + flat) + ', ' + (w.id === c.id ? 'its' : w.name + '’s') + ' Reaction' + (pool ? ' and ' + (+a.amount || 1) + ' ' + a.resource : '') });
      });
    });
    // Countercharm (a 2024 bard): "If you or a creature within 30 feet of you
    // fails a saving throw against an effect that applies the Charmed or
    // Frightened condition, you can take a Reaction to cause the save to be
    // rerolled, and the new roll has Advantage." It was never offered.
    if (/^(charmed|frightened)\b/i.test(String(row.cond || ''))){
      const T = panelDefs.turnview;
      (state.combatants || []).forEach(w => {
        if (!w || !w.isPC || (w.hp || 0) <= 0 || w.reactionUsed) return;
        if ((w.conditions || []).some(x => INC.test(String(x).toLowerCase()))) return;
        const wp = state.party.find(x => x.id === w.id); if (!wp) return;
        if (!((wp.sheet || {}).activations || []).some(a => a && a.name === 'Countercharm' && /reaction/i.test(a.action || ''))) return;
        const ft = w.id === c.id || !T || typeof T._ftBetween !== 'function' ? null : T._ftBetween(w, c);
        if (ft != null && ft > 30) return;
        out.push({ key: 'cc:' + w.id, label: 'Countercharm' + (w.id === c.id ? '' : ' (' + w.name + ')'), dice: 'd20', ok: true, cc: w.id,
          why: 'reroll the save with advantage — the new roll stands; ' + (w.id === c.id ? 'its' : w.name + '’s') + ' Reaction' });
      });
    }
    return out.filter(x => !used.includes(x.key));
  },
  // ─── A character's failed ability check, and what might still turn it ─────
  // Asked for with the DC shown, and missed: a bard's die held, a Luck Point,
  // Heroic Inspiration's reroll (2024) — and a feature that adds its die when
  // "you fail an ability check" (Tactical Mind: 1d10, the Second Wind use
  // spent only if the check then succeeds), or one with a skill the character
  // is proficient in (Psi-Bolstered Knack). Each was a counter that added
  // nothing. row.check: the skill asked for ('' for a plain ability check).
  _checkRescues(c, p, row, dc){
    const ed = (p.build && p.build.edition) || p.rules || '2024', need = dc - row.total, out = [];
    const used = row.used || [];
    const res = n => (p.resources || []).find(r => r.name === n);
    if (p.bardicInspiration){
      const die = typeof p.bardicInspiration === 'string' ? p.bardicInspiration.replace(/^1?d/, 'd') : 'd6';
      const top = +die.slice(1) || 6;
      out.push({ key: 'bi', label: 'Bardic Inspiration', dice: die, ok: need <= top,
        why: need > top ? 'it needs ' + need + ' — more than a ' + die + ' can roll' : 'needs ' + need + ' or more on the ' + die + (p.bardicFrom ? ' (from ' + p.bardicFrom + ')' : '') });
    }
    const luck = res('Luck Points');
    // (2024: a Luck Point is Advantage, nothing on a roll that had it already)
    if (luck && (+luck.current || 0) >= 1 && !(row.adv && ed !== '2014'))
      out.push({ key: 'luck', label: 'Luck Point', dice: 'd20', ok: true, why: 'roll another d20 and keep the higher (' + luck.current + ' left)' });
    if (p.inspiration && ed !== '2014')
      out.push({ key: 'hero', label: 'Heroic Inspiration', dice: 'd20', ok: true, why: 'reroll the d20 — the new roll stands' });
    const prof = row.check && +(((p.sheet || {}).skillProf || {})[row.check]) > 0;
    sktCheckAdds(p, prof).forEach(({ a, dice, pool, top, onlyIfPass }) => {
      out.push({ key: 'act:' + a.name, label: a.name, dice, ok: need <= top, act: a, onlyIfPass,
        why: need > top ? 'it needs ' + need + ' — more than ' + dice + ' can roll' : 'add ' + dice + (pool ? ' (' + sktResLabel(p, a.resource) + ', ' + pool.current + ' left' + (onlyIfPass ? '; spent only if it then succeeds' : '') + ')' : '') });
    });
    return out.filter(x => !used.includes(x.key));
  },
  // Roll one of them onto the row: its total, d20 and result change; what it
  // costs is listed in row.spend for _spendRescues (the area-save dialog
  // spends only on Apply). Returns the line saying what happened.
  // `forced`: the number a real die showed (the bard's die, or the new d20).
  _rollRescue(c, row, ab, dc, key, forced){
    const x = this._saveRescues(c, row, ab, dc).find(y => y.key === key); if (!x || !x.ok) return '';
    const was = row.total, mod = typeof row.nat === 'number' ? row.total - row.nat : this.saveBonus(c, String(ab).slice(0, 3).toLowerCase()) + (row.cover || 0);
    let desc;
    if (key === 'lr'){
      row.passed = true;
      (row.used = row.used || []).push(key); (row.spend = row.spend || []).push(key);
      row.detail = (row.detail ? row.detail + ' · ' : '') + 'Legendary Resistance';
      return 'Legendary Resistance: ' + was + ' vs DC ' + dc + ' — it succeeds instead';
    }
    if (x.succeed){
      row.passed = true;
      (row.used = row.used || []).push(key); (row.spend = row.spend || []).push(key);
      row.detail = (row.detail ? row.detail + ' · ' : '') + x.label;
      return x.label + ': ' + was + ' vs DC ' + dc + ' — it succeeds instead';
    }
    if (x.ally){
      const n = x.ally.flat || (forced > 0 ? forced : sktD(x.ally.die));
      row.total += n; desc = x.label + ' +' + n;
    } else if (key === 'bi' || x.act){
      const r = x.flat ? { total: x.flat } : forced > 0 ? { total: forced } : sktRollDice(key === 'bi' ? '1' + x.dice : x.dice);
      row.total += r.total; desc = x.label + ' +' + r.total;
    } else if (x.cc){
      // (with Advantage: two d20s, the higher — or the one the player kept)
      const a1 = forced > 0 ? forced : sktD(20), a2 = forced > 0 ? null : sktD(20), n2 = a2 == null ? a1 : Math.max(a1, a2);
      row.total = n2 + mod; row.nat = n2;
      desc = x.label + ': reroll with advantage ' + (a2 == null ? n2 + ' (theirs)' : a1 + ' / ' + a2 + ' → ' + n2);
    } else {
      const n2 = forced > 0 ? forced : sktD(20), keep = key === 'luck' ? Math.max(typeof row.nat === 'number' ? row.nat : was - mod, n2) : n2;
      row.total = key === 'luck' ? Math.max(was, n2 + mod) : n2 + mod + (x.plus || 0);
      row.nat = keep;
      desc = x.label + ': ' + (key === 'luck' ? 'another d20 ' + n2 + (row.total === was ? ', keeps ' + was : '') : 'reroll ' + n2 + (x.plus ? ' + ' + x.plus : ''));
    }
    row.passed = row.total >= dc;
    (row.used = row.used || []).push(key);
    // (Tactical Mind, Psi-Bolstered Knack: spent only if it turned the check)
    if (!x.onlyIfPass || row.passed) (row.spend = row.spend || []).push(key);
    else desc += ' (not spent)';
    row.detail = (row.detail ? row.detail + ' · ' : '') + desc + ' (' + was + ' → ' + row.total + ')';
    return desc + ': ' + was + ' → ' + row.total + ' vs DC ' + dc + ' — ' + (row.check != null ? (row.passed ? 'made it' : 'still missed') : row.passed ? 'saved' : 'still failed');
  },
  _spendRescues(c, row){
    if (c && !c.isPC && row && row.spend && row.spend.includes('lr')){
      const live = state.combatants.find(y => y.id === c.id) || c;
      live.lrUsed = Math.min(live.lrMax || 0, (live.lrUsed || 0) + 1);
      this._log(live.name + ' uses Legendary Resistance (' + ((live.lrMax || 0) - live.lrUsed) + ' left)');
      row.spend = [];
      return;
    }
    const p = c && c.isPC ? state.party.find(x => x.id === c.id) : null;
    if (!p || !row || !row.spend) return;
    const res = n => (p.resources || []).find(r => r.name === n);
    const dec = (r, n) => { if (r) r.current = Math.max(0, (+r.current || 0) - (n || 1)); };
    row.spend.forEach(key => {
      if (key === 'bi'){ p.bardicInspiration = false; p.bardicFrom = null; }
      else if (key === 'luck') dec(res('Luck Points'));
      else if (key === 'hero') p.inspiration = false;
      else if (key === 'indom') dec(res('Indomitable'));
      else if (key.startsWith('cc:')){ const live = state.combatants.find(y => y.id === key.slice(3)); if (live) live.reactionUsed = true; }
      else if (key.startsWith('ally:')){
        const [, wid, ...rest] = key.split(':'), name = rest.join(':');
        const wp = state.party.find(y => y.id === wid), a = wp && ((wp.sheet || {}).activations || []).find(y => y.name === name);
        const r = a && a.resource ? (wp.resources || []).find(y => y.name === a.resource) : null;
        if (r) dec(r, +a.amount || 1);
        const live = state.combatants.find(y => y.id === wid); if (live) live.reactionUsed = true;
      }
      else if (key.startsWith('act:')){
        const a = ((p.sheet || {}).activations || []).find(y => 'act:' + y.name === key);
        if (a && a.resource) dec(res(a.resource), +a.amount || 1);
        // (a Hit Die spent: Symbiotic Being — the biggest left, the one it rolled)
        if (a && /\bexpend one of your Hit Dice\. Roll the die and add\b/i.test(a.desc || '') && typeof sktHdPools === 'function'){
          const pools = sktHdPools(p), hp0 = pools.find(x => x.current > 0);
          if (hp0){ hp0.current -= 1; sktHdSetPools(p, pools); }
        }
        if (a && /reaction/i.test(a.action || '')){ const live = state.combatants.find(y => y.id === c.id); if (live) live.reactionUsed = true; }
      }
    });
    row.spend = [];
  },
  _rescueButtons(c, row, ab, dc, attr){
    return this._saveRescues(c, row, ab, dc).map(x =>
      `<button class="btn small${x.ok ? '' : ' tv-cant'}" ${attr} data-r="${esc(x.key)}" title="${esc(x.label + ': ' + x.why)}"${x.ok ? '' : ' disabled'}>${esc(x.label)} ${esc(x.dice)}</button>`).join('');
  },

  // Evasion (a rogue's or monk's, or a monster's): against a Dexterity save
  // for half damage, nothing on a success and half on a failure — not while
  // incapacitated.
  _hasEvasion(c){
    if (!c) return false;
    const conds = (c.conditions || []).map(x => String(x).toLowerCase());
    if (conds.some(x => /^(incapacitated|paralyzed|petrified|stunned|unconscious)/.test(x))) return false;
    if (!c.isPC) return this._hasTrait(c, /^Evasion$/i);
    const p = state.party.find(x => x.id === c.id), sh = (p && p.sheet) || {};
    return (sh.notes || []).some(n => /^Evasion:/.test(String(n))) || (sh.featureList || []).some(f => f && f.name === 'Evasion' && !f.info);
  },
  // Avoidance (a displacer beast's, a demilich's): Evasion for any save —
  // "subjected to an effect that allows it to make a saving throw to take
  // only half damage, it instead takes no damage if it succeeds". 2024's
  // "can't use this trait if it has the Incapacitated condition".
  _hasAvoidance(c){
    const e = c && !c.isPC ? this.statBlockFor(c) : null, raw = e && (e._raw || e);
    const t = raw && [].concat(raw.special_abilities || [], raw.trait || []).find(x => x && /^Avoidance$/i.test(String(x.name || '')));
    if (!t) return false;
    const txt = JSON.stringify(t.desc || t.entries || '');
    return !(/incapacitated/i.test(txt) && (c.conditions || []).some(x => /^(incapacitated|paralyzed|petrified|stunned|unconscious)/i.test(String(x))));
  },
  // Nothing on a success, half on a failure, against this save for half.
  _evades(c, ab){ return (String(ab || '').slice(0, 3).toLowerCase() === 'dex' && this._hasEvasion(c)) || this._hasAvoidance(c); },
  // What a creature takes from damage `amt` that a save halves: Evasion's
  // nothing-or-half on a Dexterity save (Avoidance's on any), otherwise the usual.
  _saveDamage(c, amt, passed, ab, halfOnSave){
    const ev = halfOnSave && this._evades(c, ab);
    if (ev) return passed ? 0 : Math.floor(amt / 2);
    return passed ? (halfOnSave ? Math.floor(amt / 2) : 0) : amt;
  },

  // What a failed save inflicts (a parsed `cond`: { cond, dur?, repeat? }),
  // put on combatant `c` with its duration and its repeat save. `src`, the
  // creature whose turns time "until the end of the dragon's next turn".
  // 'immune', 'had' (already has it) or 'applied'.
  // Whether `c` can't have the condition: a monster's stat block, a
  // character's sheet (Aura of Courage, a raging Berserker's Mindless Rage —
  // only a monster's were read, and the paladin was frightened), or a
  // paladin's Aura of Courage or of Devotion it stands in. The reason, or ''.
  // A giant spider's venom took a character to 0: stable, not dying, and
  // poisoned for an hour, paralyzed as long as that lasts, healed or not.
  _venomed(id){
    const i = state.combatants.findIndex(c => c.id === id), c = state.combatants[i]; if (!c || !c.isPC || c.dead || (c.hp || 0) > 0) return false;
    state.combatants[i] = { ...c, deathSaves: null, stable: true };
    if (!this._condImmune(c, 'poisoned')){
      this._setCondTimer(i, 'Poisoned', { kind: 'rounds', left: 600 });
      if (!this._condImmune(c, 'paralyzed')) this._setCondTimer(i, 'Paralyzed', { kind: 'rounds', left: 600, with: 'Poisoned' });
    }
    this._log(c.name + ' — stable, poisoned and paralyzed for an hour'); return true;
  },
  // (to a kind of damage: a character's, a monster's as its stat block has it)
  // Can't be healed for a while (a hit again starts its time over).
  _noHealing(id, dur, src){
    const i = state.combatants.findIndex(c => c.id === id); if (i < 0) return;
    if ((state.combatants[i].conditions || []).includes('Unhealing')) state.combatants[i] = { ...state.combatants[i], ...this._dropCondWith(state.combatants[i], 'Unhealing') };
    this._inflictCond(state.combatants[i], { cond: 'Unhealing', dur }, null, '', src);
  },
  _stabilize(i){
    const c = state.combatants[i]; if (!c || c.dead || (c.hp || 0) > 0) return false;
    state.combatants[i] = { ...c, deathSaves: null, stable: true }; this._log(c.name + ' — stable'); return true;
  },
  // What a thrown net or Holy Water can't touch: '' or why.
  _spared(c, k){
    if (!c || !k || c.isPC) return '';
    const e = this.statBlockFor(c), raw = (e && (e._raw || e)) || {}, size = String(raw.size || (e && e.size) || ''), type = String((raw.type && raw.type.type) || raw.type || '');
    return k === 'huge' ? (/^(?:H|G|huge|gargantuan)\b/i.test(size) ? size.toLowerCase() + ': too big for it' : '') : k === 'unholy' ? (/\b(?:fiend|undead)\b/i.test(type) ? '' : 'neither a Fiend nor an Undead') : '';
  },
  _dmgImmune(c, type){
    const p = c.isPC ? state.party.find(x => x.id === c.id) : null, e = p ? null : this.statBlockFor(c);
    const l = p ? p.immunities : c._immune || (e || {})._immune || ((e || {})._raw || {}).damage_immunities; return JSON.stringify(l || '').toLowerCase().includes(String(type).toLowerCase());
  },
  // "Creatures that don't sleep, such as elves, or that have Immunity to the
  // Exhaustion condition automatically succeed."
  _noSleep(c){
    if (!c) return false; if (this._condImmune(c, 'exhaustion')) return true;
    if (c.isPC){ const p = state.party.find(x => x.id === c.id) || {}; return /\b(elf|warforged)\b/i.test(String(p.race || (p.build || {}).species || '')); }
    const e = this.statBlockFor(c), t = ((e || {})._raw || {}).type; return /\b(elf|drow)\b/i.test(JSON.stringify((t && t.tags) || '') + ' ' + c.name);
  },
  _condImmune(c, cond){
    const low = String(cond || '').toLowerCase(); if (!c || !low) return '';
    if (low === 'frightened' && sktInState(c, 'Heroic')) return 'Heroism';
    if ((low === 'paralyzed' || low === 'restrained') && sktInState(c, 'Unhindered')) return 'Freedom of Movement';
    if (!c.isPC){
      const e = this.statBlockFor(c), raw = e && (e._raw || e);
      if (JSON.stringify((raw && raw.condition_immunities) || '').toLowerCase().includes(low)) return 'immune';
    } else {
      const p = state.party.find(x => x.id === c.id);
      if (p && (p.immunities || []).some(k => String(k).toLowerCase() === low)) return 'immune';
    }
    const by = this._auraGrants(c).immune[low];
    return by ? 'in ' + by + '’s aura' : '';
  },
  _condsOnDamage(c){
    const T = c && c.condTimers; if (!T) return;
    const end = [];
    Object.keys(T).forEach(k => {
      const t = T[k] || {}; if (!(c.conditions || []).includes(k)) return;
      // (wake: a drow's poison sleep ends on damage, the poison stays)
      if ((t.endsOnDamage && !t.with) || t.wake) end.push(k);
      else if (t.dmgSave && sktRuleOn('condSaves')) this._queueCondSave(c, k, t.dmgSave);
    });
    if (!end.length) return;
    const all = [...new Set(end.concat(Object.keys(T).filter(k => T[k] && end.includes(T[k].with))))];
    c.conditions = (c.conditions || []).filter(x => !all.includes(x));
    const t2 = Object.assign({}, T); all.forEach(k => delete t2[k]);
    c.condTimers = Object.keys(t2).length ? t2 : undefined;
    this._condSaves = (this._condSaves || []).filter(p => !(p.cid === c.id && all.includes(p.cond)));
    this._log(c.name + ' takes damage — ' + all.join(', ') + ' ends');
  },
  // What failing a save by 5 or more adds (x.by5, read by sktOnHitCondition /
  // sktSaveCondition): a drow's hand crossbow's Unconscious while the poison
  // lasts, a mummy's Paralyzed for as long as its fear, a medusa's
  // Petrified. Needs the save's total. → 'applied' | 'immune' | 'had' | ''.
  _inflictBy5(c, x, total, dc){
    const b = x && x.by5;
    if (!b || !b.cond || !c || total == null || !(+dc > 0) || +total > +dc - 5) return '';
    const i = state.combatants.findIndex(y => y.id === c.id); if (i < 0) return '';
    const now = state.combatants[i];
    if (this._condImmune(now, b.cond)) return 'immune';
    if ((now.conditions || []).includes(b.cond)) return 'had';
    const timer = Object.assign({}, b.with && x.cond && (now.conditions || []).includes(x.cond) ? { with: x.cond } : {}, b.dur ? b.dur : {}, b.wake ? { wake: true } : {});
    if (Object.keys(timer).length) this._setCondTimer(i, b.cond, timer);
    else state.combatants[i] = { ...now, conditions: [...(now.conditions || []), b.cond] };
    return 'applied';
  },
  // What takes concentration with no save of its own (Sleet Storm, 2024).
  _loseConc(c, why){
    const p = c.isPC ? state.party.find(x => x.id === c.id) : null, was = p ? p.concentration : c.concentration; if (!was) return;
    if (p) p.concentration = null; else (state.combatants.find(x => x.id === c.id) || c).concentration = null;
    this._log(c.name + ' loses concentration — ' + was + ' ends (' + why + ')');
    if (typeof showToast === 'function') showToast('🌀 ' + was + ' ends — ' + c.name + ' lost concentration', { alert: true });
  },
  // The spells at work that a concentration holds up: on a creature, over an
  // area of the map, or on the caster alone. { k, label, spell, by, lvl, … }
  _spellsOn(){
    const all = state.combatants || [], out = [], name = id => (all.find(x => x.id === id) || {}).name || '', B = panelDefs.battlemap;
    const lvl = (id, spell) => { const p = (state.party || []).find(x => x.id === id), s = typeof csSpell === 'function' ? csSpell(spell) : null; return +((p && p.concLvl || {})[spell]) || +(s && s.level) || 0; };
    const add = (o, id, spell) => out.push(Object.assign(o, { spell, byId: id, by: name(id), lvl: lvl(id, spell) }));
    all.forEach(x => Object.keys(x.condTimers || {}).forEach(c => { const q = x.condTimers[c] && x.condTimers[c].conc; if (q && q.spell && (x.conditions || []).includes(c)) add({ k: 'c:' + x.id + ':' + c, cid: x.id, cond: c, label: q.spell + ' on ' + x.name }, q.id, q.spell); }));
    // (a switch of their sheet, or a chip, a cast's card put there: one creature's Bless of three)
    all.forEach(x => {
      const p = x.isPC ? (state.party || []).find(q => q.id === x.id) : null, by = k => ((p && p.activeBy) || {})[k] || (k === 'Warding Bond' && (p || x).bondBy) || x.id;
      if (p) ((p.sheet || {}).states || []).forEach(s => { if (s.on && s.spell && (p.active || {})[s.key]) add({ k: 'h:' + x.id + ':' + s.key, cid: x.id, held: s.key, label: s.spell + ' on ' + x.name }, by(s.key), s.spell); });
      (x.buffs || []).forEach(b => { if (b && SKT_STATES.some(s => s.spell === b.label)) add({ k: 'h:' + x.id + ':' + b.label, cid: x.id, held: b.label, label: b.label + ' on ' + x.name }, b.by || by(b.label), b.label); });
    });
    ((B && B._body && B._drawings) || []).forEach(t => { if (t && t.k === 'tpl' && t.spell && t.conc && t.cast) add({ k: 'a:' + t.id, area: t.id, label: t.spell + ', the area' }, t.cast, t.spell); });
    all.forEach(x => { const p = x.isPC ? (state.party || []).find(q => q.id === x.id) : null, on = p ? p.concentration : x.concentration;
      String(on || '').split(' + ').filter(Boolean).forEach(s => { if (!out.some(o => o.byId === x.id && o.spell === s)) add({ k: 's:' + x.id + ':' + s, label: s + ', ' + x.name + '’s' }, x.id, s); }); });
    return out;
  },
  _endOn(id, key){
    const i = state.combatants.findIndex(x => x.id === id), c = state.combatants[i]; if (!c) return;
    if (key === 'Warding Bond') return this._bondEnd(c, 'dispelled');
    const pi = c.isPC ? state.party.findIndex(q => q.id === id) : -1, p = state.party[pi];
    if (p && (p.active || {})[key]){
      p.active = Object.assign({}, p.active); delete p.active[key]; delete p.active[key + ':opt'];
      if (p.activeBy){ p.activeBy = Object.assign({}, p.activeBy); delete p.activeBy[key]; if (!Object.keys(p.activeBy).length) delete p.activeBy; }
      sktStatesSyncAll(); syncPartyToCombat(pi); setTimeout(() => panelDefs.party?._render?.(), 0); return;
    }
    const b = (c.buffs || []).find(x => x && x.label === key); if (!b) return;
    state.combatants[i] = { ...c, buffs: c.buffs.filter(x => x !== b) }; this._applyBuffDelta(i, b, -1);
  },
  _dispel(o){
    const i = o.cond ? state.combatants.findIndex(x => x.id === o.cid) : -1, B = panelDefs.battlemap; if (i >= 0) this._removeCond(i, o.cond);
    if (o.area && B && B._drawings){ B._drawings = B._drawings.filter(t => !(t && t.id === o.area)); B._saveMap(); B._renderAreas(); }
    if (o.held) this._endOn(o.cid, o.held);
    this._log(o.label + ' — ended by Dispel Magic');
    // (the last of it gone, nothing is left to concentrate on)
    const by = state.combatants.find(x => x.id === o.byId), p = by && by.isPC ? (state.party || []).find(x => x.id === by.id) : null;
    const all = p ? p.concentration : by && by.concentration;
    if (by && sktConcOn(all, o.spell) && (!(o.cond || o.area || o.held) || !this._spellsOn().some(x => (x.cond || x.area || x.held) && x.byId === o.byId && x.spell === o.spell))){ const left = sktConcLess(all, o.spell); this._loseConc(by, 'Dispel Magic'); if (left) (p || state.combatants.find(x => x.id === by.id)).concentration = left; }
  },
  _inflictCond(c, x, dc, ability, src){
    if (!c || !x || !x.cond) return '';
    // Swallowed (a 2024 behir's, purple worm's): _swallow — whatever held it
    // already (the behir's constricting grapple restrains it too).
    if (x.swallow && src && state.combatants.includes(c)){ this._swallow(c, x.swallow, src, x.name); return 'applied'; }
    if (x.breaksConc) this._loseConc(c, x.name || 'the sleet');
    const low = x.cond.toLowerCase();
    if (x.then === 'Unconscious' && this._noSleep(c)) return 'immune';
    if (x.unlessImmune && this._dmgImmune(c, x.unlessImmune)) return 'immune';
    if (this._condImmune(c, low) || (/^(charmed|frightened)$/.test(low) && this._wardedFrom(c, src && state.combatants.find(y => y.id === src.id)))) return 'immune';
    if ((c.conditions || []).some(k => String(k).toLowerCase() === low)) return 'had';
    const i = state.combatants.indexOf(c); if (i < 0) return '';
    let dur = x.dur ? Object.assign({}, x.dur) : null;
    if (dur && dur.src){ delete dur.src; dur = src ? Object.assign(dur, { by: src.id, byName: src.name }) : null; }
    // "Until the end of the current turn" (Stinking Cloud's Poisoned): the
    // end of the turn it's put on in, whoever's that is.
    if (dur && dur.kind === 'end-this'){ const now = state.combatants.find(y => y.id === state.activeCombatantId); dur = now ? { kind: 'end-next', by: now.id, byName: now.name, cur: true } : null; }
    // Held by a caster's concentration (Hold Person): ends when that does.
    const conc = x.concSpell && src ? { conc: { id: src.id, spell: x.concSpell } } : {};
    // (the caster is concentrating on it from the moment it lands)
    if (conc.conc){ const by = state.combatants.find(y => y.id === src.id); if (by && !by.isPC && by.concentration !== x.concSpell) by.concentration = x.concSpell; }
    const ab = String(ability || '').slice(0, 3).toLowerCase();
    // (and what damage does to it: ends it — Hypnotic Pattern — or asks a new
    // save — Tasha's Hideous Laughter)
    const onDmg = Object.assign({}, x.endsOnDamage ? { endsOnDamage: true } : {}, x.saveOnDamage && dc ? { dmgSave: { ab, dc } } : {});
    const timer = (dur || x.repeat || conc.conc || Object.keys(onDmg).length || x.failDmg || x.curse || x.free) ? Object.assign({}, dur || {}, x.free ? { free: Object.assign({}, x.free, { dc: x.free.dc || dc }) } : {}, x.curse ? { curse: x.curse, cdc: dc, cby: src ? src.id : '', cname: src ? src.name : '' } : {}, x.repeat && dc ? { save: { ab, dc } } : {}, x.then ? { then: x.then } : {}, x.failDmg && x.failDmg.parts ? { failDmg: x.failDmg } : {}, conc, onDmg) : null;
    if (timer) this._setCondTimer(i, x.cond, timer);
    else state.combatants[i] = { ...c, conditions: [...(c.conditions || []), x.cond] };
    // A second condition that comes with it (the pattern's, the laughter's
    // Incapacitated): its duration and concentration, and it ends with it.
    if (x.also && !this._condImmune(state.combatants[i], x.also) && !(state.combatants[i].conditions || []).includes(x.also))
      this._setCondTimer(i, x.also, Object.assign({}, dur || {}, conc, { with: x.cond }, x.endsOnDamage ? { endsOnDamage: true } : {}));
    if (x.noHeal) this._setCondTimer(i, 'Unhealing', { with: x.cond });
    // Who charmed it: "can't attack the charmer or target it with harmful abilities".
    if (low === 'charmed' && src) state.combatants[i] = { ...state.combatants[i], charmedBy: { id: src.id, name: src.name } };
    // …and who holds it (the grapple ends with them), with what the grapple
    // deals each turn (a trapper's, a 2024 tree blight's: _grappleDots).
    if (low === 'grappled' && src) state.combatants[i] = { ...state.combatants[i], grappledBy: Object.assign({ id: src.id, name: src.name, escape: x.escape || null, also: x.also || null }, x.dot ? { dot: Object.assign({ name: x.name || (src.name + '’s grapple') }, x.dot) } : {}) };
    // …or what the condition itself deals each turn (a vrock's spores: "While
    // Poisoned in this way, a target takes 5 (1d10) poison damage at the
    // start of each of its turns"): _grappleDots brings the card.
    if (x.dot && x.dot.cond && low !== 'grappled' && x.dot.cond.toLowerCase() === low) state.combatants[i] = { ...state.combatants[i], condDots: Object.assign({}, state.combatants[i].condDots, { [x.dot.cond]: Object.assign({ name: x.name || (src ? src.name : x.cond), byId: src ? src.id : null, by: src ? src.name : '' }, x.dot) }) };
    // …and what frightened it: it can't willingly move closer.
    if (low === 'frightened' && src) state.combatants[i] = { ...state.combatants[i], frightenedBy: { id: src.id, name: src.name } };
    return 'applied';
  },

  // A monster trait by name, off its stat block.
  // "While Bloodied, the berserker has Advantage on attack rolls and saving
  // throws" — a stat block's trait, while it has half its hit points or
  // fewer. → { name, atk, save } or null.
  _bloodiedAdv(c){
    if (!c || c.isPC || !(+c.hpMax > 0) || !((c.hp || 0) > 0) || (c.hp || 0) > c.hpMax / 2) return null;
    const e = this.statBlockFor(c), raw = e && (e._raw || e);
    for (const t of [].concat((raw && raw.special_abilities) || [], (raw && raw.trait) || [])){
      const txt = String((t && (t.desc || t.text || (Array.isArray(t.entries) ? t.entries.join(' ') : ''))) || '').replace(/\{@\w+ ([^}|]+)[^}]*\}/g, '$1');
      const m = /\bWhile Bloodied, [^.]*?\bhas Advantage on attack rolls( and saving throws)?/i.exec(txt);
      if (m) return { name: String(t.name || 'Bloodied'), atk: true, save: !!m[1] };
    }
    return null;
  },
  // A golem's Absorption: "Whenever the golem is subjected to lightning
  // damage, it takes no damage and instead regains a number of hit points
  // equal to the lightning damage dealt" (a giant strider's fire: half of
  // it). → { name, mult } for that damage type, or null.
  _absorbOf(c, type){
    if (!c || c.isPC || !type) return null;
    const e = this.statBlockFor(c), raw = e && (e._raw || e);
    for (const t of [].concat((raw && raw.special_abilities) || [], (raw && raw.trait) || [])){
      const txt = String((t && (t.desc || t.text || (Array.isArray(t.entries) ? t.entries.join(' ') : ''))) || '').replace(/\{@\w+ ([^}|]+)[^}]*\}/g, '$1');
      const m = /\bsubjected to (\w+) damage, (?:it|he|she) (?:takes no damage,? and (?:instead )?)?regains a number of hit points equal to (half )?the \w+ damage/i.exec(txt);
      if (m && m[1].toLowerCase() === String(type).toLowerCase()) return { name: String(t.name || 'Absorption'), mult: m[2] ? 0.5 : 1 };
    }
    return null;
  },
  // A flesh golem's Aversion to Fire: "If the golem takes fire damage, it
  // has disadvantage on attack rolls and ability checks until the end of its
  // next turn" (an oblex, a tomb guardian, a gibberling). Taken on its own
  // turn, that turn and the next.
  _noteAversion(c, type){
    if (!c || c.isPC || !type) return;
    const e = this.statBlockFor(c), raw = e && (e._raw || e);
    for (const t of [].concat((raw && raw.special_abilities) || [], (raw && raw.trait) || [])){
      const txt = String((t && (t.desc || t.text || (Array.isArray(t.entries) ? t.entries.join(' ') : ''))) || '').replace(/\{@\w+ ([^}|]+)[^}]*\}/g, '$1');
      const m = /\btakes (\w+) damage, (?:it|he|she) has disadvantage on attack rolls and ability checks until the end of (?:its|his|her) next turn/i.exec(txt);
      if (m && m[1].toLowerCase() === String(type).toLowerCase()){
        c.averse = { name: String(t.name || 'Aversion'), left: c.id === state.activeCombatantId ? 2 : 1 };
        return;
      }
      // A water elemental's Freeze: "If the elemental takes cold damage, it
      // partially freezes; its speed is reduced by 20 feet until the end of
      // its next turn" (2024: "its Speed decreases by 20 feet").
      const f = /\btakes (\w+) damage, (?:it [^;.]*; )?its speed (?:is reduced|decreases) by (\d+) feet until the end of its next turn/i.exec(txt);
      if (f && f[1].toLowerCase() === String(type).toLowerCase()){
        c.slowed = { endBy: c.id, left: c.id === state.activeCombatantId ? 2 : 1, ft: +f[2], why: String(t.name || '') };
        return;
      }
    }
  },
  // A character in Wild Shape has the beast's traits: Namroc as a dire wolf,
  // its Pack Tactics.
  _hasTrait(c, re){
    let e = c && !c.isPC ? this.statBlockFor(c) : null;
    if (c && c.isPC){
      const p = (state.party || []).find(x => x && x.id === c.id), ws = p && p.wildshape;
      if (ws && ws.name && typeof sktFindMonster === 'function') e = sktFindMonster(ws.slug, ws.source) || (typeof csMonster === 'function' ? csMonster(ws.name, ws.source) : null);
    }
    const raw = e && (e._raw || e);
    return !!(raw && [].concat(raw.special_abilities || [], raw.trait || []).some(t => t && re.test(String(t.name || ''))));
  },

  // ─── Exhaustion, 0–6 ─────────────────────────────────────────────────────────
  // A character's level is the one on their sheet (rolls and speed already
  // read it there); a monster's is kept on the combatant.
  _exhLevel(c){
    if (!c) return 0;
    const p = c.isPC ? (state.party || []).find(x => x.id === c.id) : null;
    return Math.max(0, Math.min(6, +((p || c).exhaustion) || 0));
  },
  _promptExhaustion(i){
    const c = state.combatants[i]; if (!c) return;
    const cid = c.id;
    showModal('Exhaustion — ' + c.name, [
      {id:'lvl', label:'Level (0 to 6; 6 is death)', type:'number', value: this._exhLevel(c), min:0},
    ], 'Set').then(r => {
      if (!r) return;
      const n = Math.max(0, Math.min(6, parseInt(r.lvl, 10) || 0));
      const j = state.combatants.findIndex(x => x.id === cid); if (j >= 0) this._setExhaustion(j, n);
    });
  },
  _setExhaustion(i, n){
    const c = state.combatants[i]; if (!c) return;
    // (an older bare "Exhaustion" label goes: the level says it now)
    const conds = (c.conditions || []).filter(x => x !== 'Exhaustion');
    if (c.isPC){
      const pi = state.party.findIndex(p => p.id === c.id);
      if (pi >= 0) state.party[pi] = { ...state.party[pi], exhaustion: n };
      state.combatants[i] = { ...c, conditions: conds };
      // Level 6 is death for a character too (sktExhaustionDeath, party.js).
      if (pi >= 0 && typeof sktExhaustionDeath === 'function') sktExhaustionDeath(state.party[pi]);
      panelDefs.party?._render?.();
    } else {
      const next = { ...c, conditions: conds, exhaustion: n || undefined };
      // "If your Exhaustion level is 6, you die."
      if (n >= 6){ next.hp = 0; next.dead = true; }
      state.combatants[i] = next;
    }
    this._log(c.name + ' — exhaustion ' + n + (n >= 6 ? ': dies' : ''));
    if (n >= 6 && typeof showToast === 'function') showToast('💀 ' + c.name + ' — exhaustion 6: dies', { alert: true });
    save(); this._render(); panelDefs.turnview?._render?.();
  },

  // ─── Lowered maximum HP, from the combat card ───────────────────────────────
  _promptReduceMaxHp(i){
    const c = state.combatants[i]; if (!c) return;
    const cid = c.id;
    showModal('Reduce max HP — ' + c.name, [
      {id:'amt',  label:'Reduce the maximum by', type:'number', value:''},
      {id:'note', label:'Cause (optional, e.g. Life Drain)', type:'text', value: c.hpMaxNote || ''},
    ], 'Reduce').then(r => {
      if (!r) return;
      const idx = state.combatants.findIndex(x => x.id === cid);
      if (idx >= 0) this._reduceMaxHpAt(idx, r.amt, String(r.note || '').trim());
    });
  },
  _reduceMaxHpAt(i, amount, note){
    const c = state.combatants[i]; if (!c) return false;
    const n = Math.max(0, Math.floor(+amount || 0)); if (!n) return false;
    const pi = c.isPC ? state.party.findIndex(p => p.id === c.id) : -1;
    if (pi >= 0 && panelDefs.party && typeof panelDefs.party._reduceMaxHp === 'function'){
      panelDefs.party._reduceMaxHp(pi, n, note);
      this._render();
      return true;
    }
    state.combatants[i] = sktReduceMaxHp(c, n, note);
    save(); this._render();
    const m = state.combatants[i];
    if (typeof showToast === 'function') showToast(m.hpMax <= 0
      ? m.name + '\u2019s max HP is 0 — by the rules, that kills it'
      : m.name + ': max HP ' + m.hpMax + ' (normally ' + m.hpMaxNormal + ')');
    return true;
  },
  // A score lowered until a rest (a shadow's Strength Drain): on the character,
  // and every number worked out from it; a monster's is counted, and said.
  //   → { now, line }
  _lowerScore(t, ab, n){
    const p = t.isPC ? (state.party || []).find(x => x && x.id === t.id) : null, r = p || t, had = +((r.scoreLoss || {})[ab]) || 0;
    const e = p ? null : this.statBlockFor && this.statBlockFor(t), raw = (e && e._raw) || e || {};
    const cur = p ? +((p.abilities || {})[ab]) || 10 : +(raw[SKT_SCORE_NAME[ab].toLowerCase()] || raw[ab]) || 10;
    const now = Math.max(0, cur - (p && p.build ? 0 : had) - n);
    r.scoreLoss = Object.assign({}, r.scoreLoss, { [ab]: had + n });
    return { now, line: SKT_SCORE_NAME[ab] + ' −' + n + ' (now ' + now + ')' + (now <= 0 ? ' — at 0, it dies' : '') };
  },
  _restoreScore(t, ab){
    const p = t.isPC ? (state.party || []).find(x => x && x.id === t.id) : null, r = p || t; if (!r.scoreLoss) return;
    const l = Object.assign({}, r.scoreLoss); delete l[ab];
    if (Object.keys(l).length) r.scoreLoss = l; else delete r.scoreLoss;
  },
  _restoreMaxHpAt(i){
    const c = state.combatants[i]; if (!c || typeof c.hpMaxNormal !== 'number') return false;
    const pi = c.isPC ? state.party.findIndex(p => p.id === c.id) : -1;
    if (pi >= 0 && panelDefs.party && typeof panelDefs.party._restoreMaxHp === 'function'){
      panelDefs.party._restoreMaxHp(pi); this._render(); return true;
    }
    state.combatants[i] = sktRestoreMaxHp(c);
    save(); this._render();
    return true;
  },

  // ─── Conditions with a duration ─────────────────────────────────────────────
  // Conditions stay plain names in c.conditions — every surface that shows
  // them keeps working — and a duration rides beside them in c.condTimers:
  //   { kind:'end-next'|'start-next'|'rounds', left, setRound, setActive,
  //     save:{ab, dc} }
  // "Its next turn" means the affected creature's. A timer set during that
  // creature's own turn does not count the turn it was set in.
  _withoutTimer(c, cond){
    const t = Object.assign({}, c && c.condTimers);
    delete t[cond];
    return Object.keys(t).length ? t : undefined;
  },
  _condTimerText(c, cond){
    const t = c && c.condTimers && c.condTimers[cond]; if (!t) return '';
    const whose = t.by ? (t.byName || 'its source') + '’s' : 'its';
    const d = t.cur ? 'until the end of ' + whose + ' turn'
            : t.kind === 'end-next' ? 'until the end of ' + whose + ' next turn'
            : t.kind === 'start-next' ? 'until the start of ' + whose + ' next turn'
            : t.kind === 'rounds' ? (t.left + ' more round' + (t.left === 1 ? '' : 's') + ' (ends at the end of its turn)')
            : '';
    const sv = t.save ? (d ? '; ' : '') + String(t.save.ab).toUpperCase() + ' save DC ' + t.save.dc + ' at the end of each of its turns' : '';
    return (d + sv) || '';
  },
  _condTimerShort(c, cond){
    const t = c && c.condTimers && c.condTimers[cond]; if (!t) return '';
    const d = t.kind === 'rounds' ? String(t.left) : t.kind === 'end-next' ? 'end' : t.kind === 'start-next' ? 'start' : '';
    return d + (t.save ? (d ? ' · ' : '') + String(t.save.ab).toUpperCase() + ' ' + t.save.dc : '');
  },
  _setCondTimer(i, cond, timer){
    const c = state.combatants[i]; if (!c) return;
    const conds = (c.conditions || []).includes(cond) ? c.conditions : [...(c.conditions || []), cond];
    const timers = Object.assign({}, c.condTimers);
    if (timer) timers[cond] = { ...timer, setRound: state.combatRound || 0, setActive: state.activeCombatantId || null };
    else delete timers[cond];
    state.combatants[i] = { ...c, conditions: conds, condTimers: Object.keys(timers).length ? timers : undefined };
  },
  _promptTimedCondition(i){
    const c = state.combatants[i]; if (!c) return;
    const cid = c.id;
    const names = (typeof SEARCH_DATA !== 'undefined' ? SEARCH_DATA : []).filter(d => d.cat === 'condition').map(d => d.name);
    const uniq = [...new Set(names)];
    showModal('Condition with a duration — ' + c.name, [
      {id:'cond', label:'Condition', type:'select', options: uniq.length ? uniq : ['Stunned'], value: uniq[0]},
      {id:'dur',  label:'Lasts', type:'select', value:'end-next', options:[
        {value:'end-next',   label:'Until the end of its next turn'},
        {value:'start-next', label:'Until the start of its next turn'},
        {value:'rounds',     label:'A number of rounds'},
        {value:'none',       label:'Until removed (or saved against)'}]},
      {id:'rounds', label:'Rounds (if a number of rounds)', type:'number', value:'10'},
      {id:'ab', label:'Repeat save at the end of each of its turns', type:'select', value:'', options:[
        {value:'', label:'No save'}, 'STR','DEX','CON','INT','WIS','CHA']},
      {id:'dc', label:'Save DC', type:'number', value:''},
    ], 'Apply').then(r => {
      if (!r || !r.cond) return;
      const idx = state.combatants.findIndex(x => x.id === cid); if (idx < 0) return;
      const timer = {};
      if (r.dur === 'end-next' || r.dur === 'start-next') timer.kind = r.dur;
      else if (r.dur === 'rounds') { timer.kind = 'rounds'; timer.left = Math.max(1, parseInt(r.rounds, 10) || 1); }
      if (r.ab && parseInt(r.dc, 10) > 0) timer.save = { ab: String(r.ab).toLowerCase(), dc: parseInt(r.dc, 10) };
      this._setCondTimer(idx, r.cond, Object.keys(timer).length ? timer : null);
      save(); this._render();
      if (c.isPC) panelDefs.party?._render?.();
      const t = this._condTimerText(state.combatants[idx], r.cond);
      if (typeof showToast === 'function') showToast(r.cond + ' → ' + c.name + (t ? ' (' + t + ')' : ''));
    });
  },
  // phase 'end': the creature's turn just ended; 'start': its turn begins.
  _tickCondTimers(c, phase){
    if (!c || !c.condTimers) return;
    const ownTurnJustSet = t => t.setActive === c.id && t.setRound === (state.combatRound || 0);
    const timers = Object.assign({}, c.condTimers);
    const ended = [];
    Object.keys(timers).forEach(cond => {
      const t = { ...timers[cond] };
      if (!(c.conditions || []).includes(cond)){ delete timers[cond]; return; }   // removed by hand
      if (t.by) return;                     // counted on its source's turn (_tickByTimers)
      if (phase === 'start' && t.kind === 'start-next' && !ownTurnJustSet(t)){ ended.push(cond); delete timers[cond]; return; }
      if (phase !== 'end') return;
      const skip = ownTurnJustSet(t);
      if (t.save && !skip && sktRuleOn('condSaves')) this._queueCondSave(c, cond, t.save);
      if (t.kind === 'end-next' && !skip){ ended.push(cond); delete timers[cond]; return; }
      if (t.kind === 'rounds' && !skip){
        t.left = (t.left || 1) - 1;
        if (t.left <= 0){ ended.push(cond); delete timers[cond]; return; }
      }
      timers[cond] = t;
    });
    c.condTimers = Object.keys(timers).length ? timers : undefined;
    if (ended.length){
      c.conditions = (c.conditions || []).filter(x => !ended.includes(x));
      // A condition that ended does not still need its save.
      this._condSaves = (this._condSaves || []).filter(p => !(p.cid === c.id && ended.includes(p.cond)));
      ended.forEach(cond => this._log(c.name + ' — ' + cond + ' ends'));
      this._lethargy(c, ended);
      if (typeof showToast === 'function') showToast(c.name + ': ' + ended.join(', ') + ' ended');
      if (c.isPC) setTimeout(() => panelDefs.party?._render?.(), 0);
    }
  },

  // A duration counted on someone else's turn: a monk's Stunning Strike lasts
  // "until the start of YOUR next turn" — the monk's — and Physician's Touch
  // poisons "until the end of your next turn". The timer carries `by` (the
  // source's id); this runs as the source's turn starts or ends.
  // A grapple that hurts each turn (grappledBy.dot, from the hit): "Until the
  // grapple ends, the target takes 10 (2d6 + 3) slashing damage at the start
  // of each of the gaj's turns". As that turn starts — the grappler's, or the
  // held creature's own ("of its turns") — a card asks for the damage:
  // rolled here, the table's roll typed in, or its average. Not once the
  // grapple has ended or the grappler is down.
  // A SPELL'S AREA ON THE MAP acting again (sktSpellZone; d.zone, kept with
  // the drawing): a creature starting or ending its turn in it, walking in,
  // or having it moved onto them — once a turn each. A card asks; its save
  // opens with them ticked. Only on the DM's screen, and with the map open.
  _zoneSeen: {}, _zoneDone: {}, _zoneWalked: {},
  // Spike Growth: what the one whose turn it is has walked through it since
  // it was last asked, on one card that grows as it goes (and shrinks as it
  // takes a step back).
  _zoneWalk(zs){
    const key = sktMoveKey(), B = panelDefs.battlemap, act = (state.combatants || []).find(x => x && x.id === state.activeCombatantId), t = act && sktTokenForCombatant(B._tokens || [], act);
    zs.filter(a => a.zone.walk).forEach(a => {
      const first = !this._zoneWalked[a.id], W = this._zoneWalked[a.id] = this._zoneWalked[a.id] || {}; if (!key || !t || !sktRuleOn('zones')) return;
      // (itself, and whoever it drags through by a grapple)
      const sp = (t.mv && t.mv.k === key && t.mv.sp) || {}, pre = a.id + '|', end = '|' + key;
      const who = new Set([act.id].concat(Object.keys(sp).filter(k => k.indexOf(a.id + '~') === 0).map(k => k.slice(a.id.length + 1)),
        (this._condSaves || []).filter(p => p.dot && p.dot.walk && p.dot.walk.indexOf(pre) === 0 && p.dot.walk.endsWith(end)).map(p => p.cid)));
      who.forEach(cid => {
        const c = state.combatants.find(x => x.id === cid); if (!c || c.dead) return;
        const id = pre + cid + end, ft = +sp[cid === act.id ? a.id : a.id + '~' + cid] || 0;
        if (first){ W[id] = ft; return; }   // (this screen just opened: what it asked before, nobody knows)
        const had = (this._condSaves || []).find(p => p.dot && p.dot.walk === id), from = had ? had.dot.from : W[id] || 0;
        if (ft === (W[id] || 0) || (!had && ft < from)) return;
        W[id] = ft; if (had) this._condSaves = this._condSaves.filter(p => p !== had);
        this._zoneThorns(a, c, ft - from, cid === act.id ? 'moves' : 'is dragged', { walk: id, from });
      });
    });
  },
  // Pushed through it (a Push, a Shove, Thunderous Smite): { area's id: feet }.
  _zonePushed(t, feet){
    if (!feet || document.body.classList.contains('player-mode') || !sktRuleOn('zones')) return;
    const B = panelDefs.battlemap, c = (state.combatants || []).find(x => x && sktTokenForCombatant(B._tokens, x) === t); if (!c || c.dead) return;
    this._zones().forEach(a => { if (feet[a.id]) this._zoneThorns(a, c, feet[a.id], 'is pushed', {}); });
  },
  _zoneThorns(a, c, ft, does, o){
    const n = Math.floor(ft / 5), by = state.combatants.find(x => x.id === a.cast);
    if (n > 0) this._condSaves = (this._condSaves || []).concat([{ k: typeof uid === 'function' ? uid() : String(Date.now()) + Math.random(), cid: c.id, cond: '__dot', dot: { ...o, zone: a.id, does, name: a.spell, label: 'walk', ft, by: by ? by.name : '', byId: a.cast,
      parts: (a.zone.dmg || []).map(y => { const m = /^(\d+)d(\d+)/.exec(y.dice) || [0, 2, 4]; return { dice: m[1] * n + 'd' + m[2], type: y.type, avg: Math.floor(m[1] * n * (+m[2] + 1) / 2) }; }) } }]);
    setTimeout(() => this._renderCondSaves(), 0);
  },
  _zoneArea(id){ const B = panelDefs.battlemap; return !!(B && (B._drawings || []).some(t => t && t.id === id)); },
  _zoneWho(p){ return (p.zone.ids || []).map(id => state.combatants.find(x => x.id === id)).filter(x => x && !x.dead && (x.isPC || (x.hp || 0) > 0)); },
  _zoneMark(a, ids, key){ key = key || sktMoveKey(); if (key) (ids || []).forEach(id => { this._zoneDone[a.id + '|' + id] = key; }); },
  _zoneHit(a, ids, why, key){
    const z = a.zone; if (!z || !key || !ids.length || !sktRuleOn('zones')) return;
    const src = state.combatants.find(x => x.id === a.cast), has = (x, n) => (x.conditions || []).some(k => String(k).toLowerCase() === String(n).toLowerCase());
    const dmg = why === 'start' && z.startDmg ? z.startDmg : z.dmg;
    const who = ids.map(id => state.combatants.find(x => x.id === id)).filter(x => x && !x.dead && (x.isPC || (x.hp || 0) > 0)
      && !(z.foes && sktSideOf(x) === (src ? sktSideOf(src) : 'party'))
      && (this._zoneDone[a.id + '|' + x.id] !== key || (why === 'end' && z.startDmg))
      // (only a condition, and they have it: nothing to ask — already stuck in the web)
      && !(!dmg && !(z.parts || []).length && z.cond && z.cond.cond && has(x, z.cond.cond)));
    if (!who.length) return;
    this._zoneMark(a, who.map(x => x.id), key);
    const k = () => (typeof uid === 'function' ? uid() : String(Date.now()) + Math.random());
    if (dmg) who.forEach(x => { this._condSaves = (this._condSaves || []).concat([{ k: k(), cid: x.id, cond: '__dot', dot: { zone: a.id, name: a.spell, label: why, by: src ? src.name : '', byId: a.cast,
      parts: dmg.map(y => { const m = /^(\d+)d(\d+)(?:\+(\d+))?/.exec(y.dice) || []; return { dice: y.dice, type: y.type, avg: Math.floor((+m[1] || 0) * ((+m[2] || 0) + 1) / 2) + (+m[3] || 0) }; }) } }]); });
    else this._condSaves = (this._condSaves || []).concat([{ k: k(), cid: who[0].id, cond: '__zone', zone: { aid: a.id, ids: who.map(x => x.id), why } }]);
    setTimeout(() => this._renderCondSaves(), 0);
  },
  _zones(){ const B = panelDefs.battlemap; return B && B._body ? (B._drawings || []).filter(t => t && t.k === 'tpl' && t.zone && t.spell) : []; },
  _zoneTurn(c, phase){
    if (document.body.classList.contains('player-mode') || !c || c.dead) return;
    const B = panelDefs.battlemap;
    this._zones().forEach(a => { if (a.zone[phase] && B._areaTargets(a).includes(c.id)) this._zoneHit(a, [c.id], phase, (state.combatRound || 1) + ':' + c.id); });
  },
  // Who is in each area now against who was: an area just laid only notes
  // them (its cast asks for its own saves).
  _zoneWatch(){
    const B = panelDefs.battlemap, zs = this._zones(), now = {};
    zs.forEach(a => {
      if (!a.zone.enter) return;
      // (a sphere rolled into a creature's space: whoever stands where it is)
      const ids = a.zone.ram ? this._rammed(a) : B._areaTargets(a), o = a.shape === 'aura' ? (B._tokens || []).find(t => t.id === a.tok) : a, at = o ? Math.round(o.x) + ',' + Math.round(o.y) : '', was = this._zoneSeen[a.id];
      now[a.id] = { ids, at };
      // (its saves come by themselves from here on: the cast's card is done)
      if (!was && a.zone.later && sktRuleOn('zones')){ const p = (state.party || []).find(x => x && x.id === a.cast); if (p && (p.castReq || []).some(r => r.spell === a.spell)){ p.castReq = p.castReq.filter(r => r.spell !== a.spell); save(); panelDefs.turnview?._render?.(); } }
      if (!was || (was.at !== at && !a.zone.moves) || (a.zone.ram && was.at === at)) return;
      this._zoneHit(a, ids.filter(id => !was.ids.includes(id)), 'enter', sktMoveKey());
    });
    this._zoneSeen = now;
    this._zoneWalk(zs);
  },
  _rammed(a){
    const B = panelDefs.battlemap, m = B._areaMid(a), u = B._tokenUnitScreen() / 2; if (!m) return [];
    return [...new Set((B._tokens || []).filter(t => t.x != null && !t.dead && Math.max(Math.abs(t.x - m.x), Math.abs(t.y - m.y)) < (t.size || 1) * u).map(t => (B._combatantFor(t) || {}).id).filter(Boolean))];
  },
  // Protection from Evil and Good on this one (or a 2014 Devotion paladin's
  // Purity of Spirit), against a creature of those kinds.
  _wardedFrom(c, by){
    if (!c || !by || by.isPC) return false;
    const K = 'Protection from Evil and Good', p = c.isPC ? (state.party || []).find(x => x.id === c.id) : null;
    if (!((p && (p.active || {})[K]) || (c.buffs || []).some(b => b && b.label === K) || (((p || {}).sheet || {}).featureList || []).some(f => f && f.name === 'Purity of Spirit'))) return false;
    const e = this.statBlockFor(by), t = ((e || {})._raw || {}).type;
    return /\b(aberration|celestial|elemental|fey|fiend|undead)\b/i.test(String((t && t.type) || t || by.type || ''));
  },
  // The card's words: "Ogre ends its turn in Moonbeam: CON save DC 15, 2d10 radiant, half on a success".
  _zoneCard(p){
    const a = panelDefs.battlemap._drawings.find(t => t && t.id === p.zone.aid), z = a.zone, who = this._zoneWho(p), many = who.length > 1;
    const does = p.zone.why === 'start' ? 'starts its turn in' : p.zone.why === 'end' ? 'ends its turn ' + (a.pack ? 'near' : 'in') : z.ram ? (many ? 'are' : 'is') + ' hit by' : (many ? 'are now ' : 'is now ') + (a.pack ? 'near' : 'in');
    const then = (z.parts || []).map(x => x.dice + (x.type ? ' ' + x.type : '')).join(' + ') + ((z.parts || []).length && z.half ? ', half on a success' : '') + (z.cond && z.cond.cond ? ((z.parts || []).length ? ', ' : '') + 'or ' + z.cond.cond.toLowerCase() : '');
    return `<div class="cond-save" data-k="${esc(p.k)}" role="alertdialog" aria-label="${esc(a.spell)}">
        <div class="cond-save-what"><b>${who.map(x => esc(x.name)).join(', ')}</b> ${does} <b>${esc(a.spell)}</b>: ${esc(z.ab)} save DC ${+z.dc || ''}${then ? ', ' + esc(then) : ''}</div>
        <div class="cond-save-btns">
          <button class="btn small primary" data-csp="zone">Roll the save${many ? 's' : ''}</button>
          <button class="btn small" data-csp="fail">Skip</button>
        </div></div>`;
  },
  _grappleDots(c, phase){
    if (!c) return;
    let any = false;
    const atEnd = phase === 'end';
    (state.combatants || []).forEach(x => {
      const gb = x && x.grappledBy, d = gb && gb.dot;
      if (atEnd || !d || x.dead || !(x.conditions || []).some(k => /^grappled$/i.test(String(k)))) return;
      const src = (state.combatants || []).find(y => y.id === gb.id);
      if (!src || src.dead || (+src.hp || 0) <= 0) return;
      if (d.whose === 'target' ? x.id !== c.id : gb.id !== c.id) return;
      this._condSaves = (this._condSaves || []).filter(q => !(q.cid === x.id && q.dot && !q.dot.cond));
      this._condSaves.push({ k: (typeof uid === 'function' ? uid() : String(Date.now()) + x.id), cid: x.id, cond: '__dot', dot: Object.assign({ by: gb.name, byId: gb.id }, d) });
      any = true;
    });
    // …and a condition that hurts each turn while it lasts (condDots, set
    // by _inflictCond / the Turn View's hit): a vrock's spores on the
    // poisoned creature's turns, a gug's chew on the gug's. Gone once the
    // condition is.
    (state.combatants || []).forEach(x => {
      if (!x || !x.condDots) return;
      const has = n => (x.conditions || []).some(k => String(k).toLowerCase() === String(n).toLowerCase());
      Object.keys(x.condDots).forEach(n => { if (!has(n)) delete x.condDots[n]; });
      if (!Object.keys(x.condDots).length){ x.condDots = undefined; return; }
      if (x.dead) return;
      Object.keys(x.condDots).forEach(n => {
        const d = x.condDots[n];
        if ((d.at === 'end') !== atEnd) return;
        if (d.whose === 'target' ? x.id !== c.id : d.byId !== c.id) return;
        this._condSaves = (this._condSaves || []).filter(q => !(q.cid === x.id && q.dot && q.dot.cond === n));
        this._condSaves.push({ k: (typeof uid === 'function' ? uid() : String(Date.now()) + x.id + n), cid: x.id, cond: '__dot', dot: Object.assign({}, d, { cond: n }) });
        any = true;
      });
    });
    // …and what burns or eats at it until put out (ongoing: on fire, Burning,
    // covered in acid), as its own turn starts; a minute's worth runs out.
    (state.combatants || []).forEach(x => {
      if (!x || !x.ongoing || x.dead || (!x.isPC && (x.hp || 0) <= 0)) return;
      Object.keys(x.ongoing).forEach(k => {
        const d = x.ongoing[k];
        if ((d.at === 'end') !== atEnd) return;   // (a Vitriolic Sphere's 5d4, at the end of its next turn)
        if (d.whose === 'target' ? x.id !== c.id : d.byId !== c.id) return;
        if (d.left){ d.turns = (d.turns || 0) + 1; if (d.turns > d.left){ this._endOngoing(x, k, d.shot ? 'done' : 'a minute is up'); return; } }
        if (!(d.parts || []).length) return;
        this._condSaves = (this._condSaves || []).filter(q => !(q.cid === x.id && q.dot && q.dot.ongoing === k));
        this._condSaves.push({ k: (typeof uid === 'function' ? uid() : String(Date.now()) + x.id + k), cid: x.id, cond: '__dot', dot: Object.assign({}, d, { ongoing: k }) });
        any = true;
      });
    });
    if (any) setTimeout(() => this._renderCondSaves(), 0);
  },
  _tickByTimers(src, phase){
    if (!src) return;
    (state.combatants || []).forEach(x => {
      if (!x.condTimers) return;
      const timers = Object.assign({}, x.condTimers), ended = [];
      Object.keys(timers).forEach(cond => {
        const t = timers[cond];
        if (!t || t.by !== src.id) return;
        if (!(x.conditions || []).includes(cond)){ delete timers[cond]; return; }
        // Set during this very turn of the source: its NEXT turn is the one.
        // (…unless it's this turn's: "until the end of the current turn")
        if (t.setActive === src.id && t.setRound === (state.combatRound || 0) && !t.cur) return;
        if ((phase === 'start' && t.kind === 'start-next') || (phase === 'end' && t.kind === 'end-next')){ ended.push(cond); delete timers[cond]; }
      });
      x.condTimers = Object.keys(timers).length ? timers : undefined;
      if (ended.length){
        x.conditions = (x.conditions || []).filter(k => !ended.includes(k));
        ended.forEach(cond => this._log(x.name + ' — ' + cond + ' ends'));
        if (typeof showToast === 'function') showToast(x.name + ': ' + ended.join(', ') + ' ended');
        if (x.isPC) setTimeout(() => panelDefs.party?._render?.(), 0);
      }
    });
  },

  // ─── End-of-turn saves (Hold Person and friends) ────────────────────────────
  // A small card that stays up until answered, over whatever panel is open —
  // the Turn View is where a DM usually is when a turn ends.
  // A concentration save: { conc: the spell, ccId: the character's phone check }.
  _queueConcSave(c, dc, spell, ccId){
    this._condSaves = (this._condSaves || []).filter(p => !(p.cid === c.id && p.conc));
    this._condSaves.push({ k: (typeof uid === 'function' ? uid() : String(Date.now())), cid: c.id, cond: '__conc', conc: spell, ccId: ccId || null, ab: 'con', dc });
    setTimeout(() => this._renderCondSaves(), 0);
  },
  // Still to be answered: the condition still on; the spell still held (and,
  // for a character, not already answered on their phone).
  // Who a card is for: the creature in the fight — or, for a concentration
  // save between fights (the Party tracker's damage), the character.
  _condSaveWho(p){
    const c = state.combatants.find(x => x.id === p.cid);
    if (c || !p.conc) return c || null;
    const m = (state.party || []).find(x => x && x.id === p.cid);
    return m ? { id: m.id, isPC: true, name: m.name, conditions: m.conditions || [] } : null;
  },
  _condSaveLive(p){
    const c = this._condSaveWho(p); if (!c) return false;
    if (p.heal) return !c.dead;
    if (p.zone) return this._zoneArea(p.zone.aid) && this._zoneWho(p).length > 0;
    if (p.dot && p.dot.zone) return !c.dead && this._zoneArea(p.dot.zone);
    if (p.regurg) return !c.dead && (c.hp || 0) > 0 && (state.combatants || []).some(o => o && o.swallowedBy && o.swallowedBy.id === c.id && !o.swallowedBy.dead && !o.swallowedBy.verb);
    if (p.dot && p.dot.free) return !c.dead && (c.conditions || []).includes(p.dot.cond);
    if (p.dot && p.dot.ongoing) return !c.dead && !!(c.ongoing && c.ongoing[p.dot.ongoing]);
    if (p.dot && p.dot.cond) return !c.dead && (c.conditions || []).some(k => String(k).toLowerCase() === p.dot.cond.toLowerCase()) && !!(c.condDots && c.condDots[p.dot.cond]);
    if (p.dot) return !c.dead && (c.conditions || []).some(k => /^grappled$/i.test(String(k))) && !!c.grappledBy && c.grappledBy.id === p.dot.byId;
    if (p.conc){
      if (!c.isPC) return c.concentration === p.conc;
      const pc = state.party.find(x => x.id === c.id);
      return !!pc && pc.concentration === p.conc && !!pc.concCheck && (!p.ccId || pc.concCheck.id === p.ccId);
    }
    return (c.conditions || []).includes(p.cond);
  },
  _queueCondSave(c, cond, sv){
    this._condSaves = (this._condSaves || []).filter(p => !(p.cid === c.id && p.cond === cond));
    this._condSaves.push({ k: (typeof uid === 'function' ? uid() : String(Date.now())), cid: c.id, cond, ab: sv.ab, dc: sv.dc });
    setTimeout(() => this._renderCondSaves(), 0);
  },
  _renderCondSaves(){
    if (document.body.classList.contains('player-mode')) return;
    let host = document.getElementById('cond-save-stack');
    if (!host){
      host = document.createElement('div');
      host.id = 'cond-save-stack'; host.className = 'cond-save-stack';
      host.addEventListener('click', e => {
        const b = e.target.closest('[data-csp]'); if (!b) return;
        this._answerCondSave(b.closest('[data-k]').dataset.k, b.dataset.csp, b.dataset.r);
      });
      document.body.appendChild(host);
    }
    const live = (this._condSaves || []).filter(p => this._condSaveLive(p));
    this._condSaves = live;
    // With the Turn View open the cards are in it, in the strip above End
    // turn: floating in this corner they sat on that very button.
    const T = panelDefs.turnview, inTv = !!(T && T._body && T._body.isConnected && T._body.getClientRects().length);
    host.innerHTML = inTv ? '' : this._condSaveCards();
    host.hidden = inTv || !live.length;
    if (T && T._body) T._render();
  },
  // The cards for the end-of-turn saves waiting (each answered by data-csp).
  _condSaveCards(){
    return (this._condSaves || []).filter(p => this._condSaveLive(p)).map(p => {
      const c = this._condSaveWho(p);
      if (p.zone) return this._zoneCard(p);
      if (p.heal) return `<div class="cond-save" data-k="${esc(p.k)}" role="alertdialog" aria-label="${esc(p.heal.name)}">
        <div class="cond-save-what">✚ <b>${esc(c.name)}</b> — ends its turn under half its hit points: <b>${esc(p.heal.name)}</b>, ${esc(p.heal.die)} + ${p.heal.plus} back</div>
        <div class="cond-save-btns">
          <button class="btn small primary" data-csp="roll">🎲 Roll</button>
          <input type="number" class="cs-their" min="1" max="6" placeholder="their ${esc(p.heal.die.replace(/^1/, ''))}" aria-label="Their roll" style="width:5.5em">
          <button class="btn small" data-csp="their">Their roll</button>
          <button class="btn small" data-csp="fail">Skip</button>
        </div></div>`;
      if (p.dot){
        const parts = p.dot.parts || [];
        return `<div class="cond-save" data-k="${esc(p.k)}" role="alertdialog" aria-label="${esc(p.dot.name)}">
        <div class="cond-save-what">${p.dot.cond || p.dot.ongoing || p.dot.zone ? '' : '⛓ '}<b>${esc(c.name)}</b> — ${p.dot.zone ? (p.dot.label === 'walk' ? p.dot.does + ' ' + p.dot.ft + ' ft through ' : p.dot.label === 'start' ? 'starts its turn in ' : p.dot.label === 'end' ? 'ends its turn in ' : 'is now in ') + esc(p.dot.name) : p.dot.ongoing ? esc(p.dot.name) + (p.dot.name === p.dot.label ? '' : ' (' + esc(p.dot.label) + ')') : p.dot.cond ? esc(p.dot.name) + ' (' + esc(p.dot.label || p.dot.cond.toLowerCase()) + ')' : 'held by ' + esc(p.dot.name)}: <b>${parts.map(x => x.avg + (String(x.dice) === String(x.avg) ? '' : ' (' + esc(x.dice) + ')') + ' ' + esc(x.type || 'hit points lost')).join(' + ')}</b>${p.dot.save ? ' unless it makes a DC ' + p.dot.save.dc + ' ' + esc(String(p.dot.save.ab).toUpperCase()) + ' save' : ''}</div>
        <div class="cond-save-btns">
          <button class="btn small primary" data-csp="roll">🎲 Roll</button>
          ${parts.map((x, j) => `<input type="number" class="cs-their" data-part="${j}" min="0" placeholder="${esc(x.dice)}" aria-label="The table's roll, ${esc(x.type)}" style="width:5.5em">`).join('')}
          <button class="btn small" data-csp="their">Typed</button>
          <button class="btn small" data-csp="avg">${parts.reduce((n, x) => n + x.avg, 0)}</button>
          ${p.dot.save ? `<button class="btn small" data-csp="dotsave" title="Roll its DC ${p.dot.save.dc} ${esc(String(p.dot.save.ab).toUpperCase())} save: made, no damage; failed, the damage rolled">🎲 Save</button>` : ''}<button class="btn small" data-csp="fail"${p.dot.save ? ' title="It made the save (rolled at the table): no damage"' : ''}>${p.dot.save ? 'Saved' : 'Skip'}</button>
          ${p.dot.ongoing && !p.dot.shot ? `<button class="btn small" data-csp="end" title="${p.dot.attach ? 'Pulled off, or let go' : p.dot.key === 'covered' ? 'Scraped or washed off' : 'Put out: doused, or rolled out'} before it hurt — no damage, and it's over">${p.dot.attach ? 'Detached' : p.dot.key === 'covered' ? 'Scraped off' : 'Put out'}</button>` : ''}
        </div></div>`;
      }
      const bonus = this.saveBonus(c, p.ab);
      if (p.regurg) return `<div class="cond-save" data-k="${esc(p.k)}" role="alertdialog" aria-label="Regurgitate">
        <div class="cond-save-what"><b>${esc(c.name)}</b> — took ${p.regurg.dmg} from ${esc(p.regurg.by)}, inside it (${p.regurg.min}+): CON save DC ${p.dc}, or it regurgitates everything it swallowed, prone</div>
        <div class="cond-save-btns">
          <button class="btn small primary" data-csp="roll">🎲 Roll (${bonus >= 0 ? '+' : ''}${bonus})</button>
          <button class="btn small" data-csp="pass">Holds it down</button>
          <button class="btn small" data-csp="fail">Regurgitates</button>
        </div></div>`;
      if (p.conc) return `<div class="cond-save" data-k="${esc(p.k)}" role="alertdialog" aria-label="Concentration save">
        <div class="cond-save-what">🌀 <b>${esc(c.name)}</b> — took damage: CON save DC ${p.dc} to keep <b>${esc(p.conc)}</b></div>
        ${c.isPC ? '<div class="cond-save-wait dim">📱 their phone asks them too</div>' : ''}
        <div class="cond-save-btns">
          <button class="btn small primary" data-csp="roll">🎲 Roll (${bonus >= 0 ? '+' : ''}${bonus})</button>
          <button class="btn small" data-csp="pass">Kept</button>
          <button class="btn small" data-csp="fail">Lost</button>
        </div></div>`;
      // Rolled and failed, with something left that might turn it.
      if (p.rolled) return `<div class="cond-save" data-k="${esc(p.k)}" role="alertdialog" aria-label="Saving throw">
        <div class="cond-save-what">⟳ <b>${esc(c.name)}</b> — ${esc(String(p.ab).toUpperCase())} ${p.rolled.total} vs DC ${p.dc}: failed, still <b>${esc(p.cond)}</b>. Still:</div>
        <div class="cond-save-btns">${this._rescueButtons(c, p.rolled, p.ab, p.dc, 'data-csp="rescue"')}
          <button class="btn small" data-csp="fail">It stays</button>
        </div></div>`;
      return `<div class="cond-save" data-k="${esc(p.k)}" role="alertdialog" aria-label="Saving throw">
        <div class="cond-save-what">⟳ <b>${esc(c.name)}</b> — end of turn: ${esc(String(p.ab).toUpperCase())} save DC ${p.dc} to end <b>${esc(p.cond)}</b></div>
        ${p.asked ? `<div class="cond-save-wait dim">📱 waiting for ${esc(c.name)} to roll…</div>` : ''}
        <div class="cond-save-btns">
          <button class="btn small primary" data-csp="roll">🎲 Roll (${bonus >= 0 ? '+' : ''}${bonus})</button>
          ${c.isPC && !p.asked ? '<button class="btn small" data-csp="ask" title="Ask the player to roll it on their phone">📱 Ask</button>' : ''}
          <button class="btn small" data-csp="pass">Saved</button>
          <button class="btn small" data-csp="fail">Failed</button>
        </div></div>`;
    }).join('');
  },
  _answerCondSave(k, how, key){
    const p = (this._condSaves || []).find(x => x.k === k); if (!p) return;
    const i = state.combatants.findIndex(c => c.id === p.cid);
    const c = state.combatants[i];
    if (p.conc){ this._answerConcSave(p, this._condSaveWho(p), how); return; }
    if (p.zone){
      const a = (panelDefs.battlemap._drawings || []).find(t => t && t.id === p.zone.aid), who = this._zoneWho(p);
      this._condSaves = this._condSaves.filter(x => x.k !== k); this._renderCondSaves();
      if (how !== 'zone' || !a || !who.length) return;
      const z = a.zone, src = state.combatants.find(x => x.id === a.cast);
      // (a hunting trap snaps shut once)
      if (z.once){ const B = panelDefs.battlemap; B._drawings = B._drawings.filter(t => t !== a); B._saveMap(); B._renderAreas(); }
      this.openAreaSave({ name: (src ? src.name + ' · ' : '') + a.spell, ab: z.ab, dc: z.dc, parts: z.parts || [], half: !!z.half, full: !!z.full, exclude: null, spell: !z.gear, cond: z.cond || null, targets: who.map(x => x.id), src: src ? { id: src.id, name: src.name } : null });
      return;
    }
    if (p.regurg){
      this._condSaves = this._condSaves.filter(x => x.k !== k);
      if (!c || !this._condSaveLive(p)){ this._renderCondSaves(); return; }
      let passed = how === 'pass', said = '';
      if (how === 'roll'){ const sv = this.rollSave(c, 'con', p.dc); passed = sv.passed; said = ' — CON ' + (sv.total == null ? sv.detail : sv.total + ' (' + sv.detail + ')') + ' vs DC ' + p.dc; }
      const out = passed ? [] : state.combatants.filter(o => o && o.swallowedBy && o.swallowedBy.id === c.id && !o.swallowedBy.dead && !o.swallowedBy.verb);
      out.forEach(o => this._unswallow(o, 'regurgitated'));
      const line = c.name + said + (passed ? ' — holds it down' : ' — regurgitates ' + out.map(o => o.name).join(', ') + ', prone');
      this._log(line);
      const T = panelDefs.turnview; if (T && Array.isArray(T._log)) T._log.unshift(esc(line));
      if (typeof showToast === 'function') showToast(line);
      save(); this._render(); panelDefs.party?._render?.(); this._renderCondSaves(); panelDefs.turnview?._render?.();
      return;
    }
    if (p.dot){
      // (a card left on screen after the grapple or the condition ended —
      // escaped, saved, cleared by hand: nothing to deal)
      if (!this._condSaveLive(p)){ this._condSaves = this._condSaves.filter(x => x.k !== k); this._renderCondSaves(); return; }
      // (put out, scraped off — by anyone — before it hurt: over, nothing dealt)
      if (how === 'end' && p.dot.ongoing){ this._condSaves = this._condSaves.filter(x => x.k !== k); if (c){ this._endOngoing(c, p.dot.ongoing, p.dot.attach ? 'pulled off' : p.dot.key === 'covered' ? 'scraped off' : 'put out'); save(); this._render(); panelDefs.turnview?._render?.(); } this._renderCondSaves(); return; }
      const parts = p.dot.parts || [];
      let rs = null;
      // (a shambling mound's: "must succeed on a DC 14 Constitution saving
      // throw at the start of each of the mound's turns or take …")
      if (how === 'dotsave' && p.dot.save && c){
        const sv = this.rollSave(c, p.dot.save.ab, p.dot.save.dc);
        const said = c.name + ' — ' + p.dot.name + ': ' + String(p.dot.save.ab).toUpperCase() + ' save ' + sv.total + ' (' + sv.detail + ') vs DC ' + p.dot.save.dc;
        if (sv.passed){
          this._condSaves = this._condSaves.filter(x => x.k !== k);
          this._log(said + ' — saved, no damage');
          const T = panelDefs.turnview; if (T && Array.isArray(T._log)) T._log.unshift(esc(said) + ' — saved, no damage');
          if (typeof showToast === 'function') showToast(said + ' — saved');
          save(); this._render(); this._renderCondSaves(); return;
        }
        this._log(said + ' — failed');
        how = 'roll';
      }
      if (how === 'their'){
        const card = Array.from(document.querySelectorAll('.cond-save[data-k]')).find(x => x.dataset.k === k);
        const typed = key != null && key !== '' ? String(key).split(',') : parts.map((x, j) => { const inp = card && card.querySelector('.cs-their[data-part="' + j + '"]'); return inp ? inp.value : ''; });
        const bad = parts.findIndex((x, j) => typed[j] == null || String(typed[j]).trim() === '' || !(Math.floor(+typed[j]) >= 0));
        if (bad >= 0){ const inp = card && card.querySelector('.cs-their[data-part="' + bad + '"]'); if (inp) inp.focus(); return; }
        rs = parts.map((x, j) => ({ total: Math.floor(+typed[j]), detail: x.dice + ' ' + Math.floor(+typed[j]) + ' (rolled)' }));
      } else if (how === 'roll') rs = parts.map(x => sktRollDice(x.dice));
      else if (how === 'avg') rs = parts.map(x => ({ total: x.avg, detail: 'average' }));
      this._condSaves = this._condSaves.filter(x => x.k !== k);
      if (rs && c && i >= 0){
        const said = [];
        parts.forEach((x, j) => {
          const j2 = state.combatants.findIndex(y => y.id === p.cid); if (j2 < 0) return;
          this._applyHpDelta(j2, -(+rs[j].total || 0), x.type);
          said.push(rs[j].total + ' ' + (x.type || 'hit points lost') + ' (' + (rs[j].detail || x.dice) + ')' + (this._lastDamageNote && this._lastDamageNote !== '(' + x.type + ')' ? ' ' + this._lastDamageNote : ''));
        });
        const now = state.combatants.find(x => x.id === p.cid) || c;
        // (a 2024 frog's, once: "If that damage doesn't kill it, the frog disgorges it")
        if (p.dot.once && now.swallowedBy && (now.hp || 0) > 0 && !now.dead) this._unswallow(now, 'disgorged');
        // (a stirge's: "after it drains 10 hit points of blood from the target", it lets go)
        const og = p.dot.ongoing && now.ongoing && now.ongoing[p.dot.ongoing];
        if (og && og.attach && og.cap){ og.drained = (og.drained || 0) + rs.reduce((n, r) => n + (+r.total || 0), 0); if (og.drained >= og.cap) this._endOngoing(now, p.dot.ongoing, 'drained ' + og.drained + ' hit points'); }
        if (og && og.shot) this._endOngoing(now, p.dot.ongoing, '');
        const line = `${p.dot.name}: ${said.join(' + ')} · ${now.hp} HP`;
        this._log(`${c.name} — ${line}`);
        const T = panelDefs.turnview;
        if (T && Array.isArray(T._log)) T._log.unshift('<strong>' + esc(c.name) + '</strong> — ' + esc(line));
        if (typeof showToast === 'function') showToast(c.name + ' — ' + line);
        save(); this._render(); panelDefs.party?._render?.();
      }
      this._renderCondSaves();
      return;
    }
    if (p.heal){
      let n = null;
      if (how === 'their'){
        const inp = Array.from(document.querySelectorAll('.cond-save[data-k] .cs-their')).find(x => x.closest('[data-k]').dataset.k === k);
        n = Math.floor(+(key != null && key !== '' ? key : inp && inp.value));
        if (!(n >= 1)){ if (inp) inp.focus(); return; }
      }
      this._condSaves = this._condSaves.filter(x => x.k !== k);
      if ((how === 'roll' || how === 'their') && c && i >= 0){
        const r = n != null ? { total: n, detail: p.heal.die + ' ' + n + ' (theirs)' } : sktRollDice(p.heal.die);
        const was = +c.hp || 0;
        this._applyHpDelta(i, r.total + p.heal.plus, null);
        const got = Math.max(0, ((state.combatants[i] || c).hp || 0) - was);
        const line = `${p.heal.name}: +${got} hit points (${r.detail || p.heal.die + ' ' + r.total} + ${p.heal.plus})`;
        this._log(`${c.name} — ${line}`);
        const T = panelDefs.turnview;
        if (T && Array.isArray(T._log)) T._log.unshift('<strong>' + esc(c.name) + '</strong> — ' + esc(line));
        if (typeof showToast === 'function') showToast(c.name + ' — ' + line);
        save(); this._render(); panelDefs.party?._render?.();
      }
      this._renderCondSaves();
      return;
    }
    let passed = how === 'pass';
    if (how === 'rescue'){
      if (!c || !p.rolled) return;
      const line = this._rollRescue(c, p.rolled, p.ab, p.dc, key); if (!line) return;
      this._spendRescues(c, p.rolled);
      this._log(`${c.name} vs ${p.cond} — ${line}`);
      if (typeof showToast === 'function') showToast(`${c.name}: ${line}${p.rolled.passed ? ', ' + p.cond + ' ends' : ''}`);
      if (c.isPC) panelDefs.party?._render?.();
      if (!p.rolled.passed){ save(); this._renderCondSaves(); return; }
      passed = true;
    } else if (how === 'ask' && c){
      // The player rolls it on their phone; the answer comes back through
      // _condSaveOnAnswers. The DM can still roll it or call it meanwhile.
      const req = typeof sktAskRoll === 'function' ? sktAskRoll({ kind: 'save', ab: p.ab, dc: p.dc, name: p.cond, pcs: [c.id], via: 'cond' }) : null;
      if (req){ p.asked = req.id; this._renderCondSaves(); }
      return;
    } else if ((how === 'roll' || how === 'answer') && c){
      // 'answer': the total the player rolled (`key`).
      const r = how === 'answer' ? { total: +key, nat: null, passed: +key >= p.dc, auto: '', detail: 'their roll' }
        : this.rollSave(c, p.ab, p.dc, { spell: !!p.spell, cond: p.cond });
      p.asked = null;
      passed = r.passed;
      this._log(`${c.name} ${String(p.ab).toUpperCase()} save vs ${p.cond}: ${r.auto ? 'fails' : r.total} (${r.detail}) — ${passed ? 'saved' : 'failed'}`);
      if (typeof showToast === 'function') showToast(`${c.name}: ${String(p.ab).toUpperCase()} ${r.auto ? r.detail : r.total + ' vs DC ' + p.dc} — ${passed ? 'saved, ' + p.cond + ' ends' : 'failed'}`);
      // A character's failure with a die left to turn it: the card stays.
      const row = { total: r.auto ? null : r.total, nat: r.nat, passed, detail: r.detail, used: [], cond: p.cond };
      if (!passed && this._saveRescues(c, row, p.ab, p.dc).some(x => x.ok)){ p.rolled = row; this._renderCondSaves(); return; }
    } else if (c){
      this._log(`${c.name} — ${p.cond}: save ${passed ? 'passed' : 'failed'}`);
    }
    this._condSaves = this._condSaves.filter(x => x.k !== k);
    // Phantasmal Killer: "On a failed save, it takes the Psychic damage again."
    const fd = !passed && c && ((c.condTimers || {})[p.cond] || {}).failDmg;
    if (fd) this._condSaves.push({ k: k + 'd', cid: c.id, cond: '__dot', dot: { free: true, cond: p.cond, name: fd.name, label: 'failed the save', parts: fd.parts.map(x => { const m = /^(\d+)d(\d+)/.exec(x.dice) || [0, 1, 1]; return { dice: x.dice, type: x.type, avg: Math.floor(+m[1] * (+m[2] + 1) / 2) }; }) } });
    // Sleep: the second save failed, it's asleep for the rest of the minute.
    const tt = !passed && c ? (c.condTimers || {})[p.cond] : null;
    if (tt && tt.then){
      state.combatants[i] = { ...c, conditions: (c.conditions || []).filter(x => x !== p.cond), condTimers: this._withoutTimer(c, p.cond) };
      const on = Object.assign({}, tt); ['then', 'save', 'setRound', 'setActive'].forEach(k => delete on[k]);
      this._setCondTimer(i, tt.then, on); this._log(c.name + ' — ' + tt.then); if (typeof showToast === 'function') showToast(c.name + ' is ' + tt.then.toLowerCase());
      save(); this._render(); if (c.isPC) panelDefs.party?._render?.();
    }
    if (passed && c){
      const linked = Object.keys(c.condTimers || {}).filter(k => (c.condTimers[k] || {}).with === p.cond);
      let tm = this._withoutTimer(c, p.cond); linked.forEach(k => { if (tm){ tm = Object.assign({}, tm); delete tm[k]; if (!Object.keys(tm).length) tm = undefined; } });
      state.combatants[i] = { ...c, conditions: (c.conditions || []).filter(x => x !== p.cond && !linked.includes(x)), condTimers: tm };
      save(); this._render();
      if (c.isPC) panelDefs.party?._render?.();
    }
    this._renderCondSaves();
  },

  // Kept or lost: rolled here, or as said at the table. A character's phone
  // check is answered with it.
  _answerConcSave(p, c, how){
    this._condSaves = (this._condSaves || []).filter(x => x.k !== p.k);
    if (!c){ this._renderCondSaves(); return; }
    let kept = how === 'pass', line = '';
    if (how === 'roll'){
      const sv = this.rollSave(c, 'con', p.dc, { conc: true });
      kept = sv.passed; line = sv.auto ? sv.detail : sv.total + ' vs DC ' + p.dc + ' (' + sv.detail + ')';
    }
    if (c.isPC){
      const pi = state.party.findIndex(x => x.id === c.id);
      if (pi >= 0) state.party[pi] = Object.assign({}, state.party[pi], { concCheck: null }, kept ? {} : { concentration: null });
    } else if (!kept) c.concentration = null;
    this._log(`${c.name} ${kept ? 'keeps concentrating on' : 'loses concentration —'} ${p.conc}${kept ? '' : ' ends'}${line ? ' (CON ' + line + ')' : ''}`);
    showToast(kept ? `🌀 ${c.name} keeps ${p.conc}` : `🌀 ${p.conc} ends — ${c.name} lost concentration`, kept ? {} : { alert: true });
    save(); this._render(); if (c.isPC) panelDefs.party?._render?.();
    this._renderCondSaves();
  },
  // A player's answer to an end-of-turn save asked from its card.
  _condSaveOnAnswers(r){
    if (!r || r.via !== 'cond') return;
    (this._condSaves || []).filter(p => p.asked === r.id).forEach(p => {
      const a2 = (r.answers || {})[p.cid];
      if (!a2 || a2.rid !== r.id) return;
      this._answerCondSave(p.k, 'answer', a2.v);
    });
    if (!(this._condSaves || []).some(p => p.asked === r.id) && typeof sktCloseRoll === 'function') sktCloseRoll();
  },

  // ─── Players roll on their phones ──────────────────────────────────────────
  // Initiative and saving throws go through the one request system in
  // js/features/roll-requests.js (with ability checks and short rests). These
  // stay as the tracker's own names for the two it starts itself.
  askInitiative(){
    const pcs = state.combatants.filter(c => c.isPC && !c.dead).map(c => c.id);
    // (2024: the surprised roll theirs at disadvantage — their phone says so)
    const surprised = (state.settings && state.settings.builderEdition) === '2014' ? [] : state.combatants.filter(c => c.isPC && c.surprised).map(c => c.id);
    const r = (typeof sktAskRoll === 'function') ? sktAskRoll({ kind: 'init', pcs, surprised }) : null;
    this._render();
    return r ? r.id : false;
  },
  // From the area-save dialog, which shows the answers in its own rows.
  askSaves(o){
    o = o || {};
    return (typeof sktAskRoll === 'function')
      ? sktAskRoll({ kind: 'save', ab: o.ab, dc: o.dc, showDc: o.showDc, name: o.name, pcs: o.pcs, via: 'area' }) : null;
  },
  _closeSaveRequest(){
    const r = (typeof sktRollOpen === 'function') ? sktRollOpen() : null;
    if (r && r.kind === 'save' && r.via === 'area') sktCloseRoll();
  },

  // ─── Area saves ─────────────────────────────────────────────────────────────
  // One saving throw per creature, one damage roll for everyone — "a creature
  // takes 8d6 fire damage on a failed save, or half as much on a successful
  // one" is rolled once and shared. Each target rolls with its own bonus
  // (saveBonus); the DM sees every result before anything is applied, can
  // flip any of them, and a monster that failed can spend a legendary
  // resistance from the same table. Damage goes through _applyHpDelta, so
  // resistances, temp HP, concentration checks and Wild Shape all apply.
  //
  // pre: { name, ab, dc, parts:[{dice,type}], half, targets:[ids], exclude,
  //        onApplied() }
  openAreaSave(pre){
    pre = pre || {};
    document.getElementById('area-save-back')?.remove();
    const ABS = ['STR','DEX','CON','INT','WIS','CHA'];
    const TYPES = ['', 'acid','bludgeoning','cold','fire','force','lightning','necrotic','piercing','poison','psychic','radiant','slashing','thunder'];
    const partsText = (pre.parts || []).map(p => p.dice + (p.type ? ' ' + p.type : '')).join(' + ');
    const askShowDc = (state.settings || {}).saveShowDc !== false;
    const want = new Set(pre.targets || []);
    // The areas on the battle map (the newest few): one press ticks who is in
    // one, by the map's own rule — big creatures, heights and all — instead of
    // reading the board and ticking them by hand.
    const B = panelDefs.battlemap;
    const mapAreas = B && typeof B._areas === 'function' && typeof B._areaTargets === 'function' ? B._areas().slice(-4) : [];
    const back = document.createElement('div');
    back.className = 'modal-backdrop'; back.id = 'area-save-back';
    back.innerHTML = `<div class="modal area-save" role="dialog" aria-modal="true" aria-label="Area save">
      <h3>💥 Area save${pre.name ? ' — ' + esc(pre.name) : ''}</h3>
      <div class="as-row">
        <label>Save <select id="as-ab">${ABS.map(a => `<option${String(pre.ab || 'DEX').slice(0,3).toUpperCase() === a ? ' selected' : ''}>${a}</option>`).join('')}</select></label>
        <label>DC <input id="as-dc" type="number" min="1" value="${pre.dc || 15}"></label>
        <label class="as-grow">Damage <input id="as-dmg" type="text" placeholder="8d6 fire  (or 4d6 fire + 4d6 radiant)" value="${esc(partsText)}"></label>
        <label>On a success <select id="as-half"><option value="half"${pre.half === false || pre.full ? '' : ' selected'}>half damage</option><option value="none"${pre.half === false && !pre.full ? ' selected' : ''}>no damage</option><option value="full"${pre.full ? ' selected' : ''}>full damage</option></select></label>
      </div>
      <div class="as-quick">
        <button class="btn small" data-as="all-npc">All monsters</button>
        <button class="btn small" data-as="all-pc">All characters</button>
        <button class="btn small" data-as="none">None</button>
        ${mapAreas.map(a => `<button class="btn small" data-as="area" data-aid="${esc(a.id)}" title="Tick the creatures inside it on the battle map">◎ In the ${esc(B._areaName(a))}</button>`).join('')}
      </div>
      <div class="as-targets" id="as-targets"></div>
      <div class="as-result" id="as-result"></div>
      <label class="as-showdc" title="A monster with Magic Resistance has advantage on saves against spells"><input type="checkbox" id="as-spell"${pre.spell ? ' checked' : ''}> It's a spell (Magic Resistance applies)</label>
      <label class="as-showdc" title="The pop-up on each phone either names the DC or just asks for the save"><input type="checkbox" id="as-showdc"${askShowDc ? ' checked' : ''}> When you ask the players, tell them the DC</label>
      <div class="modal-actions">
        <button class="btn" data-as="cancel">Cancel</button>
        <button class="btn" data-as="ask">📱 Ask the players</button>
        <button class="btn" data-as="roll">🎲 Roll saves</button>
        <button class="btn primary" data-as="apply" disabled>Apply damage</button>
      </div>
    </div>`;
    document.body.appendChild(back);
    const $ = sel => back.querySelector(sel);
    const alive = () => state.combatants.filter(c => !c.dead && (c.hp || 0) > 0 && c.id !== pre.exclude);
    // Cover against a Dexterity save: +2 behind half cover, +5 behind
    // three-quarters. An area's cover is judged from its point of origin,
    // which the panel can't see (a fireball's bead lands anywhere), so it's
    // the DM's pick per creature. Total cover means the effect can't reach
    // it — untick it instead.
    const covers = Object.assign({}, pre.covers || {});
    const isDex = () => /^dex/i.test($('#as-ab').value);
    const paintTargets = () => {
      $('#as-targets').innerHTML = alive().map(c =>
        `<label class="as-t"><input type="checkbox" value="${esc(c.id)}"${want.has(c.id) ? ' checked' : ''}>
           <span class="as-tn">${esc(c.name)}</span><span class="as-tb">${this._fmtBonus(this.saveBonus(c, $('#as-ab').value))}</span>${isDex() ? `<select class="as-cov" data-cov="${esc(c.id)}" title="Cover adds to a Dexterity save: +2 for half, +5 for three-quarters" aria-label="Cover for ${esc(c.name)}">
             ${[[0, 'no cover'], [2, '½ cover'], [5, '¾ cover']].map(([v, l]) => `<option value="${v}"${(covers[c.id] || 0) === v ? ' selected' : ''}>${l}</option>`).join('')}</select>` : ''}</label>`).join('')
        || '<div class="as-empty">No one standing to roll for.</div>';
    };
    paintTargets();
    // (who's ticked as it stands: unticked stays unticked — the ally out of
    // the fireball was ticked again, and rolled and hurt)
    $('#as-ab').addEventListener('change', () => { want.clear(); picked().forEach(id => want.add(id)); paintTargets(); });
    // Changed after the roll: the row's total moves with it.
    $('#as-targets').addEventListener('change', e => {
      const sel = e.target.closest && e.target.closest('[data-cov]'); if (!sel) return;
      const id = sel.dataset.cov, was = covers[id] || 0, now = +sel.value || 0;
      if (now) covers[id] = now; else delete covers[id];
      const row = rolled && rolled.rows.find(r => r.id === id);
      if (row && !row.waiting && typeof row.total === 'number' && now !== was){
        row.total += now - was; row.cover = now;
        if (!row.lr) row.passed = row.total >= dcNow();
        row.detail = String(row.detail || '').replace(/ \+ \d+ \([½¾] cover\)/, '') + (now ? ' + ' + now + ' (' + (now >= 5 ? '¾' : '½') + ' cover)' : '');
        paintResult();
      }
    });
    const picked = () => [...back.querySelectorAll('#as-targets input:checked')].map(i => i.value);
    let rolled = null;   // { dmg:[{amt,type,detail}], rows:[{id, total, detail, passed, lr}] }
    const parseParts = txt => String(txt || '').split(/[+,]/).map(x => x.trim()).filter(Boolean).map(x => {
      const m = /^(\d*d\d+(?:\s*[+-]\s*\d+)?|\d+)\s*([a-z]*)/i.exec(x);
      return m ? { dice: m[1].replace(/\s+/g, ''), type: TYPES.includes((m[2] || '').toLowerCase()) ? m[2].toLowerCase() : '' } : null;
    }).filter(Boolean);
    const paintResult = () => {
      if (!rolled){ $('#as-result').innerHTML = ''; $('[data-as="apply"]').disabled = true; return; }
      const halfMode = $('#as-half').value;
      const dmgLine = rolled.dmg.map(d => `<b>${d.amt}</b> ${esc(d.type || 'damage')} <span class="dim">(${esc(d.detail)})</span>`).join(' + ');
      $('#as-result').innerHTML = `<div class="as-dmg">Damage: ${dmgLine || '<span class="dim">none</span>'} <button class="btn small" data-as="reroll-dmg">Reroll</button></div>
        <table class="as-table"><tbody>${rolled.rows.map((r, k) => {
          const c = state.combatants.find(x => x.id === r.id); if (!c) return '';
          const total = rolled.dmg.reduce((s, d) => s + d.amt, 0);
          const ev = halfMode === 'half' && this._evades(c, $('#as-ab').value), evName = ev && this._hasAvoidance(c) ? 'Avoidance' : 'Evasion';
          // (full: the damage lands either way, the save is for something else — Heat Metal's dropping the hot metal)
          const takes = halfMode === 'full' ? total : this._saveDamage(c, total, r.passed, $('#as-ab').value, halfMode === 'half');
          const lrLeft = (c.lrMax || 0) - (c.lrUsed || 0);
          // A character's failure, and the dice they hold that might turn it.
          const rescue = c.isPC && !r.passed && !r.waiting ? this._rescueButtons(c, r, $('#as-ab').value, dcNow(), 'data-as="rescue" data-k="' + k + '"') : '';
          // Still on someone's phone. Nothing is applied until every row has
          // a number, but the DM can always roll it themselves instead of
          // waiting for the player who went to the kitchen.
          if (r.waiting) return `<tr class="waiting"><td>${esc(c.name)}</td>
            <td class="dim" colspan="2">📱 waiting for them to roll…</td>
            <td><button class="btn small" data-as="rollfor" data-k="${k}" title="Roll this one yourself instead">🎲 Roll it</button></td>
            <td></td></tr>`;
          return `<tr class="${r.passed ? 'ok' : 'bad'}"><td>${esc(c.name)}</td>
            <td class="dim">${esc(r.detail)}</td><td><b>${r.total}</b></td>
            <td><button class="btn small as-flip" data-as="flip" data-k="${k}" title="Change this result">${r.passed ? '✓ saved' : '✗ failed'}</button>
              ${(!r.passed && lrLeft > 0) ? `<button class="btn small" data-as="lr" data-k="${k}" title="Spend a legendary resistance to succeed instead (${lrLeft} left)">⛨ Resist</button>` : ''}
              ${r.lr ? '<span class="dim">⛨ used</span>' : ''}</td>
            <td>takes <b>${takes}</b>${ev ? ' <span class="dim" title="No damage on a successful save, half on a failure">' + evName + '</span>' : ''}</td></tr>${rescue ? `<tr class="as-rescue"><td colspan="5"><span class="dim">Still:</span> ${rescue}</td></tr>` : ''}`;
        }).join('')}</tbody></table>
        ${pre.cond && pre.cond.cond ? `<div class="as-note as-cond">On a failed save: <b>${esc(typeof sktCondText === 'function' ? sktCondText(pre.cond) : pre.cond.cond)}</b> — put on each creature that failed when you press Apply.</div>` : ''}
        ${pre.note ? `<div class="as-note">${esc(pre.note)}</div>` : ''}
        <div class="as-note">Amounts are before resistances, immunities and temp HP — those apply when you press Apply.</div>`;
      $('[data-as="apply"]').disabled = !rolled.rows.length || rolled.rows.some(r => r.waiting);
    };
    const rollDamage = () => parseParts($('#as-dmg').value).map(p => {
      const r = sktRollDice(p.dice); return { amt: r.total, type: p.type, detail: p.dice + ': ' + r.detail };
    });
    const dcNow = () => parseInt($('#as-dc').value, 10) || 10;
    const rollRow = (id, ab, dc) => {
      const c = state.combatants.find(x => x.id === id);
      const no = pre.spare ? this._spared(c, pre.spare) : ''; if (no) return { id, total: '—', detail: no, passed: true, lr: false, cover: 0, cond: '' };
      const cover = /^dex/i.test(ab) ? covers[id] || 0 : 0;
      const r = this.rollSave(c, ab, dc, { spell: $('#as-spell') ? $('#as-spell').checked : !!pre.spell, cover, cond: pre.cond && pre.cond.cond, turn: !!pre.turn });
      // (and what it is against: Countercharm, Survivor want a charm or a fear)
      return { id, total: r.auto ? '—' : r.total, nat: r.nat, detail: r.detail, passed: r.passed, lr: false, cover: r.auto ? 0 : cover, cond: (pre.cond && pre.cond.cond) || '' };
    };
    const close = () => {
      back.remove();
      document.removeEventListener('keydown', onKey);
      // Take the pop-up off the phones with the dialog it belonged to, so
      // nobody is left staring at a save for a fireball that already went off.
      this._areaSaveOnAnswers = null;
      this._closeSaveRequest();
    };
    const onKey = e => { if (e.key === 'Escape') close(); };
    document.addEventListener('keydown', onKey);
    back.addEventListener('mousedown', e => { if (e.target === back && !rolled) close(); });
    back.addEventListener('click', e => {
      const b = e.target.closest('[data-as]'); if (!b) return;
      const act = b.dataset.as;
      if (act === 'cancel') return close();
      if (act === 'area'){
        const a = mapAreas.find(x => x.id === b.dataset.aid);
        const ids = new Set(a ? B._areaTargets(a) : []);
        back.querySelectorAll('#as-targets input').forEach(i => { i.checked = ids.has(i.value); });
        return;
      }
      if (act === 'all-npc' || act === 'all-pc' || act === 'none'){
        back.querySelectorAll('#as-targets input').forEach(i => {
          const c = state.combatants.find(x => x.id === i.value);
          i.checked = act === 'none' ? false : (act === 'all-pc' ? !!(c && c.isPC) : !!(c && !c.isPC));
        });
        return;
      }
      if (act === 'roll'){
        const ab = $('#as-ab').value, dc = dcNow();
        rolled = { dmg: rollDamage(), rows: picked().map(id => rollRow(id, ab, dc)) };
        paintResult();
        return;
      }
      // Ask the characters to roll their own, and roll the monsters here.
      // Their answers come back through 'skt-rollreq-v1' and drop into the
      // rows they are waiting on, so the damage below is applied against
      // the numbers the players rolled themselves.
      if (act === 'ask'){
        const ab = $('#as-ab').value, dc = dcNow();
        const ids = picked();
        const pcs = ids.filter(id => (state.combatants.find(x => x.id === id) || {}).isPC);
        const showDc = !!$('#as-showdc').checked;
        state.settings.saveShowDc = showDc; save();
        const req = this.askSaves({ ab, dc, showDc, name: pre.name, pcs });
        if (!req) return;
        rolled = { dmg: (rolled && rolled.dmg) || rollDamage(),
                   rows: ids.map(id => pcs.includes(id) ? { id, waiting: true } : rollRow(id, ab, dc)) };
        this._areaSaveOnAnswers = r => {
          if (!rolled || !r || r.id !== req.id) return;
          let got = false;
          rolled.rows.forEach(row => {
            if (!row.waiting) return;
            const a2 = (r.answers || {})[row.id];
            if (!a2 || a2.rid !== r.id) return;
            row.waiting = false;
            // Their phone asked for the save; the cover is the DM's to add.
            const cv = isDex() ? covers[row.id] || 0 : 0;
            row.total = +a2.v + cv; row.cover = cv;
            row.detail = 'their roll' + (cv ? ' + ' + cv + ' (' + (cv >= 5 ? '¾' : '½') + ' cover)' : '');
            row.passed = row.total >= dcNow();
            row.lr = false;
            got = true;
          });
          if (got) paintResult();
        };
        paintResult();
        return;
      }
      if (act === 'rollfor' && rolled){
        const row = rolled.rows[+b.dataset.k]; if (!row) return;
        rolled.rows[+b.dataset.k] = rollRow(row.id, $('#as-ab').value, dcNow());
        paintResult();
        return;
      }
      if (act === 'reroll-dmg' && rolled){ rolled.dmg = rollDamage(); paintResult(); return; }
      if (act === 'flip' && rolled){ const r = rolled.rows[+b.dataset.k]; r.passed = !r.passed; if (!r.passed) r.lr = false; paintResult(); return; }
      if (act === 'rescue' && rolled){
        const r = rolled.rows[+b.dataset.k], c = r && state.combatants.find(x => x.id === r.id);
        if (c && this._rollRescue(c, r, $('#as-ab').value, dcNow(), b.dataset.r)) paintResult();
        return;
      }
      if (act === 'lr' && rolled){ const r = rolled.rows[+b.dataset.k]; r.passed = true; r.lr = true; paintResult(); return; }
      if (act === 'apply' && rolled){
        const halfMode = $('#as-half').value;
        const ab = $('#as-ab').value, dc = parseInt($('#as-dc').value, 10) || 10;
        const label = (pre.name ? pre.name + ': ' : '') + ab + ' DC ' + dc;
        const saved = rolled.rows.filter(r => r.passed).length, said = `${label}: ${rolled.rows.length - saved} failed, ${saved} saved`;
        // One step of Undo, all of it: everyone's damage and conditions, who was
        // pushed, the recharge spent. It had none — a Fireball on the wrong
        // creatures was healed back by hand, one at a time.
        const go = () => {
        let partyTouched = false;
        rolled.rows.forEach(r => {
          const i = state.combatants.findIndex(x => x.id === r.id); if (i < 0) return;
          const c = state.combatants[i], hp0 = +c.hp || 0;
          if (r.spend && r.spend.length){ this._spendRescues(c, r); this._log(c.name + ' — ' + r.detail); }
          if (r.lr){
            state.combatants[i] = { ...c, lrUsed: Math.min(c.lrMax || 0, (c.lrUsed || 0) + 1) };
            this._log(c.name + ' uses Legendary Resistance');
          }
          // "…or drop to 0 hit points": a failure is all of them; the damage
          // rolled is a success's, whole (a banshee's Wail).
          if (pre.drop0 && !r.passed){
            const slot = c.isPC ? (state.party || []).find(p => p.id === c.id) : null;
            const all = (c.hp || 0) + ((slot ? slot.tempHp : c.tempHp) || 0);
            if (all > 0) this._applyHp(i, -all, null);   // (not damage: no Warding Bond)
          } else if (pre.drop0) rolled.dmg.forEach(d => { if (pre.onSuccess && d.amt > 0) this._applyHpDelta(i, -d.amt, d.type || null); });
          else {
            const bond0 = this._bondHold, bond = this._bondHold = {};
            rolled.dmg.forEach(d => {
              const amt = halfMode === 'full' ? d.amt : this._saveDamage(c, d.amt, r.passed, ab, halfMode === 'half');
              if (amt > 0) this._applyHpDelta(i, -amt, d.type || null);
            });
            this._bondHold = bond0; Object.keys(bond).forEach(id => this._bondShare(state.combatants.find(x => x.id === id), bond[id]));
            // A pudding the Lightning Bolt reached: its Split, offered in the Turn View.
            const T = panelDefs.turnview, now = state.combatants.find(x => x.id === r.id);
            if (T && typeof T._splitHint === 'function' && now && !now.isPC) T._splitHint({ parts: rolled.dmg.map(d => ({ type: d.type })) }, now, hp0, +now.hp || 0);
          }
          // What the failed save inflicts besides damage (Frightful Presence).
          let condNote = '';
          if (!r.passed && pre.cond && pre.cond.cond){
            const now = state.combatants.find(x => x.id === r.id);
            const got = now && (now.hp || 0) > 0 ? this._inflictCond(now, pre.cond, dc, ab, pre.src || null) : '';
            condNote = got === 'applied' ? ' — ' + pre.cond.cond.toLowerCase() : got === 'immune' ? ' — immune to ' + pre.cond.cond.toLowerCase() : '';
            // …and by 5 or more: a mummy's paralysis with its fear
            const g5 = now && (now.hp || 0) > 0 && !r.auto ? this._inflictBy5(now, pre.cond, r.total, dc) : '';
            if (g5 === 'applied') condNote += ' and ' + pre.cond.by5.cond.toLowerCase() + ' (failed by 5 or more)';
          }
          // …and what burns or eats at it each turn after (a salamander's Burning, acid rain)
          if (!r.passed && pre.ongoing){
            const now = state.combatants.find(x => x.id === r.id);
            if (now && (now.hp || 0) > 0){ this._ongoing(now, pre.ongoing, pre.src || null, pre.name || ''); condNote += ' — ' + pre.ongoing.label; }
          }
          // Destroy Undead (2014): "the creature is instantly destroyed if its
          // challenge rating is at or below" the cleric's threshold
          if (!r.passed && pre.destroyCr != null){
            const j = state.combatants.findIndex(x => x.id === r.id), now = state.combatants[j], cr = now ? this._crNum(now) : null;
            if (now && cr != null && cr <= pre.destroyCr && (now.hp || 0) > 0){ this._applyHp(j, -((now.hp || 0) + (now.tempHp || 0)), null); condNote += ' — destroyed (CR ' + (cr < 1 && cr > 0 ? '1/' + Math.round(1 / cr) : cr) + ')'; }
          }
          this._log(`${label} — ${c.name} ${r.total} ${r.passed ? 'saved' : 'failed'}${condNote}`);
          if (c.isPC) partyTouched = true;
        });
        save(); this._render();
        if (partyTouched) panelDefs.party?._render?.();
        try { pre.onApplied && pre.onApplied(rolled); } catch(err){ console.warn('[area save]', err); }
        save();
        };
        if (typeof sktUndoable === 'function') sktUndoable('💥 ' + said, go, { keys: ['skt-combat-v1', 'skt-party-v1', 'skt-battlemap-v1'] });
        else { go(); if (typeof showToast === 'function') showToast('💥 ' + said); }
        close();
      }
    });
    $('#as-half').addEventListener('change', paintResult);
    return back;
  },
  _fmtBonus(n){ return (n >= 0 ? '+' : '') + n; },

  _renderDeathSaves(i, c){
    const ds = c.deathSaves || {success:0, fail:0};
    const pip = (filled, kind, n) =>
      `<span class="ds-pip ${kind} ${filled?'on':''}" data-act="death-save" data-idx="${i}" data-kind="${kind}" data-n="${n}"></span>`;
    return `<div class="death-saves">
      <span class="ds-label">Saves</span>
      <span class="ds-row ds-success">${[1,2,3].map(n=>pip(ds.success>=n,'success',n)).join('')}</span>
      <span class="ds-row ds-fail">${[1,2,3].map(n=>pip(ds.fail>=n,'fail',n)).join('')}</span>
    </div>`;
  },

  // Show a small popout near (x,y) with the PC's saves and passive Perception.
  // Reads from the matched party member's imported abilities.
  _showPcQuickRef(combatant, x, y){
    // Render into whichever document the panel currently lives in. This was
    // hard-coded to `document`, so with the tracker popped out the DM clicked
    // a PC name and nothing appeared — the popup was built in the main window,
    // behind the "in Picture-in-Picture" placeholder, positioned against the
    // wrong viewport, and it stayed there because its dismiss listener was
    // also on a document the DM wasn't clicking in.
    const doc = (this._body && this._body.ownerDocument) || document;
    const win = doc.defaultView || window;
    // Sweep both documents — the panel may have moved since the last popup.
    doc.querySelectorAll('.pc-quickref').forEach(el => el.remove());
    if (doc !== document) document.querySelectorAll('.pc-quickref').forEach(el => el.remove());
    const p = state.party.find(pp => pp.id === combatant.id);
    const ab = (p && p.abilities) || null;
    const sh = (p && p.sheet) || {};
    const saves = sh.saves || {};
    const skills = sh.skills || {};
    const fmtMod = m => (m >= 0 ? '+' : '') + m;
    const modOf = score => score == null ? null : Math.floor((score - 10) / 2);
    const row = (label, val) => `<div class="pc-quickref-row"><span>${esc(label)}</span><span>${esc(val)}</span></div>`;
    let html = `<div class="pc-quickref-name">${esc(combatant.name)}${p && p.cls ? ' <span style="color:var(--text-dim);font-weight:400">'+esc(p.cls)+(p.level?' '+p.level:'')+'</span>' : ''}</div>`;
    html += row('AC', sktAcOf(combatant) ?? p?.ac ?? '?');
    html += row('HP', `${combatant.hp ?? '?'} / ${combatant.hpMax ?? p?.hpMax ?? '?'}`);
    html += row('Speed', (p && p.spd) ? p.spd + ' ft' : '—');
    if (ab || Object.keys(saves).length){
      html += '<div class="pc-quickref-section">Saves</div>';
      // Prefer the imported save TOTALS. These were the bare ability modifier,
      // which silently dropped save proficiency — a fighter's +5 CON save read
      // +2 on the card a DM checks mid-fight.
      ['str','dex','con','int','wis','cha'].forEach(k => {
        const v = (typeof saves[k] === 'number') ? saves[k] : modOf(ab && ab[k]);
        html += row(k.toUpperCase(), v == null ? '—' : fmtMod(v));
      });
      // Passive = 10 + the skill's TOTAL modifier, which already includes
      // proficiency and expertise. Computing it from the WIS mod alone showed
      // a rogue with expertise 12 instead of 20 — the same defect party.js had
      // (see AUDIT); this was a second copy of the stale formula.
      const wisMod = modOf(ab && ab.wis);
      const pp = sh.passivePerception
        ?? (typeof skills.perception === 'number' ? 10 + skills.perception
            : (wisMod == null ? null : 10 + wisMod));
      if (pp != null) html += row('Passive Perception', pp);
    } else {
      html += '<div class="pc-quickref-empty">No imported abilities. Use 📄 Import PDF on the party tracker for save bonuses and passive perception.</div>';
    }
    const div = doc.createElement('div');
    div.className = 'pc-quickref';
    div.innerHTML = html;
    doc.body.appendChild(div);
    // Position with viewport clamping — against the popup's OWN viewport.
    const rect = div.getBoundingClientRect();
    const vw = win.innerWidth, vh = win.innerHeight;
    div.style.left = Math.min(x, vw - rect.width - 8) + 'px';
    div.style.top  = Math.min(y, vh - rect.height - 8) + 'px';
    // Dismiss on outside click or Escape.
    const dismiss = (ev) => {
      if (ev && ev.type === 'mousedown' && div.contains(ev.target)) return;
      div.remove();
      doc.removeEventListener('mousedown', dismiss);
      doc.removeEventListener('keydown', onKey);
    };
    const onKey = (ev) => { if (ev.key === 'Escape') dismiss(); };
    setTimeout(() => {
      doc.addEventListener('mousedown', dismiss);
      doc.addEventListener('keydown', onKey);
    }, 0);
  },

  _toggleCondAtIdx(i,cond){
    const c=state.combatants[i]; if(!c) return;
    const conds=c.conditions||[];
    const has=conds.includes(cond);
    const next=has?conds.filter(x=>x!==cond):[...conds,cond];
    // Toggled either way it starts plain: a timer from an earlier application
    // must not come back with it. (Off: what lasted only while it did goes too.)
    state.combatants[i]=has?{...c,...this._dropCondWith(c, cond)}:{...c,conditions:next,condTimers:this._withoutTimer(c, cond)};
    save();this._render();
    // Mirror to the party panel so PC condition chips stay in sync without
    // waiting for the next party-panel render. Safe when party is closed —
    // the optional-chain no-ops.
    if (c.isPC) panelDefs.party?._render?.();
  },

  applyCondition(cond){
    if(!state.activeCombatantId){showToast('No active combatant');return false;}
    const i=state.combatants.findIndex(c=>c.id===state.activeCombatantId);if(i<0)return false;
    const conds=state.combatants[i].conditions||[];
    if(!conds.includes(cond)){
      state.combatants[i]={...state.combatants[i],conditions:[...conds,cond]};
      save();this._render();
      // Mirror to the party panel so PC condition chips appear instantly.
      if (state.combatants[i].isPC) panelDefs.party?._render?.();
    }
    showToast(`${cond} → ${state.combatants[i].name}`);return true;
  },

  // Editor for the "Conceal" health-tier labels. Each row is {threshold%, label}.
  // Threshold is the HP% floor — walked highest→lowest; first match wins.
  _manageHealthTiers(){
    if (!Array.isArray(state.settings.healthTiers) || !state.settings.healthTiers.length){
      state.settings.healthTiers = JSON.parse(JSON.stringify(DEFAULT_SETTINGS.healthTiers));
    }
    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop';
    const sortTiers = () => state.settings.healthTiers.sort((a,b) => (b.threshold||0) - (a.threshold||0));
    const renderRows = () => {
      sortTiers();
      return state.settings.healthTiers.map((t,i) => `
        <div class="ht-row">
          <input class="ht-th" type="number" min="0" max="100" data-i="${i}" data-k="threshold" value="${t.threshold}">
          <span class="ht-pct">%</span>
          <input class="ht-lb" type="text" data-i="${i}" data-k="label" value="${esc(t.label||'')}" placeholder="Label">
          <button class="btn icon-btn danger" data-rm="${i}" title="Remove tier">×</button>
        </div>`).join('');
    };
    const renderModal = () => {
      backdrop.innerHTML = `<div class="modal" role="dialog" aria-modal="true" style="width:380px;max-width:94vw;max-height:80vh;display:flex;flex-direction:column;padding:18px 20px">
        <h3 style="margin:0 0 6px">Health tiers</h3>
        <p style="font-size:var(--fs-sm);color:var(--text-muted);margin:0 0 12px">Used in <strong>Conceal</strong> mode. Each row is the HP% floor for the label — the highest matching tier is shown to players.</p>
        <div class="ht-list" style="flex:1;overflow-y:auto">${renderRows()}</div>
        <div style="margin-top:10px;display:flex;gap:8px;align-items:center;justify-content:space-between">
          <button class="btn" id="ht-add">+ Add Tier</button>
          <button class="btn" id="ht-reset" title="Restore defaults">↺ Reset</button>
        </div>
        <div class="modal-actions" style="margin-top:14px"><button class="btn primary" id="ht-done">Done</button></div>
      </div>`;
      wire();
    };
    const wire = () => {
      backdrop.querySelectorAll('input.ht-th, input.ht-lb').forEach(el => el.addEventListener('change', e => {
        const i = +e.target.dataset.i, k = e.target.dataset.k;
        const t = state.settings.healthTiers[i]; if (!t) return;
        if (k === 'threshold'){
          let n = parseInt(e.target.value); if (!Number.isFinite(n)) n = 0;
          t.threshold = Math.max(0, Math.min(100, n));
        } else {
          t.label = String(e.target.value).trim() || '?';
        }
        save();
        this._render();
        renderModal();
      }));
      backdrop.querySelectorAll('[data-rm]').forEach(btn => btn.addEventListener('click', e => {
        const i = +e.currentTarget.dataset.rm;
        state.settings.healthTiers.splice(i,1);
        save(); this._render(); renderModal();
      }));
      backdrop.querySelector('#ht-add').addEventListener('click', () => {
        state.settings.healthTiers.push({threshold:50, label:'New Tier'});
        save(); this._render(); renderModal();
      });
      backdrop.querySelector('#ht-reset').addEventListener('click', () => {
        state.settings.healthTiers = JSON.parse(JSON.stringify(DEFAULT_SETTINGS.healthTiers));
        save(); this._render(); renderModal();
      });
      backdrop.querySelector('#ht-done').addEventListener('click', () => backdrop.remove());
    };
    document.body.appendChild(backdrop);
    renderModal();
    backdrop.addEventListener('mousedown', e => { if (e.target===backdrop) backdrop.remove(); });
    backdrop.addEventListener('keydown',   e => { if (e.key==='Escape') backdrop.remove(); });
  },

  _manageQuickNames(){
    if (!state.settings.combatNameOptions) state.settings.combatNameOptions = ['spear','hands','rock','small'];
    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop';
    const renderList = () => {
      return state.settings.combatNameOptions.map((v,i) =>
        `<div class="qn-row">
          <input class="qn-input" data-i="${i}" value="${esc(v)}">
          <button class="btn icon-btn danger" data-rm="${i}" title="Remove">×</button>
        </div>`
      ).join('') || '<div style="color:var(--text-muted);font-size:var(--fs-sm);padding:8px 0">No options yet — add one below.</div>';
    };
    const renderModal = () => {
      backdrop.innerHTML = `<div class="modal" role="dialog" aria-modal="true" style="min-width:320px">
        <h3>Quick-pick Name Options</h3>
        <p style="color:var(--text-muted);font-size:var(--fs-sm);margin:0 0 10px">Used by the dropdown next to combatant names. Edit or remove existing options, or add new ones below.</p>
        <div class="qn-list">${renderList()}</div>
        <div class="qn-add-row">
          <input class="qn-add-input" placeholder="New option (e.g. axe, bow, mage)" autocomplete="off">
          <button class="btn primary" id="qn-add-btn">+ Add</button>
        </div>
        <div class="modal-actions" style="margin-top:14px">
          <button class="btn" id="qn-reset">Reset to defaults</button>
          <button class="btn primary" id="qn-done">Done</button>
        </div>
      </div>`;
      wire();
    };
    const wire = () => {
      backdrop.querySelectorAll('input.qn-input').forEach(inp => inp.addEventListener('change', e => {
        const i = +e.target.dataset.i;
        const v = String(e.target.value).trim();
        if (!v) { state.settings.combatNameOptions.splice(i,1); }
        else    { state.settings.combatNameOptions[i] = v; }
        save();
        renderModal();
      }));
      backdrop.querySelectorAll('[data-rm]').forEach(btn => btn.addEventListener('click', e => {
        e.stopPropagation();
        state.settings.combatNameOptions.splice(+btn.dataset.rm, 1);
        save();
        renderModal();
      }));
      const addInp = backdrop.querySelector('.qn-add-input');
      const addBtn = backdrop.querySelector('#qn-add-btn');
      const doAdd = () => {
        const v = String(addInp.value).trim();
        if (!v) return;
        if (state.settings.combatNameOptions.includes(v)) { addInp.value=''; return; }
        state.settings.combatNameOptions.push(v);
        save();
        renderModal();
        backdrop.querySelector('.qn-add-input')?.focus();
      };
      addBtn.addEventListener('click', doAdd);
      addInp.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); doAdd(); } });
      backdrop.querySelector('#qn-reset').addEventListener('click', () => {
        state.settings.combatNameOptions = ['spear','hands','rock','small'];
        save();
        renderModal();
      });
      backdrop.querySelector('#qn-done').addEventListener('click', () => {
        backdrop.remove();
        this._render();
      });
    };
    document.body.appendChild(backdrop);
    renderModal();
    backdrop.addEventListener('mousedown', e => { if (e.target === backdrop) { backdrop.remove(); this._render(); }});
    setTimeout(() => backdrop.querySelector('.qn-add-input')?.focus(), 30);
  },

  _uploadPortrait(i){
    const c = state.combatants[i]; if(!c) return;
    const inp = document.createElement('input');
    inp.type='file'; inp.accept='image/*';
    inp.addEventListener('change', async ev => {
      const f = ev.target.files[0]; if(!f) return;
      try {
        const dataUrl = await showCropModal(f, {size:96, shape:'circle', title:'Crop combatant portrait'});
        if (!dataUrl) return;
        state.combatants[i] = {...state.combatants[i], portrait: dataUrl};
        save(); this._render();
      } catch(err){ showToast('Upload failed: '+err.message); }
    });
    inp.click();
  },

  // Public API used by other panels (Bestiary drag-drop, search results, etc).
  // Appends to the end of the combatant list — manual reordering is the user's
  // job now, so we don't auto-sort by initiative.
  addMonster(m, opts){
    // The stat block's own initiative: a 2024 block adds proficiency to it
    // ("Initiative +5" on a Berserker Commander, Dex +2), or rolls it with
    // advantage. Only the Dex modifier was used.
    const ini = typeof sktMonsterInitiative === 'function' && m._raw ? sktMonsterInitiative(m._raw) : null;
    const initMod = ini ? ini.bonus : (m.dex ? mod(m.dex) : 0);
    // Count BEFORE renaming — _numberFirstOfGroup turns a lone "Goblin" into
    // "Goblin 1", which would otherwise make the first duplicate look like a
    // fresh unnumbered add.
    const already = state.combatants.filter(this._inGroup(m.name)).length;
    this._numberFirstOfGroup(m.name);
    const displayName = already ? `${m.name} ${this._nextGroupSuffix(m.name)}` : m.name;
    // Its own token first (a Berserker Commander, not the Berserkers' group
    // picture its art is); then the token derived from its art.
    // (see sktMonsterPortrait)
    const portrait = sktMonsterPortrait(m);
    // Auto-detect legendary actions from the 5etools entry. 5etools data
    // exposes them at m._raw.legendary_actions (array). Default count is 3
    // per 5e baseline; if the stat block declares more in its description
    // we just stop at 3 — DM can bump via the right-click menu.
    const hasLegendary = m && m._raw && Array.isArray(m._raw.legendary_actions) && m._raw.legendary_actions.length > 0;
    const legendaryFields = hasLegendary
      ? { legendaryMax: +m._raw.legendary_count || 3, legendaryUsed: 0 }
      : {};
    // "Legendary Resistance (3/Day)" — also "(3/Day, or 4/Day in Lair)".
    const lrTrait = (m && m._raw && Array.isArray(m._raw.special_abilities) ? m._raw.special_abilities : [])
      .map(t => String(t && t.name || '')).find(n => /legendary resistance/i.test(n));
    const lrN = lrTrait ? (parseInt((/(\d+)\s*\/\s*day/i.exec(lrTrait) || [])[1], 10) || 3) : 0;
    if (lrN){ legendaryFields.lrMax = lrN; legendaryFields.lrUsed = 0; }
    // Lair actions exist for this creature; whether the fight is IN the lair
    // is the DM's call, so the switch starts off (right-click to turn on).
    if (m && m._raw && Array.isArray(m._raw.lair_actions) && m._raw.lair_actions.length) legendaryFields.lairCapable = true;
    state.combatants.push({
      id: uid(),
      name: displayName,
      baseName: m.name,
      isPC: false,
      cls: 'enemy',
      hp: m.hp,
      hpMax: m.hp,
      ac: m.ac,
      initBonus: initMod,
      initiative: initMod, // pre-fill with the initiative bonus; user can bump it before/during combat
      // Its space on the map (a Large ogre is 2×2): see sktTokenCellsForSize.
      ...(m && m._raw && m._raw.size ? { size: String(m._raw.size) } : {}),
      ...(ini && ini.mode ? { initMode: ini.mode } : {}),
      conditions: [],
      ...legendaryFields,
      portrait,
      // Remember exactly WHICH stat block this came from. Everything that
      // needs to look the monster up again — resistances, the stat-block
      // popout, the attack runner — otherwise has to guess from the name,
      // and 685 monster slugs are shared across sources with 273 of those
      // pairs having different numbers (see sktFindMonster).
      _slug: m._slug || null,
      _source: m._source || null,
      // Damage resistance/immunity/vulnerability, copied from the index row so
      // _applyHpDelta doesn't have to scan _5eData on every hit (and still
      // works if the dataset isn't loaded in a later session).
      ...(m._immune     ? {_immune:     m._immune}     : {}),
      ...(m._resist     ? {_resist:     m._resist}     : {}),
      ...(m._vulnerable ? {_vulnerable: m._vulnerable} : {}),
      ...legendaryFields,
    });
    // A summoned spirit's numbers are the casting's: HP and AC by the spell's
    // level, attacks at the caster's spell attack modifier. Added at the
    // lowest level with the party's best caster's numbers, then asked.
    const sm = this._summonGuess(m && m._raw, opts && opts.summon);
    if (sm){
      const c = state.combatants[state.combatants.length - 1];
      Object.assign(c, { summon: sm.summon, hp: sm.hp, hpMax: sm.hp, ac: sm.ac });
    }
    // Joining a fight already under way (reinforcements, a second wave): it
    // rolls its initiative and takes its place in the order — it came in on
    // its bare bonus, at the bottom, and went last. One of its group already
    // in the fight, with grouping on: their number, as they act together.
    // (Not a summoned spirit: it acts on its caster's.)
    const me = state.combatants[state.combatants.length - 1];
    let joined = null;
    if (me && !sm && !(opts && (opts.summon || opts.noJoin)) && state.activeCombatantId && state.combatants.some(c => c !== me && c.id === state.activeCombatantId)){
      const bonus = me.initBonus || 0;
      const mate = state.settings && state.settings.combatGroupSimilar
        && state.combatants.find(c => c !== me && !c.isPC && c.baseName === me.baseName && (c._source || '') === (me._source || '') && (+c.initiative || 0) !== (c.initBonus || 0));
      if (mate) joined = +mate.initiative;
      else {
        const mode = typeof sktInitCondMode === 'function' ? sktInitCondMode(me.initMode, [], (state.settings && state.settings.builderEdition) || '2024') : null;
        const x = sktD(20), y = mode ? sktD(20) : x;
        joined = (mode === 'adv' ? Math.max(x, y) : mode === 'dis' ? Math.min(x, y) : x) + bonus;
      }
      me.initiative = joined;
      state.combatants.pop();
      const k = state.combatants.findIndex(c => (+c.initiative || 0) < joined);
      state.combatants.splice(k < 0 ? state.combatants.length : k, 0, me);
    }
    if (!state.combatRound) state.combatRound = 1;
    save(); this._render();
    if (!(opts && opts.quiet)) showToast(`Added ${displayName}` + (joined != null ? ` — initiative ${joined}` : ''));
    if (sm && !(opts && opts.summon)) this._askSummon(me.id);
    return me;
  },

  // Whether a stat block is a summoning spell's (Summon Beast's Bestial
  // Spirit: "11 + the spell's level", "Bonus equals your spell attack
  // modifier"), and its numbers at a level: { summon, hp, ac } or null.
  _summonGuess(raw, given){
    if (!raw) return null;
    const txt = String(raw.hp_special || '') + ' ' + String(raw.ac_special || '');
    const acts = JSON.stringify([].concat(raw.actions || [], raw.bonus_actions || []));
    if (!/spell'?s level|level of the spell|spell level above/i.test(txt) && !/summonSpellLevel|your spell attack modifier/i.test(acts)) return null;
    const party = (state.party || []).map(p => p.sheet || {});
    const bestAtk = Math.max(0, ...party.map(s => parseInt(s.spellAtkBonus, 10)).filter(n => !isNaN(n)));
    const bestDc = Math.max(0, ...party.map(s => +s.spellSaveDc || 0));
    const summon = Object.assign({ level: sktSummonBaseLevel(raw) || 2, atk: bestAtk || 5, dc: bestDc || 13 }, given || {});
    const hpN = sktSummonNumber(raw.hp_special, summon.level), acN = sktSummonNumber(raw.ac_special, summon.level);
    return { summon, hp: hpN != null ? hpN : (raw.hit_points || 1), ac: acN != null ? acN : (((raw.armor_class || [])[0] || {}).value || 10) };
  },
  // Ask the casting for a summoned spirit just added; its HP, AC and attacks follow.
  _askSummon(id){
    const c = state.combatants.find(x => x.id === id); if (!c || !c.summon || typeof showModal !== 'function') return;
    const raw = (this.statBlockFor(c) || {})._raw || this.statBlockFor(c);
    showModal('Summoned — ' + c.name, [
      { id: 'level', label: 'Spell level it was cast at', type: 'number', value: c.summon.level },
      { id: 'atk',   label: "Caster's spell attack modifier", type: 'number', value: c.summon.atk },
      { id: 'dc',    label: "Caster's spell save DC", type: 'number', value: c.summon.dc },
    ], 'Set').then(r => {
      if (!r) return;
      const i = state.combatants.findIndex(x => x.id === id); if (i < 0) return;
      const cur = state.combatants[i];
      const sm = this._summonGuess(raw, { level: +r.level || cur.summon.level, atk: +r.atk || 0, dc: +r.dc || cur.summon.dc });
      if (!sm) return;
      const fresh = cur.hp === cur.hpMax;
      state.combatants[i] = Object.assign({}, cur, { summon: sm.summon, ac: sm.ac, hpMax: sm.hp, hp: fresh ? sm.hp : Math.min(cur.hp, sm.hp) });
      save(); this._render();
    });
  },
});
